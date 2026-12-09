"use strict";
const crypto = require("crypto");
const { numericOrNull, getSensorSemanticsVersion, buildIdempotencyKey } = require("./measurement-contract");

// Delivery counters, current diagnostics and clock estimates may change on retry.
// The captured values and sensor semantics must not change for one identity.
function measurementFingerprint(payload) {
  const values = Object.fromEntries([
    "temperature", "humidity", "exterior_temperature", "exterior_humidity",
    "internal_temperature", "internal_humidity", "alarm_event_count", "alarm_ack_count", "sample_epoch",
  ].map(key => [key, numericOrNull(payload[key])]));
  values.sensor_semantics_version = getSensorSemanticsVersion(payload);
  return crypto.createHash("sha256").update(JSON.stringify(values)).digest("hex");
}
async function enqueueIngestion(supabase, { deviceRow, payload, recordedAt, componentHealth, legacyPayload }) {
  if (!legacyPayload?.idempotency_key) throw Error("legacy_recovery_payload_required");
  const { data, error } = await supabase.rpc("sts_enqueue_ingestion", {
    p_device_id: deviceRow.id,
    p_key: buildIdempotencyKey({ deviceId: deviceRow.device_id, telemetrySeq: payload.telemetry_seq, eventTime: recordedAt, payload }),
    p_hash: measurementFingerprint(payload),
    p_payload: { ...payload, __sts_legacy_reading: legacyPayload },
    p_recorded_at: recordedAt, p_health: componentHealth,
  });
  if (error) throw Object.assign(new Error(error.message), { status: error.code === "23505" ? 409 : 503 });
  return data;
}
async function finishIngestion(supabase, job, result) {
  const complete = result.legacy?.stored === true && result.normalized?.stored === true;
  const { error } = await supabase.from("core_ingestion_jobs").update({
    state: complete ? "complete" : result.reason === "telemetry_identity_conflict" ? "conflict" : "pending",
    attempts: job.attempts + 1,
    last_error: complete ? null : result.reason,
    next_attempt_at: new Date(Date.now() + Math.min(300000, 5000 * 2 ** Math.min(job.attempts, 6))).toISOString(),
    completed_at: complete ? new Date().toISOString() : null,
  }).eq("id", job.id).eq("state", "pending");
  if (error) throw error;
}
// Never strip missing columns or accept a unique violation as proof of persistence.
async function persistLegacyReading(supabase, job) {
  const payload = job.raw_payload?.__sts_legacy_reading;
  if (!payload || payload.idempotency_key !== job.idempotency_key ||
      new Date(payload.created_at).getTime() !== new Date(job.recorded_at).getTime()) {
    return { stored: false, reason: "legacy_recovery_payload_missing_or_invalid" };
  }
  const inserted = await supabase.from("readings").insert([payload]);
  if (inserted.error && inserted.error.code !== "23505") throw inserted.error;
  const { data, error } = await supabase.from("readings").select("*")
    .eq("device_id", payload.device_id).eq("idempotency_key", job.idempotency_key).maybeSingle();
  if (error) throw error;
  if (!data) return { stored: false, reason: "legacy_readback_missing" };
  const matches = Object.entries(payload).every(([key, value]) => {
    if (key === "created_at") return new Date(data[key]).getTime() === new Date(value).getTime();
    return data[key] === value;
  });
  return matches ? { stored: true } : { stored: false, reason: "telemetry_identity_conflict" };
}

// Used by both HTTP ingestion and recovery. A crash at any await leaves a job
// retryable; replay verifies existing rows rather than overwriting raw history.
async function recoverDualWrite(supabase, job, persistNormalized) {
  let result;
  try {
    const legacy = await persistLegacyReading(supabase, job);
    const normalized = legacy.stored ? await persistNormalized() : { stored: false };
    result = { legacy, normalized, stored: legacy.stored && normalized.stored === true,
      reason: legacy.reason || normalized.reason || "required_write_pending" };
  } catch (error) {
    result = { stored: false, reason: error.code || "required_write_failed" };
  }
  // Failure to save completion propagates; the next replay verifies both stores.
  await finishIngestion(supabase, job, result);
  return result;
}
module.exports = { measurementFingerprint, enqueueIngestion, finishIngestion, persistLegacyReading, recoverDualWrite };
