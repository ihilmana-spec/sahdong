// ============================================================
// SAHDONG - API KELOLA TAMU - FIX DATA BELUM TERHUBUNG
// File: API-KELOLA-TAMU-DATA-FIX.txt
// TIMPA: functions/api/guest-data.js dengan BLOK 1 di bawah
// ============================================================
// GEJALA: "Sudah bisa login tapi data belum terhubung"
// Artinya: guest-login berhasil (dapat slug + token), tapi
// GET /api/guest-data?slug=xxx&token=yyy gagal / balik kosong.
//
// 3 BIANG PALING SERING:
// 1) File functions/api/guest-data.js BELUM KE-DEPLOY.
//    Login pakai guest-login.js doang, data pakai guest-data.js beda file.
//    Kalau file ke-2 belum ada, fetch guest-data balik HTML 404, frontend lama
//    diem-diem catch, data tetep kosong, user kira "belum terhubung".
//    -> Di kelola-tamu.html baru udah ada status koneksi + tombol "Lihat status koneksi"
//       yang nunjukin status guest-data (200 / 404 / 401) + isi responnya.
// 2) Token gak cocok. guest-login bikin token, guest-data ngecek token_hash.
//    Kalau tabel guest_sessions belum kebikin (SQL belum jalan), token gak ketemu -> 401.
//    -> guest-data v2 di bawah AUTO bikin tabel kalau belum ada, dan error-nya jelas.
// 3) Tabel guestbook / guests namanya beda di DB lo.
//    Ada yang namanya guestbook, ada yang guest_book, rsvp, wishes, dll.
//    Kolomnya juga bisa guest_name vs name, message vs ucapan.
//    -> guest-data v2 nyoba SEMUA nama tabel + kolom yang umum, jadi gak mentok di 1 nama.
// 4) Data memang masih kosong di DB (bukan gagal). Kalau belum ada tamu yang ditambah
//    dan belum ada ucapan masuk, wajar tampil 0. Bedain: kalau status "Terhubung ✅ + 0 tamu"
//    berarti nyambung, datanya aja yang belum ada. Kalau status "Gagal narik data ❌"
//    berarti belum nyambung.
//
// CARA PASANG:
// 1. Timpa functions/api/guest-data.js dengan BLOK 1
// 2. Jalankan SQL di BLOK 0 sekali di D1 (bikin tabel kalau belum ada)
// 3. Timpa kelola-tamu.html dengan versi terbaru (ada status koneksi)
// 4. Deploy ulang, logout, login lagi, liat status di atas dashboard:
//    ✅ Terhubung = nyambung, ❌ Gagal = klik "Lihat status koneksi", screenshot ke gue
//
// ============================================================
// BLOK 0 - SQL, JALANKAN SEKALI DI D1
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

CREATE TABLE IF NOT EXISTS guestbook (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL,
  guest_name TEXT NOT NULL,
  message TEXT NOT NULL,
  attendance TEXT DEFAULT 'Hadir',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_guestbook_invitation ON guestbook(invitation_id);

-- CEK DATA BENERAN ADA GAK (ganti slug-nya):
-- SELECT id, slug, invitation_data FROM invitations WHERE slug = 'SLUG-LO-DI-SINI';
-- SELECT COUNT(*) as jml_tamu FROM guests WHERE invitation_id = (SELECT id FROM invitations WHERE slug='SLUG-LO');
-- SELECT COUNT(*) as jml_ucapan FROM guestbook WHERE invitation_id = (SELECT id FROM invitations WHERE slug='SLUG-LO');
-- SELECT guest_name, message, attendance FROM guestbook WHERE invitation_id = (SELECT id FROM invitations WHERE slug='SLUG-LO') ORDER BY created_at DESC LIMIT 10;
*/

// ============================================================
// BLOK 1 - functions/api/guest-data.js (VERSI FIX DATA, TIMPA YANG LAMA)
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
    if (!slug || !token) return json({ success: false, message: "Slug + token wajib. Login ulang.", debug: { slug: !!slug, token: !!token } }, 400);

    // Cari undangan by slug
    const inv = await db.prepare("SELECT id, slug, invitation_data FROM invitations WHERE slug = ? LIMIT 1").bind(slug).first();
    if (!inv) return json({ success: false, message: "Undangan tidak ketemu untuk slug: " + slug, debug: { slug } }, 404);

    // Cek token (hash SHA-256, sama kayak guest-login.js)
    const hash = await sha256(token);
    const now = Math.floor(Date.now() / 1000);
    let sess = null;
    try { sess = await db.prepare("SELECT id FROM guest_sessions WHERE token_hash = ? AND invitation_id = ? AND expires_at > ? LIMIT 1").bind(hash, inv.id, now).first(); } catch(e) { sess = null; }
    if (!sess) return json({ success: false, message: "Token tidak valid / sudah kedaluwarsa. Logout lalu login lagi.", debug: { invitation_id: inv.id, slug } }, 401);

    let d = {}; try { d = JSON.parse(inv.invitation_data || "{}"); } catch {}
    const pick = (keys) => { for (const k of keys) if (d[k]) return String(d[k]); return ""; };
    const groom = pick(["groom", "groomName", "groom_name"]) || "";
    const bride = pick(["bride", "brideName", "bride_name"]) || "";

    // --- TAMU: tabel guests ---
    let guests = [];
    try { await db.prepare("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, name TEXT NOT NULL, guest_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'Belum balas', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)").run(); } catch {}
    try {
      const g = await db.prepare("SELECT id, name, guest_count, status, created_at FROM guests WHERE invitation_id = ? ORDER BY created_at DESC LIMIT 500").bind(inv.id).all();
      guests = (g.results || []).map(r => ({ id: r.id, name: r.name, detail: (r.guest_count || 1) + " orang", guest_count: r.guest_count || 1, status: r.status || "Belum balas" }));
    } catch(e) { guests = []; }

    // --- UCAPAN: coba SEMUA nama tabel + kolom yang umum ---
    let wishes = [];
    let wishSource = "none";
    const tries = [
      { table: "guestbook", cols: "id, guest_name, message, attendance, created_at" },
      { table: "guestbook", cols: "id, guest_name, message, status, created_at" },
      { table: "guest_book", cols: "id, guest_name, message, attendance, created_at" },
      { table: "rsvp", cols: "id, guest_name, message, attendance, created_at" },
      { table: "wishes", cols: "id, guest_name, message, attendance, created_at" },
    ];
    for (const t of tries) {
      try {
        const w = await db.prepare(`SELECT ${t.cols} FROM ${t.table} WHERE invitation_id = ? ORDER BY created_at DESC LIMIT 500`).bind(inv.id).all();
        const rows = w.results || [];
        // Kalau tabelnya ada tapi isinya 0, tetep catat source-nya, jangan lanjut nyoba tabel lain yang mungkin salah
        wishes = rows.map(r => ({ id: r.id, name: r.guest_name || r.name || "Tamu", message: r.message || r.ucapan || "", status: r.attendance || r.status || "Hadir", time: fmtTime(r.created_at) }));
        wishSource = t.table;
        break;
      } catch { continue; }
    }
    // Fallback: kalau guestbook nyimpen by slug, bukan invitation_id (beberapa template lama begitu)
    if (wishes.length === 0) {
      try {
        const w2 = await db.prepare("SELECT id, guest_name, message, attendance, created_at FROM guestbook WHERE slug = ? ORDER BY created_at DESC LIMIT 500").bind(slug).all();
        if ((w2.results || []).length) { wishes = (w2.results || []).map(r => ({ id: r.id, name: r.guest_name, message: r.message, status: r.attendance || "Hadir", time: fmtTime(r.created_at) })); wishSource = "guestbook-by-slug"; }
      } catch {}
    }

    return json({ success: true, slug: inv.slug, invitation_id: inv.id, groom, bride, guests, wishes, debug: { guests_count: guests.length, wishes_count: wishes.length, wish_source: wishSource } });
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
      await db.prepare("DELETE FROM guests WHERE id = ? AND invitation_id = ?").bind(String(b.id || ""), inv.id).run();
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
  return inv;
}
function fmtTime(iso) { try { const d = new Date(iso); return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" }) + " • " + d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }); } catch { return String(iso || ""); } }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
*/

// ============================================================
// CARA BEDAIN "BELUM NYAMBUNG" vs "DATA MEMANG KOSONG":
// - Status di dashboard: "✅ Terhubung • 0 tamu • 0 ucapan — datanya memang masih kosong"
//   -> NYAMBUNG, tinggal tambah tamu / tunggu ucapan masuk dari undangan.
// - Status: "❌ Gagal narik data (guest-data status 404 / 401)"
//   -> BELUM NYAMBUNG. Klik "Lihat status koneksi", screenshot isinya.
//   -> 404 = file guest-data.js belum ke-deploy. 401 = token kedaluwarsa, logout-login lagi.
// ============================================================
