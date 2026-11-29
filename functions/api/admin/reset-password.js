// functions/api/admin/reset-password.js
// POST /api/admin/reset-password

// ------------------------------------------------------------
// POST /api/admin/reset-password -> { email, password }
// ------------------------------------------------------------
async function hashToken3(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getCookie3(request) {
  const c = request.headers.get("Cookie") || "";
  const m = c.match(/(?:^|;\s*)sahdong_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
async function requireAdmin3(request, env) {
  const token = getCookie3(request);
  if (!token) return null;
  const hash = await hashToken3(token);
  let sess = null;
  try { sess = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {}
  if (!sess) { try { sess = await env.DB.prepare("SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {} }
  if (!sess) return null;
  const user = await env.DB.prepare("SELECT id, email, role FROM users WHERE id = ? LIMIT 1").bind(sess.user_id).first();
  if (!user || String(user.role || "").toLowerCase() !== "admin") return null;
  return user;
}
async function hashPassword(password) {
  // FIX: format PBKDF2, SAMA kayak yang dicek verifyPassword() di login.js.
  // Versi lama pakai SHA-256 hex -> login selalu nolak ("Email atau password salah").
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256));
  let b64 = (bytes) => { let s = ""; for (const x of bytes) s += String.fromCharCode(x); return btoa(s); };
  return "pbkdf2$100000$" + b64(salt) + "$" + b64(derived);
}
function json3(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
export async function onRequestPost(context) {
  const { request, env } = context;
  const admin = await requireAdmin3(request, env);
  if (!admin) return json3({ success: false, message: "Unauthorized - admin only" }, 401);
  let body = {};
  try { body = await request.json(); } catch {}
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  if (!email || !email.includes("@")) return json3({ success: false, message: "Email tidak valid" }, 400);
  if (password.length < 8) return json3({ success: false, message: "Password baru minimal 8 karakter" }, 400);
  try {
    const user = await env.DB.prepare("SELECT id, email, role FROM users WHERE LOWER(email) = ? LIMIT 1").bind(email).first();
    if (!user) return json3({ success: false, message: "Pelanggan dengan email itu tidak ditemukan" }, 404);
    if (String(user.role || "").toLowerCase() === "admin") return json3({ success: false, message: "Tidak bisa reset password admin dari sini" }, 403);
    const passwordHash = await hashPassword(password);
    // Update password_hash. Coba pakai updated_at dulu, kalau kolomnya
    // tidak ada, coba tanpa updated_at. (Kolom password tidak ada di tabel.)
    let updated = false;
    try {
      await env.DB.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").bind(passwordHash, user.id).run();
      updated = true;
    } catch {}
    if (!updated) {
      await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(passwordHash, user.id).run();
    }
    // Hapus semua session lama pelanggan biar dia wajib login ulang pakai password baru
    try { await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run(); } catch {}
    try { await env.DB.prepare("DELETE FROM user_sessions WHERE user_id = ?").bind(user.id).run(); } catch {}
    return json3({ success: true, message: "Password berhasil direset", data: { email: user.email } });
  } catch (e) { return json3({ success: false, message: "Gagal reset password: " + e.message }, 500); }
}
