import { updateDeviceSafely } from "@/lib/core-write";
import { requireDeviceAccess } from "@/lib/core-access";
import { CONFIG_LIMITS, deriveConfigSyncStatus } from "@/lib/config-sync";
import { createClient } from "@/utils/supabase/server";
import { resolveCriticalLimits } from "@/lib/alarm-limits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NUMERIC_FIELDS = [
  "temp_low_c",
  "temp_high_c",
  "hum_low",
  "hum_high",
  "hyst_c",
  "hyst_hum",
  "temp_critical_low_c",
  "temp_critical_high_c",
  "hum_critical_low",
  "hum_critical_high",
  "alarm_delay_min",
  "send_interval_s",
  "offline_alert_after_min",
  "display_standby_min",
];

const MIN_SEND_INTERVAL_SECONDS = 60;
const MAX_SEND_INTERVAL_SECONDS = 15 * 60;
// Official decisions of 08/12/2026: display standby is configurable up to
// 10 min, and "offline" is never declared before 3 telemetry intervals.
const MIN_DISPLAY_STANDBY_MIN = 1;
const MAX_DISPLAY_STANDBY_MIN = 10;
const OFFLINE_MIN_TELEMETRY_INTERVALS = 3;
const TECHNICAL_FIELDS = [
  "hyst_c",
  "hyst_hum",
  "send_interval_s",
  "offline_alert_after_min",
  "display_standby_min",
];

function parseNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(String(value).replace(",", "."));
  return Number.isFinite(numeric) ? numeric : null;
}

function normalizeConfig(config = {}) {
  const limits = {
    temp_low_c: parseNumber(config.temp_low_c) ?? 18,
    temp_high_c: parseNumber(config.temp_high_c) ?? 25,
    hum_low: parseNumber(config.hum_low) ?? 30,
    hum_high: parseNumber(config.hum_high) ?? 60,
  };
  return {
    ...config,
    ...limits,
    ...resolveCriticalLimits({ ...config, ...limits }),
    hyst_c: parseNumber(config.hyst_c) ?? 0.5,
    hyst_hum: parseNumber(config.hyst_hum) ?? 2,
    client_can_edit_technical: Boolean(config.client_can_edit_technical),
    send_interval_s: Math.min(
      Math.max(parseNumber(config.send_interval_s) ?? 60, MIN_SEND_INTERVAL_SECONDS),
      MAX_SEND_INTERVAL_SECONDS
    ),
    offline_alert_after_min: Math.max(parseNumber(config.offline_alert_after_min) ?? 6, 1),
    display_standby_min: parseNumber(config.display_standby_min) ?? 10,
    buzzer_enabled: config.buzzer_enabled !== false,
  };
}

function sanitizeText(value, fallback) {
  const text = String(value || "").trim();
  return text || fallback;
}

async function getDeviceId(context) {
  const params = await context.params;
  return params?.id ? decodeURIComponent(params.id) : null;
}


function validateConfig(config) {
  const errors = [];

  if (config.temp_low_c >= config.temp_high_c) {
    errors.push("A temperatura mínima deve ser inferior à máxima.");
  }

  if (config.hum_low >= config.hum_high) {
    errors.push("A humidade mínima deve ser inferior à máxima.");
  }

  if (config.hyst_c < 0 || config.hyst_hum < 0) {
    errors.push("A histerese não pode ser negativa.");
  }

  const [tempMin, tempMax] = CONFIG_LIMITS.temp_c;
  if ([config.temp_low_c, config.temp_high_c].some((v) => v < tempMin || v > tempMax)) {
    errors.push(`Os limites de temperatura devem estar entre ${tempMin} e ${tempMax} °C.`);
  }
  const [humMin, humMax] = CONFIG_LIMITS.hum;
  if ([config.hum_low, config.hum_high].some((v) => v < humMin || v > humMax)) {
    errors.push(`Os limites de humidade devem estar entre ${humMin} e ${humMax} %.`);
  }
  // Same rule as the firmware: the hysteresis band must fit twice in the range.
  if (
    config.temp_low_c < config.temp_high_c &&
    !(2 * config.hyst_c < config.temp_high_c - config.temp_low_c)
  ) {
    errors.push("A histerese de temperatura tem de ser menor que metade do intervalo entre mínimo e máximo.");
  }
  if (config.hum_low < config.hum_high && !(2 * config.hyst_hum < config.hum_high - config.hum_low)) {
    errors.push("A histerese de humidade tem de ser menor que metade do intervalo entre mínimo e máximo.");
  }
  // Alarm limits sit outside the warning range (firmware rejects otherwise).
  if (
    !(config.temp_critical_low_c <= config.temp_low_c) ||
    !(config.temp_critical_high_c >= config.temp_high_c)
  ) {
    errors.push("Os limites de alarme de temperatura têm de ficar fora dos limites de aviso.");
  }
  if (
    !(config.hum_critical_low <= config.hum_low) ||
    !(config.hum_critical_high >= config.hum_high)
  ) {
    errors.push("Os limites de alarme de humidade têm de ficar fora dos limites de aviso.");
  }
  if ([config.temp_critical_low_c, config.temp_critical_high_c].some((v) => v < tempMin || v > tempMax)) {
    errors.push(`Os limites de alarme de temperatura devem estar entre ${tempMin} e ${tempMax} °C.`);
  }
  if ([config.hum_critical_low, config.hum_critical_high].some((v) => v < humMin || v > humMax)) {
    errors.push(`Os limites de alarme de humidade devem estar entre ${humMin} e ${humMax} %.`);
  }
  const [delayMin, delayMax] = CONFIG_LIMITS.alarm_delay_min;
  if (
    !Number.isInteger(config.alarm_delay_min) ||
    config.alarm_delay_min < delayMin ||
    config.alarm_delay_min > delayMax
  ) {
    errors.push(`O tempo antes do alarme deve ser um número inteiro de ${delayMin} a ${delayMax} minutos.`);
  }
  if (config.hyst_c > CONFIG_LIMITS.hyst_c[1] || config.hyst_hum > CONFIG_LIMITS.hyst_hum[1]) {
    errors.push(
      `A histerese máxima é ${CONFIG_LIMITS.hyst_c[1]} °C e ${CONFIG_LIMITS.hyst_hum[1]} %.`
    );
  }

  if (
    config.send_interval_s < MIN_SEND_INTERVAL_SECONDS ||
    config.send_interval_s > MAX_SEND_INTERVAL_SECONDS
  ) {
    errors.push(
      "O intervalo de envio deve estar entre 1 e 15 minutos."
    );
  }

  if (
    config.display_standby_min < MIN_DISPLAY_STANDBY_MIN ||
    config.display_standby_min > MAX_DISPLAY_STANDBY_MIN
  ) {
    errors.push(
      `O standby do ecrã deve estar entre ${MIN_DISPLAY_STANDBY_MIN} e ${MAX_DISPLAY_STANDBY_MIN} minutos.`
    );
  }

  const minOfflineMinutes = Math.ceil(
    (OFFLINE_MIN_TELEMETRY_INTERVALS * config.send_interval_s) / 60
  );
  if (config.offline_alert_after_min < minOfflineMinutes) {
    errors.push(
      `O tempo até "offline" deve ser pelo menos ${minOfflineMinutes} min (3 vezes o intervalo de envio).`
    );
  }

  return errors;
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
    const { data: device, error } = await supabase
      .from("devices")
      .select("device_id, name, location, config, config_version, updated_at, config_updated_at, reported_config, reported_config_version, reported_config_at")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (error) throw error;
    if (!device) {
      return Response.json({ error: "Dispositivo não encontrado." }, { status: 404 });
    }

    return Response.json({
      device_id: device.device_id,
      name: device.name || deviceId,
      location: device.location || "Localização por definir",
      config: normalizeConfig(device.config || {}),
      config_version: device.config_version ?? 1,
      updated_at: device.updated_at || null,
      config_updated_at: device.config_updated_at || null,
      reported_config: device.reported_config || null,
      reported_config_version: device.reported_config_version ?? null,
      reported_config_at: device.reported_config_at || null,
      config_sync: deriveConfigSyncStatus(device),
      can_edit: access.canEdit,
    });
  } catch (error) {
    console.error("Erro na API config GET:", error);
    return Response.json(
      { error: "Erro interno ao carregar configuração." },
      { status: error.status || 500 }
    );
  }
}

export async function POST(request, context) {
  const supabase = await createClient();
  const deviceId = await getDeviceId(context);

  if (!deviceId) {
    return Response.json({ error: "Device ID em falta." }, { status: 400 });
  }

  const access = await requireDeviceAccess(supabase, deviceId, { requireEdit: true });
  if (!access.ok) {
    return Response.json({ error: access.error }, { status: access.status });
  }

  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return Response.json({ error: "Payload inválido." }, { status: 400 });
    }

    const { data: device, error: fetchError } = await supabase
      .from("devices")
      .select("*")
      .eq("device_id", deviceId)
      .maybeSingle();

    if (fetchError) throw fetchError;
    if (!device) {
      return Response.json({ error: "Dispositivo não encontrado." }, { status: 404 });
    }

    const currentConfig = normalizeConfig(device.config || {});
    const nextConfig = { ...currentConfig };
    const remoteAckRequested = body.action === "remote_ack";

    if (remoteAckRequested) {
      const alertState = currentConfig.alert_state || {};
      const currentTemperature = parseNumber(device.last_temperature);
      const currentHumidity = parseNumber(device.last_humidity);
      const temperatureOutsideLimits =
        currentTemperature !== null &&
        (currentTemperature < currentConfig.temp_low_c ||
          currentTemperature > currentConfig.temp_high_c);
      const humidityOutsideLimits =
        currentHumidity !== null &&
        (currentHumidity < currentConfig.hum_low ||
          currentHumidity > currentConfig.hum_high);
      const hasActiveAlarm =
        Boolean(alertState.temp_active || alertState.hum_active || alertState.offline_active) ||
        temperatureOutsideLimits ||
        humidityOutsideLimits ||
        /alarm|alert|critical/i.test(String(device.status || ""));

      if (!hasActiveAlarm) {
        return Response.json(
          { error: "Não existe nenhum alarme ativo para confirmar." },
          { status: 409 }
        );
      }

      const requestedAt = new Date().toISOString();
      nextConfig.remote_ack_token = `${Date.now()}-${crypto.randomUUID()}`;
      nextConfig.remote_ack_requested_at = requestedAt;
      nextConfig.remote_ack_requested_by = access.user.id;
    }

    const requestedTechnicalField = TECHNICAL_FIELDS.some(
      (field) => body[field] !== undefined
    );
    if (
      requestedTechnicalField &&
      access.profile?.role !== "super_admin" &&
      !currentConfig.client_can_edit_technical
    ) {
      return Response.json(
        { error: "Configuração técnica reservada ao administrador." },
        { status: 403 }
      );
    }

    for (const field of NUMERIC_FIELDS) {
      if (body[field] !== undefined) {
        const numeric = parseNumber(body[field]);
        if (numeric === null) {
          return Response.json(
            { error: `Valor inválido em ${field}.` },
            { status: 400 }
          );
        }
        nextConfig[field] = numeric;
      }
    }

    if (body.buzzer_enabled !== undefined) {
      if (typeof body.buzzer_enabled !== "boolean") {
        return Response.json(
          { error: "Valor inválido em buzzer_enabled." },
          { status: 400 }
        );
      }
      nextConfig.buzzer_enabled = body.buzzer_enabled;
    }

    const validationErrors = validateConfig(nextConfig);
    if (validationErrors.length) {
      return Response.json({ error: validationErrors.join(" ") }, { status: 400 });
    }

    const payload = {
      config: {
        ...(device.config || {}),
        ...Object.fromEntries([...NUMERIC_FIELDS, "buzzer_enabled"]
          .filter(field => body[field] !== undefined).map(field => [field, nextConfig[field]])),
        ...(remoteAckRequested ? {
          remote_ack_token: nextConfig.remote_ack_token,
          remote_ack_requested_at: nextConfig.remote_ack_requested_at,
          remote_ack_requested_by: nextConfig.remote_ack_requested_by,
        } : {}),
      },
      config_version: Number(device.config_version || 0) + 1,
      updated_at: new Date().toISOString(),
    };

    if (body.name !== undefined) {
      payload.name = sanitizeText(body.name, deviceId);
    }

    if (body.location !== undefined) {
      payload.location = sanitizeText(body.location, "Localização por definir");
    }

    const updated = await updateDeviceSafely(supabase, device, payload);

    return Response.json({
      message: remoteAckRequested
        ? "Pedido de ACK remoto enviado ao dispositivo."
        : "Configuração atualizada com sucesso.",
      device_id: updated.device_id,
      name: updated.name || deviceId,
      location: updated.location || "Localização por definir",
      config: normalizeConfig(updated.config || {}),
      config_version: updated.config_version,
      updated_at: updated.updated_at,
      config_updated_at: updated.config_updated_at || null,
      reported_config: updated.reported_config || null,
      reported_config_version: updated.reported_config_version ?? null,
      reported_config_at: updated.reported_config_at || null,
      config_sync: deriveConfigSyncStatus(updated),
      remote_ack_requested: remoteAckRequested,
    });
  } catch (error) {
    console.error("Erro na API config POST:", error);
    return Response.json(
      { error: "Erro interno ao guardar configuração." },
      { status: 500 }
    );
  }
}
