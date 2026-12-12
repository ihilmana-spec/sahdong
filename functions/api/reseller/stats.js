// functions/api/reseller/track.js
// TRACK KLIK RESELLER — dipanggil homepage tiap ada yang buka link ?ref=KODE.
// Deploy: salin file ini ke functions/api/reseller/track.js
// Pola SAMA kayak api-reseller-validate.js (onRequestGet + jsonResponse).
// GET /api/reseller/track?code=SAH-RINA12 -> clicks +1, balikin angka klik terbaru.

function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, message: "Database tidak tersedia." }, 500);
    }

    const url = new URL(request.url);
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();

    if (!code) {
      return jsonResponse({ success: false, message: "Kode reseller wajib diisi." }, 400);
    }

    const reseller = await env.DB.prepare(`
      SELECT code, name, clicks, active
      FROM resellers
      WHERE code = ?
      LIMIT 1
    `).bind(code).first();

    // Kode salah / reseller nonaktif -> jangan hitung, jangan error.
    if (!reseller || reseller.active !== 1) {
      return jsonResponse({ success: false, valid: false, message: "Kode reseller tidak valid." }, 404);
    }

    await env.DB.prepare(`
      UPDATE resellers SET clicks = clicks + 1 WHERE code = ?
    `).bind(code).run();

    return jsonResponse({
      success: true,
      reseller: { code: reseller.code, name: reseller.name, clicks: Number(reseller.clicks || 0) + 1 }
    });
  } catch (error) {
    console.error("RESELLER TRACK ERROR:", error);
    return jsonResponse({ success: false, message: "Terjadi kesalahan saat mencatat klik." }, 500);
  }
}
