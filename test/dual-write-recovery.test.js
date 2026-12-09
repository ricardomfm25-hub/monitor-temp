"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { recoverDualWrite, enqueueIngestion } = require("../src/core/ingestion-recovery");
const { buildMeasurementCandidates } = require("../src/core/measurement-contract");

function fixture(version = 2) {
  const time = "2026-10-19T12:00:00.000Z";
  const legacy = { device_id: "A", idempotency_key: "seq:1", created_at: time,
    temperature: null, humidity: 45, sensor_semantics_version: version };
  const job = { id: "job", idempotency_key: legacy.idempotency_key, recorded_at: time,
    attempts: 0, raw_payload: { temperature: null, humidity: 45, sensor_semantics_version: version,
      __sts_legacy_reading: legacy } };
  const state = { row: null, job: "pending", normalized: new Set(), failure: null, writes: 0 };
  const fail = name => { if (state.failure === name) { state.failure = null; throw Error(name); } };
  const client = { from(table) {
    if (table === "readings") return {
      async insert([payload]) {
        fail("before_legacy");
        if (state.row) return { error: { code: "23505" } };
        state.row = structuredClone(payload); state.writes++;
        fail("after_legacy"); return {};
      },
      select() { const q = { eq: () => q, async maybeSingle() {
        fail("readback"); return { data: state.row };
      } }; return q; },
    };
    assert.equal(table, "core_ingestion_jobs");
    return { update(patch) { return { eq: () => ({ async eq() {
      fail("completion");
      if (state.job === "pending") state.job = patch.state;
      return {};
    } }) }; } };
  } };
  async function normalized() {
    state.normalized.add("temperature"); fail("partial_normalized");
    state.normalized.add("humidity"); fail("after_normalized");
    return { stored: true };
  }
  return { job, state, client, normalized };
}

for (const point of ["before_legacy", "after_legacy", "readback", "partial_normalized", "after_normalized", "completion"]) {
  test(`dual-write recovers interruption at ${point} without premature completion or duplicate legacy`, async () => {
    const f = fixture(); f.state.failure = point;
    if (point === "completion") await assert.rejects(recoverDualWrite(f.client, f.job, f.normalized));
    else assert.equal((await recoverDualWrite(f.client, f.job, f.normalized)).stored, false);
    assert.equal(f.state.job, "pending");
    assert.equal((await recoverDualWrite(f.client, f.job, f.normalized)).stored, true);
    assert.equal(f.state.job, "complete"); assert.equal(f.state.writes, 1);
    assert.equal(f.state.normalized.size, 2); assert.equal(f.state.row.temperature, null);
    await recoverDualWrite(f.client, f.job, f.normalized);
    assert.equal(f.state.writes, 1);
  });
}

test("legacy identity collision is quarantined and never overwritten", async () => {
  const f = fixture(); f.state.row = { ...f.job.raw_payload.__sts_legacy_reading, humidity: 99 };
  assert.equal((await recoverDualWrite(f.client, f.job, f.normalized)).reason, "telemetry_identity_conflict");
  assert.equal(f.state.job, "conflict"); assert.equal(f.state.row.humidity, 99);
  assert.equal(f.state.normalized.size, 0);
});

test("old jobs without recovery envelope remain pending, not guessed from current configuration", async () => {
  const f = fixture(); delete f.job.raw_payload.__sts_legacy_reading;
  assert.equal((await recoverDualWrite(f.client, f.job, f.normalized)).stored, false);
  assert.equal(f.state.job, "pending"); assert.equal(f.state.writes, 0);
});

test("normalized missing rows cannot complete a job even after legacy readback succeeds", async () => {
  const f = fixture();
  const result = await recoverDualWrite(f.client, f.job,
    async () => ({ stored: false, reason: "persisted_measurement_mismatch" }));
  assert.equal(result.stored, false); assert.equal(f.state.job, "pending");
  assert.equal(f.state.writes, 1);
  await recoverDualWrite(f.client, f.job, f.normalized);
  assert.equal(f.state.job, "complete"); assert.equal(f.state.writes, 1);
});

for (const version of [1, 2]) test(`Cold V${version} keeps captured legacy/null and normalized bindings on replay`, async () => {
  const f = fixture(version);
  const raw = { ...f.job.raw_payload, exterior_temperature: 8, internal_temperature: 22 };
  let frozen;
  await enqueueIngestion({ rpc: async (_, args) => { frozen = args.p_payload; return { data: f.job }; } },
    { deviceRow: { id: "uuid", device_id: "A" }, payload: { ...raw, __sts_legacy_reading: { forged: true } },
      recordedAt: f.job.recorded_at, legacyPayload: f.job.raw_payload.__sts_legacy_reading });
  assert.deepEqual(frozen.__sts_legacy_reading, f.job.raw_payload.__sts_legacy_reading);
  const before = buildMeasurementCandidates({ payload: raw, eventTime: f.job.recorded_at, ingestedAt: f.job.recorded_at });
  const after = buildMeasurementCandidates({ payload: frozen, eventTime: f.job.recorded_at, ingestedAt: f.job.recorded_at });
  assert.deepEqual(after, before);
  assert.equal(after.find(row => row.sensorKey === (version === 1 ? "interior_temperature" : "ambient_temperature")).value, null);
  await recoverDualWrite(f.client, f.job, f.normalized);
  assert.equal(f.state.row.sensor_semantics_version, version);
});
