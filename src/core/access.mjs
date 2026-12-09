// A single server-side access gate. SQL owns tenant membership and device grants.
export async function requireDeviceAccess(supabase, deviceId, { requireEdit = false } = {}) {
  const { data: { user } = {}, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { ok: false, status: 401, error: "Sessão inválida ou expirada." };
  const { data: profile, error } = await supabase.from("profiles")
    .select("id,role,is_active").eq("id", user.id).maybeSingle();
  if (error) return { ok: false, status: 503, error: "Não foi possível validar permissões." };
  if (!profile?.is_active) return { ok: false, status: 403, error: "Utilizador sem acesso ativo." };
  const result = await supabase.rpc("sts_device_permissions", { p_device_code: deviceId });
  if (result.error) return { ok: false, status: 503, error: "Serviço de permissões Core indisponível." };
  const permissions = result.data || {};
  if (!permissions.can_view || (requireEdit && !permissions.can_edit)) {
    return { ok: false, status: 403, error: "Sem permissão para este dispositivo." };
  }
  return { ok: true, user, profile, canEdit: permissions.can_edit === true };
}
