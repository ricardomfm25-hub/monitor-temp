import { deriveConfigSyncStatus } from "@/lib/config-sync";

const FIELD_LABELS = {
  pt: {
    temp_low_c: "Temperatura mínima",
    temp_high_c: "Temperatura máxima",
    hum_low: "Humidade mínima",
    hum_high: "Humidade máxima",
    hyst_c: "Histerese de temperatura",
    hyst_hum: "Histerese de humidade",
    send_interval_s: "Intervalo de envio",
    display_standby_min: "Standby do ecrã",
    buzzer_enabled: "Buzzer",
  },
  en: {
    temp_low_c: "Minimum temperature",
    temp_high_c: "Maximum temperature",
    hum_low: "Minimum humidity",
    hum_high: "Maximum humidity",
    hyst_c: "Temperature hysteresis",
    hyst_hum: "Humidity hysteresis",
    send_interval_s: "Send interval",
    display_standby_min: "Display standby",
    buzzer_enabled: "Buzzer",
  },
};

const REASON_LABELS = {
  pt: {
    above_max: "acima do máximo aceite",
    below_min: "abaixo do mínimo aceite",
    low_not_below_high: "o mínimo tem de ser inferior ao máximo",
    invalid_order: "limites fora de ordem (mínimo, máximo e críticos)",
    hysteresis_too_large: "histerese maior que metade do intervalo",
    not_numeric: "não é um número válido",
    invalid: "valor inválido",
  },
  en: {
    above_max: "above the accepted maximum",
    below_min: "below the accepted minimum",
    low_not_below_high: "minimum must be below maximum",
    invalid_order: "limits out of order (minimum, maximum and critical)",
    hysteresis_too_large: "hysteresis larger than half the range",
    not_numeric: "not a valid number",
    invalid: "invalid value",
  },
};

const TEXT = {
  pt: {
    applied: "Aplicada no equipamento",
    pending: "A aguardar o equipamento",
    delayed: "Pendente há mais de 5 min",
    rejected: "Rejeitada em parte pelo equipamento",
    unconfirmed: "Sem confirmação do equipamento",
    appliedDetail: (v, at) => `Versão ${v} confirmada${at ? ` às ${at}` : ""}.`,
    pendingDetail: (v, at) => `Versão ${v} enviada${at ? ` às ${at}` : ""}. Normalmente fica aplicada em menos de 1 minuto.`,
    delayedDetail: (v) => `O equipamento ainda não confirmou a versão ${v}. Verifique se está ligado e com rede.`,
    rejectedDetail: (v) => `Versão ${v}: os restantes valores foram aplicados; estes ficaram com o valor anterior:`,
    unconfirmedDetail: "Este firmware ainda não confirma a configuração aplicada.",
  },
  en: {
    applied: "Applied on the device",
    pending: "Waiting for the device",
    delayed: "Pending for more than 5 min",
    rejected: "Partly rejected by the device",
    unconfirmed: "No confirmation from the device",
    appliedDetail: (v, at) => `Version ${v} confirmed${at ? ` at ${at}` : ""}.`,
    pendingDetail: (v, at) => `Version ${v} sent${at ? ` at ${at}` : ""}. It is usually applied within 1 minute.`,
    delayedDetail: (v) => `The device has not confirmed version ${v} yet. Check that it is powered and online.`,
    rejectedDetail: (v) => `Version ${v}: other values were applied; these kept their previous value:`,
    unconfirmedDetail: "This firmware does not confirm the applied configuration yet.",
  },
};

const TONES = {
  applied: "#34d399",
  pending: "#fbbf24",
  delayed: "#f97316",
  rejected: "#f87171",
  unconfirmed: "#94a3b8",
};

function formatTime(value, language) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString(language === "en" ? "en-GB" : "pt-PT", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function configSyncLabel(device, language = "pt") {
  const status = deriveConfigSyncStatus(device);
  return (TEXT[language] || TEXT.pt)[status.state];
}

// Shows whether the configuration saved in the dashboard is in effect on the device.
export default function ConfigSyncStatus({ device, language = "pt", compact = false }) {
  const lang = TEXT[language] ? language : "pt";
  const text = TEXT[lang];
  const status = deriveConfigSyncStatus(device);
  const tone = TONES[status.state];

  let detail = text.unconfirmedDetail;
  if (status.state === "applied") {
    detail = text.appliedDetail(status.desiredVersion, formatTime(status.reportedAt, lang));
  } else if (status.state === "pending") {
    detail = text.pendingDetail(status.desiredVersion, formatTime(status.since, lang));
  } else if (status.state === "delayed") {
    detail = text.delayedDetail(status.desiredVersion);
  } else if (status.state === "rejected") {
    detail = text.rejectedDetail(status.desiredVersion);
  }

  return (
    <div
      role="status"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: compact ? 0 : "10px 12px",
        borderRadius: 12,
        border: compact ? "none" : `1px solid ${tone}55`,
        background: compact ? "transparent" : `${tone}14`,
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 700, color: tone, fontSize: 13 }}>
        <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: tone }} />
        {text[status.state]}
      </span>
      {compact ? null : (
        <span style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.4 }}>{detail}</span>
      )}
      {!compact && status.state === "rejected" ? (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "#fecaca" }}>
          {status.rejected.map((item) => (
            <li key={item.field}>
              {(FIELD_LABELS[lang] || FIELD_LABELS.pt)[item.field] || item.field}
              {item.value !== null && item.value !== undefined ? ` (${String(item.value)})` : ""}
              {": "}
              {(REASON_LABELS[lang] || REASON_LABELS.pt)[item.reason] || item.reason}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
