import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { getStsBackendApiToken, getStsBackendBaseUrl } from "@/lib/sts-backend";

// Super admin only. Body {send: true} sends the weekly report now; anything
// else is a preview (dry run) that returns the e-mails without sending.
export async function POST(req) {
  try {
    const cookieStore = await cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll: () => cookieStore.getAll(), setAll() {} } }
    );

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role, is_active")
      .eq("id", user.id)
      .maybeSingle();
    if (!profile || profile.role !== "super_admin" || !profile.is_active) {
      return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    const send = body?.send === true;

    const response = await fetch(`${getStsBackendBaseUrl()}/api/weekly-report`, {
      method: "POST",
      headers: { Authorization: getStsBackendApiToken(), "Content-Type": "application/json" },
      body: JSON.stringify({ dry_run: !send }),
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({ error: `Erro HTTP ${response.status}` }));
    return NextResponse.json(payload, { status: response.status });
  } catch (error) {
    console.error("Erro na API admin/weekly-report:", error);
    return NextResponse.json({ error: "Erro ao contactar o Core." }, { status: 500 });
  }
}
