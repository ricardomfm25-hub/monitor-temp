import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCoreHistoryRows,
  mergeCoreAndLegacyHistory,
} from "../smart-dashboard/src/app/api/sts/device/[id]/history/history-core.mjs";

test("Core history is returned even when the legacy readings table has no rows", () => {
  const rows = [
    {
      ingestion_batch_id: "batch-1",
      recorded_at: "2026-09-21T10:58:45.000Z",
      received_at: "2026-09-21T10:58:45.300Z",
      sensor_id: "temperature-sensor",
      sensor_key: "ambient_temperature",
      value_numeric: 24.6,
      quality: "valid",
    },
    {
      ingestion_batch_id: "batch-1",
      recorded_at: "2026-09-21T10:58:45.000Z",
      received_at: "2026-09-21T10:58:45.300Z",
      sensor_id: "humidity-sensor",
      sensor_key: "ambient_humidity",
      value_numeric: 51.2,
      quality: "valid",
    },
    {
      ingestion_batch_id: "batch-2",
      recorded_at: "2026-09-21T10:59:45.000Z",
      received_at: "2026-09-21T10:59:45.250Z",
      sensor_id: "temperature-sensor",
      sensor_key: "ambient_temperature",
      value_numeric: 24.7,
      quality: "valid",
    },
    {
      ingestion_batch_id: "batch-2",
      recorded_at: "2026-09-21T10:59:45.000Z",
      received_at: "2026-09-21T10:59:45.250Z",
      sensor_id: "humidity-sensor",
      sensor_key: "ambient_humidity",
      value_numeric: 51.4,
      quality: "valid",
    },
  ];

  const history = mergeCoreAndLegacyHistory(buildCoreHistoryRows(rows), []);

  assert.equal(history.length, 2);
  assert.deepEqual(
    history.map(({ temperature, humidity }) => ({ temperature, humidity })),
    [
      { temperature: 24.6, humidity: 51.2 },
      { temperature: 24.7, humidity: 51.4 },
    ]
  );
  assert.equal(history[0].created_at, "2026-09-21T10:58:45.000Z");
  assert.equal(history[0].temperature_sensor_id, "temperature-sensor");
  assert.equal(history[0].humidity_sensor_id, "humidity-sensor");
});

test("measurements are paired by ingestion batch and invalid values remain gaps", () => {
  const history = buildCoreHistoryRows([
    {
      ingestion_batch_id: "batch-a",
      recorded_at: "2026-09-21T11:00:45.000Z",
      sensor_id: "temperature-sensor",
      sensor_key: "ambient_temperature",
      value_numeric: 25.1,
      quality: "valid",
    },
    {
      ingestion_batch_id: "batch-a",
      recorded_at: "2026-09-21T11:00:45.000Z",
      sensor_id: "humidity-sensor",
      sensor_key: "ambient_humidity",
      value_numeric: 99,
      quality: "invalid",
    },
  ]);

  assert.equal(history.length, 1);
  assert.equal(history[0].temperature, 25.1);
  assert.equal(history[0].humidity, null);
  assert.equal(history[0].humidity_quality, "invalid");
});

test("Core values override legacy values while legacy diagnostics are preserved", () => {
  const timestamp = Date.parse("2026-09-21T11:00:45.000Z");
  const history = mergeCoreAndLegacyHistory(
    [
      {
        created_at: "2026-09-21T11:00:45.000Z",
        timestamp,
        temperature: 25.1,
        humidity: 50.5,
        temperature_quality: "valid",
        humidity_quality: "valid",
        sensor_semantics_source: "normalized_ambient",
      },
    ],
    [
      {
        created_at: "2026-09-21T11:00:45.000Z",
        timestamp,
        temperature: 90,
        humidity: 90,
        exterior_temperature: 18.2,
        wifi_rssi: -61,
      },
    ]
  );

  assert.equal(history.length, 1);
  assert.equal(history[0].temperature, 25.1);
  assert.equal(history[0].humidity, 50.5);
  assert.equal(history[0].exterior_temperature, 18.2);
  assert.equal(history[0].wifi_rssi, -61);
  assert.equal(history[0].sensor_semantics_source, "normalized_ambient");
});
