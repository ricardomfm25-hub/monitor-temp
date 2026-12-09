// Weekly email report (STS Cold).
// Pure functions: the server fetches the data (aggregated in the database by
// sts_weekly_report_daily / sts_weekly_report_alerts) and this module decides
// who receives what. Each recipient only ever sees the devices they are listed
// for in device_alert_recipients.

const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;
const OFFLINE_INTERVALS = 3;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function num(value) {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function fmt(value, digits, unit) {
  const n = num(value);
  if (n === null) return "-";
  return `${n.toLocaleString("pt-PT", { minimumFractionDigits: digits, maximumFractionDigits: digits })}${unit}`;
}

function fmtDateTime(value, timeZone) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("pt-PT", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtDay(isoDay) {
  const [y, m, d] = String(isoDay).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : String(isoDay);
}

// Groups active recipient rows by e-mail: one report per person, listing only
// the devices that person is registered for.
export function groupRecipients(rows) {
  const byEmail = new Map();
  for (const row of rows || []) {
    if (row?.is_active === false) continue;
    const email = String(row?.email || "").trim().toLowerCase();
    const deviceId = String(row?.device_id || "").trim();
    if (!email || !email.includes("@") || !deviceId) continue;
    if (!byEmail.has(email)) byEmail.set(email, { email, name: null, deviceIds: new Set() });
    const entry = byEmail.get(email);
    if (!entry.name && row.name) entry.name = String(row.name).trim() || null;
    entry.deviceIds.add(deviceId);
  }
  return [...byEmail.values()].map((entry) => ({ ...entry, deviceIds: [...entry.deviceIds].sort() }));
}

// Per-device weekly summary from the daily aggregates.
export function summarizeDevice(device, dailyRows, alertRows, { since, until }) {
  const days = (dailyRows || [])
    .filter((row) => row.device_id === device.device_id)
    .sort((a, b) => String(a.day).localeCompare(String(b.day)));

  let readings = 0;
  let outOfRange = 0;
  let tempSum = 0;
  let humSum = 0;
  let tempMin = null;
  let tempMax = null;
  let humMin = null;
  let humMax = null;
  for (const day of days) {
    const count = num(day.readings) || 0;
    readings += count;
    outOfRange += num(day.out_of_range) || 0;
    if (num(day.temp_avg) !== null) tempSum += num(day.temp_avg) * count;
    if (num(day.hum_avg) !== null) humSum += num(day.hum_avg) * count;
    if (num(day.temp_min) !== null) tempMin = tempMin === null ? num(day.temp_min) : Math.min(tempMin, num(day.temp_min));
    if (num(day.temp_max) !== null) tempMax = tempMax === null ? num(day.temp_max) : Math.max(tempMax, num(day.temp_max));
    if (num(day.hum_min) !== null) humMin = humMin === null ? num(day.hum_min) : Math.min(humMin, num(day.hum_min));
    if (num(day.hum_max) !== null) humMax = humMax === null ? num(day.hum_max) : Math.max(humMax, num(day.hum_max));
  }

  const alerts = {};
  for (const row of alertRows || []) {
    if (row.device_id !== device.device_id || row.event !== "triggered") continue;
    alerts[row.type] = (alerts[row.type] || 0) + (num(row.total) || 0);
  }

  const config = device.config || {};
  const intervalS = Math.min(Math.max(num(config.send_interval_s) || 60, 60), 900);
  const windowMs = new Date(until).getTime() - new Date(since).getTime();
  const expected = Math.max(1, Math.floor(windowMs / (intervalS * 1000)));
  const lastSeenMs = device.last_seen ? new Date(device.last_seen).getTime() : NaN;
  const silentMs = Number.isFinite(lastSeenMs) ? new Date(until).getTime() - lastSeenMs : Infinity;
  const offline = String(device.status || "").toUpperCase() === "OFFLINE" ||
    silentMs > OFFLINE_INTERVALS * intervalS * 1000;

  return {
    deviceId: device.device_id,
    name: device.name || device.device_id,
    location: device.location || "Localização por definir",
    lastSeen: device.last_seen || null,
    offline,
    noData: readings === 0,
    readings,
    coverage: Math.min(1, readings / expected),
    outOfRangeShare: readings ? outOfRange / readings : 0,
    tempMin,
    tempMax,
    tempAvg: readings ? tempSum / readings : null,
    humMin,
    humMax,
    humAvg: readings ? humSum / readings : null,
    limits: {
      tempLow: num(config.temp_low_c),
      tempHigh: num(config.temp_high_c),
      humLow: num(config.hum_low),
      humHigh: num(config.hum_high),
    },
    alerts,
    days,
  };
}

function deviceSection(s, timeZone) {
  const cell = "padding:6px 8px;border-bottom:1px solid #e2e8f0;";
  const right = `${cell}text-align:right;`;
  const warning = s.offline || s.noData
    ? `<div style="margin:8px 0;padding:10px 12px;border-radius:8px;background:#fef2f2;color:#991b1b;font-weight:600;">
         ${s.noData ? "Sem leituras nesta semana." : "Equipamento sem comunicação."}
         Última comunicação: ${escapeHtml(fmtDateTime(s.lastSeen, timeZone))}.
       </div>`
    : "";
  const limits = s.limits;
  const limitsText = `Limites: ${fmt(limits.tempLow, 1, " °C")} a ${fmt(limits.tempHigh, 1, " °C")} · ${fmt(limits.humLow, 0, " %")} a ${fmt(limits.humHigh, 0, " %")}`;
  const alertText = ["temperature", "humidity", "offline"]
    .map((type) => `${{ temperature: "Temperatura", humidity: "Humidade", offline: "Sem comunicação" }[type]}: ${s.alerts[type] || 0}`)
    .join(" · ");

  let html = `<div style="margin:0 0 24px;padding:16px;border:1px solid #e2e8f0;border-radius:12px;">
    <h3 style="margin:0;font-size:18px;color:#0f172a;">${escapeHtml(s.name)}</h3>
    <div style="color:#64748b;font-size:13px;">${escapeHtml(s.location)} · ${escapeHtml(s.deviceId)}</div>
    ${warning}`;

  if (!s.noData) {
    html += `<table style="width:100%;border-collapse:collapse;font-size:14px;margin-top:8px;">
      <tr><td style="${cell}">Temperatura (mín / média / máx)</td><td style="${right}">${fmt(s.tempMin, 1, " °C")} / ${fmt(s.tempAvg, 1, " °C")} / ${fmt(s.tempMax, 1, " °C")}</td></tr>
      <tr><td style="${cell}">Humidade (mín / média / máx)</td><td style="${right}">${fmt(s.humMin, 0, " %")} / ${fmt(s.humAvg, 0, " %")} / ${fmt(s.humMax, 0, " %")}</td></tr>
      <tr><td style="${cell}">Leituras fora dos limites</td><td style="${right}">${fmt(s.outOfRangeShare * 100, 0, " %")}</td></tr>
      <tr><td style="${cell}">Leituras recebidas</td><td style="${right}">${s.readings} (${fmt(s.coverage * 100, 0, " %")} do esperado)</td></tr>
      <tr><td style="${cell}">Alertas abertos na semana</td><td style="${right}">${escapeHtml(alertText)}</td></tr>
    </table>
    <div style="color:#64748b;font-size:12px;margin-top:6px;">${escapeHtml(limitsText)}</div>
    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:12px;">
      <tr style="background:#f1f5f9;"><th style="${cell}text-align:left;">Dia</th><th style="${right}">Temp. mín</th><th style="${right}">Temp. máx</th><th style="${right}">Hum. média</th><th style="${right}">Leituras</th></tr>`;
    for (const day of s.days) {
      html += `<tr><td style="${cell}">${escapeHtml(fmtDay(day.day))}</td><td style="${right}">${fmt(day.temp_min, 1, " °C")}</td><td style="${right}">${fmt(day.temp_max, 1, " °C")}</td><td style="${right}">${fmt(day.hum_avg, 0, " %")}</td><td style="${right}">${num(day.readings) || 0}</td></tr>`;
    }
    html += `</table>`;
  }
  return `${html}</div>`;
}

// Builds one e-mail per recipient. Devices missing from `devices` are skipped.
export function buildWeeklyReports({ recipients, devices, daily, alerts, since, until, timeZone = "Europe/Lisbon" }) {
  const deviceMap = new Map((devices || []).map((d) => [d.device_id, d]));
  const reports = [];
  const skipped = [];
  for (const recipient of recipients) {
    const summaries = recipient.deviceIds
      .map((id) => deviceMap.get(id))
      .filter(Boolean)
      .map((device) => summarizeDevice(device, daily, alerts, { since, until }));
    if (!summaries.length) {
      skipped.push({ reason: "no_known_devices" });
      continue;
    }
    // Problems first, so they are not missed.
    summaries.sort((a, b) => Number(b.offline || b.noData) - Number(a.offline || a.noData) || a.name.localeCompare(b.name));
    const attention = summaries.filter((s) => s.offline || s.noData).length;
    const period = `${fmtDateTime(since, timeZone).slice(0, 10)} a ${fmtDateTime(until, timeZone).slice(0, 10)}`;
    const subject = attention
      ? `Resumo semanal STS: ${attention} equipamento(s) sem comunicação`
      : "Resumo semanal STS";
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;background:#f8fafc;padding:24px;">
      <div style="max-width:720px;margin:0 auto;background:#ffffff;border-radius:16px;padding:24px;">
        <h2 style="margin:0;font-size:22px;color:#0f172a;">Resumo semanal SmartTempSystems</h2>
        <div style="color:#64748b;font-size:13px;margin:4px 0 20px;">Período: ${escapeHtml(period)}</div>
        ${summaries.map((s) => deviceSection(s, timeZone)).join("")}
        <div style="color:#94a3b8;font-size:12px;">Recebe este resumo por estar registado como destinatário de alertas destes equipamentos.</div>
      </div>
    </div>`;
    reports.push({
      to: [{ email: recipient.email, ...(recipient.name ? { name: recipient.name } : {}) }],
      subject,
      html,
      deviceIds: summaries.map((s) => s.deviceId),
      attention,
    });
  }
  return { reports, skipped };
}
