// functions/u/[slug].js — ROUTER SERVER-SIDE, gantiin _redirects untuk /u/*
// Kenapa pakai ini? Di Cloudflare Pages, Functions menang lawan _redirects.
// Jadi kalau masih ada functions/u/ lama, file ini yang akan jalan, bukan _redirects.
// Tugasnya sama kayak u/index.html: baca template_code dari DB, layani file template yang benar.

const TEMPLATE_MAP = {
  "BSC-01": "/templates/BSC-01.html",
  "BSC-02": "/templates/BSC-02.html",
  // Nanti: "PRM-01": "/templates/PRM-01.html",
};
const FALLBACK = "/templates/BSC-01.html";

export async function onRequestGet({ request, env, params }) {
  try {
    const url = new URL(request.url);
    const slug = decodeURIComponent(params?.slug || "").trim();
    if (!slug) return Response.redirect(new URL("/", url), 302);

    // 1. Tanya template_code — pakai query yang sama kayak api/public-invitation
    //    Tapi di sini kita cuma butuh template_code, tidak perlu validasi full.
    let code = "BSC-01";
    if (env.DB) {
      try {
        const row = await env.DB.prepare(
          "SELECT template_code FROM invitations WHERE slug = ? LIMIT 1"
        ).bind(slug).first();
        if (row?.template_code) code = String(row.template_code).trim().toUpperCase();
      } catch (e) { console.error("ROUTER DB ERROR:", e); }
    }

    // 2. Ambil file template-nya dari static asset yang sama
    const templatePath = TEMPLATE_MAP[code] || FALLBACK;
    let tplRes = await fetch(new URL(templatePath, url), { headers: { "Cache-Control": "no-store" } });

    // Kalau file BSC-02 belum ke-upload, jatuh ke BSC-01 biar tidak blank
    if (!tplRes.ok && templatePath !== FALLBACK) {
      tplRes = await fetch(new URL(FALLBACK, url));
    }
    if (!tplRes.ok) {
      return new Response("File template " + code + " belum tersedia.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }

    const html = await tplRes.text();
    return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("ROUTER /u/ ERROR:", e);
    return new Response("Terjadi kesalahan saat memuat undangan.", { status: 500 });
  }
}
