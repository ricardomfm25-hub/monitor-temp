// Desired vs reported device configuration (STS Cold).
// Desired: devices.config / config_version, written by users.
// Reported: what the device confirms it applied, written by Core only.
// The limits below must match the firmware (firmware/sts-cold/sts-cold.ino).

export const CONFIG_LIMITS = Object.freeze({
  temp_c: [-40, 80],
  hum: [0, 100],
  hyst_c: [0, 10],
  hyst_hum: [0, 20],
  send_interval_s: [60, 900],
  display_standby_min: [1, 10],
  alarm_delay_min: [0, 60],
});

export const DEVICE_CONFIG_FIELDS = Object.freeze([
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
  "display_standby_min",
  "buzzer_enabled",
]);

export const PENDING_WARNING_MS = 5 * 60 * 1000;
const MAX_REJECTIONS = DEVICE_CONFIG_FIELDS.length;
const REASON_PATTERN = /^[a-z0-9_]{1,48}$/;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanFieldValue(field, value) {
  if (field === "buzzer_enabled") return typeof value === "boolean" ? value : undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

// Validates the body a device sends to POST /api/device/:id/config/report.
export function normalizeConfigReport(body) {
  if (!isPlainObject(body)) return { ok: false, error: "invalid_body" };
  const version = body.config_version;
  if (!Number.isInteger(version) || version < 0 || version > 1e9) {
    return { ok: false, error: "invalid_config_version" };
  }
  if (!isPlainObject(body.applied)) return { ok: false, error: "invalid_applied" };

  const applied = {};
  for (const field of DEVICE_CONFIG_FIELDS) {
    const value = cleanFieldValue(field, body.applied[field]);
    if (value !== undefined) applied[field] = value;
  }

  const rawRejected = body.rejected ?? [];
  if (!Array.isArray(rawRejected) || rawRejected.length > MAX_REJECTIONS) {
    return { ok: false, error: "invalid_rejected" };
  }
  const rejected = [];
  for (const item of rawRejected) {
    if (!isPlainObject(item) || !DEVICE_CONFIG_FIELDS.includes(item.field)) {
      return { ok: false, error: "invalid_rejected" };
    }
    const reason = String(item.reason || "");
    if (!REASON_PATTERN.test(reason)) return { ok: false, error: "invalid_rejected" };
    const value = cleanFieldValue(item.field, item.value);
    rejected.push({ field: item.field, value: value === undefined ? null : value, reason });
  }

  const firmware = typeof body.firmware_version === "string"
    ? body.firmware_version.trim().slice(0, 40)
    : null;

  return {
    ok: true,
    report: {
      config_version: version,
      applied,
      rejected,
      firmware_version: firmware || null,
    },
  };
}

// Status shown to users: is the desired configuration in effect on the device?
export function deriveConfigSyncStatus(device, now = Date.now()) {
  const desiredVersion = Number.isInteger(device?.config_version) ? device.config_version : null;
  const reportedVersion = Number.isInteger(device?.reported_config_version)
    ? device.reported_config_version
    : null;
  const rejected = Array.isArray(device?.reported_config?.rejected)
    ? device.reported_config.rejected
    : [];
  const reportedAt = device?.reported_config_at || null;
  const since = device?.config_updated_at || null;

  if (desiredVersion === null || reportedVersion === null || reportedVersion > desiredVersion) {
    return { state: "unconfirmed", desiredVersion, reportedVersion, reportedAt, since, rejected: [] };
  }
  if (reportedVersion === desiredVersion) {
    return {
      state: rejected.length ? "rejected" : "applied",
      desiredVersion,
      reportedVersion,
      reportedAt,
      since,
      rejected,
    };
  }
  const sinceMs = since ? Date.parse(since) : NaN;
  const delayed = Number.isFinite(sinceMs) && now - sinceMs > PENDING_WARNING_MS;
  return {
    state: delayed ? "delayed" : "pending",
    desiredVersion,
    reportedVersion,
    reportedAt,
    since,
    rejected: [],
  };
}
