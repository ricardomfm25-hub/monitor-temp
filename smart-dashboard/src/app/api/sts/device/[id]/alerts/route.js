import { requireDeviceAccess } from "@/lib/core-access";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function getDeviceId(context) {
  const params = await context.params;
  return params?.id ? decodeURIComponent(params.id) : null;
}


function normalizeAlert(row, index) {
  const type = row.type || "system";
  const event = row.event || "triggered";
  let level = "normal";

  if (type === "offline" && event === "triggered") level = "alarm";
  else if (event === "triggered") level = "alert";

  return {
    id: row.id || `${row.sent_at || row.created_at || index}`,
    type,
    event,
    level,
    title: row.title || "Evento registado",
    message: row.message || "Sem detalhe adicional.",
    created_at: row.sent_at || row.created_at || null,
    sent_at: row.sent_at || row.created_at || null,
    temperature:
      row.temperature === null || row.temperature === undefined
        ? null
        : Number(row.temperature),
    humidity:
      row.humidity === null || row.humidity === undefined
        ? null
        : Number(row.humidity),
  };
}

function parseNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(String(value).replace(",", "."));
  return Number.isFinite(numeric) ? numeric : null;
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
    const hoursParam = Number(_request.nextUrl.searchParams.get("hours") || 24);
    const hours = Number.isFinite(hoursParam)
      ? Math.min(Math.max(hoursParam, 1), 24 * 30)
      : 24;
    const sinceIso = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

    const { data, error } = await supabase
      .from("alerts")
      .select("*")
      .eq("device_id", deviceId)
      .or(`sent_at.gte.${sinceIso},created_at.gte.${sinceIso}`)
      .order("sent_at", { ascending: false })
      .limit(500);

    if (error) throw error;

    return Response.json((data || []).map(normalizeAlert));
  } catch (error) {
    console.error("Erro na API alerts:", error);
    return Response.json(
      { error: "Erro interno ao carregar alertas." },
      { status: 500 }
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
  if (access.profile?.role !== "super_admin") {
    return Response.json(
      { error: "A regularização manual está reservada ao administrador técnico." },
      { status: 403 }
    );
  }

  try {
    const body = await request.json().catch(() => ({}));
    const { data, error } = await supabase.rpc("sts_regularize_alerts", {
      p_code: deviceId, p_note: String(body.note || "Regularização manual pelo operador.").slice(0, 240),
    });
    if (error) return Response.json({ error: "Não foi possível regularizar atomicamente. Verifique comunicação e limites." }, { status: 409 });
    return Response.json(data);
  } catch {
    return Response.json({ error: "Serviço de alertas indisponível." }, { status: 503 });
  }
}
