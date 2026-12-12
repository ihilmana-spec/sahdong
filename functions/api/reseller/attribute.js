// functions/api/reseller/attribute.js
// ATRIBUSI RESELLER — dipanggil register.html habis /api/register sukses.
// Tugas: nempelin reseller_code + WA ke akun yang BARU didaftarin (dicari lewat email).
// Deploy: salin file ini ke functions/api/reseller/attribute.js
// Jalankan dulu akun-reseller.sql di D1 (tambah kolom reseller_code + wa di tabel users).

function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({ success: false, message: "Database tidak tersedia." }, 500);
    }

    let body = {};
    try { body = await request.json(); }
    catch { return jsonResponse({ success: false, message: "Format JSON tidak valid." }, 400); }

    const email = String(body.email || "").trim().toLowerCase();
    const code = String(body.reseller_code || "").trim().toUpperCase();
    const wa = String(body.wa || "").trim();
    if (!email || !code) {
      return jsonResponse({ success: false, message: "Email + kode reseller wajib diisi." }, 400);
    }

    // Kode harus reseller AKTIF — kode ngawur enggak bisa nempel ke akun orang.
    const reseller = await env.DB.prepare(
      "SELECT code, active FROM resellers WHERE code = ? LIMIT 1"
    ).bind(code).first();
    if (!reseller || reseller.active !== 1) {
      return jsonResponse({ success: false, message: "Kode reseller tidak valid." }, 404);
    }

    // Cuma akun yang BELUM punya reseller yang bisa ditempelin (atribusi pertama yang menang).
    // WA cuma diisi kalau akun itu belum punya WA — jangan timpa data lama.
    const run = await env.DB.prepare(
      "UPDATE users SET reseller_code = ?, " +
      "wa = CASE WHEN (wa IS NULL OR wa = '') AND ? <> '' THEN ? ELSE wa END " +
      "WHERE email = ? AND (reseller_code IS NULL OR reseller_code = '')"
    ).bind(code, wa, wa, email).run();

    if (!run.meta || run.meta.changes === 0) {
      return jsonResponse({ success: false, message: "Akun tidak ketemu / sudah punya reseller." }, 404);
    }
    return jsonResponse({ success: true, message: "Akun ditautkan ke reseller " + code + "." });
  } catch (e) {
    // Paling sering: kolom reseller_code / wa belum ditambahin — jalankan akun-reseller.sql dulu.
    console.error("RESELLER ATTRIBUTE ERROR:", e);
    return jsonResponse({ success: false, message: "Gagal menautkan akun: " + e.message }, 500);
  }
}
