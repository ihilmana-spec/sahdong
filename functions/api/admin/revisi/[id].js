// functions/api/admin/revisi/[id].js
// PATCH /api/admin/revisi/:id

async function hashToken2(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getCookie2(request) {
  const c = request.headers.get("Cookie") || "";
  const m = c.match(/(?:^|;\s*)sahdong_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
async function requireAdmin2(request, env) {
  const token = getCookie2(request);
  if (!token) return null;
  const hash = await hashToken2(token);
  let sess = null;
  try { sess = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {}
  if (!sess) { try { sess = await env.DB.prepare("SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {} }
  if (!sess) return null;
  const user = await env.DB.prepare("SELECT id, email, role FROM users WHERE id = ? LIMIT 1").bind(sess.user_id).first();
  if (!user || String(user.role || "").toLowerCase() !== "admin") return null;
  return user;
}
function json2(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }); }
export async function onRequestPatch(context) {
  const { request, env, params } = context;
  const admin = await requireAdmin2(request, env);
  if (!admin) return json2({ success: false, message: "Unauthorized" }, 401);
  const id = params?.id;
  let body = {};
  try { body = await request.json(); } catch {}
  const status = String(body.status || "").toLowerCase();
  const allowed = ["pending", "proses", "diproses", "selesai", "done", "completed", "ditolak", "rejected"];
  if (!id || !allowed.includes(status)) return json2({ success: false, message: "ID / status tidak valid" }, 400);
  const finalStatus = status === "diproses" ? "proses" : (status === "done" || status === "completed" ? "selesai" : (status === "ditolak" ? "rejected" : status));
  try {
    await env.DB.prepare("UPDATE revision_requests SET status = ?, updated_at = datetime('now') WHERE id = ?").bind(finalStatus, id).run();
    return json2({ success: true, message: "Status revisi diupdate", data: { id, status: finalStatus } });
  } catch (e) { return json2({ success: false, message: "Tabel revision_requests belum ada / gagal update: " + e.message }, 500); }
}
export async function onRequestOptions() { return new Response(null, { status: 204 }); }
