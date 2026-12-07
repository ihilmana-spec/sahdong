// SAHDONG - guest-data.js - FIX 405 + FIX Komen 0 padahal udah ada yang komen
// FIX: Query SEMUA undangan milik user yang sama, bukan cuma slug login.
// Kalau tamu komen di slug lama (-1) tapi kelola-tamu login ke slug baru (-2), komen tetep kebaca.
// File: functions/api/guest-data.js - TIMPA TOTAL

export async function onRequest(context) {
  const { request } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method === "GET") return handleGet(context);
  if (request.method === "POST") return handlePost(context);
  return new Response(JSON.stringify({ success: false, message: "Method harus GET / POST" }), { status: 405, headers: { "Content-Type": "application/json" } });
}

async function handleGet(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    const url = new URL(request.url);
    const slug = url.searchParams.get("slug") || "";
    const token = url.searchParams.get("token") || "";
    if (!slug || !token) return json({ success: false, message: "Slug + token wajib. Login ulang.", debug: { slug: !!slug, token: !!token } }, 400);

    // Cari undangan by slug
    const inv = await db.prepare("SELECT id, slug, user_id, invitation_data FROM invitations WHERE slug = ? LIMIT 1").bind(slug).first();
    if (!inv) return json({ success: false, message: "Undangan tidak ketemu untuk slug: " + slug, debug: { slug } }, 404);

    // Cek token
    const hash = await sha256(token);
    const now = Math.floor(Date.now() / 1000);
    let sess = null;
    try { sess = await db.prepare("SELECT id FROM guest_sessions WHERE token_hash = ? AND invitation_id = ? AND expires_at > ? LIMIT 1").bind(hash, inv.id, now).first(); } catch(e) { sess = null; }
    if (!sess) return json({ success: false, message: "Token tidak valid / sudah kedaluwarsa. Logout lalu login lagi.", debug: { invitation_id: inv.id, slug } }, 401);

    let d = {}; try { d = JSON.parse(inv.invitation_data || "{}"); } catch {}
    const pick = (keys) => { for (const k of keys) if (d[k]) return String(d[k]); return ""; };
    const groom = pick(["groom", "groomName", "groom_name"]) || "";
    const bride = pick(["bride", "brideName", "bride_name"]) || "";

    // FIX UTAMA: Cari SEMUA undangan milik user yang sama (bukan cuma slug ini)
    // Kasus lo: kelola-tamu login ke slug iman-hilmana-iis-liani-2, tapi tamu komen di slug iman-hilmana-iis-liani / -1
    // Kalau cuma query invitation_id = id-nya -2, komen di -1 gak akan kebaca -> 0 ucapan padahal udah ada yang komen.
    let allInvs = [inv];
    let allSlugs = [inv.slug];
    try {
      const r = await db.prepare("SELECT id, slug FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(inv.user_id).all();
      if ((r.results || []).length) { allInvs = r.results; allSlugs = r.results.map(x => x.slug); }
    } catch {}
    const allIds = allInvs.map(x => x.id);
    const placeholders = allIds.map(() => "?").join(",");

    // --- TAMU: dari SEMUA undangan user itu ---
    let guests = [];
    try { await db.prepare("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, name TEXT NOT NULL, guest_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'Belum balas', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)").run(); } catch {}
    try {
      const g = await db.prepare(`SELECT id, invitation_id, name, guest_count, status, created_at FROM guests WHERE invitation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 500`).bind(...allIds).all();
      guests = (g.results || []).map(r => ({ id: r.id, invitation_id: r.invitation_id, name: r.name, detail: (r.guest_count || 1) + " orang", guest_count: r.guest_count || 1, status: r.status || "Belum balas" }));
    } catch(e) { guests = []; }

    // --- UCAPAN: dari SEMUA undangan user itu, tanpa filter status (biar pending juga kebaca) ---
    // Pakai SELECT * biar gak gagal kalau kolom attendance belum ada / namanya beda
    let wishes = [];
    let wishSource = "none";
    let wishDebug = {};
    try {
      const w = await db.prepare(`SELECT * FROM guestbook WHERE invitation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 500`).bind(...allIds).all();
      const rows = w.results || [];
      wishes = rows.map(r => ({
        id: r.id,
        invitation_id: r.invitation_id,
        name: r.guest_name || r.name || "Tamu",
        message: r.message || r.ucapan || "",
        status: normalizeAttendance(r.attendance || r.status),
        // Simpan status asli guestbook biar ketahuan pending / approved
        guestbook_status: r.status || "",
        time: fmtTime(r.created_at)
      }));
      wishSource = "guestbook (semua undangan user)";
      wishDebug = { total_rows_in_guestbook_for_user: rows.length };
      // Hitung per slug biar ketahuan komennya numpuk di slug mana
      const perSlug = {};
      const idToSlug = {}; allInvs.forEach(x => idToSlug[x.id] = x.slug);
      rows.forEach(r => { const s = idToSlug[r.invitation_id] || r.invitation_id; perSlug[s] = (perSlug[s] || 0) + 1; });
      wishDebug.per_slug = perSlug;
    } catch(e) {
      wishDebug.error = String(e?.message || e);
      // Fallback lama: coba tabel lain satu-satu
      const tries = [
        { table: "guest_book", cols: "id, guest_name, message, attendance, created_at" },
        { table: "rsvp", cols: "id, guest_name, message, attendance, created_at" },
        { table: "wishes", cols: "id, guest_name, message, attendance, created_at" },
      ];
      for (const t of tries) {
        try {
          const w = await db.prepare(`SELECT ${t.cols} FROM ${t.table} WHERE invitation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 500`).bind(...allIds).all();
          wishes = (w.results || []).map(r => ({ id: r.id, name: r.guest_name || "Tamu", message: r.message || "", status: normalizeAttendance(r.attendance), time: fmtTime(r.created_at) }));
          wishSource = t.table;
          break;
        } catch { continue; }
      }
    }

    // Fallback: kalau guestbook nyimpen by slug (bukan invitation_id)
    if (wishes.length === 0) {
      try {
        const ph2 = allSlugs.map(() => "?").join(",");
        const w2 = await db.prepare(`SELECT * FROM guestbook WHERE slug IN (${ph2}) ORDER BY created_at DESC LIMIT 500`).bind(...allSlugs).all();
        if ((w2.results || []).length) {
          wishes = (w2.results || []).map(r => ({ id: r.id, name: r.guest_name || "Tamu", message: r.message || "", status: normalizeAttendance(r.attendance), time: fmtTime(r.created_at) }));
          wishSource = "guestbook-by-slug";
        }
      } catch {}
    }

    const rsvp_hadir = wishes.filter(w=>w.status==='Hadir').length;
    const rsvp_tidak = wishes.filter(w=>w.status==='Tidak Hadir').length;
    const rsvp_belum = wishes.filter(w=>w.status==='Belum Membalas').length;
    return json({ success: true, slug: inv.slug, invitation_id: inv.id, groom, bride, guests, wishes, rsvp_summary: { hadir: rsvp_hadir, tidak_hadir: rsvp_tidak, belum_membalas: rsvp_belum, total_ucapan: wishes.length }, debug: { guests_count: guests.length, wishes_count: wishes.length, wish_source: wishSource, login_slug: inv.slug, all_slugs_for_this_user: allSlugs, all_invitation_ids: allIds, wish_debug: wishDebug } });
  } catch (e) { return json({ success: false, message: "Guest data error: " + (e?.message || "unknown") }, 500); }
}

async function handlePost(context) {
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
function normalizeAttendance(v){
  const s = String(v||'').trim().toLowerCase();
  if(s==='hadir' || s==='ya' || s==='yes' || s==='akan hadir') return 'Hadir';
  if(s==='tidak hadir' || s==='tidakhadir' || s==='tidak' || s==='no' || s==='tidak bisa' || s==='berhalangan' || s==='tidak dapat hadir') return 'Tidak Hadir';
  if(s==='belum balas' || s==='belum' || s==='ragu' || s==='mungkin' || s==='maybe') return 'Belum Membalas';
  // status guestbook seperti approved / pending BUKAN status kehadiran -> jangan dipakai
  if(s==='approved' || s==='pending' || s==='rejected' || s==='') return 'Hadir';
  return 'Hadir';
}
function fmtTime(iso) { try { const d = new Date(iso); return d.toLocaleDateString("id-ID", { day: "numeric", month: "short" }) + " • " + d.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" }); } catch { return String(iso || ""); } }
function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
