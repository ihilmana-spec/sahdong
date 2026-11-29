// ================================================
// FILE INI KHUSUS UNTUK:
// functions/api/admin/bypass-create-invitation.js
// JANGAN paste file ini ke dashboard-admin.html!
// ================================================
// FIX BYPASS: pakai kolom ASLI tabel invitations (dari API invitations
// yang dipakai flow pesanan normal), bukan nebak-nebak kolom.
//   invitations: id, user_id, title, slug, template_code,
//                invitation_data, status, activation_date, review_status
//   orders:      id, user_id, invitation_id, order_number,
//                package_name, amount, status, created_at
// Versi sebelumnya gagal karena INSERT pakai kolom template /
// groom_name / bride_name / template_id yang tidak ada di tabel.

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function getDB(env) { return env.DB || env.D1 || env.sahdong_db || null; }

// --- HASH PASSWORD: format PBKDF2, SAMA PERSIS kayak yang dicek login.js ---
// Login nolak hash SHA-256 polos: verifyPassword() minta format
//   pbkdf2$<iterasi>$<salt base64>$<hash base64>
// dan ngecek ulang pakai PBKDF2-SHA256. Fungsi ini bikin format itu.
// (Hash TOKEN session tetap pakai sha256() di bawah — jangan disamakan,
//  karena login nge-hash token pakai SHA-256 hex.)
function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function hashPasswordPBKDF2(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }, key, 256));
  return "pbkdf2$100000$" + bytesToBase64(salt) + "$" + bytesToBase64(derived);
}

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
// Template -> paket (buat kolom package_name di orders).
function packageFor(template) {
  const t = String(template || "").toUpperCase();
  if (t.startsWith("PRM")) return "Premium";
  if (t.startsWith("EXC")) return "Exclusive";
  return "Basic";
}
// Semua kode template katalog SAHDONG (BSC/PRM/EXC 01-10).
// API nerima semua kode ini, jadi admin bisa bypass template apa pun,
// bukan cuma yang ada di dropdown lama.
const ALL_TEMPLATES = [];
for (const prefix of ["BSC", "PRM", "EXC"]) {
  for (let i = 1; i <= 10; i++) ALL_TEMPLATES.push(prefix + "-" + String(i).padStart(2, "0"));
}
// Harga katalog, dipakai kalau nominal tidak dikirim dari dashboard.
function priceFor(template) {
  const t = String(template || "").toUpperCase();
  if (t.startsWith("PRM")) return 45000;
  if (t.startsWith("EXC")) return 92000;
  return 25000;
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = getDB(env);
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);

    // --- Admin only (sama seperti versi sebelumnya, sudah terbukti jalan) ---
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
    // FIX: tolak kode template ngawur, tapi izinkan SEMUA 30 kode katalog.
    if (!ALL_TEMPLATES.includes(template)) return json({ success: false, message: "Kode template tidak dikenal: " + template + ". Pakai BSC-01..10, PRM-01..10, atau EXC-01..10." }, 400);
    // FIX: kalau dashboard tidak kirim nominal, pakai harga katalog template itu.
    const nominal = Number(b.nominal || b.amount || 0) || priceFor(template);
    if (!email || !email.includes("@")) return json({ success: false, message: "Isi email dulu." }, 400);
    if (!password || password.length < 6) return json({ success: false, message: "Password minimal 6 karakter." }, 400);
    if (!template) return json({ success: false, message: "Pilih template dulu." }, 400);

    // --- 1. Akun (sudah terbukti berhasil) ---
    let user = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
    const pwHash = await hashPasswordPBKDF2(password); // PBKDF2, bukan sha256 — lihat login.js
    const nama = email.split("@")[0];
    const now = new Date().toISOString();
    if (user) {
      await tryRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, user.id]);
      await tryRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, user.id]);
    } else {
      const uid = crypto.randomUUID();
      let ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [uid, email, pwHash, nama, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password, full_name, role, created_at) VALUES (?,?,?,?,?,?)", [uid, email, pwHash, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (email, password_hash, full_name, role) VALUES (?,?,?,?)", [email, pwHash, nama, "customer"])).ok;
      if (!ok) return json({ success: false, message: "Gagal bikin akun." }, 500);
      user = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
      if (!user) return json({ success: false, message: "Akun terbuat tapi tidak ketemu lagi." }, 500);
    }

    // --- 2. Undangan draft — KOLOM ASLI, bukan tebakan ---
    const slug = "undangan-" + template.toLowerCase() + "-" + Math.random().toString(36).slice(2, 8);
    const invId = crypto.randomUUID();
    // title "Undangan BSC-01" sengaja: editor sudah dibikin menganggap
    // judul otomatis itu kosong, jadi pelanggan isi judul beneran sendiri.
    const title = "Undangan " + template;
    const invitationData = JSON.stringify({});

    let inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status, activation_date, review_status) VALUES (?,?,?,?,?,?, 'draft', NULL, 'draft')",
      [invId, user.id, title, slug, template, invitationData]
    );
    // Cadangan: kalau tabel di live ternyata tanpa review_status / activation_date.
    if (!inv.ok) inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status) VALUES (?,?,?,?,?,?, 'draft')",
      [invId, user.id, title, slug, template, invitationData]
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
      [orderId, user.id, invId, orderNumber, packageFor(template), nominal, now]
    );
    // Best-effort: kalau tabel orders punya payment_status, isi juga
    // biar kehitung di estimasi pendapatan dashboard admin.
    await tryRun(db, "UPDATE orders SET payment_status = 'paid' WHERE id = ?", [orderId]);
    if (!order.ok) {
      // Undangan sudah jadi — jangan gagalkan semuanya, kasih tahu aja.
      return json({
        success: true,
        message: "Akun + undangan berhasil dibuat, tapi order gagal dicatat: " + order.error,
        data: { user_id: user.id, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_warning: order.error }
      });
    }

    // --- 4. Baris payments (Lunas) — WAJIB, JANGAN DIHAPUS ---
    // API invitations ngecek: orders.status = 'paid' AND payments.status = 'paid'
    // sebelum ngizinin simpan di editor. Bypass lama cuma bikin baris orders,
    // jadi SEMUA undangan bypass kena "Pembayaran belum lunas" di editor
    // (yang dialamin Solehudin & Raisa). Baris ini yang ngebuka kunci simpan.
    const payment = await tryRun(db,
      "INSERT INTO payments (id, order_id, payment_gateway, gateway_reference, amount, status) VALUES (?,?,?,?,?, 'paid')",
      [crypto.randomUUID(), orderId, "offline", "bypass-admin", nominal]
    );
    const paymentWarning = payment.ok ? "" : " PERINGATAN: baris payments gagal dibuat (" + payment.error + ") — undangan ini belum bisa disimpan di editor.";
    return json({
      success: true,
      message: "Berhasil! Akun + undangan draft sudah dibuat (langsung lunas)." + paymentWarning,
      data: { user_id: user.id, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_id: orderId, order_number: orderNumber }
    });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
