// ================================================
// FILE INI KHUSUS UNTUK:
// functions/api/admin/bypass-create-invitation.js
// FIX: NOT NULL constraint failed: invitations.user_id
// + LINK JATUH KE DEMO EXC-06
// ================================================
// BIANGNYA (bukan dashboard):
// Dashboard cuma kirim {email, password, template} — sama kayak dulu, nggak diubah.
// Yang rusak di API ini:
//  1) Fallback terakhir INSERT users TANPA kolom id:
//       INSERT INTO users (email, password_hash, full_name, role) ...
//     Di DB live, kolom users.id bisa keisi NULL kalau INSERT tanpa id
//     (id TEXT nullable / bukan auto-increment). Akun kelihatan "berhasil
//     dibuat" karena row-nya ada, tapi id-nya NULL.
//  2) Kode lama cuma cek `if (!user)` — user-nya ada (row ada), jadi lolos,
//     padahal `user.id` = NULL. Lalu INSERT invitations pakai user_id = NULL
//     -> D1 nolak: NOT NULL constraint failed: invitations.user_id.
//  3) Karena row invitations TIDAK PERNAH ke-bikin, link /u/<slug> nggak
//     ketemu undangan di DB, halaman publik fallback ke DEMO EXC-06.
//     Jadi 2 gejala itu 1 biang yang sama.
//
// FIX DI FILE INI:
//  - userId disimpan di variabel sendiri, TIDAK ngandelin user.id mentah.
//  - Setelah bikin / ketemu akun, WAJIB verifikasi userId truthy.
//    Kalau akun lama id-nya NULL (korban bypass gagal kemarin), di-REPAIR:
//    UPDATE users SET id = <uuid baru> WHERE email = ? AND id IS NULL.
//  - INSERT users tanpa id HANYA dipakai terakhir, dan kalau hasilnya id
//    tetap NULL, langsung repair via UPDATE di atas. Kalau repair gagal,
//    STOP — jangan lanjut ke INSERT invitations pakai NULL.
//  - Sebelum INSERT invitations ada guard: kalau userId kosong, return 500
//    dengan pesan jelas, bukan lempar error D1 yang bikin bingung.
//  - Cara pakai: tempel file ini, deploy, lalu ULANGI bypass untuk email
//    yang gagal tadi. Akun lamanya yang id-nya NULL akan di-repair
//    otomatis, nggak jadi duplikat, undangannya baru ke-bikin.
//

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function getDB(env) { return env.DB || env.D1 || env.sahdong_db || null; }

// --- HASH PASSWORD: format PBKDF2, SAMA PERSIS kayak yang dicek login.js ---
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
    const res = await q.run();
    // D1 .run() balikin meta.last_row_id — dipakai kalau INSERT tanpa id (auto-increment)
    return { ok: true, lastRowId: res?.meta?.last_row_id ?? null, changes: res?.meta?.changes ?? null };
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
const ALL_TEMPLATES = [];
for (const prefix of ["BSC", "PRM", "EXC"]) {
  for (let i = 1; i <= 10; i++) ALL_TEMPLATES.push(prefix + "-" + String(i).padStart(2, "0"));
}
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

    // --- Admin only ---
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
    if (!ALL_TEMPLATES.includes(template)) return json({ success: false, message: "Kode template tidak dikenal: " + template + ". Pakai BSC-01..10, PRM-01..10, atau EXC-01..10." }, 400);
    const nominal = Number(b.nominal || b.amount || 0) || priceFor(template);
    if (!email || !email.includes("@")) return json({ success: false, message: "Isi email dulu." }, 400);
    if (!password || password.length < 6) return json({ success: false, message: "Password minimal 6 karakter." }, 400);
    if (!template) return json({ success: false, message: "Pilih template dulu." }, 400);

    // --- 1. Akun: userId DIJAMIN tidak null ---
    const pwHash = await hashPasswordPBKDF2(password);
    const nama = email.split("@")[0];
    const now = new Date().toISOString();
    let userId = null;

    let existing = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
    if (existing) {
      if (existing.id) {
        // Akun lama sehat — pakai id-nya, update password
        userId = existing.id;
        await tryRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, userId]);
        await tryRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, userId]);
      } else {
        // Akun lama KORBAN bypass gagal: row ada tapi id NULL. Repair di sini.
        userId = crypto.randomUUID();
        const rep = await tryRun(db, "UPDATE users SET id = ? WHERE email = ? AND (id IS NULL OR id = '')", [userId, email]);
        if (!rep.ok) {
          // Kalau kolom id INTEGER (auto-increment) UUID nggak bisa masuk:
          // hapus row rusak itu, bikin ulang lewat jalur INSERT di bawah.
          await tryRun(db, "DELETE FROM users WHERE email = ? AND (id IS NULL OR id = '')", [email]);
          existing = null;
          userId = null;
        } else {
          await tryRun(db, "UPDATE users SET password_hash = ? WHERE id = ?", [pwHash, userId]);
          await tryRun(db, "UPDATE users SET password = ? WHERE id = ?", [pwHash, userId]);
        }
      }
    }

    if (!existing) {
      // Akun belum ada (atau baru dihapus karena rusak) — bikin baru dengan id eksplisit
      const uid = crypto.randomUUID();
      let ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, full_name, name, role, created_at) VALUES (?,?,?,?,?,?,?)", [uid, email, pwHash, nama, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password, full_name, role, created_at) VALUES (?,?,?,?,?,?)", [uid, email, pwHash, nama, "customer", now])).ok;
      if (!ok) ok = (await tryRun(db, "INSERT INTO users (id, email, password_hash, role) VALUES (?,?,?,?)", [uid, email, pwHash, "customer"])).ok;
      let lastRowId = null;
      if (!ok) {
        // TERAKHIR: tanpa id (buat DB yang id-nya auto-increment integer).
        // Kalau ini yang berhasil, id-nya diambil dari last_row_id / re-query.
        const r = await tryRun(db, "INSERT INTO users (email, password_hash, full_name, role) VALUES (?,?,?,?)", [email, pwHash, nama, "customer"]);
        ok = r.ok; lastRowId = r.lastRowId;
      }
      if (!ok) return json({ success: false, message: "Gagal bikin akun." }, 500);
      // Verifikasi: id dari DB harus ketemu & tidak null
      const fresh = await safeFirst(db, "SELECT id, email FROM users WHERE email = ? LIMIT 1", [email]);
      if (fresh?.id) {
        userId = fresh.id;
      } else if (lastRowId) {
        userId = lastRowId;
      } else {
        // INSERT tanpa id berhasil tapi id tetap NULL — repair paksa
        const rep = await tryRun(db, "UPDATE users SET id = ? WHERE email = ? AND (id IS NULL OR id = '')", [uid, email]);
        if (rep.ok) userId = uid;
      }
      if (!userId) return json({ success: false, message: "Akun terbuat tapi id-nya kosong (NULL). Cek PRAGMA table_info(users) di D1 Console — kolom id jangan nullable tanpa default." }, 500);
    }

    // --- GUARD: jangan pernah INSERT invitations pakai user_id null ---
    if (!userId) {
      return json({ success: false, message: "Akun terbuat tapi user_id kosong — undangan tidak dibuat biar nggak error D1. Coba lagi atau cek tabel users." }, 500);
    }

    // --- 2. Undangan draft — KOLOM ASLI ---
    const slug = "undangan-" + template.toLowerCase() + "-" + Math.random().toString(36).slice(2, 8);
    const invId = crypto.randomUUID();
    const title = "Undangan " + template;
    const invitationData = JSON.stringify({});

    let inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status, activation_date, review_status) VALUES (?,?,?,?,?,?, 'draft', NULL, 'draft')",
      [invId, userId, title, slug, template, invitationData]
    );
    if (!inv.ok) inv = await tryRun(db,
      "INSERT INTO invitations (id, user_id, title, slug, template_code, invitation_data, status) VALUES (?,?,?,?,?,?, 'draft')",
      [invId, userId, title, slug, template, invitationData]
    );
    if (!inv.ok) {
      return json({
        success: false,
        message: "Akun berhasil dibuat (user_id: " + userId + "), tapi undangan gagal dibuat. Error D1: " + inv.error,
        debug: inv.error
      }, 500);
    }

    // --- 3. Order offline (Lunas) ---
    const orderId = crypto.randomUUID();
    const orderNumber = "OFF-" + Date.now().toString().slice(-8);
    const order = await tryRun(db,
      "INSERT INTO orders (id, user_id, invitation_id, order_number, package_name, amount, status, created_at) VALUES (?,?,?,?,?,?, 'paid', ?)",
      [orderId, userId, invId, orderNumber, packageFor(template), nominal, now]
    );
    await tryRun(db, "UPDATE orders SET payment_status = 'paid' WHERE id = ?", [orderId]);
    if (!order.ok) {
      return json({
        success: true,
        message: "Akun + undangan berhasil dibuat, tapi order gagal dicatat: " + order.error,
        data: { user_id: userId, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_warning: order.error }
      });
    }

    // --- 4. Baris payments (Lunas) — WAJIB, biar editor bisa simpan ---
    const payment = await tryRun(db,
      "INSERT INTO payments (id, order_id, payment_gateway, gateway_reference, amount, status) VALUES (?,?,?,?,?, 'paid')",
      [crypto.randomUUID(), orderId, "offline", "bypass-admin", nominal]
    );
    const paymentWarning = payment.ok ? "" : " PERINGATAN: baris payments gagal dibuat (" + payment.error + ") — undangan ini belum bisa disimpan di editor.";
    return json({
      success: true,
      message: "Berhasil! Akun + undangan draft sudah dibuat (langsung lunas)." + paymentWarning,
      data: { user_id: userId, email, template, invitation_id: invId, slug, link: "/u/" + slug, order_id: orderId, order_number: orderNumber }
    });
  } catch (e) {
    return json({ success: false, message: "Bypass error: " + (e?.message || "unknown") }, 500);
  }
}
