import { createClient } from "@/utils/supabase/server";
import {
  evaluateCommunicationHealth,
  getOfflineLimitMs,
  getRuntimeEvidence,
} from "@/app/communication-health.mjs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const API_CONTRACT = "sts-cold-v2";

function parseNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function toBoolean(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return ["1", "true", "yes", "sim", "ack"].includes(normalized);
  }
  return false;
}

function normalizeDeviceStatus(status) {
  const value = String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

  if (!value) return "normal";
  if (value.includes("ack")) return "alarm_ack";
  if (value.includes("sensor")) return "sensor_fail";
  if (value.includes("setup")) return "setup_wifi";
  if (value.includes("offline") || value.includes("no_wifi")) return "offline";
  if (value.includes("alarm") || value.includes("critical")) return "alarm";
  if (value.includes("alert") || value.includes("warning")) return "alert";
  if (value.includes("normal") || value.includes("online") || value.includes("ok")) {
    return "normal";
  }

  return "normal";
}

function resolveTelemetryStatus({
  online = true,
  incomingStatus,
  alarmAck = false,
  alarmMask = null,
  computedStatus = "normal",
}) {
  if (!online) return "offline";

  const normalizedIncoming = normalizeDeviceStatus(incomingStatus);
  const normalizedComputed = normalizeDeviceStatus(computedStatus);
  const numericAlarmMask = parseNumber(alarmMask);
  const hasActiveAlarmMask = numericAlarmMask !== null && numericAlarmMask > 0;
  const computedHasBreach =
    normalizedComputed === "alarm" || normalizedComputed === "alert";

  if (
    (normalizedIncoming === "alarm_ack" || toBoolean(alarmAck)) &&
    (hasActiveAlarmMask || computedHasBreach)
  ) {
    return "alarm_ack";
  }

  if (
    normalizedIncoming === "sensor_fail" ||
    normalizedIncoming === "setup_wifi"
  ) {
    return normalizedIncoming;
  }

  // T/H masks are valid only when the current values breach the persisted
  // backend limits. This prevents stale firmware limits becoming a second
  // source of truth for the executive state.
  if (hasActiveAlarmMask && computedHasBreach) return "alarm";

  if (normalizedIncoming === "alarm" && computedHasBreach) return "alarm";
  // Firmware ALERT is preventive and may legitimately precede a threshold breach.
  if (normalizedIncoming === "alert") return "alert";

  return normalizedComputed;
}

function normalizeConfig(config = {}) {
  const maintenance = config.maintenance || {};
  return {
    ...config,
    temp_low_c: parseNumber(config.temp_low_c) ?? 18,
    temp_high_c: parseNumber(config.temp_high_c) ?? 25,
    hum_low: parseNumber(config.hum_low) ?? 30,
    hum_high: parseNumber(config.hum_high) ?? 60,
    hyst_c: parseNumber(config.hyst_c) ?? 0.5,
    hyst_hum: parseNumber(config.hyst_hum) ?? 2,
    send_interval_s: parseNumber(config.send_interval_s) ?? 60,
    offline_alert_after_min: parseNumber(config.offline_alert_after_min) ?? 6,
    display_standby_min: parseNumber(config.display_standby_min) ?? 10,
    maintenance: {
      active_until: maintenance.active_until || null,
      started_at: maintenance.started_at || null,
      duration_min: parseNumber(maintenance.duration_min),
      started_by: maintenance.started_by || null,
    },
  };
}

function isMaintenanceActive(config) {
  const ts = config?.maintenance?.active_until
    ? new Date(config.maintenance.active_until).getTime()
    : NaN;
  return Number.isFinite(ts) && ts > Date.now();
}

function getStatus({ online, temperature, humidity, config }) {
  if (!online) return "offline";

  const temp = parseNumber(temperature);
  const hum = parseNumber(humidity);

  if (temp === null || hum === null) return "normal";

  const tempCritical =
    temp > config.temp_high_c + 2 || temp < config.temp_low_c - 2;
  const humCritical = hum > config.hum_high + 5 || hum < config.hum_low - 5;

  if (tempCritical || humCritical) return "alarm";

  const tempAlert = temp > config.temp_high_c || temp < config.temp_low_c;
  const humAlert = hum > config.hum_high || hum < config.hum_low;

  return tempAlert || humAlert ? "alert" : "normal";
}

function getThresholdReason(temperature, humidity, config) {
  const reasons = [];
  if (temperature > config.temp_high_c) reasons.push("temperatura acima do limite");
  if (temperature < config.temp_low_c) reasons.push("temperatura abaixo do limite");
  if (humidity > config.hum_high) reasons.push("humidade acima do limite");
  if (humidity < config.hum_low) reasons.push("humidade abaixo do limite");
  return reasons.length ? reasons.join(" e ") : null;
}

async function getDeviceId(context) {
  const params = await context.params;
  return params?.id ? decodeURIComponent(params.id) : null;
}

async function requireDeviceAccess(supabase, deviceId) {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return { ok: false, status: 401, error: "Sessão inválida ou expirada." };
  }

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, role, is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return { ok: false, status: 500, error: "Erro ao validar perfil." };
  }

  if (!profile || !profile.is_active) {
    return { ok: false, status: 403, error: "Utilizador sem acesso ativo." };
  }

  if (profile.role === "super_admin") {
    return { ok: true, user, profile, canEdit: true };
  }

  const { data: access, error: accessError } = await supabase
    .from("device_access")
    .select("can_view, can_edit")
    .eq("user_id", user.id)
    .eq("device_id", deviceId)
    .maybeSingle();

  if (accessError) {
    return { ok: false, status: 500, error: "Erro ao validar acesso." };
  }

  if (!access?.can_view) {
    return { ok: false, status: 403, error: "Sem permissão para este dispositivo." };
  }

  return { ok: true, user, profile, canEdit: Boolean(access.can_edit) };
}

function getDiagnostics(device, config, latestReading, latestIngestionBatch) {
  const diagnostics = {
    ...(device?.diagnostics || {}),
    ...(device?.telemetry || {}),
  };

  const communicationDiagnostics = config.communication_diagnostics || {};
  const runtimeEvidence = getRuntimeEvidence(latestIngestionBatch);
  return {
    api_contract: device?.api_contract || config.api_contract || API_CONTRACT,
    firmware_version:
      device?.firmware_version ||
      device?.fw_version ||
      device?.firmware ||
      diagnostics.firmware_version ||
      diagnostics.fw_version ||
      diagnostics.firmware ||
      config.firmware_version ||
      config.fw_version ||
      config.firmware ||
      null,
    sensor_status:
      device?.sensor_status || diagnostics.sensor_status || config.sensor_status || null,
    uptime_s:
      runtimeEvidence.uptime_s ??
      communicationDiagnostics.uptime_s ??
      device?.uptime_s ??
      diagnostics.uptime_s ??
      null,
    online_since:
      runtimeEvidence.online_since ??
      communicationDiagnostics.boot_started_at ??
      device?.online_since ??
      diagnostics.online_since ??
      null,
    power_state: device?.power_state ?? diagnostics.power_state ?? null,
    battery_pct:
      device?.battery_pct ??
      device?.battery ??
      diagnostics.battery_pct ??
      diagnostics.battery ??
      null,
    diagnostics,
    hardware_diagnostics:
      device?.hardware_diagnostics ||
      diagnostics.hardware_diagnostics ||
      config.hardware_diagnostics ||
      null,
    maintenance_active: isMaintenanceActive(config),
    communication_diagnostics: communicationDiagnostics,
    wifi_rssi:
      communicationDiagnostics.wifi_rssi ??
      communicationDiagnostics.rssi_dbm ??
      device?.wifi_rssi ??
      device?.rssi_dbm ??
      diagnostics.wifi_rssi ??
      diagnostics.rssi_dbm ??
      latestReading?.wifi_rssi ??
      null,
    wifi_ssid:
      communicationDiagnostics.wifi_ssid ??
      communicationDiagnostics.ssid ??
      device?.wifi_ssid ??
      diagnostics.wifi_ssid ??
      null,
    buffer_count: communicationDiagnostics.buffer_count ?? null,
    post_ok_count: communicationDiagnostics.post_ok_count ?? null,
    post_fail_count: communicationDiagnostics.post_fail_count ?? null,
    wifi_reconnect_count: communicationDiagnostics.wifi_reconnect_count ?? null,
    last_http_status: communicationDiagnostics.last_http_status ?? null,
    boot_count: communicationDiagnostics.boot_count ?? null,
    reset_reason: communicationDiagnostics.reset_reason ?? null,
    free_heap: communicationDiagnostics.free_heap ?? null,
  };
}

// Only look this far back from the device's last contact. Without a bound the
// view joins every reading of the device to return 12 rows (up to 7.5 s cold,
// over the 8 s statement timeout). Nothing found -> caller falls back to the
// legacy readings values, as it already does when the view is missing.
const NORMALIZED_LOOKBACK_MS = 6 * 60 * 60 * 1000;

function normalizedLookbackStartIso(device) {
  const anchors = [device?.last_contact_at, device?.last_seen]
    .map((value) => (value ? new Date(value).getTime() : NaN))
    .filter(Number.isFinite);
  if (!anchors.length) return null;
  return new Date(Math.max(...anchors) - NORMALIZED_LOOKBACK_MS).toISOString();
}

async function getLatestNormalizedEnvironment(supabase, deviceId, sinceIso = null) {
  let query = supabase
    .from("sensor_readings_context")
    .select("recorded_at,sensor_key,value_numeric,quality")
    .eq("device_code", deviceId)
    .in("sensor_key", [
      "ambient_temperature",
      "ambient_humidity",
      "interior_temperature",
      "interior_humidity",
    ]);
  if (sinceIso) query = query.gte("recorded_at", sinceIso);
  const { data, error } = await query
    .order("recorded_at", { ascending: false })
    .limit(12);

  if (error) {
    if (["42P01", "42703", "PGRST204", "PGRST205"].includes(String(error.code || ""))) {
      return null;
    }
    throw error;
  }

  const latestRecordedAt = data?.[0]?.recorded_at || null;
  if (!latestRecordedAt) return null;

  const snapshot = { recorded_at: latestRecordedAt };
  for (const row of data || []) {
    if (row.recorded_at !== latestRecordedAt) continue;
    snapshot[row.sensor_key] =
      row.quality === "missing" || row.quality === "invalid"
        ? null
        : parseNumber(row.value_numeric);
  }
  return snapshot;
}

export async function GET(_request, context) {
  const supabase = await createClient();
  const deviceId = await getDeviceId(context);

  if (!deviceId) {
    return Response.json({ error: "Device ID em falta." }, { status: 400 });
  }

  const access = await requireDeviceAccess(supabase, deviceId);
  if (!access.ok) {
    return Response.json({ error: access.error }, { status: access.status });
  }

  try {
    const { data: device, error: deviceError } = await supabase
      .from("devices")
      .select("*")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (deviceError) throw deviceError;
    if (!device) {
      return Response.json({ error: "Dispositivo não encontrado." }, { status: 404 });
    }

    const since24hIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [
      { data: latestReading, error: latestError },
      { count: alerts24h, error: alertsError },
      { count: readings24h, error: readingsError },
      { data: communicationRows, error: communicationRowsError },
      { data: latestIngestionBatch, error: latestIngestionBatchError },
      normalizedEnvironment,
    ] = await Promise.all([
      supabase
        .from("readings")
        .select("temperature, humidity, exterior_temperature, exterior_humidity, exterior_sensor_ok, created_at, device_status, alarm_ack, alarm_mask, alarm_reason, wifi_rssi")
        .eq("device_id", deviceId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase
        .from("alerts")
        .select("*", { count: "exact", head: true })
        .eq("device_id", deviceId)
        .gte("sent_at", since24hIso),
      supabase
        .from("sensor_readings_context")
        .select("*", { count: "exact", head: true })
        .eq("device_code", deviceId)
        .eq("sensor_key", "ambient_temperature")
        .gte("recorded_at", since24hIso),
      supabase
        .from("sensor_readings_context")
        .select("recorded_at")
        .eq("device_code", deviceId)
        .eq("sensor_key", "ambient_temperature")
        .gte("recorded_at", since24hIso)
        .order("recorded_at", { ascending: true })
        .limit(2500),
      supabase
        .from("ingestion_batches")
        .select("recorded_at,received_at,raw_payload")
        .eq("device_id", device.id)
        .order("received_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      getLatestNormalizedEnvironment(supabase, deviceId, normalizedLookbackStartIso(device)),
    ]);

    if (latestError) throw latestError;
    if (alertsError) throw alertsError;
    if (readingsError) throw readingsError;
    if (communicationRowsError) throw communicationRowsError;
    if (latestIngestionBatchError) throw latestIngestionBatchError;

    const config = normalizeConfig(device.config || {});
    const contactTimes = [
      device.last_seen,
      latestReading?.created_at,
    ]
      .map((value) => (value ? new Date(value).getTime() : null))
      .filter((value) => Number.isFinite(value));
    const lastSeen = contactTimes.length
      ? new Date(Math.max(...contactTimes)).toISOString()
      : null;
    const lastSeenTs = lastSeen ? new Date(lastSeen).getTime() : null;
    const lastSeenSeconds = lastSeenTs
      ? Math.max(0, Math.floor((Date.now() - lastSeenTs) / 1000))
      : null;
    const online =
      lastSeenTs !== null &&
      Date.now() - lastSeenTs <=
        getOfflineLimitMs(config.send_interval_s, config.offline_alert_after_min);
    const latestReadingTs = latestReading?.created_at
      ? new Date(latestReading.created_at).getTime()
      : NaN;
    const deviceLastSeenTs = device?.last_seen
      ? new Date(device.last_seen).getTime()
      : NaN;
    const latestReadingIsNewer =
      Number.isFinite(latestReadingTs) &&
      (!Number.isFinite(deviceLastSeenTs) || latestReadingTs >= deviceLastSeenTs);

    const normalizedTs = normalizedEnvironment?.recorded_at
      ? new Date(normalizedEnvironment.recorded_at).getTime()
      : NaN;
    const normalizedIsCurrent =
      Number.isFinite(normalizedTs) &&
      (!Number.isFinite(latestReadingTs) || normalizedTs >= latestReadingTs);
    const normalizedInternalComplete =
      normalizedIsCurrent &&
      Object.prototype.hasOwnProperty.call(normalizedEnvironment, "interior_temperature") &&
      Object.prototype.hasOwnProperty.call(normalizedEnvironment, "interior_humidity");
    const useReadingSnapshot = latestReadingIsNewer && !normalizedIsCurrent;
    const temperature =
      normalizedIsCurrent
        ? parseNumber(normalizedEnvironment?.ambient_temperature) ?? parseNumber(device.last_temperature)
        : latestReadingIsNewer
        ? parseNumber(latestReading?.temperature) ?? parseNumber(device.last_temperature)
        : parseNumber(device.last_temperature) ?? parseNumber(latestReading?.temperature);
    const humidity =
      normalizedIsCurrent
        ? parseNumber(normalizedEnvironment?.ambient_humidity) ?? parseNumber(device.last_humidity)
        : latestReadingIsNewer
        ? parseNumber(latestReading?.humidity) ?? parseNumber(device.last_humidity)
        : parseNumber(device.last_humidity) ?? parseNumber(latestReading?.humidity);
    const computedStatus = getStatus({ online, temperature, humidity, config });
    const thresholdReason = getThresholdReason(temperature, humidity, config);
    const status = resolveTelemetryStatus({
      online,
      // Status and alarm evidence must come from the same temporal snapshot as
      // temperature/humidity. A rate-limited reading can be older than devices.
      incomingStatus: useReadingSnapshot
        ? latestReading?.device_status || device.status
        : device.status,
      alarmAck: useReadingSnapshot ? latestReading?.alarm_ack : false,
      alarmMask: useReadingSnapshot ? latestReading?.alarm_mask : null,
      computedStatus,
    });
    const diagnostics = getDiagnostics(
      device,
      config,
      latestReading,
      latestIngestionBatch
    );
    const communicationHealth = evaluateCommunicationHealth({
      readings: communicationRows,
      sendIntervalS: config.send_interval_s,
      offlineAlertAfterMin: config.offline_alert_after_min,
      deviceLastSeen: lastSeen,
      deviceUptimeS: diagnostics.uptime_s,
      deviceOnlineSince: diagnostics.online_since,
      periodStart: new Date(since24hIso).getTime(),
      periodEnd: Date.now(),
    });

    return Response.json({
      device_id: deviceId,
      name: device.name || deviceId,
      location: device.location || "Localização por definir",
      config,
      config_version: device.config_version ?? 1,
      temperature,
      humidity,
      last_temperature: temperature,
      last_humidity: humidity,
      sensor_semantics_version: Number(config?.sensor_semantics_version || 1),
      internal_temperature:
        (normalizedIsCurrent
          ? parseNumber(normalizedEnvironment?.interior_temperature)
          : null) ?? parseNumber(config?.internal_environment?.temperature),
      internal_humidity:
        (normalizedIsCurrent
          ? parseNumber(normalizedEnvironment?.interior_humidity)
          : null) ?? parseNumber(config?.internal_environment?.humidity),
      internal_sensor_ok: normalizedInternalComplete
        ? parseNumber(normalizedEnvironment?.interior_temperature) !== null &&
          parseNumber(normalizedEnvironment?.interior_humidity) !== null
        : config?.internal_environment?.sensor_ok ?? false,
      // Legacy aliases remain read-only for pre-v2 firmware compatibility.
      exterior_temperature:
        parseNumber(latestReading?.exterior_temperature) ??
        parseNumber(config?.exterior_environment?.temperature),
      exterior_humidity:
        parseNumber(latestReading?.exterior_humidity) ??
        parseNumber(config?.exterior_environment?.humidity),
      exterior_sensor_ok:
        latestReading?.exterior_sensor_ok ??
        config?.exterior_environment?.sensor_ok ??
        false,
      alarm_mask: useReadingSnapshot ? parseNumber(latestReading?.alarm_mask) : null,
      alarm_reason: useReadingSnapshot ? latestReading?.alarm_reason || null : null,
      status_source: useReadingSnapshot ? "latest_reading" : "device_snapshot",
      status_reason:
        (status === "alarm" || status === "alert") && thresholdReason
          ? thresholdReason
          : status === "alarm" && useReadingSnapshot
            ? latestReading?.alarm_reason || "Alarme reportado pelo dispositivo"
          : status === "sensor_fail"
            ? "Falha do sensor primário reportada pelo dispositivo"
            : status === "setup_wifi"
              ? "Dispositivo em configuração Wi-Fi"
              : null,
      status,
      online,
      last_seen: lastSeen,
      last_seen_seconds: lastSeenSeconds,
      alerts_24h: alerts24h ?? 0,
      total_readings_24h: readings24h ?? 0,
      backend_status: "connected",
      updated_at: device.updated_at || lastSeen,
      predictive_status: device.predictive_status || null,
      communication_health: communicationHealth,
      ...diagnostics,
    });
  } catch (error) {
    console.error("Erro na API overview:", error);
    return Response.json(
      { error: "Erro interno ao carregar overview." },
      { status: 500 }
    );
  }
}
