// Which STS environment this build talks to, derived from the Supabase project
// it is configured for (NEXT_PUBLIC_SUPABASE_URL is public and inlined at
// build time). No new environment variable is needed and nothing is renamed.
const PROJECT_ENVIRONMENTS = {
  owikbpytbatzxrgohizw: "staging",
  oyuhkycaazqxndnysudj: "live",
};

const ENVIRONMENT_LABELS = {
  staging: "STS Staging",
  live: "STS Live",
  unknown: "Ambiente desconhecido",
};

function resolveEnvironment(supabaseUrl) {
  try {
    const host = new URL(String(supabaseUrl || "")).hostname;
    const projectRef = host.split(".")[0];
    return PROJECT_ENVIRONMENTS[projectRef] || "unknown";
  } catch {
    return "unknown";
  }
}

export const STS_ENVIRONMENT = resolveEnvironment(process.env.NEXT_PUBLIC_SUPABASE_URL);
export const STS_ENVIRONMENT_LABEL = ENVIRONMENT_LABELS[STS_ENVIRONMENT];

// Test/fixture devices stay in the database (history and audit preserved) but
// are left out of the operational views. Set in devices.commissioning_metadata,
// which is never sent to the device.
export function isHiddenFromOperationalView(device) {
  return device?.commissioning_metadata?.hidden_from_operational_view === true;
}
