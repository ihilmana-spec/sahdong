// functions/u/[slug].js — ROUTER LINK PUBLIK /u/<slug>
// FIX: TEMPLATE_MAP sebelumnya cuma isi BSC-01 & BSC-02.
// Pesanan BSC-03..BSC-07 tidak ketemu di map -> jatuh ke FALLBACK BSC-01,
// makanya undangan BSC-06 yang sudah diterbitkan ke-render BSC-01.
// Versi ini map-nya lengkap BSC-01..BSC-07.
//
// CARA PASANG:
// 1. File ini jadi functions/u/[slug].js — TIMPA file lama yang isinya
//    masih hardcode BSC-01 / map-nya cuma 2 template.
// 2. Pastikan file template BSC-03..BSC-07 sudah ter-deploy di
//    /templates/BSC-03.html s/d /templates/BSC-07.html.
//    Kalau file template-nya belum ada di server, router tetap fallback
//    ke BSC-01 biar undangan tidak 404 (cek log kalau itu kejadian).
// 3. Deploy ulang, lalu buka lagi link /u/<slug> pesanan BSC-06.

const TEMPLATE_MAP = {
  "BSC-01": "/templates/BSC-01.html",
  "BSC-02": "/templates/BSC-02.html",
  "BSC-03": "/templates/BSC-03.html",
  "BSC-04": "/templates/BSC-04.html",
  "BSC-05": "/templates/BSC-05.html",
  "BSC-06": "/templates/BSC-06.html",
  "BSC-07": "/templates/BSC-07.html",
};
const FALLBACK = "/templates/BSC-01.html";

export async function onRequestGet({ request, env, params }) {
  try {
    const url = new URL(request.url);
    const slug = decodeURIComponent(params?.slug || "").trim();
    if (!slug) return Response.redirect(new URL("/", url), 302);

    // 1. Baca template_code dari DB (ini sumber kebenaran — bukan dari judul
    //    undangan, bukan dari editor; yang dipesan pelanggan ya ini).
    let code = "BSC-01";
    if (env.DB) {
      try {
        const row = await env.DB.prepare(
          "SELECT template_code FROM invitations WHERE slug = ? LIMIT 1"
        ).bind(slug).first();
        if (row?.template_code) code = String(row.template_code).trim().toUpperCase();
      } catch (e) { console.error("ROUTER DB ERROR:", e); }
    }

    // 2. Ambil file template dari ASSETS (bukan fetch URL — biar tidak
    //    kena SPA fallback yang balikin homepage).
    const loadTemplate = async (path) => {
      if (env.ASSETS) {
        const assetReq = new Request(new URL(path, url), { headers: { "Cache-Control": "no-store" } });
        return await env.ASSETS.fetch(assetReq);
      }
      return await fetch(new URL(path, url));
    };

    const templatePath = TEMPLATE_MAP[code] || FALLBACK;
    let tplRes = await loadTemplate(templatePath);

    // File template pesanan belum ter-deploy -> fallback BSC-01 biar
    // undangan tetap kebuka (bukan 404). Cek log "ROUTER TEMPLATE MISSING".
    if (!tplRes.ok && templatePath !== FALLBACK) {
      console.error("ROUTER TEMPLATE MISSING:", code, "-> fallback BSC-01");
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
