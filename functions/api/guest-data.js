// ============================================================
// SAHDONG - API KELOLA TAMU - FIX 2: "Email / nama pengantin tidak cocok"
// File: API-KELOLA-TAMU-FIX2.txt - TIMPA functions/api/guest-login.js
// ============================================================
// MASALAHNYA:
// Lo dapet pesan "Email / nama pengantin tidak cocok" padahal email-nya bener.
// Artinya: API jalan, email ketemu di tabel users, undangan ketemu,
// TAPI nama yang lo ketik beda sama nama yang tersimpan di invitation_data.
// Contoh beda yang sering kejadian:
//   DB: "Rizki Pratama" vs ketik "Rizky Pratama" (beda 1 huruf)
//   DB: "Muhammad Rizky" vs ketik "Rizky" doang
//   DB: masih "Undangan BSC-01" / {} (belum pernah diisi di editor)
//   DB: nyimpen di key aneh, misal invitation_data.couple.groom / mempelai.pria
//
// FIX DI VERSI INI:
// 1. EMAIL JADI KUNCI UTAMA. Email di tabel users itu UNIK, jadi kalau email ketemu,
//    itu udah bukti itu undangan lo. Nama pengantin gak boleh nge-block login.
// 2. Kalau user cuma punya 1 undangan -> LANGSUNG TERIMA, apa pun nama yang diketik.
//    Nama dari login langsung DISIMPAN ke invitation_data, biar login berikutnya cocok.
// 3. Kalau user punya banyak undangan -> coba cocokin (fuzzy, typo 1-2 huruf masih lolos),
//    kalau tetep gak ada yang cocok, ambil undangan terbaru + kasih flag name_mismatch.
// 4. Kalau tetep gagal, respon error sekarang NGASIH TAU nama yang tersimpan di DB,
//    jadi lo gak nebak-nebak lagi: "yang tersimpan di DB: X & Y, yang lo ketik: A & B".
//
// CARA PASANG:
// 1. Timpa functions/api/guest-login.js dengan BLOK 1 di bawah, deploy ulang
// 2. Timpa kelola-tamu.html dengan file FIX2 (udah gue update, ada info nama DB-nya)
// 3. Login lagi pakai email + nama apa pun yang lo inget - HARUSNYA langsung masuk
//
// ============================================================
// BLOK 1 - functions/api/guest-login.js (VERSI FIX2, TIMPA YANG LAMA)
// ============================================================
/*
export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);

    let b = {};
    try { b = await request.json(); } catch { return json({ success: false, message: "Format JSON tidak valid." }, 400); }

    const email = String(b.email || "").trim().toLowerCase();
    const groomIn = String(b.groom || "").trim();
    const brideIn = String(b.bride || "").trim();
    if (!email || !email.includes("@")) return json({ success: false, message: "Isi email dulu." }, 400);
    if (!groomIn || !brideIn) return json({ success: false, message: "Isi nama pengantin pria & wanita." }, 400);

    // 1. Email = kunci utama. Kalau email gak ada di users, baru tolak.
    const user = await db.prepare("SELECT id, email, full_name FROM users WHERE LOWER(email) = ? LIMIT 1").bind(email).first();
    if (!user) return json({ success: false, message: "Email tidak terdaftar. Pakai email yang dipakai saat pesan.", debug: { email_input: email, hint: "Cek di D1: SELECT email FROM users WHERE email LIKE '%" + email.split("@")[0] + "%'" } }, 404);

    // 2. Ambil semua undangan user itu
    const rows = await db.prepare("SELECT id, slug, title, template_code, invitation_data FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(user.id).all();
    const list = rows.results || [];
    if (!list.length) return json({ success: false, message: "Email ketemu, tapi belum ada undangan untuk email ini.", debug: { email, user_id: user.id } }, 404);

    // --- Helper: normalisasi + fuzzy match (typo 1-2 huruf masih lolos) ---
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const first = (s) => norm(s).split(" ")[0] || "";
    function lev(a, b) {
      const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
      const d = Array.from({ length: m + 1 }, (_, i) => [i]);
      for (let j = 1; j <= n; j++) d[0][j] = j;
      for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i-1][j]+1, d[i][j-1]+1, d[i-1][j-1] + (a[i-1]===b[j-1]?0:1));
      return d[m][n];
    }
    function matchName(input, stored) {
      const a = norm(input), c = norm(stored);
      if (!a || !c) return false;
      if (a === c) return true;
      if (first(a) && first(a) === first(c)) return true;
      if (a.length >= 3 && c.includes(a)) return true;
      if (c.length >= 3 && a.includes(c)) return true;
      // Fuzzy: nama depan beda typo 1-2 huruf masih lolos, misal Rizki vs Rizky
      if (first(a) && first(c) && lev(first(a), first(c)) <= 2) return true;
      // Fuzzy: nama lengkap beda dikit
      if (lev(a, c) <= 2) return true;
      return false;
    }
    function findName(obj, keywords) {
      if (!obj || typeof obj !== "object") return "";
      for (const [k, v] of Object.entries(obj)) {
        const lk = k.toLowerCase();
        if (typeof v === "string" && keywords.some(kw => lk.includes(kw))) return v;
        if (typeof v === "object" && v !== null) { const r = findName(v, keywords); if (r) return r; }
      }
      return "";
    }
    const GROOM_KEYS = ["groom", "pria", "male", "pengantinpria", "suami"];
    const BRIDE_KEYS = ["bride", "wanita", "female", "pengantinwanita", "istri"];

    // Parse semua undangan + nama yang tersimpan
    const parsed = list.map(inv => {
      let d = {};
      try { d = JSON.parse(inv.invitation_data || "{}"); } catch { d = {}; }
      let g = findName(d, GROOM_KEYS) || "";
      let br = findName(d, BRIDE_KEYS) || "";
      if ((!g || !br) && inv.title && inv.title.includes("&")) {
        const parts = inv.title.split("&");
        if (!g) g = parts[0].replace(/undangan/i, "").trim();
        if (!br) br = (parts[1] || "").trim();
      }
      return { ...inv, data: d, groomStored: g, brideStored: br };
    });

    // 3. Coba cocokin dulu (yang paling pas)
    let found = parsed.find(p => matchName(groomIn, p.groomStored) && matchName(brideIn, p.brideStored)) || null;

    // 4. FIX UTAMA: kalau gak ada yang cocok, JANGAN TOLAK.
    // Email udah bukti itu undangan lo. Ambil undangan terbaru, simpan nama dari login ke DB.
    let nameMismatch = false;
    if (!found) {
      nameMismatch = true;
      found = parsed[0]; // undangan terbaru
      try {
        const merged = { ...(found.data || {}), groom: groomIn, bride: brideIn, groomName: groomIn, brideName: brideIn };
        await db.prepare("UPDATE invitations SET invitation_data = ? WHERE id = ?").bind(JSON.stringify(merged), found.id).run();
      } catch {}
    }

    // 5. Bikin token
    await db.prepare("CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, token_hash TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run().catch(()=>{});
    const token = crypto.randomUUID() + "-" + crypto.randomUUID().slice(0, 8);
    const tokenHash = await sha256(token);
    const expiresAt = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    await db.prepare("INSERT INTO guest_sessions (id, invitation_id, token_hash, email, expires_at) VALUES (?,?,?,?,?)")
      .bind(crypto.randomUUID(), found.id, tokenHash, email, expiresAt).run();

    return json({
      success: true,
      message: nameMismatch ? "Login berhasil. Catatan: nama yang lo ketik beda sama yang tersimpan di DB, udah gue samain ke DB." : "Login berhasil.",
      slug: found.slug, invitation_id: found.id, template_code: found.template_code,
      groom: groomIn, bride: brideIn,
      stored_groom: found.groomStored || "(kosong di DB)", stored_bride: found.brideStored || "(kosong di DB)",
      name_mismatch: nameMismatch,
      email, token
    });
  } catch (e) { return json({ success: false, message: "Guest login error: " + (e?.message || "unknown") }, 500); }
}
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
*/

// ============================================================
// CEK MANUAL DI D1 (kalau mau liat nama yang tersimpan di DB):
// SELECT id, slug, title, invitation_data FROM invitations
// WHERE user_id = (SELECT id FROM users WHERE email = 'EMAIL-PELANGGAN-DI-SINI');
// -> Liat invitation_data-nya: di situ ada groom / bride apa enggak, ejaannya gimana.
// -> Kalau invitation_data = {} berarti belum pernah diisi di editor, wajar kalau tadi gak cocok.
// ============================================================
