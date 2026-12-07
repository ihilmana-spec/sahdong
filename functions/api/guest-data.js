// SAHDONG - guest-data.js - FIX PISAH PASANGAN (Eldy&Siti vs Iman&Iis jangan kecampur)
// File: functions/api/guest-data.js - TIMPA TOTAL
// PENYEBAB CAMPUR sebelumnya: versi FIX-ALL-SLUGS query SEMUA undangan milik user yang sama.
// Kalau 1 email punya 2 pasangan beda (Eldy&Siti + Iman&Iis), tamu + ucapan kedua pasangan kegabung jadi 1.
// FIX INI: hanya gabung undangan yang PASANGAN-NYA SAMA.
// - Slug yang sama persis, ATAU
// - Slug base sama (iman-hilmana-iis-liani, -1, -2 -> base sama) -> ini versi revisi undangan yang sama, tetap digabung biar komen di slug lama tetap kebaca
// - ATAU nama mempelai (groom+bride) yang dinormalisasi sama persis
// Pasangan beda (base slug beda DAN nama beda) -> TIDAK digabung.

export async function onRequest(context) {
  const { request } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (request.method === "GET") return handleGet(context);
  if (request.method === "POST") return handlePost(context);
  return new Response(JSON.stringify({ success: false, message: "Method harus GET / POST" }), { status: 405, headers: { "Content-Type": "application/json" } });
}

function baseSlug(slug){ return String(slug||"").trim().toLowerCase().replace(/-\d+$/, ""); }
function normName(s){ return String(s||"").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim(); }
function findNameDeep(obj, keywords){
  if(!obj || typeof obj!=="object") return "";
  for(const [k,v] of Object.entries(obj)){
    const lk=k.toLowerCase();
    if(typeof v==="string" && keywords.some(kw=>lk.includes(kw))) return v;
    if(typeof v==="object" && v!==null){ const r=findNameDeep(v,keywords); if(r) return r; }
  }
  return "";
}
function coupleOf(inv){
  let d={}; try{ d=JSON.parse(inv.invitation_data||"{}"); }catch{ d={}; }
  let g = findNameDeep(d, ["groom","pria","male","pengantinpria","suami"]) || "";
  let b = findNameDeep(d, ["bride","wanita","female","pengantinwanita","istri"]) || "";
  if((!g||!b) && inv.title && inv.title.includes("&")){
    const parts=inv.title.split("&");
    if(!g) g=parts[0].replace(/undangan/i,"").trim();
    if(!b) b=(parts[1]||"").trim();
  }
  return { groom:g, bride:b, groomNorm:normName(g), brideNorm:normName(b), base: baseSlug(inv.slug) };
}
function sameCouple(a, b){
  // a = undangan login, b = undangan kandidat
  if(!a || !b) return false;
  if(a.id===b.id) return true;
  if(a.base && b.base && a.base===b.base) return true;
  // Nama kedua mempelai sama persis (normalisasi) -> pasangan sama, walau slug beda total
  if(a.groomNorm && a.brideNorm && b.groomNorm && b.brideNorm && a.groomNorm===b.groomNorm && a.brideNorm===b.brideNorm) return true;
  return false;
}

async function handleGet(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    const url = new URL(request.url);
    const slug = url.searchParams.get("slug") || "";
    const token = url.searchParams.get("token") || "";
    if (!slug || !token) return json({ success: false, message: "Slug + token wajib. Login ulang." }, 400);

    const inv = await db.prepare("SELECT id, slug, title, user_id, invitation_data FROM invitations WHERE slug = ? LIMIT 1").bind(slug).first();
    if (!inv) return json({ success: false, message: "Undangan tidak ketemu untuk slug: " + slug }, 404);

    const hash = await sha256(token);
    const now = Math.floor(Date.now() / 1000);
    let sess = null;
    try { sess = await db.prepare("SELECT id FROM guest_sessions WHERE token_hash = ? AND invitation_id = ? AND expires_at > ? LIMIT 1").bind(hash, inv.id, now).first(); } catch {}
    if (!sess) return json({ success: false, message: "Token tidak valid / sudah kedaluwarsa. Logout lalu login lagi." }, 401);

    const loginCouple = coupleOf(inv);
    const groom = loginCouple.groom || "";
    const bride = loginCouple.bride || "";

    // Ambil semua undangan user, lalu SARING hanya yang pasangan-nya SAMA
    let allInvs = [inv];
    try {
      const r = await db.prepare("SELECT id, slug, title, invitation_data FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(inv.user_id).all();
      const rows = r.results || [];
      if(rows.length){
        allInvs = rows.filter(cand => sameCouple(loginCouple, coupleOf(cand)));
        if(!allInvs.length) allInvs=[inv];
      }
    } catch {}
    const allIds = allInvs.map(x=>x.id);
    const allSlugs = allInvs.map(x=>x.slug);
    const placeholders = allIds.map(()=>"?").join(",");

    let guests = [];
    try { await db.prepare("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, name TEXT NOT NULL, guest_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'Belum balas', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)").run(); } catch {}
    try {
      const g = await db.prepare(`SELECT id, invitation_id, name, guest_count, status, created_at FROM guests WHERE invitation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 500`).bind(...allIds).all();
      guests = (g.results || []).map(r => ({ id: r.id, invitation_id: r.invitation_id, name: r.name, detail: (r.guest_count || 1) + " orang", guest_count: r.guest_count || 1, status: r.status || "Belum balas" }));
    } catch { guests = []; }

    let wishes = [];
    let wishSource = "none";
    try {
      const w = await db.prepare(`SELECT * FROM guestbook WHERE invitation_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 500`).bind(...allIds).all();
      const rows = w.results || [];
      wishes = rows.map(r => ({ id: r.id, invitation_id: r.invitation_id, name: r.guest_name || r.name || "Tamu", message: r.message || r.ucapan || "", status: normalizeAttendance(r.attendance || r.status), guestbook_status: r.status || "", time: fmtTime(r.created_at) }));
      wishSource = "guestbook (hanya pasangan yang sama)";
    } catch {}
    if (wishes.length === 0) {
      try {
        const ph2 = allSlugs.map(()=>"?").join(",");
        const w2 = await db.prepare(`SELECT * FROM guestbook WHERE slug IN (${ph2}) ORDER BY created_at DESC LIMIT 500`).bind(...allSlugs).all();
        if((w2.results||[]).length){ wishes = (w2.results||[]).map(r=>({ id:r.id, name:r.guest_name||"Tamu", message:r.message||"", status: normalizeAttendance(r.attendance), time: fmtTime(r.created_at) })); wishSource="guestbook-by-slug (pasangan sama)"; }
      } catch {}
    }

    const rsvp_hadir = wishes.filter(w=>w.status==='Hadir').length;
    const rsvp_tidak = wishes.filter(w=>w.status==='Tidak Hadir').length;
    return json({ success: true, slug: inv.slug, invitation_id: inv.id, groom, bride, title: inv.title || "", guests, wishes, rsvp_summary: { hadir: rsvp_hadir, tidak_hadir: rsvp_tidak, total_ucapan: wishes.length }, debug: { guests_count: guests.length, wishes_count: wishes.length, wish_source: wishSource, login_slug: inv.slug, merged_slugs_same_couple: allSlugs } });
  } catch(e){ return json({ success: false, message: "Guest data error: " + (e?.message||"unknown") }, 500); }
}

async function handlePost(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);
    let b={}; try{ b=await request.json(); }catch{ return json({ success:false, message:"Format JSON tidak valid." },400); }
    const inv = await checkToken(db, b.slug||"", b.token||"");
    if(!inv) return json({ success:false, message:"Token tidak valid. Login lagi." },401);
    const action = String(b.action||"");
    if(action==="add_guest"){
      const name=String(b.name||"").trim().slice(0,80);
      const count=Math.max(1,Math.min(50,Number(b.guest_count||b.count||1)||1));
      if(!name) return json({ success:false, message:"Nama tamu wajib diisi." },400);
      await db.prepare("CREATE TABLE IF NOT EXISTS guests (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, name TEXT NOT NULL, guest_count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'Belum balas', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT)").run().catch(()=>{});
      await db.prepare("INSERT INTO guests (id, invitation_id, name, guest_count, status, created_at) VALUES (?,?,?,?, 'Belum balas', datetime('now'))").bind(crypto.randomUUID(), inv.id, name, count).run();
      return json({ success:true, message:"Tamu ditambah." });
    }
    if(action==="update_status"){
      const id=String(b.id||""); const status=String(b.status||"");
      if(!["Hadir","Belum balas","Tidak hadir"].includes(status)) return json({ success:false, message:"Status tidak valid." },400);
      const r=await db.prepare("UPDATE guests SET status = ?, updated_at = datetime('now') WHERE id = ? AND invitation_id = ?").bind(status, id, inv.id).run();
      if(!r.meta || r.meta.changes!==1) return json({ success:false, message:"Tamu tidak ketemu." },404);
      return json({ success:true, message:"Status diupdate." });
    }
    if(action==="delete_guest"){
      await db.prepare("DELETE FROM guests WHERE id = ? AND invitation_id = ?").bind(String(b.id||""), inv.id).run();
      return json({ success:true, message:"Tamu dihapus." });
    }
    return json({ success:false, message:"Action tidak dikenal." },400);
  } catch(e){ return json({ success:false, message:"Guest data error: "+(e?.message||"unknown") },500); }
}

async function checkToken(db, slug, token){
  if(!slug||!token) return null;
  const inv = await db.prepare("SELECT id, slug, invitation_data FROM invitations WHERE slug = ? LIMIT 1").bind(slug).first();
  if(!inv) return null;
  const hash=await sha256(token);
  const now=Math.floor(Date.now()/1000);
  const sess=await db.prepare("SELECT id FROM guest_sessions WHERE token_hash = ? AND invitation_id = ? AND expires_at > ? LIMIT 1").bind(hash, inv.id, now).first();
  if(!sess) return null;
  return inv;
}
function normalizeAttendance(v){
  const s=String(v||'').trim().toLowerCase();
  if(s==='hadir'||s==='ya'||s==='yes'||s==='akan hadir') return 'Hadir';
  if(s==='tidak hadir'||s==='tidakhadir'||s==='tidak'||s==='no'||s==='tidak bisa'||s==='berhalangan'||s==='tidak dapat hadir') return 'Tidak Hadir';
  if(s==='belum balas'||s==='belum'||s==='ragu'||s==='mungkin'||s==='maybe') return 'Belum Membalas';
  if(s==='approved'||s==='pending'||s==='rejected'||s==='') return 'Hadir';
  return 'Hadir';
}
function fmtTime(iso){ try{ const d=new Date(iso); return d.toLocaleDateString("id-ID",{day:"numeric",month:"short"})+" • "+d.toLocaleTimeString("id-ID",{hour:"2-digit",minute:"2-digit"}); }catch{ return String(iso||""); } }
function json(data,status=200){ return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}}); }
async function sha256(s){ const h=await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,"0")).join(""); }
