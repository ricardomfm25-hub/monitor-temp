import test from "node:test";
import assert from "node:assert/strict";
import {
  CONFIG_LIMITS,
  deriveConfigSyncStatus,
  normalizeConfigReport,
} from "../src/core/config-sync.mjs";

test("config report keeps known fields and drops unknown ones", () => {
  const result = normalizeConfigReport({
    config_version: 17,
    applied: { temp_high_c: 31, buzzer_enabled: false, wifi_password: "x", send_interval_s: "60" },
    rejected: [{ field: "display_standby_min", value: 30, reason: "above_max" }],
    firmware_version: " V2.12-STAGING ",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.report.applied, { temp_high_c: 31, buzzer_enabled: false });
  assert.deepEqual(result.report.rejected, [
    { field: "display_standby_min", value: 30, reason: "above_max" },
  ]);
  assert.equal(result.report.firmware_version, "V2.12-STAGING");
});

test("config report rejects malformed input", () => {
  assert.equal(normalizeConfigReport(null).ok, false);
  assert.equal(normalizeConfigReport({ config_version: -1, applied: {} }).ok, false);
  assert.equal(normalizeConfigReport({ config_version: 1.5, applied: {} }).ok, false);
  assert.equal(normalizeConfigReport({ config_version: 1, applied: [] }).ok, false);
  assert.equal(
    normalizeConfigReport({ config_version: 1, applied: {}, rejected: [{ field: "evil", reason: "x" }] }).ok,
    false
  );
  assert.equal(
    normalizeConfigReport({ config_version: 1, applied: {}, rejected: [{ field: "hum_low", reason: "Has Spaces" }] }).ok,
    false
  );
});

test("sync status: applied, rejected, pending, delayed, unconfirmed", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  assert.equal(deriveConfigSyncStatus({ config_version: 5, reported_config_version: 5 }, now).state, "applied");
  assert.equal(
    deriveConfigSyncStatus({
      config_version: 5,
      reported_config_version: 5,
      reported_config: { rejected: [{ field: "hum_low", value: 120, reason: "above_max" }] },
    }, now).state,
    "rejected"
  );
  assert.equal(
    deriveConfigSyncStatus({ config_version: 6, reported_config_version: 5, config_updated_at: "2026-12-09T11:58:00Z" }, now).state,
    "pending"
  );
  assert.equal(
    deriveConfigSyncStatus({ config_version: 6, reported_config_version: 5, config_updated_at: "2026-12-09T11:50:00Z" }, now).state,
    "delayed"
  );
  assert.equal(deriveConfigSyncStatus({ config_version: 6, reported_config_version: null }, now).state, "unconfirmed");
  assert.equal(deriveConfigSyncStatus({ config_version: 6, reported_config_version: 9 }, now).state, "unconfirmed");
});

test("limits match the decisions of 08/12 (standby up to 10 min, send 1-15 min)", () => {
  assert.deepEqual(CONFIG_LIMITS.display_standby_min, [1, 10]);
  assert.deepEqual(CONFIG_LIMITS.send_interval_s, [60, 900]);
});
