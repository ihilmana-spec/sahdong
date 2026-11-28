// functions/u/[slug].js — FIX: pakai env.ASSETS, jangan fetch(URL)
// Versi lama pakai fetch(new URL("/templates/...")) -> kena SPA fallback -> balik homepage.
// Versi ini ambil file template langsung dari asset Pages, jadi tidak kena redirect.

const TEMPLATE_MAP = {
  "BSC-01": "/templates/BSC-01.html",
  "BSC-02": "/templates/BSC-02.html",
};
const FALLBACK = "/templates/BSC-01.html";

export async function onRequestGet({ request, env, params }) {
  try {
    const url = new URL(request.url);
    const slug = decodeURIComponent(params?.slug || "").trim();
    if (!slug) return Response.redirect(new URL("/", url), 302);

    // 1. Baca template_code dari DB
    let code = "BSC-01";
    if (env.DB) {
      try {
        const row = await env.DB.prepare(
          "SELECT template_code FROM invitations WHERE slug = ? LIMIT 1"
        ).bind(slug).first();
        if (row?.template_code) code = String(row.template_code).trim().toUpperCase();
      } catch (e) { console.error("ROUTER DB ERROR:", e); }
    }

    // 2. Ambil file template dari ASSETS (bukan fetch URL)
    const loadTemplate = async (path) => {
      // env.ASSETS ada di Pages Functions — ini cara benar ambil file statis
      if (env.ASSETS) {
        const assetReq = new Request(new URL(path, url), { headers: { "Cache-Control": "no-store" } });
        return await env.ASSETS.fetch(assetReq);
      }
      // Fallback kalau ASSETS tidak ada (misal di local wrangler)
      return await fetch(new URL(path, url));
    };

    const templatePath = TEMPLATE_MAP[code] || FALLBACK;
    let tplRes = await loadTemplate(templatePath);

    if (!tplRes.ok && templatePath !== FALLBACK) {
      tplRes = await loadTemplate(FALLBACK);
    }
    if (!tplRes.ok) {
      return new Response("File template " + code + " belum tersedia. Status: " + tplRes.status, {
        status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }

    const html = await tplRes.text();
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }
    });
  } catch (e) {
    console.error("ROUTER /u/ ERROR:", e);
    return new Response("Terjadi kesalahan saat memuat undangan: " + String(e?.message || e), { status: 500 });
  }
}
