// functions/api/admin/bypass-create-invitation.js
// POST /api/admin/bypass-create-invitation - SIMPEL: cuma email + password
// Admin bikin akun pelanggan. Pelanggan yang isi sendiri sisanya di dashboard-nya.

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function getDB(env) { return env.DB || env.D1 || env.sahdong_db || null; }
async function hashPassword(pw) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pw));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function hashToken(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getSessionCookie(request) {
  const c = request.headers.get("Cookie") || "";
  const names = ["sahdong_session", "session", "sahdong_token", "token"];
  for (const n of names) {
    const m = c.match(new RegExp("(?:^|;\\s*)" + n + "=([^;]+)"));
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}
async function safeFirst(db, sql, binds = []) {
  try { let q = db.prepare(sql); if (binds.length) q = q.bind(...binds); return await q.first(); } catch { return null; }
}
async function safeRun(db, sql, binds = []) {
  try { let q = db.prepare(sql); if (binds.length) q = q.bind(...binds); return await q.run(); } catch (e) { return null; }
}
async function requireAdmin(request, env) {
  try {
    const db = getDB(env); if (!db) return null;
    const token = getSessionCookie(request); if (!token) return null;
    const hash = await hashToken(token);
    let sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1", [hash]);
    if (!sess) sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token = ? LIMIT 1", [token]);
    if (!sess?.user_id) return null;
    const user = await safeFirst(db, "SELECT id, email, role FROM users WHERE id = ? LIMIT 1", [sess.user_id]);
    if (!user || String(user.role || "").toLowerCase() !== "admin") return null;
    return user;
  } catch { return null; }
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = getDB(env);
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    const admin = await requireAdmin(request, env);
    if (!admin) return json({ success: false, message: "Unauthorized - admin only" }, 401);

    let body = {};
    try { body = await request.json(); } catch {}
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (!email || !email.includes("@")) return json({ success: false, message: "Email wajib diisi" }, 400);
    if (!password || password.length < 6) return json({ success: false, message: "Password minimal 6 karakter" }, 400);

    // Cek user sudah ada belum
    let user = await safeFirst(db, "SELECT id, email, role FROM users WHERE email = ? LIMIT 1", [email]);
    const password_hash = await hashPassword(password);

    if (user) {
      // Kalau sudah ada, update password-nya aja, jangan bikin duplikat
      await safeRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [password_hash, user.id]);
      // Coba juga kolom 'password' kalau project pakai itu
      await safeRun(db, "UPDATE users SET password = ? WHERE id = ?", [password_hash, user.id]);
    } else {
      const id = crypto.randomUUID();
      const name = email.split("@")[0];
      let created = await safeRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [id, email, password_hash, name, name, "customer", new Date().toISOString()]);
      if (!created) {
        // Fallback kalau kolomnya beda (misal tanpa full_name)
        created = await safeRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [id, email, password_hash, "customer"]);
      }
      if (!created) return json({ success: false, message: "Gagal bikin akun, cek struktur tabel users" }, 500);
      user = { id, email, role: "customer" };
    }

    return json({
      success: true,
      message: "Akun pelanggan berhasil dibuat. Kasih email + password ini ke pelanggan, dia tinggal login dan isi undangannya sendiri.",
      data: { user_id: user.id, email, password_hint: "password sudah diset admin" }
    });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
