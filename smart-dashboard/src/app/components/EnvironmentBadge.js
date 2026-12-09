import { STS_ENVIRONMENT, STS_ENVIRONMENT_LABEL } from "../environment";

// Same pill shape as the status badges; colour says which environment
// you are acting on: amber for Staging, green for Live, red if unknown.
const TONES = {
  staging: { color: "#fbbf24", border: "rgba(251, 191, 36, 0.45)", background: "rgba(251, 191, 36, 0.12)" },
  live: { color: "#34d399", border: "rgba(52, 211, 153, 0.45)", background: "rgba(52, 211, 153, 0.12)" },
  unknown: { color: "#f87171", border: "rgba(248, 113, 113, 0.5)", background: "rgba(248, 113, 113, 0.12)" },
};

export default function EnvironmentBadge({ style }) {
  const tone = TONES[STS_ENVIRONMENT] || TONES.unknown;

  return (
    <span
      title={`Estás a usar o ambiente ${STS_ENVIRONMENT_LABEL}`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "3px 10px",
        borderRadius: 999,
        border: `1px solid ${tone.border}`,
        background: tone.background,
        color: tone.color,
        fontSize: 11,
        fontWeight: 800,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
        whiteSpace: "nowrap",
        lineHeight: 1.4,
        ...style,
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: 6, height: 6, borderRadius: 999, background: tone.color }}
      />
      {STS_ENVIRONMENT_LABEL}
    </span>
  );
}
