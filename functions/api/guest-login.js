// SAHDONG - guest-login.js - FIX PISAH PASANGAN + JANGAN TIMPA DATA
// File: functions/api/guest-login.js - TIMPA TOTAL
// PENYEBAB CAMPUR sebelumnya: kalau nama tidak cocok, kode ambil undangan TERBARU lalu UPDATE invitation_data-nya
// dengan nama login. Jadi kalau login Iman&Iis tapi terbaru Eldy&Siti, data Eldy&Siti ketimpa jadi Iman&Iis.
// FIX INI:
// - Kalau slug dikirim (dari picker / dari dashboard), pakai slug itu SECARA KETAT, jangan cari yang lain, jangan timpa DB.
// - Kalau tidak ada slug: cari yang namanya COCOK (fuzzy). Kalau ketemu -> pakai itu.
// - Kalau TIDAK ada yang cocok -> JANGAN ambil terbaru + timpa. Balikin 404 + daftar undangan milik email itu
//   (slug + nama tersimpan + title) biar frontend tampilkan picker "Pilih Undangan".
// - TIDAK ADA LAGI UPDATE invitations di file ini.

export async function onRequest(context) {
  const { request } = context;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type" } });
  if (request.method === "GET") return json({ success: true, message: "guest-login API aktif. Pakai POST untuk login." });
  if (request.method !== "POST") return json({ success: false, message: "Method harus POST, bukan " + request.method }, 405);
  return handleLogin(context);
}
async function handleLogin(context){
  try{
    const { request, env } = context;
    const db = env.DB || env.D1 || env.sahdong_db || null;
    if(!db) return json({ success:false, message:"DB tidak ditemukan" },500);
    let b={}; try{ b=await request.json(); }catch{ return json({ success:false, message:"Format JSON tidak valid." },400); }
    const email=String(b.email||"").trim().toLowerCase();
    const groomIn=String(b.groom||"").trim();
    const brideIn=String(b.bride||"").trim();
    const slugIn=String(b.slug||"").trim();
    if(!email||!email.includes("@")) return json({ success:false, message:"Isi email dulu." },400);
    if(!groomIn||!brideIn) return json({ success:false, message:"Isi nama pengantin pria & wanita." },400);
    const user=await db.prepare("SELECT id, email, full_name FROM users WHERE LOWER(email) = ? LIMIT 1").bind(email).first();
    if(!user) return json({ success:false, message:"Email tidak terdaftar. Pakai email yang dipakai saat pesan." },404);
    const rows=await db.prepare("SELECT id, slug, title, template_code, invitation_data FROM invitations WHERE user_id = ? ORDER BY created_at DESC LIMIT 20").bind(user.id).all();
    const list=rows.results||[];
    if(!list.length) return json({ success:false, message:"Email ketemu, tapi belum ada undangan untuk email ini." },404);

    const norm=(s)=>String(s||"").toLowerCase().replace(/[^a-z0-9 ]/g," ").replace(/\s+/g," ").trim();
    const first=(s)=>norm(s).split(" ")[0]||"";
    function lev(a,b){ const m=a.length,n=b.length; if(!m) return n; if(!n) return m; const d=Array.from({length:m+1},(_,i)=>[i]); for(let j=1;j<=n;j++) d[0][j]=j; for(let i=1;i<=m;i++) for(let j=1;j<=n;j++) d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1)); return d[m][n]; }
    function matchName(input, stored){ const a=norm(input),c=norm(stored); if(!a||!c) return false; if(a===c) return true; if(first(a)&&first(a)===first(c)) return true; if(a.length>=3&&c.includes(a)) return true; if(c.length>=3&&a.includes(c)) return true; if(first(a)&&first(c)&&lev(first(a),first(c))<=2) return true; if(lev(a,c)<=2) return true; return false; }
    function findName(obj,keywords){ if(!obj||typeof obj!=="object") return ""; for(const [k,v] of Object.entries(obj)){ const lk=k.toLowerCase(); if(typeof v==="string"&&keywords.some(kw=>lk.includes(kw))) return v; if(typeof v==="object"&&v!==null){ const r=findName(v,keywords); if(r) return r; } } return ""; }
    const GROOM_KEYS=["groom","pria","male","pengantinpria","suami"];
    const BRIDE_KEYS=["bride","wanita","female","pengantinwanita","istri"];
    const parsed=list.map(inv=>{
      let d={}; try{ d=JSON.parse(inv.invitation_data||"{}"); }catch{ d={}; }
      let g=findName(d,GROOM_KEYS)||""; let br=findName(d,BRIDE_KEYS)||"";
      if((!g||!br)&&inv.title&&inv.title.includes("&")){ const parts=inv.title.split("&"); if(!g) g=parts[0].replace(/undangan/i,"").trim(); if(!br) br=(parts[1]||"").trim(); }
      return { ...inv, data:d, groomStored:g, brideStored:br };
    });
    const toOption=(p)=>({ slug:p.slug, title:p.title||"", groom_stored:p.groomStored||"", bride_stored:p.brideStored||"", label:(p.groomStored&&p.brideStored)?(p.groomStored+" & "+p.brideStored):(p.title||p.slug) });

    // 1. Kalau slug dikirim -> pakai slug itu, ketat. Jangan cari yang lain.
    if(slugIn){
      const found=parsed.find(p=>p.slug===slugIn);
      if(!found) return json({ success:false, message:"Undangan dengan slug itu tidak ditemukan untuk email ini.", need_selection:true, invitations: parsed.map(toOption) },404);
      // Tetap cek nama, tapi JANGAN timpa DB kalau beda. Kasih warning saja.
      const nameMismatch = !(matchName(groomIn, found.groomStored) && matchName(brideIn, found.brideStored));
      return await issueToken(db, found, { email, groomIn, brideIn, nameMismatch });
    }

    // 2. Tanpa slug -> cari yang namanya cocok
    let found = parsed.find(p=>matchName(groomIn,p.groomStored)&&matchName(brideIn,p.brideStored)) || null;
    if(found) return await issueToken(db, found, { email, groomIn, brideIn, nameMismatch:false });

    // 3. TIDAK ADA YANG COCOK -> JANGAN ambil terbaru + timpa. Balikin daftar untuk dipilih.
    return json({ success:false, message:"Nama pengantin tidak cocok dengan undangan mana pun untuk email ini. Pilih undangan yang benar di bawah.", need_selection:true, invitations: parsed.map(toOption), hint:"Cek ejaan nama. Kalau undangan Eldy & Siti dan Iman & Iis sama-sama pakai email ini, pastikan pilih yang benar." },404);
  }catch(e){ return json({ success:false, message:"Guest login error: "+(e?.message||"unknown") },500); }
}
async function issueToken(db, found, { email, groomIn, brideIn, nameMismatch }){
  await db.prepare("CREATE TABLE IF NOT EXISTS guest_sessions (id TEXT PRIMARY KEY, invitation_id TEXT NOT NULL, token_hash TEXT NOT NULL, email TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))").run().catch(()=>{});
  const token=crypto.randomUUID()+"-"+crypto.randomUUID().slice(0,8);
  const tokenHash=await sha256(token);
  const expiresAt=Math.floor(Date.now()/1000)+30*24*60*60;
  await db.prepare("INSERT INTO guest_sessions (id, invitation_id, token_hash, email, expires_at) VALUES (?,?,?,?,?)").bind(crypto.randomUUID(), found.id, tokenHash, email, expiresAt).run();
  return json({ success:true, message: nameMismatch ? "Login berhasil untuk undangan yang dipilih. Catatan: nama yang diketik beda dengan yang tersimpan, data di DB TIDAK diubah." : "Login berhasil.", slug: found.slug, invitation_id: found.id, template_code: found.template_code, title: found.title||"", groom: found.groomStored||groomIn, bride: found.brideStored||brideIn, groom_input: groomIn, bride_input: brideIn, stored_groom: found.groomStored||"(kosong di DB)", stored_bride: found.brideStored||"(kosong di DB)", name_mismatch: !!nameMismatch, email, token });
}
function json(data,status=200){ return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}}); }
async function sha256(s){ const h=await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return Array.from(new Uint8Array(h)).map(b=>b.toString(16).padStart(2,"0")).join(""); }
