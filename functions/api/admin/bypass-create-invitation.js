// functions/api/admin/bypass-create-invitation.js
// POST /api/admin/bypass-create-invitation - FINAL SIMPEL
// Input: email, password, template (dipilih dari dropdown)
// Output: akun + undangan draft. Pelanggan login langsung ada Kelola Undangan.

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
  try { let q = db.prepare(sql); if (binds.length) q = q.bind(...binds); return await q.first(); } catch { return null; }
}
async function safeRun(db, sql, binds = []) {
  try { let q = db.prepare(sql); if (binds.length) q = q.bind(...binds); return await q.run(); } catch { return null; }
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = getDB(env);
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);

    const token = getCookie(request);
    if (!token) return json({ success: false, message: "Unauthorized - admin only" }, 401);
    const hash = await sha256(token);
    let sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1", [hash]);
    if (!sess) sess = await safeFirst(db, "SELECT user_id FROM sessions WHERE token = ? LIMIT 1", [token]);
    if (!sess?.user_id) return json({ success: false, message: "Unauthorized - admin only" }, 401);
    const admin = await safeFirst(db, "SELECT id, role FROM users WHERE id = ? LIMIT 1", [sess.user_id]);
    if (!admin || String(admin.role || "").toLowerCase() !== "admin") return json({ success: false, message: "Unauthorized - admin only" }, 401);

    let b = {};
    try { b = await request.json(); } catch {}
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const template = String(b.template || "").trim().toUpperCase();

    if (!email || !email.includes("@")) return json({ success: false, message: "Isi email dulu." }, 400);
    if (!password || password.length < 6) return json({ success: false, message: "Password minimal 6 karakter." }, 400);
    if (!template) return json({ success: false, message: "Pilih template dulu." }, 400);

    // 1. Akun pelanggan
    let user = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
    const pwHash = await sha256(password);
    const nama = email.split("@")[0];
    if (user) {
      await safeRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, user.id]);
      await safeRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, user.id]);
    } else {
      const uid = crypto.randomUUID();
      let ok = await safeRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [uid, email, pwHash, nama, nama, "customer", new Date().toISOString()]);
      if (!ok) ok = await safeRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"]);
      if (!ok) return json({ success: false, message: "Gagal bikin akun" }, 500);
      user = { id: uid, email };
    }

    // 2. Undangan draft - nama mempelai & tanggal diisi pelanggan nanti di Kelola Undangan
    const slug = "undangan-" + template.toLowerCase() + "-" + Math.random().toString(36).slice(2, 8);
    const invId = crypto.randomUUID();
    const now = new Date().toISOString();
    let invOk = await safeRun(db,
      "INSERT INTO invitations (id, user_id, slug, template, template_code, groom_name, bride_name, groom, bride, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      [invId, user.id, slug, template, template, "Mempelai Pria", "Mempelai Wanita", "Mempelai Pria", "Mempelai Wanita", "draft", now, now]
    );
    if (!invOk) {
      invOk = await safeRun(db, "INSERT INTO invitations (id, user_id, slug, template, status, created_at) VALUES (?,?,?,?,?,?)", [invId, user.id, slug, template, "draft", now]);
    }
    if (!invOk) return json({ success: false, message: "Akun berhasil dibuat, tapi undangan gagal dibuat." }, 500);

    // 3. Order offline
    await safeRun(db, "INSERT INTO orders (id, user_id, invitation_id, status, payment_status, source, created_at) VALUES (?,?,?,?,?,?,?)", [crypto.randomUUID(), user.id, invId, "paid", "paid", "offline", now]);

    return json({
      success: true,
      message: "Berhasil! Akun + undangan draft sudah dibuat.",
      data: { user_id: user.id, email, template, invitation_id: invId, slug, link: "/u/" + slug }
    });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
