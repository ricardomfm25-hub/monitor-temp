import { STS_ENVIRONMENT } from "../environment";

// Seletor de produtos STS. Cada produto é uma app independente; o seletor só liga
// entre elas, SEMPRE no mesmo ambiente (Staging ↔ Staging, Live ↔ Live).
// Ambiente desconhecido: mostra só o nome, sem ligações (nunca arriscar misturar).
const PRODUCTS = {
  live: [
    { id: "cold", name: "STS Cold", description: "Monitorização de temperatura", url: null },
    { id: "calculate", name: "STS Calculate", description: "Conversões e cálculos técnicos", url: "https://calculate.stsapp.pt/" },
  ],
  staging: [
    { id: "cold", name: "STS Cold", description: "Monitorização de temperatura", url: null },
    { id: "calculate", name: "STS Calculate", description: "Conversões e cálculos técnicos", url: "https://calculate-staging.stsapp.pt/" },
  ],
};

export default function ProductSwitcher({ current = "cold", label = "STS Cold" }) {
  const products = PRODUCTS[STS_ENVIRONMENT];
  if (!products) return <span>{label}</span>;
  const others = products.filter((p) => p.id !== current && p.url);

  return (
    <details style={{ position: "relative", display: "inline-block" }}>
      <summary
        aria-label="Mudar de produto STS"
        style={{
          listStyle: "none",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          minHeight: 32,
          padding: "4px 12px",
          borderRadius: 999,
          border: "1px solid rgba(94, 234, 212, 0.45)",
          background: "rgba(94, 234, 212, 0.10)",
          color: "#5eead4",
          userSelect: "none",
        }}
      >
        <span aria-hidden="true" style={{ display: "inline-grid", gridTemplateColumns: "repeat(2, 5px)", gap: 2 }}>
          <span style={{ width: 5, height: 5, borderRadius: 1, background: "currentColor" }} />
          <span style={{ width: 5, height: 5, borderRadius: 1, background: "currentColor" }} />
          <span style={{ width: 5, height: 5, borderRadius: 1, background: "currentColor" }} />
          <span style={{ width: 5, height: 5, borderRadius: 1, background: "currentColor" }} />
        </span>
        {label}
        <span aria-hidden="true" style={{ fontSize: 10, opacity: 0.8 }}>▾</span>
      </summary>
      <ul
        style={{
          position: "absolute",
          zIndex: 50,
          top: "calc(100% + 8px)",
          left: 0,
          minWidth: 260,
          margin: 0,
          padding: 6,
          listStyle: "none",
          background: "#0b1220",
          border: "1px solid rgba(148, 163, 184, 0.25)",
          borderRadius: 14,
          boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
          textTransform: "none",
          letterSpacing: "normal",
        }}
      >
        <li>
          <span
            aria-current="true"
            style={{ display: "flex", flexDirection: "column", gap: 2, padding: "10px 12px", borderRadius: 10, background: "rgba(94, 234, 212, 0.12)", color: "#5eead4" }}
          >
            <b style={{ fontSize: 14 }}>{label}</b>
            <small style={{ fontSize: 12, fontWeight: 500, color: "#94a3b8" }}>
              {products.find((p) => p.id === current)?.description}
            </small>
          </span>
        </li>
        {others.map((p) => (
          <li key={p.id}>
            <a
              href={p.url}
              rel="noopener"
              style={{ display: "flex", flexDirection: "column", gap: 2, padding: "10px 12px", minHeight: 44, borderRadius: 10, color: "#e2e8f0", textDecoration: "none" }}
            >
              <b style={{ fontSize: 14 }}>{p.name}</b>
              <small style={{ fontSize: 12, fontWeight: 500, color: "#94a3b8" }}>{p.description}</small>
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}
