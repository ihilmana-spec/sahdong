// functions/u/[slug].js — ROUTER LINK PUBLIK /u/<slug>
// VERSI OTOMATIS: TIDAK PERLU DIEDIT TIAP TAMBAH TEMPLATE.
// Cara kerja baru:
//   template_code dari DB (misal BSC-09, PRM-01, EXC-01)
//   -> langsung jadi path /templates/<CODE>.html
//   -> kalau file-nya ada, langsung ke-render. Kalau belum ada, fallback BSC-01.
// Jadi nambah template = cukup upload file /templates/BSC-09.html saja.
// Nggak usah buka file ini lagi.
//
// CARA PASANG:
// 1. File ini jadi functions/u/[slug].js — TIMPA file lama.
// 2. Pastikan file template sudah ter-deploy di /templates/<CODE>.html.
// 3. Deploy ulang, selesai. BSC-12 / PRM-09 / EXC-01 dst langsung jalan
//    tanpa edit router lagi.

const FALLBACK = "/templates/BSC-01.html";

// Template valid: BSC-01..BSC-99, PRM-01..PRM-99, EXC-01..EXC-99 (01-99, tolak 00)
// Kalau kode di luar ini (misal iseng / data rusak), pakai FALLBACK biar aman.
function isValidTemplateCode(code) {
  return /^(BSC|PRM|EXC)-(0[1-9]|[1-9][0-9])$/.test(code);
}

function templatePathFor(code) {
  if (!isValidTemplateCode(code)) return FALLBACK;
  return "/templates/" + code + ".html";
}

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

    const templatePath = templatePathFor(code);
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
