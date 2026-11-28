// functions/api/admin/dashboard.js
// GET /api/admin/dashboard

// ------------------------------------------------------------
// GET /api/admin/dashboard -> Jumlah Pelanggan, Undangan Aktif, Estimasi Pendapatan, Revisi, Pelanggan
// ------------------------------------------------------------
async function hashToken(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getSessionCookie(request) {
  const c = request.headers.get("Cookie") || "";
  const m = c.match(/(?:^|;\s*)sahdong_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
async function requireAdmin(request, env) {
  const token = getSessionCookie(request);
  if (!token) return null;
  const hash = await hashToken(token);
  // Coba 2 nama tabel session yang umum dipakai di project ini
  let sess = null;
  try { sess = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {}
  if (!sess) { try { sess = await env.DB.prepare("SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {} }
  if (!sess) return null;
  const user = await env.DB.prepare("SELECT id, email, full_name, name, role FROM users WHERE id = ? LIMIT 1").bind(sess.user_id).first();
  if (!user) return null;
  if (String(user.role || "").toLowerCase() !== "admin") return null;
  return user;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
export async function onRequestGet(context) {
  const { request, env } = context;
  const admin = await requireAdmin(request, env);
  if (!admin) return json({ success: false, message: "Unauthorized - admin only" }, 401);
  try {
    // Jumlah Pelanggan (role customer / bukan admin)
    let jumlahPelanggan = 0;
    try { const r = await env.DB.prepare("SELECT COUNT(*) AS c FROM users WHERE role IS NULL OR LOWER(role) != 'admin'").first(); jumlahPelanggan = r?.c || 0; } catch {}
    // Jumlah Undangan Aktif
    let undanganAktif = 0;
    try { const r = await env.DB.prepare("SELECT COUNT(*) AS c FROM invitations WHERE status IN ('active','published')").first(); undanganAktif = r?.c || 0; } catch {}
    // Estimasi Pendapatan: pesanan lunas (paid/success) + bypass offline (source offline)
    let estimasi = 0;
    try {
      const r = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM orders WHERE payment_status IN ('paid','success','completed')").first();
      estimasi = Number(r?.total || 0);
    } catch {
      try { const r2 = await env.DB.prepare("SELECT COALESCE(SUM(total_amount),0) AS total FROM orders WHERE status IN ('paid','success','completed')").first(); estimasi = Number(r2?.total || 0); } catch {}
    }
    // Revisi - kalau tabel belum ada, balikin []
    let revisi = [];
    try {
      const q = await env.DB.prepare("SELECT * FROM revision_requests ORDER BY created_at DESC LIMIT 50").all();
      revisi = q.results || [];
    } catch { revisi = []; }
    // Pelanggan - 100 terbaru
    let customers = [];
    try {
      const q = await env.DB.prepare("SELECT id, email, full_name, name, created_at FROM users WHERE role IS NULL OR LOWER(role) != 'admin' ORDER BY created_at DESC LIMIT 100").all();
      customers = (q.results || []).map(u => ({ id: u.id, email: u.email, full_name: u.full_name || u.name || "", name: u.name || u.full_name || "", created_at: u.created_at, total_invitations: 0, status: "aktif" }));
      // Hitung undangan per pelanggan (best-effort, jangan gagalkan dashboard)
      for (const c of customers) {
        try { const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM invitations WHERE owner_id = ?").bind(c.id).first(); c.total_invitations = r?.n || 0; } catch {}
        try { const r2 = await env.DB.prepare("SELECT COUNT(*) AS n FROM invitations WHERE user_id = ?").bind(c.id).first(); if (!c.total_invitations) c.total_invitations = r2?.n || 0; } catch {}
      }
    } catch {}
    return json({ success: true, data: { user: admin, summary: { jumlah_pelanggan: jumlahPelanggan, total_customers: jumlahPelanggan, undangan_aktif: undanganAktif, active_invitations: undanganAktif, estimasi_pendapatan: estimasi, estimated_revenue: estimasi, total_revenue: estimasi }, revisi, revision_requests: revisi, customers, pelanggan: customers } });
  } catch (e) {
    return json({ success: false, message: "Gagal memuat dashboard admin: " + e.message }, 500);
  }
}

// ------------------------------------------------------------
// PATCH /api/admin/revisi/:id -> { status: "proses" | "selesai" }
// ------------------------------------------------------------
