function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function usableMeasurement(row) {
  if (["missing", "invalid"].includes(String(row?.quality || "").toLowerCase())) {
    return null;
  }
  return numberOrNull(row?.value_numeric);
}

function timestampOf(row) {
  const timestamp = new Date(row?.recorded_at || row?.created_at || "").getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * Reconstruct one environmental sample per Core ingestion batch. The batch id,
 * not a legacy readings row, is the relationship between temperature and
 * humidity measurements.
 */
export function buildCoreHistoryRows(sensorRows = []) {
  const batches = new Map();

  for (const row of sensorRows || []) {
    const timestamp = timestampOf(row);
    if (timestamp === null) continue;
    if (row.is_primary === false) continue;
    if (row.is_primary !== true && !["ambient_temperature", "ambient_humidity"].includes(row.sensor_key)) continue;

    const batchKey = row.ingestion_batch_id || `recorded_at:${row.recorded_at}`;
    const current = batches.get(batchKey) || {
      ingestion_batch_id: row.ingestion_batch_id || null,
      created_at: row.recorded_at,
      timestamp,
      temperature: null,
      humidity: null,
      temperature_quality: "missing",
      humidity_quality: "missing",
      sensor_semantics_source: "normalized_ambient",
      sensor_semantics_version: row.sensor_semantics_version ?? null,
    };

    const receivedAt = new Date(row.received_at || "").getTime();
    if (Number.isFinite(receivedAt)) {
      const sampleAge = Math.max(0, Math.floor((receivedAt - timestamp) / 1000));
      current.sample_age_s = Math.max(current.sample_age_s || 0, sampleAge);
    }

    if (row.sensor_key.endsWith("_temperature")) {
      current.temperature = usableMeasurement(row);
      current.temperature_quality = row.quality || "unknown";
      current.temperature_sensor_id = row.sensor_id || null;
    } else {
      current.humidity = usableMeasurement(row);
      current.humidity_quality = row.quality || "unknown";
      current.humidity_sensor_id = row.sensor_id || null;
    }

    batches.set(batchKey, current);
  }

  return [...batches.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Core measurements are authoritative for temperature/humidity. A matching
 * legacy row may still enrich the point with diagnostics and exterior values.
 * Legacy-only points are retained for history created before Core ingestion.
 */
export function mergeCoreAndLegacyHistory(coreRows = [], legacyRows = []) {
  const legacy = legacyRows.map(row => ({ ...row, timestamp: row.timestamp ?? timestampOf(row) }))
    .filter(row => row.timestamp !== null);
  const used = new Set();
  const seenBatches = new Set();
  const output = [];
  for (const row of coreRows) {
    const timestamp = row.timestamp ?? timestampOf(row);
    if (timestamp === null || (row.ingestion_batch_id && seenBatches.has(row.ingestion_batch_id))) continue;
    if (row.ingestion_batch_id) seenBatches.add(row.ingestion_batch_id);
    const index = legacy.findIndex((item, i) => !used.has(i) && item.timestamp === timestamp);
    if (index >= 0) used.add(index);
    output.push({ ...(legacy[index] || {}), ...row, timestamp });
  }
  return [...output, ...legacy.filter((_, i) => !used.has(i))].sort((a,b) => a.timestamp-b.timestamp);
}
