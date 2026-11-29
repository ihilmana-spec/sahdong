// ================================================
// FILE INI KHUSUS UNTUK:
// functions/api/admin/bypass-create-invitation.js
// JANGAN paste file ini ke dashboard-admin.html!
// ================================================
// FIX 2: "NOT NULL constraint failed: invitations.user_id"
// Penyebabnya: percobaan bypass sebelumnya bikin akun LEWAT
// INSERT tanpa kolom id, jadi akun kebuat tapi id-nya NULL.
// Pas tes lagi pakai email yang sama, API nemu akun itu,
// baca id = NULL, lalu undangan gagal karena user_id NULL.
// Perbaikan:
//  1. Semua INSERT users sekarang SELALU bawa id (uuid yang kita bikin).
//     Tidak ada lagi INSERT users tanpa id.
//  2. Kalau akun yang ketemu ternyata id-nya NULL (sisa percobaan lama),
//     id-nya diperbaiki dulu pakai UPDATE, baru lanjut bikin undangan.
//  3. Ada penjaga: kalau userId masih kosong, berhenti dengan pesan jelas
//     SEBELUM nyentuh tabel invitations.
// Skema asli (dari API yang dipakai flow normal):
//   invitations: id, user_id, title, slug, template_code,
//                invitation_data, status, activation_date, review_status
//   orders:      id, user_id, invitation_id, order_number,
//                package_name, amount, status, created_at

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function getDB(env) { return env.DB || env.D1 || env.sahdong_db || null; }
async function sha256(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getCookie(request) {
  const c = request.headers.get("Cookie") || "";
  for (const n of ["sahdong_session", "session", "sahdong_token", "token"]) {
    const m = c.match(new RegExp("(?:^|;\\s*)" + n + "=([^;]+)"));
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}
async function safeFirst(db, sql, binds = []) {
  try {
    let q = db.prepare(sql);
    if (binds.length) q = q.bind(...binds);
    return await q.first();
  } catch { return null; }
}
async function tryRun(db, sql, binds = []) {
  try {
    let q = db.prepare(sql);
    if (binds.length) q = q.bind(...binds);
    await q.run();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}
function packageFor(template) {
  const t = String(template || "").toUpperCase();
  if (t.startsWith("PRM")) return "Premium";
  if (t.startsWith("EXC")) return "Exclusive";
  return "Basic";
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = getDB(env);
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);

    // --- Admin only (sama seperti sebelumnya, sudah terbukti jalan) ---
    const token = getCookie(request);
    if (!token) return json({ success: false, message: "Unauthorized - admin only" }, 401);
    const hash = await sha256(token);
    let sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1", [hash]);
    if (!sess) sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token = ? LIMIT 1", [token]);
    if (!sess?.user_id) return json({ success: false, message: "Unauthorized - admin only" }, 401);
    const admin = await safeFirst(db, "SELECT id, role FROM users WHERE id = ? LIMIT 1", [sess.user_id]);
    if (!admin || String(admin.role || "").toLowerCase() !== "admin") {
      return json({ success: false, message: "Unauthorized - admin only" }, 401);
    }

    let b = {};
    try { b = await request.json(); } catch {}
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const template = String(b.template || "").trim().toUpperCase();
    const nominal = Number(b.nominal || b.amount || 0) || 0;
    if (!email || !email.includes("@")) return json({ success: false, message: "Isi email dulu." }, 400);
    if (!password || password.length < 6) return json({ success: false, message: "Password minimal 6 karakter." }, 400);
    if (!template) return json({ success: false, message: "Pilih template dulu." }, 400);

    // --- 1. Akun — userId SELALU dipegang sendiri, tidak ngandelin SELECT ---
    const pwHash = await sha256(password);
    const nama = email.split("@")[0];
    const now = new Date().toISOString();
    let userId = null;

    const existing = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
    if (existing) {
      // Akun sudah ada: update password-nya (biar password dari admin yang berlaku).
      await tryRun(db, "UPDATE users SET password_hash = ? WHERE email = ?", [pwHash, email]);
      await tryRun(db, "UPDATE users SET password = ? WHERE email = ?", [pwHash, email]);
      if (existing.id) {
        userId = existing.id;
      } else {
        // Sisa percobaan bypass lama: akun kebuat tapi id-nya NULL.
        // Perbaiki id-nya dulu, kalau tidak undangan pasti gagal lagi.
        const fixId = crypto.randomUUID();
        const fixed = await tryRun(db, "UPDATE users SET id = ? WHERE email = ?", [fixId, email]);
        if (fixed.ok) userId = fixId;
      }
    } else {
      // Akun baru: SEMUA varian INSERT bawa id. Tidak ada yang tanpa id.
      const uid = crypto.randomUUID();
      let ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [uid, email, pwHash, nama, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password, full_name, role, created_at) VALUES (?,?,?,?,?,?)", [uid, email, pwHash, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, full_name, role) VALUES (?,?,?,?,?)", [uid, email, pwHash, nama, "customer"])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"])).ok;
      if (!ok) return json({ success: false, message: "Gagal bikin akun." }, 500);
      userId = uid;
    }

    // --- PENJAGA: jangan sentuh invitations kalau userId masih kosong ---
    if (!userId) {
      return json({
        success: false,
        message: "Akun ketemu tapi id-nya kosong dan tidak bisa diperbaiki. Hapus akun " + email + " di D1 lalu coba bypass lagi dari awal.",
        debug: "userId kosong setelah resolve akun"
      }, 500);
    }
    // Pastikan baris user dengan id ini benar-benar ada.
    const check = await safeFirst(db, "SELECT id FROM users WHERE id = ? LIMIT 1", [userId]);
    if (!check?.id) {
      return json({ success: false, message: "Akun dengan id " + userId + " tidak ketemu lagi di tabel users." }, 500);
    }

    // --- SINKRON LOGIN: isi kolom-kolom yang mungkin dicek API login ---
    // FIX 3: akun bypass gagal login padahal password sudah benar.
    // Kemungkinan penyebab yang belum ditangani:
    //  a) API login nyari akun pakai kolom `username`, bukan `email`.
    //     Bypass tidak pernah ngisi `username`, jadi akun tidak ketemu.
    //     -> isi username = email (yang dikasih admin ke pelanggan).
    //  b) API login nolak akun yang status-nya bukan aktif.
    //     Akun bypass status-nya NULL.
    //     -> coba aktifkan lewat kolom status / is_active / email_verified.
    // Semua tryRun: kalau kolomnya tidak ada di tabel, gagalnya diabaikan.
    await tryRun(db, "UPDATE users SET username = ? WHERE id = ?", [email, userId]);
    await tryRun(db, "UPDATE users SET name = ? WHERE id = ? AND (name IS NULL OR name = '')", [nama, userId]);
    await tryRun(db, "UPDATE users SET status = 'active' WHERE id = ?", [userId]);
    await tryRun(db, "UPDATE users SET is_active = 1 WHERE id = ?", [userId]);
    await tryRun(db, "UPDATE users SET email_verified = 1 WHERE id = ?", [userId]);
    await tryRun(db, "UPDATE users SET verified = 1 WHERE id = ?", [userId]);

    // --- SINKRON PASSWORD: isi KEDUA kolom password biar login ketemu ---
    // Penyebab "username atau password salah" dari kemaren: varian INSERT
    // yang lolos cuma ngisi SATU kolom (password_hash ATAU password).
    // Kalau API login bacanya kolom yang satunya, password dianggap salah
    // walau password yang diketik sudah benar. Jadi habis akun ke-resolve,
    // samakan kedua kolom dengan hash yang sama. tryRun: kalau kolomnya
    // tidak ada, gagalnya diabaikan, yang ada tetap keisi.
    await tryRun(db, "UPDATE users SET password_hash = ?, password = ? WHERE id = ?", [pwHash, pwHash, userId]);
    await tryRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, userId]);
    await tryRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, userId]);

    // --- 2. Undangan draft — KOLOM ASLI ---
    const slug = "undangan-" + template.toLowerCase() + "-" + Math.random().toString(36).slice(2, 8);
    const invId = crypto.randomUUID();
    // title "Undangan BSC-01" sengaja: editor sudah dibikin menganggap
    // judul otomatis itu kosong, jadi pelanggan isi judul beneran sendiri.
    const title = "Undangan " + template;
    const invitationData = JSON.stringify({});

    let inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status, activation_date, review_status) VALUES (?,?,?,?,?,?, 'draft', NULL, 'draft')",
      [invId, userId, title, slug, template, invitationData]
    );
    // Cadangan: kalau tabel di live ternyata tanpa review_status / activation_date.
    if (!inv.ok) inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status) VALUES (?,?,?,?,?,?, 'draft')",
      [invId, userId, title, slug, template, invitationData]
    );
    if (!inv.ok) {
      return json({
        success: false,
        message: "Akun berhasil dibuat, tapi undangan gagal dibuat. Error D1: " + inv.error,
        debug: inv.error
      }, 500);
    }

    // --- 3. Order offline (Lunas) — KOLOM ASLI orders ---
    const orderId = crypto.randomUUID();
    const orderNumber = "OFF-" + Date.now().toString().slice(-8);
    const order = await tryRun(db,
      "INSERT INTO orders (id, user_id, invitation_id, order_number, package_name, amount, status, created_at) VALUES (?,?,?,?,?,?, 'paid', ?)",
      [orderId, userId, invId, orderNumber, packageFor(template), nominal, now]
    );
    // Best-effort: kalau tabel orders punya payment_status, isi juga
    // biar kehitung di estimasi pendapatan dashboard admin.
    await tryRun(db, "UPDATE orders SET payment_status = 'paid' WHERE id = ?", [orderId]);
    if (!order.ok) {
      // Undangan sudah jadi — jangan gagalkan semuanya, kasih tahu aja.
      return json({
        success: true,
        message: "Akun + undangan berhasil dibuat, tapi order gagal dicatat: " + order.error,
        data: { user_id: userId, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_warning: order.error }
      });
    }

    return json({
      success: true,
      message: "Berhasil! Akun + undangan draft sudah dibuat (langsung lunas).",
      data: { user_id: userId, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_id: orderId, order_number: orderNumber }
    });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
