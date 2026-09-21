const DEFAULT_EXPECTED_INTERVAL_MS = 60 * 1000;
const DEFAULT_OFFLINE_THRESHOLD_MS = 6 * 60 * 1000;
const MINIMUM_OFFLINE_THRESHOLD_MS = 3 * 60 * 1000;
const MINIMUM_WARMUP_MS = 3 * 60 * 1000;
const MINIMUM_WARMUP_SAMPLES = 3;

function toFiniteTimestamp(value) {
  if (value === null || value === undefined || value === "") return null;
  const timestamp = typeof value === "number" ? value : new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function getReadingTimestamp(reading) {
  return toFiniteTimestamp(
    reading?.timestamp ?? reading?.recorded_at ?? reading?.created_at
  );
}

export function getRuntimeEvidence(latestIngestionBatch) {
  const rawUptime = latestIngestionBatch?.raw_payload?.uptime_s;
  const uptimeS =
    rawUptime === null || rawUptime === undefined || rawUptime === ""
      ? null
      : Number(rawUptime);
  const observedAt =
    latestIngestionBatch?.received_at || latestIngestionBatch?.recorded_at || null;
  const observedAtTs = toFiniteTimestamp(observedAt);

  return {
    uptime_s: Number.isFinite(uptimeS) ? uptimeS : null,
    online_since:
      Number.isFinite(uptimeS) && uptimeS >= 0 && observedAtTs !== null
        ? new Date(observedAtTs - uptimeS * 1000).toISOString()
        : null,
  };
}

export function getOfflineLimitMs(sendIntervalS, offlineAlertAfterMin) {
  const configuredMs =
    Number.isFinite(Number(offlineAlertAfterMin)) && Number(offlineAlertAfterMin) > 0
      ? Number(offlineAlertAfterMin) * 60 * 1000
      : DEFAULT_OFFLINE_THRESHOLD_MS;

  const cadenceGraceMs =
    Number.isFinite(Number(sendIntervalS)) && Number(sendIntervalS) > 0
      ? Number(sendIntervalS) * 1000 * 2.5
      : 0;

  return Math.max(configuredMs, cadenceGraceMs, MINIMUM_OFFLINE_THRESHOLD_MS);
}

export function evaluateCommunicationHealth({
  readings = [],
  sendIntervalS,
  offlineAlertAfterMin,
  deviceLastSeen,
  deviceUptimeS,
  deviceOnlineSince,
  periodStart,
  periodEnd,
  nowMs = Date.now(),
}) {
  const expectedMs =
    Number.isFinite(Number(sendIntervalS)) && Number(sendIntervalS) > 0
      ? Number(sendIntervalS) * 1000
      : DEFAULT_EXPECTED_INTERVAL_MS;
  const offlineThresholdMs = getOfflineLimitMs(
    sendIntervalS,
    offlineAlertAfterMin
  );
  const end = toFiniteTimestamp(periodEnd) ?? nowMs;
  const requestedStart =
    toFiniteTimestamp(periodStart) ?? end - 24 * 60 * 60 * 1000;
  const lastSeenTs = toFiniteTimestamp(deviceLastSeen);
  const explicitOnlineSince = toFiniteTimestamp(deviceOnlineSince);
  const uptimeS =
    deviceUptimeS === null || deviceUptimeS === undefined || deviceUptimeS === ""
      ? Number.NaN
      : Number(deviceUptimeS);
  const uptimeOnlineSince =
    explicitOnlineSince === null &&
    lastSeenTs !== null &&
    Number.isFinite(uptimeS) &&
    uptimeS >= 0
      ? lastSeenTs - uptimeS * 1000
      : null;
  const onlineSince = explicitOnlineSince ?? uptimeOnlineSince;
  const evaluationStart = Math.min(
    end,
    Math.max(requestedStart, onlineSince ?? requestedStart)
  );
  const activeWindowMs = Math.max(0, end - evaluationStart);
  const expectedReadings = Math.max(1, Math.floor(activeWindowMs / expectedMs));

  const sorted = [...readings]
    .map((reading) => ({ timestamp: getReadingTimestamp(reading) }))
    .filter(
      (reading) =>
        reading.timestamp !== null &&
        reading.timestamp >= evaluationStart &&
        reading.timestamp <= end
    )
    .sort((a, b) => a.timestamp - b.timestamp);

  const receivedReadings = sorted.length;
  const deliveryPct = Math.max(
    0,
    Math.min(100, Math.round((receivedReadings / expectedReadings) * 100))
  );
  const lastDelayMs =
    lastSeenTs === null ? null : Math.max(0, nowMs - lastSeenTs);
  const isOffline = lastDelayMs !== null && lastDelayMs > offlineThresholdMs;
  const warmupWindowMs = Math.max(MINIMUM_WARMUP_MS, expectedMs * 3);
  const isWarmingUp =
    !isOffline &&
    onlineSince !== null &&
    activeWindowMs < warmupWindowMs;

  const baseResult = {
    delivery_pct: deliveryPct,
    expected_readings: expectedReadings,
    received_readings: receivedReadings,
    expected_interval_ms: expectedMs,
    offline_threshold_ms: offlineThresholdMs,
    last_delay_ms: lastDelayMs,
    evaluation_started_at: new Date(evaluationStart).toISOString(),
    active_window_ms: activeWindowMs,
    online_since: onlineSince === null ? null : new Date(onlineSince).toISOString(),
    warmup_window_ms: warmupWindowMs,
    minimum_samples: MINIMUM_WARMUP_SAMPLES,
  };

  if (isOffline) {
    return {
      ...baseResult,
      score: 0,
      label: "Offline",
      tone: "bad",
      summary: "Sem comunicação recente do dispositivo.",
      evaluation_state: "offline",
      regularity_pct: 0,
      max_gap_ms: null,
      relevant_gap_count: 0,
      severe_gap_count: 0,
    };
  }

  if (isWarmingUp) {
    return {
      ...baseResult,
      score: null,
      label: "A estabilizar",
      tone: "neutral",
      summary: "A recolher as primeiras leituras antes de avaliar a estabilidade.",
      evaluation_state: "warming_up",
      regularity_pct: null,
      max_gap_ms: null,
      relevant_gap_count: 0,
      severe_gap_count: 0,
    };
  }

  if (!sorted.length) {
    return {
      ...baseResult,
      score: 0,
      label: "Sem dados",
      tone: "neutral",
      summary: "Sem leituras suficientes para avaliar.",
      evaluation_state: "insufficient_data",
      regularity_pct: 0,
      max_gap_ms: null,
      relevant_gap_count: 0,
      severe_gap_count: 0,
    };
  }

  const relevantGapThresholdMs = Math.max(expectedMs * 3.5, 150 * 1000);
  const severeGapThresholdMs = Math.max(expectedMs * 3, offlineThresholdMs);
  let maxGapMs = 0;
  let relevantGapCount = 0;
  let severeGapCount = 0;

  for (let index = 1; index < sorted.length; index += 1) {
    const delta = sorted[index].timestamp - sorted[index - 1].timestamp;
    if (!Number.isFinite(delta) || delta <= 0) continue;
    if (delta > maxGapMs) maxGapMs = delta;
    if (delta >= relevantGapThresholdMs) relevantGapCount += 1;
    if (delta >= severeGapThresholdMs) severeGapCount += 1;
  }

  let penalty = relevantGapCount * 2 + severeGapCount * 8;
  if (lastDelayMs !== null) {
    if (lastDelayMs > Math.max(expectedMs * 4, 2 * 60 * 1000)) penalty += 6;
    if (lastDelayMs > offlineThresholdMs * 0.7) penalty += 10;
  }

  const regularityPct = Math.max(
    0,
    Math.min(100, Math.round(deliveryPct - penalty))
  );
  let label = "Estável";
  let tone = "good";
  let summary = "Boa cobertura com apenas pequenas falhas pontuais.";

  if (deliveryPct >= 98 && relevantGapCount <= 1 && severeGapCount === 0) {
    label = "Excelente";
    summary = "Cobertura muito alta e comunicação muito consistente.";
  } else if (deliveryPct >= 90 && severeGapCount === 0) {
    label = "Estável";
  } else if (deliveryPct >= 80 && severeGapCount <= 2) {
    label = "Com falhas";
    tone = "warn";
    summary = "Existem falhas pontuais, mas a comunicação continua aceitável.";
  } else {
    label = "Instável";
    tone = "bad";
    summary = "Perdas ou gaps relevantes na comunicação.";
  }

  return {
    ...baseResult,
    score: regularityPct,
    label,
    tone,
    summary,
    evaluation_state: "ready",
    regularity_pct: regularityPct,
    max_gap_ms: maxGapMs || null,
    relevant_gap_count: relevantGapCount,
    severe_gap_count: severeGapCount,
  };
}
