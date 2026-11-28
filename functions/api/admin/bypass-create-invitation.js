// functions/api/admin/bypass-create-invitation.js
// POST /api/admin/bypass-create-invitation

// ------------------------------------------------------------
// POST /api/admin/bypass-create-invitation
// Body: { nama, email, template, groom, bride, tanggal, nominal, catatan, source, payment_status }
// Buat: user (kalau belum ada) + order (Lunas Offline) + invitation (aktif)
// ------------------------------------------------------------
async function hashToken4(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getCookie4(request) {
  const c = request.headers.get("Cookie") || "";
  const m = c.match(/(?:^|;\s*)sahdong_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
async function requireAdmin4(request, env) {
  const token = getCookie4(request);
  if (!token) return null;
  const hash = await hashToken4(token);
  let sess = null;
  try { sess = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {}
  if (!sess) { try { sess = await env.DB.prepare("SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {} }
  if (!sess) return null;
  const user = await env.DB.prepare("SELECT id, email, role FROM users WHERE id = ? LIMIT 1").bind(sess.user_id).first();
  if (!user || String(user.role || "").toLowerCase() !== "admin") return null;
  return user;
}
function json4(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
function slugify(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "undangan";
}
export async function onRequestPost(context) {
  const { request, env } = context;
  const admin = await requireAdmin4(request, env);
  if (!admin) return json4({ success: false, message: "Unauthorized - admin only" }, 401);
  let body = {};
  try { body = await request.json(); } catch {}
  const nama = String(body.nama || body.customer_name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const template = String(body.template || "BSC-01").trim().toUpperCase();
  const groom = String(body.groom || body.groom_name || "").trim();
  const bride = String(body.bride || body.bride_name || "").trim();
  const tanggal = String(body.tanggal || body.event_date || "").trim();
  const nominal = Number(body.nominal || body.amount || 0);
  const catatan = String(body.catatan || body.note || "").trim();
  if (!nama || !email || !email.includes("@")) return json4({ success: false, message: "Nama & email pelanggan wajib diisi" }, 400);
  if (!groom || !bride) return json4({ success: false, message: "Nama mempelai pria & wanita wajib diisi" }, 400);
  if (!tanggal) return json4({ success: false, message: "Tanggal acara wajib diisi" }, 400);
  try {
    // 1. Cari / buat user pelanggan
    let user = await env.DB.prepare("SELECT id, email FROM users WHERE LOWER(email) = ? LIMIT 1").bind(email).first();
    let isNewUser = false;
    let tempPassword = "";
    if (!user) {
      isNewUser = true;
      tempPassword = "Sahdong" + Math.floor(1000 + Math.random() * 9000) + "!";
      const pwHash = await (async () => { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tempPassword)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); })();
      const newId = crypto.randomUUID();
      try {
        await env.DB.prepare("INSERT INTO users (id, email, full_name, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, 'customer', datetime('now'))").bind(newId, email, nama, nama, pwHash).run();
      } catch {
        await env.DB.prepare("INSERT INTO users (id, email, full_name, password, role, created_at) VALUES (?, ?, ?, ?, 'customer', datetime('now'))").bind(newId, email, nama, pwHash).run();
      }
      user = { id: newId, email };
    }
    // 2. Buat slug unik: undangan-bsc-01-xxxxxx
    const prefix = "undangan-" + template.toLowerCase();
    let slug = "";
    for (let i = 0; i < 5; i++) {
      const rand = Math.random().toString(36).slice(2, 10);
      const cand = prefix + "-" + rand;
      const exists = await env.DB.prepare("SELECT id FROM invitations WHERE slug = ? LIMIT 1").bind(cand).first().catch(() => null);
      if (!exists) { slug = cand; break; }
    }
    if (!slug) slug = prefix + "-" + Date.now().toString(36);
    // 3. Masa aktif dari template: BSC=3 bulan, PRM=6, EXC=12
    const months = template.startsWith("PRM") ? 6 : template.startsWith("EXC") ? 12 : 3;
    const expires = new Date(new Date(tanggal).getTime() + months * 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const invitationData = JSON.stringify({ template, bride_first: bride, groom_first: groom, bride_name: bride, groom_name: groom, event_date: tanggal, bride, groom });
    const invId = crypto.randomUUID();
    // Coba skema invitations yang paling umum, fallback kalau kolom beda
    try {
      await env.DB.prepare("INSERT INTO invitations (id, slug, user_id, owner_id, template_code, template, title, status, event_date, expires_at, invitation_data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, datetime('now'))")
        .bind(invId, slug, user.id, user.id, template, template, bride + " & " + groom, tanggal, expires, invitationData).run();
    } catch (e1) {
      try {
        await env.DB.prepare("INSERT INTO invitations (id, slug, user_id, template, status, event_date, expires_at, created_at) VALUES (?, ?, ?, ?, 'active', ?, ?, datetime('now'))")
          .bind(invId, slug, user.id, template, tanggal, expires).run();
      } catch (e2) {
        return json4({ success: false, message: "Gagal buat invitation, cek skema tabel invitations: " + e2.message }, 500);
      }
    }
    // 4. Buat order offline (Lunas)
    const orderId = crypto.randomUUID();
    const orderNumber = "SHD-OFF-" + Date.now().toString().slice(-6);
    try {
      await env.DB.prepare("INSERT INTO orders (id, order_number, user_id, invitation_id, template, amount, total_amount, payment_status, status, source, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'paid', 'completed', 'offline', ?, datetime('now'))")
        .bind(orderId, orderNumber, user.id, invId, template, nominal, nominal, catatan || "Order offline - bypass admin").run();
    } catch {
      try { await env.DB.prepare("INSERT INTO orders (id, user_id, invitation_id, amount, payment_status, created_at) VALUES (?, ?, ?, ?, 'paid', datetime('now'))").bind(orderId, user.id, invId, nominal).run(); } catch {}
    }
    return json4({ success: true, message: "Undangan offline berhasil dibuat", data: { slug, invitation_id: invId, order_id: orderId, order_number: orderNumber, user_id: user.id, email, template, is_new_user: isNewUser, temp_password: isNewUser ? tempPassword : null, link: "https://sahdong.my.id/u/" + slug, note: isNewUser ? "Akun baru dibuat. Kasih password sementara ini ke pelanggan, suruh ganti setelah login." : "Pakai akun lama pelanggan." } });
  } catch (e) { return json4({ success: false, message: "Gagal bypass: " + e.message }, 500); }
}
