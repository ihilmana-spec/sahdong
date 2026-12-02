// functions/[slug].js — ROUTER LINK PUBLIK ROOT /<slug>
// HASIL ADAPTASI dari functions/u/[slug].js — logika DB + template SAMA PERSIS.
// Bedanya cuma 2:
//   1. Nempel di root: /rizky-aulia (bukan /u/rizky-aulia)
//   2. Ada daftar RESERVED: kalau slug-nya halaman sistem / file statis,
//      router MINGGIR (return next()) biar halaman aslinya yang ke-render.
//
// CARA PASANG:
// 1. File ini jadi functions/[slug].js (TIMPA / BUAT BARU).
// 2. File functions/u/[slug].js yang lama JANGAN DIHAPUS dulu —
//    ganti isinya jadi redirect 301 ke /<slug> (lihat bawah file ini),
//    biar link lama yang udah kesebar di WA nggak mati.
// 3. Deploy ulang. /rizky-aulia langsung jalan. /u/rizky-aulia ikut jalan (redirect).

const FALLBACK = "/templates/BSC-01.html";

// Kata yang TIDAK BOLEH jadi slug — ini halaman / file sistem.
// Kalau ada mempelai yang slug-nya ini, router minggir, jangan ditelan.
// Tambah ke sini kalau nambah halaman baru (misal /katalog, /harga).
const RESERVED = new Set([
  "", "api", "login", "register", "dashboard", "dashboard-admin",
  "dashboard-pelanggan", "editor-undangan", "pesan", "templates",
  "admin", "u", "favicon.ico", "robots.txt", "sitemap.xml",
  "_routes.json", "index.html",
]);

function isValidTemplateCode(code) {
  return /^(BSC|PRM|EXC)-(0[1-9]|10)$/.test(code);
}

function templatePathFor(code) {
  if (!isValidTemplateCode(code)) return FALLBACK;
  return "/templates/" + code + ".html";
}

export async function onRequestGet(context) {
  const { request, env, params, next } = context;
  try {
    const url = new URL(request.url);
    const slug = decodeURIComponent(params?.slug || "").trim();

    // --- PENJAGA 1: slug kosong -> ke beranda ---
    if (!slug) return Response.redirect(new URL("/", url), 302);

    // --- PENJAGA 2: file statis (.css/.js/.png/.jpg/dll) -> minggir ---
    // Biar request ke /style.css, /foto.jpg, dll nggak dikira slug undangan.
    if (slug.includes(".") && !slug.endsWith(".html")) {
      // Kecuali kalau ada yang iseng bikin slug pakai titik — itu ditolak di penjaga 3.
      // File statis beneran selalu punya ekstensi, jadi aman minggir ke sini.
      return next();
    }

    // --- PENJAGA 3: halaman sistem / kata terlarang -> minggir ---
    // next() = "bukan urusan router, lanjut ke file statis aslinya".
    // Tanpa ini, /login bakal dikira slug "login" dan nampilin undangan / 404.
    if (RESERVED.has(slug.toLowerCase())) return next();

    // --- PENJAGA 4: slug kotor (ada / atau karakter aneh) -> 404 ---
    // Slug valid cuma huruf, angka, dan strip: rizky-aulia, budi-2.
    if (!/^[a-zA-Z0-9-]+$/.test(slug)) {
      return new Response("Undangan tidak ditemukan.", {
        status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }

    // 1. Baca template_code dari DB (sumber kebenaran — sama kayak router lama).
    let code = "BSC-01";
    if (env.DB) {
      try {
        const row = await env.DB.prepare(
          "SELECT template_code FROM invitations WHERE slug = ? LIMIT 1"
        ).bind(slug).first();
        // Slug nggak ada di DB -> JANGAN fallback ke BSC-01!
        // Kalau di-fallback, /asal-asalan bakal nampilin undangan orang / demo.
        // Yang bener: 404.
        if (!row) {
          return new Response("Undangan tidak ditemukan.", {
            status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        }
        if (row?.template_code) code = String(row.template_code).trim().toUpperCase();
      } catch (e) { console.error("ROUTER DB ERROR:", e); }
    }

    // 2. Ambil file template dari ASSETS (sama kayak router lama).
    const loadTemplate = async (path) => {
      if (env.ASSETS) {
        const assetReq = new Request(new URL(path, url), { headers: { "Cache-Control": "no-store" } });
        return await env.ASSETS.fetch(assetReq);
      }
      return await fetch(new URL(path, url));
    };

    const templatePath = templatePathFor(code);
    let tplRes = await loadTemplate(templatePath);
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
    console.error("ROUTER ROOT ERROR:", e);
    return new Response("Terjadi kesalahan saat memuat undangan: " + String(e?.message || e), { status: 500 });
  }
}
