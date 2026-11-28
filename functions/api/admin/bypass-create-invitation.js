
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
async function tryRun(db, sql, binds = []) {
  try {
    let q = db.prepare(sql);
    if (binds.length) q = q.bind(...binds);
    await q.run();
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e?.message || e) }; }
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

    // Cek sudah ada belum
    let user = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
    const pwHash = await sha256(password);
    const nama = email.split("@")[0];
    const now = new Date().toISOString();

    if (user) {
      // Sudah ada: update password (coba 2 nama kolom)
      await tryRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, user.id]);
      await tryRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, user.id]);
    } else {
      // Belum ada: coba 5 variasi INSERT, yang berhasil dipakai, yang gagal dicatat
      const uid = crypto.randomUUID();
      const attempts = [];
      attempts.push(await tryRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [uid, email, pwHash, nama, nama, "customer", now]));
      if (!attempts[0].ok) attempts.push(await tryRun(db, "INSERT INTO users (id, email, password, full_name, role, created_at) VALUES (?,?,?,?,?,?)", [uid, email, pwHash, nama, "customer", now]));
      if (!attempts[attempts.length - 1].ok) attempts.push(await tryRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"]));
      if (!attempts[attempts.length - 1].ok) attempts.push(await tryRun(db, "INSERT INTO users (id, email, password, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"]));
      if (!attempts[attempts.length - 1].ok) attempts.push(await tryRun(db, "INSERT INTO users (email, password_hash, full_name, role) VALUES (?,?,?,?)", [email, pwHash, nama, "customer"]));
      if (!attempts[attempts.length - 1].ok) attempts.push(await tryRun(db, "INSERT INTO users (email, password, full_name, role) VALUES (?,?,?,?)", [email, pwHash, nama, "customer"]));

      const success = attempts.some(a => a.ok);
      if (!success) {
        // Kasih error ASLI-nya biar nggak nebak lagi
        return json({ success: false, message: "Gagal bikin akun. Error D1: " + (attempts[0]?.error || "unknown") + " | Cek PRAGMA table_info(users) di D1 Console.", debug: attempts.map(a => a.error) }, 500);
      }
      // Ambil lagi user-nya (id-nya bisa auto-increment, bukan UUID)
      user = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
      if (!user) return json({ success: false, message: "Akun terbuat tapi tidak ketemu lagi." }, 500);
    }

    // Undangan draft
    const slug = "undangan-" + template.toLowerCase() + "-" + Math.random().toString(36).slice(2, 8);
    const invId = crypto.randomUUID();
    let invOk = (await tryRun(db, "INSERT INTO invitations (id, user_id, slug, template, template_code, groom_name, bride_name, groom, bride, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", [invId, user.id, slug, template, template, "Mempelai Pria", "Mempelai Wanita", "Mempelai Pria", "Mempelai Wanita", "draft", now, now])).ok;
    if (!invOk) invOk = (await tryRun(db, "INSERT INTO invitations (id, user_id, slug, template, status, created_at) VALUES (?,?,?,?,?,?)", [invId, user.id, slug, template, "draft", now])).ok;
    if (!invOk) return json({ success: false, message: "Akun berhasil dibuat, tapi undangan gagal dibuat - cek tabel invitations." }, 500);

    await tryRun(db, "INSERT INTO orders (id, user_id, invitation_id, status, payment_status, source, created_at) VALUES (?,?,?,?,?,?,?)", [crypto.randomUUID(), user.id, invId, "paid", "paid", "offline", now]);

    return json({ success: true, message: "Berhasil! Akun + undangan draft sudah dibuat (langsung lunas).", data: { user_id: user.id, email, template, invitation_id: invId, slug, link: "/u/" + slug } });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
