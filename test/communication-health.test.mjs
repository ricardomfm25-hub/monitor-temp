import assert from "node:assert/strict";
import test from "node:test";

import {
  evaluateCommunicationHealth,
  getOfflineLimitMs,
  getRuntimeEvidence,
} from "../smart-dashboard/src/app/communication-health.mjs";

const NOW = Date.parse("2026-09-21T12:00:00.000Z");
const MINUTE = 60 * 1000;

function reading(minutesAgo) {
  return { timestamp: NOW - minutesAgo * MINUTE };
}

function evaluate(overrides = {}) {
  return evaluateCommunicationHealth({
    readings: [],
    sendIntervalS: 60,
    offlineAlertAfterMin: 6,
    deviceLastSeen: new Date(NOW).toISOString(),
    periodStart: NOW - 24 * 60 * MINUTE,
    periodEnd: NOW,
    nowMs: NOW,
    ...overrides,
  });
}

test("recent boot remains neutral while the first samples arrive", () => {
  const result = evaluate({
    readings: [reading(1.8), reading(0.8)],
    deviceUptimeS: 2 * 60,
  });

  assert.equal(result.label, "A estabilizar");
  assert.equal(result.tone, "neutral");
  assert.equal(result.evaluation_state, "warming_up");
  assert.equal(result.expected_readings, 2);
});

test("healthy current session is not compared with the full 24 hour period", () => {
  const readings = Array.from({ length: 10 }, (_, index) => reading(9 - index));
  const result = evaluate({ readings, deviceUptimeS: 10 * 60 });

  assert.equal(result.expected_readings, 10);
  assert.equal(result.received_readings, 10);
  assert.equal(result.delivery_pct, 100);
  assert.equal(result.label, "Excelente");
  assert.equal(result.evaluation_state, "ready");
});

test("real losses after warmup still produce an unstable state", () => {
  const result = evaluate({
    readings: [reading(9), reading(8), reading(1)],
    deviceUptimeS: 10 * 60,
  });

  assert.equal(result.evaluation_state, "ready");
  assert.equal(result.delivery_pct, 30);
  assert.equal(result.label, "Instável");
  assert.equal(result.tone, "bad");
});

test("warmup has a hard time limit and cannot hide a telemetry failure", () => {
  const result = evaluate({
    readings: [reading(4)],
    deviceUptimeS: 5 * 60,
  });

  assert.equal(result.evaluation_state, "ready");
  assert.equal(result.label, "Instável");
});

test("offline detection has priority over startup warmup", () => {
  const result = evaluate({
    readings: [],
    deviceLastSeen: new Date(NOW - 10 * MINUTE).toISOString(),
    deviceOnlineSince: new Date(NOW - 11 * MINUTE).toISOString(),
  });

  assert.equal(result.label, "Offline");
  assert.equal(result.evaluation_state, "offline");
  assert.equal(result.tone, "bad");
});

test("selected period limits a session that started earlier", () => {
  const result = evaluate({
    readings: Array.from({ length: 60 }, (_, index) => reading(59 - index)),
    deviceUptimeS: 24 * 60 * 60,
    periodStart: NOW - 60 * MINUTE,
  });

  assert.equal(result.expected_readings, 60);
  assert.equal(result.delivery_pct, 100);
});

test("legacy devices without uptime keep the conservative full-period baseline", () => {
  const result = evaluate({
    readings: Array.from({ length: 10 }, (_, index) => reading(9 - index)),
    deviceUptimeS: null,
  });

  assert.equal(result.expected_readings, 24 * 60);
  assert.equal(result.evaluation_state, "ready");
  assert.equal(result.label, "Instável");
});

test("offline threshold keeps cadence and configured grace", () => {
  assert.equal(getOfflineLimitMs(60, 6), 6 * MINUTE);
  assert.equal(getOfflineLimitMs(180, 1), 7.5 * MINUTE);
});

test("Core runtime evidence reconstructs the start of the current session", () => {
  const evidence = getRuntimeEvidence({
    received_at: "2026-09-21T12:00:00.000Z",
    raw_payload: { uptime_s: 600 },
  });

  assert.deepEqual(evidence, {
    uptime_s: 600,
    online_since: "2026-09-21T11:50:00.000Z",
  });
});
