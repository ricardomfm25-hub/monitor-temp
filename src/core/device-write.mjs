const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Patch only changed leaves: telemetry cannot put back an old user setting.
export function mergeDeviceChanges(before, intended, current) {
  if (equal(before, intended)) return current;
  if (object(before) && object(intended) && object(current)) {
    const next = { ...current };
    for (const key of new Set([...Object.keys(before), ...Object.keys(intended)])) {
      if (equal(before[key], intended[key])) continue;
      if (!(key in intended)) {
        if (!equal(current[key], before[key])) throw conflict();
        delete next[key];
      } else next[key] = mergeDeviceChanges(before[key], intended[key], current[key]);
    }
    return next;
  }
  if (!equal(current, before) && !equal(current, intended)) throw conflict();
  return intended;
}
function conflict() {
  return Object.assign(new Error("Configuração alterada entretanto; atualize e tente novamente."), { status: 409 });
}

export async function updateDeviceSafely(supabase, base, patch, { attempts = 3 } = {}) {
  let current = base;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const merged = {};
    for (const [key, value] of Object.entries(patch)) {
      if (key === "updated_at") continue;
      if (key === "config_version") {
        merged[key] = Number(current.config_version || 0) + 1;
        continue;
      }
      merged[key] = mergeDeviceChanges(base[key], value, current[key]);
    }
    // updated_at is advanced by a database trigger; using it also guards other writers.
    let query = supabase.from("devices").update(merged).eq("device_id", base.device_id);
    query = current.updated_at == null ? query.is("updated_at", null) : query.eq("updated_at", current.updated_at);
    const { data, error } = await query.select("*").maybeSingle();
    if (error) throw error;
    if (data) return data;
    const fresh = await supabase.from("devices").select("*")
      .eq("device_id", base.device_id).maybeSingle();
    if (fresh.error) throw fresh.error;
    if (!fresh.data) throw conflict();
    current = fresh.data;
  }
  throw conflict();
}
