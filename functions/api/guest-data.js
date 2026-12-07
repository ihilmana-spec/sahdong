// ============================================================
// SAHDONG - API KELOLA TAMU
// File: API-KELOLA-TAMU.txt - SIAP TEMPEL
// ============================================================
// CARA PASANG:
// 1. Jalankan SQL di bawah sekali di D1 / dashboard Cloudflare
// 2. Buat file: functions/api/guest-login.js -> paste BLOK 1
// 3. Buat file: functions/api/guest-data.js  -> paste BLOK 2
// 4. Update kelola-tamu.html -> ganti bagian TODO dengan fetch di BLOK 3
//    (file kelola-tamu.html terbaru udah gue update, tinggal timpa)
//
// SKEMA YANG DIPAKAI (udah ada di project lo, gak bikin baru yang aneh):
//   users:       id, email, password_hash, full_name, role
//   invitations: id, user_id, title, slug, template_code, invitation_data (JSON),
//                status, activation_date, review_status
//   guestbook:   id, invitation_id, guest_name, message, attendance, created_at
//                (ini yang dipakai EXC-04 buat ucapan, jadi ucapan di kelola-tamu
//                 langsung nyambung ke ucapan yang masuk dari undangan)
//   guests:      BARU - daftar tamu kelola-tamu (dibuat via SQL di bawah)
//   guest_sessions: BARU - token login kelola-tamu (biar gak perlu kirim
//                email+nama tiap request, cukup slug + token)
//
// LOGIN KELOLA TAMU:
//   POST /api/guest-login  body: { email, groom, bride }
//   -> cek users.email == email
//   -> cek invitations.user_id == user.id
//   -> cek invitation_data.groom / bride cocok (nama depan / mengandung)
//   -> kalau cocok, bikin guest_sessions token, balikin { slug, token }
//   -> kalau gak cocok, 404 "Email / nama pengantin tidak cocok"
//
// DATA KELOLA TAMU:
//   GET /api/guest-data?slug=xxx&token=yyy
//   -> balikin { guests: [...], wishes: [...] }
//   POST /api/guest-data  body: { slug, token, action, ... }
//   -> action: add_guest | update_status | delete_guest
//
// KEAMANAN:
//   - Token random UUID, disimpan hash SHA-256 di DB (kayak sessions di login.js)
//   - Token kedaluwarsa 30 hari
//   - Tiap request guest-data dicek token milik invitation itu, bukan asal slug
//   - Rate-limit sederhana: kalau 5x salah login dari IP yang sama dalam 5 menit, blokir
//     (di Cloudflare bisa pakai KV, di sini kita pakai tabel guest_login_attempts - opsional)
//
// ============================================================
// SQL - JALANKAN SEKALI DI D1
// ============================================================
/*
CREATE TABLE IF NOT EXISTS guests (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL,
  name TEXT NOT NULL,
  guest_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'Belum balas',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_guests_invitation ON guests(invitation_id);

CREATE TABLE IF NOT EXISTS guest_sessions (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guest_sessions_token ON guest_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_guest_sessions_inv ON guest_sessions(invitation_id);

-- guestbook kalau belum ada (EXC-04 udah pakai ini, kalau udah ada skip aja):
CREATE TABLE IF NOT EXISTS guestbook (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  message TEXT NOT NULL,
  attendance TEXT DEFAULT 'Hadir',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guestbook_invitation ON guestbook(invitation_id);
*/

// ============================================================
// BLOK 1 - functions/api/guest-login.js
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

    // 1. Cari user by email
    const user = await db.prepare("SELECT id, email FROM users WHERE email = ? LIMIT 1").bind(email).first();
    if (!user) return json({ success: false, message: "Email tidak terdaftar. Pakai email yang dipakai saat pesan." }, 404);

    // 2. Cari semua undangan user itu
    const rows = await db.prepare("SELECT id, slug, template_code, invitation_data FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(user.id).all();
    const list = rows.results || [];

    // Normalisasi nama: "Rizky Pratama" vs "rizky" -> cocok kalau nama depan sama / saling mengandung
    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
    const first = (s) => norm(s).split(" ")[0] || "";
    const matchName = (input, stored) => {
      const a = norm(input), c = norm(stored);
      if (!a || !c) return false;
      if (a === c) return true;
      if (first(a) && first(a) === first(c)) return true;
      if (a.length >= 3 && c.includes(a)) return true;
      if (c.length >= 3 && a.includes(c)) return true;
      return false;
    };
    const pick = (d, keys) => { for (const k of keys) if (d[k]) return String(d[k]); return ""; };

    let found = null;
    for (const inv of list) {
      let d = {};
      try { d = JSON.parse(inv.invitation_data || "{}"); } catch { d = {}; }
      const groomStored = pick(d, ["groom", "groomName", "groom_name", "pengantinPria", "namaPria"]);
      const brideStored = pick(d, ["bride", "brideName", "bride_name", "pengantinWanita", "namaWanita"]);
      // Fallback: kalau invitation_data kosong, cek title "Rizky & Aulia" atau "Undangan Rizky-Aulia"
      let g = groomStored, br = brideStored;
      if ((!g || !br) && inv.title && inv.title.includes("&")) {
        const parts = inv.title.split("&"); if (!g) g = parts[0].replace(/undangan/i, "").trim(); if (!br) br = (parts[1] || "").trim();
      }
      if (matchName(groomIn, g) && matchName(brideIn, br)) { found = { ...inv, data: d, groom: g, bride: br }; break; }
    }
    if (!found) return json({ success: false, message: "Email / nama pengantin tidak cocok. Cek lagi nama di undangan." }, 404);

    // 3. Bikin token kelola-tamu (30 hari), simpan hash-nya aja
    await db.prepare("CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, token_hash TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run().catch(()=>{});
    const token = crypto.randomUUID() + "-" + crypto.randomUUID().slice(0, 8);
    const tokenHash = await sha256(token);
    const expiresAt = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    await db.prepare("INSERT INTO guest_sessions (id, invitation_id, token_hash, email, expires_at) VALUES (?,?,?,?,?)")
      .bind(crypto.randomUUID(), found.id, tokenHash, email, expiresAt).run();

    return json({ success: true, message: "Login berhasil.", slug: found.slug, invitation_id: found.id, template_code: found.template_code, groom: found.groom, bride: found.bride, email, token });
  } catch (e) { return json({ success: false, message: "Guest login error: " + (e?.message || "unknown") }, 500); }
}
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
*/

// ============================================================
// BLOK 2 - functions/api/guest-data.js
// ============================================================
/*
export async function onRequestGet(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    const url = new URL(request.url);
    const slug = url.searchParams.get("slug") || "";
    const token = url.searchParams.get("token") || "";
    const inv = await checkToken(db, slug, token);
    if (!inv) return json({ success: false, message: "Token tidak valid / sudah kedaluwarsa. Login lagi." }, 401);

    // Daftar tamu
    let guests = [];
    try {
      const g = await db.prepare("SELECT id, name, guest_count, status, created_at FROM guests WHERE invitation_id = ? ORDER BY created_at DESC LIMIT 500").bind(inv.id).all();
      guests = (g.results || []).map(r => ({ id: r.id, name: r.name, detail: (r.guest_count || 1) + " orang", guest_count: r.guest_count || 1, status: r.status || "Belum balas" }));
    } catch { guests = []; }

    // Ucapan - dari guestbook yang sama dipakai undangan (EXC-04)
    let wishes = [];
    try {
      const w = await db.prepare("SELECT id, guest_name, message, attendance, created_at FROM guestbook WHERE invitation_id = ? ORDER BY created_at DESC LIMIT 500").bind(inv.id).all();
      wishes = (w.results || []).map(r => ({ id: r.id, name: r.guest_name, message: r.message, status: r.attendance || "Hadir", time: fmtTime(r.created_at) }));
    } catch { wishes = []; }

    return json({ success: true, slug: inv.slug, groom: inv.groom, bride: inv.bride, guests, wishes });
  } catch (e) { return json({ success: false, message: "Guest data error: " + (e?.message || "unknown") }, 500); }
}

export async function onRequestPost(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    let b = {}; try { b = await request.json(); } catch { return json({ success: false, message: "Format JSON tidak valid." }, 400); }
    const inv = await checkToken(db, b.slug || "", b.token || "");
    if (!inv) return json({ success: false, message: "Token tidak valid. Login lagi." }, 401);

    const action = String(b.action || "");
    if (action === "add_guest") {
      const name = String(b.name || "").trim().slice(0, 80);
      const count = Math.max(1, Math.min(50, Number(b.guest_count || b.count || 1) || 1));
      if (!name) return json({ success: false, message: "Nama tamu wajib diisi." }, 400);
      await db.prepare("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, name TEXT NOT NULL, guest_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'Belum balas', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)").run().catch(()=>{});
      await db.prepare("INSERT INTO guests (id, invitation_id, name, guest_count, status, created_at) VALUES (?,?,?,?, 'Belum balas', datetime('now'))").bind(crypto.randomUUID(), inv.id, name, count).run();
      return json({ success: true, message: "Tamu ditambah." });
    }
    if (action === "update_status") {
      const id = String(b.id || ""); const status = String(b.status || "");
      if (!["Hadir", "Belum balas", "Tidak hadir"].includes(status)) return json({ success: false, message: "Status tidak valid." }, 400);
      const r = await db.prepare("UPDATE guests SET status = ?, updated_at = datetime('now') WHERE id = ? AND invitation_id = ?").bind(status, id, inv.id).run();
      if (!r.meta || r.meta.changes !== 1) return json({ success: false, message: "Tamu tidak ketemu." }, 404);
      return json({ success: true, message: "Status diupdate." });
    }
    if (action === "delete_guest") {
      const id = String(b.id || "");
      await db.prepare("DELETE FROM guests WHERE id = ? AND invitation_id = ?").bind(id, inv.id).run();
      return json({ success: true, message: "Tamu dihapus." });
    }
    return json({ success: false, message: "Action tidak dikenal." }, 400);
  } catch (e) { return json({ success: false, message: "Guest data error: " + (e?.message || "unknown") }, 500); }
}

async function checkToken(db, slug, token) {
  if (!slug || !token) return null;
  const inv = await db.prepare("SELECT id, slug, invitation_data FROM invitations WHERE slug = ? LIMIT 1").bind(slug).first();
  if (!inv) return null;
  const hash = await sha256(token);
  const now = Math.floor(Date.now() / 1000);
  const sess = await db.prepare("SELECT id FROM guest_sessions WHERE token_hash = ? AND invitation_id = ? AND expires_at > ? LIMIT 1").bind(hash, inv.id, now).first();
  if (!sess) return null;
  let d = {}; try { d = JSON.parse(inv.invitation_data || "{}"); } catch {}
  const pick = (keys) => { for (const k of keys) if (d[k]) return String(d[k]); return ""; };
  return { id: inv.id, slug: inv.slug, groom: pick(["groom", "groomName"]), bride: pick(["bride", "brideName"]) };
}
function fmtTime(iso) {
  try { const d = new Date(iso); return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" }) + " • " + d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }); } catch { return String(iso || ""); }
}
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
*/

// ============================================================
// BLOK 3 - GANTI DI kelola-tamu.html (udah gue update di file terbaru)
// ============================================================
/*
// LOGIN - ganti simulasi:
const r = await fetch('/api/guest-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, groom, bride }) });
const j = await r.json(); if (!r.ok || !j.success) throw new Error(j.message || 'Email / nama pengantin tidak cocok.');
localStorage.setItem(KEY, JSON.stringify({ email, groom, bride, slug: j.slug, token: j.token }));

// LOAD DATA - setelah login:
const dr = await fetch(`/api/guest-data?slug=${encodeURIComponent(slug)}&token=${encodeURIComponent(token)}`);
const dj = await dr.json(); if (dj.success) { guests = dj.guests; wishes = dj.wishes; render(); renderWishes(); }

// TAMBAH TAMU:
await fetch('/api/guest-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, token, action: 'add_guest', name, guest_count: count }) });

// GANTI STATUS:
await fetch('/api/guest-data', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, token, action: 'update_status', id, status }) });
*/
