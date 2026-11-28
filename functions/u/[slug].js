// ======================================
// SAHDONG - /u/<slug>  (FIX)
// File: functions/u/[slug].js
// ======================================
// Masalah lama: file ini ngelayanin template demo tanpa ngoper ?slug=
// Akibatnya template baca slug = "" -> jatuh ke demo Rizky & Aulia
// padahal datanya ada di D1.
//
// Fix: ambil slug dari path /u/<slug>, terus fetch template-nya
// dengan ?slug=<slug>&to=<nama> ditempel, biar template-nya
// langsung fetch /api/public-invitation?slug=... yang bener.

export async function onRequest(context) {
  const { request, params, env } = context;
  const url = new URL(request.url);

  const slug = String(params.slug || "").trim();
  const to = url.searchParams.get("to") || "";

  if (!slug) {
    return Response.redirect("/demo/BSC-01/", 302);
  }

  // Template yang dipakai. Saat ini baru BSC-01.
  // Kalau nanti ada template lain, baca template_code dari API dulu
  // di sini juga bisa, tapi untuk sekarang BSC-01 aja biar simpel.
  const templatePath = "/demo/BSC-01/index.html";

  // Bangun URL template + tempel slug & to
  const templateUrl = new URL(templatePath, url.origin);
  templateUrl.searchParams.set("slug", slug);
  if (to) templateUrl.searchParams.set("to", to);

  // Ambil file statis template lewat ASSETS (cara resmi Pages Functions)
  // Jangan fetch ke origin lagi (bisa looping).
  let res;
  try {
    if (env.ASSETS) {
      res = await env.ASSETS.fetch(new Request(templateUrl.toString(), {
        method: "GET",
        headers: { "Accept": "text/html" }
      }));
    } else {
      // Fallback: lewatin ke static file dengan URL yang udah ditempel slug
      return context.next(templateUrl.pathname + templateUrl.search);
    }
  } catch (e) {
    return new Response("Undangan tidak dapat dimuat.", { status: 500 });
  }

  if (!res || res.status !== 200) {
    return new Response("Undangan tidak ditemukan.", { status: 404 });
  }

  // Balikin HTML-nya apa adanya, tapi pastiin content-type html
  const headers = new Headers(res.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");

  return new Response(await res.text(), { status: 200, headers });
}
