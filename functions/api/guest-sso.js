// SAHDONG - guest-sso.js - SSO Dashboard -> Kelola Tamu (SATU FITUR TAMU)
// File: functions/api/guest-sso.js - FILE BARU
// Cara pakai:
//   Dari Dashboard (udah login, cookie sahdong_session aktif):
//     GET /api/guest-sso?slug=iman-hilmana-iis-liani-2  (credentials: same-origin)
//   -> Balikin { success:true, slug, invitation_id, groom, bride, email, token }
//   -> Token ini SAMA formatnya kayak /api/guest-login, langsung bisa dipakai ke /api/guest-data
//   Dari luar Dashboard (tanpa cookie dashboard):
//     -> 401, Kelola Tamu wajib tampilkan form login (email + nama pengantin)

export async function onRequest(context) {
  const { request } = context;
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
  }
  if (request.method !== "GET" && request.method !== "POST") {
    return json({ success: false, message: "Method harus GET atau POST." }, 405);
  }
  return handleSso(context);
}

async function handleSso(context) {
  try {
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if (!db) return json({ success: false, message: "DB tidak ditemukan" }, 500);

    // 1. Baca cookie dashboard — pola SAMA kayak /api/me, /api/dashboard, /api/admin
    const cookieHeader = request.headers.get("Cookie") || "";
    let token = "";
    for (const part of cookieHeader.split(";")) {
      const i = part.indexOf("=");
      if (i === -1) continue;
      const name = part.slice(0, i).trim();
      const val = part.slice(i + 1).trim();
      if (name === "sahdong_session") { token = decodeURIComponent(val); break; }
    }
    // Fallback: nama cookie lain yang pernah dipakai
    if (!token) {
      for (const n of ["session", "sahdong_token", "token"]) {
        const m = cookieHeader.match(new RegExp("(?:^|;\\s*)" + n + "=([^;]+)"));
        if (m) { token = decodeURIComponent(m[1]); break; }
      }
    }
    if (!token) return json({ success: false, message: "Sesi dashboard tidak ditemukan. Silakan login di dashboard dulu." }, 401);

    const tokenHash = await sha256(token);
    let session = null;
    try {
      session = await db.prepare(
        `SELECT sessions.user_id, users.id AS uid, users.email, users.full_name, users.role
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ? LIMIT 1`
      ).bind(tokenHash, Math.floor(Date.now() / 1000)).first();
    } catch {}
    if (!session) {
      try {
        session = await db.prepare(
          `SELECT user_sessions.user_id, users.id AS uid, users.email, users.full_name, users.role
           FROM user_sessions JOIN users ON users.id = user_sessions.user_id
           WHERE user_sessions.token_hash = ? AND user_sessions.expires_at > ? LIMIT 1`
        ).bind(tokenHash, Math.floor(Date.now() / 1000)).first();
      } catch {}
    }
    if (!session) return json({ success: false, message: "Sesi dashboard sudah berakhir. Silakan login di dashboard lagi." }, 401);
    if (session.status && String(session.status).toLowerCase() !== "active") {
      return json({ success: false, message: "Sesi dashboard tidak aktif." }, 401);
    }

    const userId = session.user_id || session.uid;
    const email = String(session.email || "").toLowerCase();

    // 2. Slug yang diminta (boleh kosong -> ambil undangan terbaru user itu)
    let slugReq = "";
    try {
      const url = new URL(request.url);
      slugReq = String(url.searchParams.get("slug") || "").trim();
      if (request.method === "POST") {
        const b = await request.json().catch(() => ({}));
        if (b && b.slug) slugReq = String(b.slug).trim();
      }
    } catch {}

    let inv = null;
    if (slugReq) {
      inv = await db.prepare("SELECT id, slug, title, template_code, invitation_data FROM invitations WHERE slug = ? AND user_id = ? LIMIT 1").bind(slugReq, userId).first().catch(() => null);
      if (!inv) return json({ success: false, message: "Undangan tidak ditemukan untuk akun ini." }, 404);
    } else {
      // TANPA SLUG: kalau user punya 2 pasangan beda (Eldy&Siti + Iman&Iis), JANGAN auto-pilih terbaru -> bisa kecampur.
      // Balikin daftar biar dashboard / kelola-tamu tampilkan picker. Kalau cuma 1 pasangan (walau banyak versi -1/-2), ambil versi terbaru dari pasangan itu.
      const all = await db.prepare("SELECT id, slug, title, template_code, invitation_data FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(userId).all().catch(()=>({results:[]}));
      const list = all.results || [];
      if (!list.length) return json({ success: false, message: "Belum ada undangan untuk akun ini." }, 404);
      if (list.length === 1) { inv = list[0]; }
      else {
        // Kelompokkan by base slug + nama pasangan. Kalau hanya 1 kelompok -> ambil terbaru dari kelompok itu.
        const normN = (s)=>String(s||"").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
        const baseOf = (s)=>String(s||"").toLowerCase().replace(/-\d+$/,"");
        const groups = new Map();
        for (const it of list) {
          let dd={}; try{ dd=JSON.parse(it.invitation_data||"{}"); }catch{ dd={}; }
          let gg="", bb="";
          const findN=(o,keys)=>{ if(!o||typeof o!=="object") return ""; for(const [k,v] of Object.entries(o)){ const lk=k.toLowerCase(); if(typeof v==="string"&&keys.some(kw=>lk.includes(kw))) return v; if(typeof v==="object"&&v!==null){ const r=findN(v,keys); if(r) return r; } } return ""; };
          gg=findN(dd,["groom","pria","male"]); bb=findN(dd,["bride","wanita","female"]);
          if((!gg||!bb)&&it.title&&it.title.includes("&")){ const pp=it.title.split("&"); if(!gg) gg=pp[0].replace(/undangan/i,"").trim(); if(!bb) bb=(pp[1]||"").trim(); }
          const key = baseOf(it.slug) + "|" + normN(gg) + "|" + normN(bb);
          if(!groups.has(key)) groups.set(key, []);
          groups.get(key).push(it);
        }
        if (groups.size === 1) { inv = list[0]; }
        else {
          // Lebih dari 1 pasangan beda -> minta pilih
          const opts = list.map(it=>{
            let dd={}; try{ dd=JSON.parse(it.invitation_data||"{}"); }catch{ dd={}; }
            return { slug: it.slug, title: it.title||"", label: it.title||it.slug };
          });
          return json({ success:false, message:"Akun ini punya lebih dari 1 undangan (pasangan berbeda). Pilih undangan di dashboard dulu.", need_selection:true, invitations: opts }, 409);
        }
      }
    }

    // 3. Ambil nama pengantin dari invitation_data (biar Kelola Tamu bisa tampil tanpa ketik ulang)
    let d = {};
    try { d = JSON.parse(inv.invitation_data || "{}"); } catch { d = {}; }
    function findName(obj, keywords) {
      if (!obj || typeof obj !== "object") return "";
      for (const [k, v] of Object.entries(obj)) {
        const lk = k.toLowerCase();
        if (typeof v === "string" && keywords.some(kw => lk.includes(kw))) return v;
        if (typeof v === "object" && v !== null) { const r = findName(v, keywords); if (r) return r; }
      }
      return "";
    }
    let groom = findName(d, ["groom", "pria", "male", "pengantinpria", "suami"]) || "";
    let bride = findName(d, ["bride", "wanita", "female", "pengantinwanita", "istri"]) || "";
    if ((!groom || !bride) && inv.title && inv.title.includes("&")) {
      const parts = inv.title.split("&");
      if (!groom) groom = parts[0].replace(/undangan/i, "").trim();
      if (!bride) bride = (parts[1] || "").trim();
    }
    // Fallback: pakai nama akun / email biar Kelola Tamu tetap bisa buka (guest-login juga toleran nama)
    if (!groom) groom = session.full_name || "Mempelai Pria";
    if (!bride) bride = session.full_name || "Mempelai Wanita";

    // 4. Bikin token Kelola Tamu (SAMA kayak guest-login) — simpan hash di guest_sessions
    await db.prepare("CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, token_hash TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run().catch(() => {});
    const guestToken = crypto.randomUUID() + "-" + crypto.randomUUID().slice(0, 8);
    const guestHash = await sha256(guestToken);
    const expiresAt = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    await db.prepare("INSERT INTO guest_sessions (id, invitation_id, token_hash, email, expires_at) VALUES (?,?,?,?,?)")
      .bind(crypto.randomUUID(), inv.id, guestHash, email, expiresAt).run();

    return json({
      success: true,
      message: "SSO berhasil.",
      slug: inv.slug, invitation_id: inv.id, template_code: inv.template_code,
      groom, bride, email, token: guestToken,
      from: "dashboard"
    });
  } catch (e) {
    return json({ success: false, message: "SSO gagal: " + (e?.message || "unknown") }, 500);
  }
}

function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join(""); }
