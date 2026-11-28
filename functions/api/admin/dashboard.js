// functions/api/admin/dashboard.js
// GET /api/admin/dashboard - ANTI-CRASH v2 (tidak pernah throw 1101)

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

function getDB(env) {
  return env.DB || env.D1 || env.sahdong_db || env.sahdong_db_prod || env.SAHDONG_DB || null;
}

async function hashToken(token) {
  try {
    const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
  } catch { return token; }
}

function getSessionCookie(request) {
  const c = request.headers.get("Cookie") || "";
  const names = ["sahdong_session", "session", "sahdong_token", "token", "auth", "sahdong-session"];
  for (const n of names) {
    const m = c.match(new RegExp("(?:^|;\\s*)" + n + "=([^;]+)"));
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}

async function safeFirst(db, sql, binds = []) {
  if (!db) return null;
  try {
    let q = db.prepare(sql);
    if (binds.length) q = q.bind(...binds);
    return await q.first();
  } catch (e) { return null; }
}

async function safeAll(db, sql, binds = []) {
  if (!db) return [];
  try {
    let q = db.prepare(sql);
    if (binds.length) q = q.bind(...binds);
    const r = await q.all();
    return r?.results || [];
  } catch (e) { return []; }
}

async function requireAdmin(request, env) {
  try {
    const db = getDB(env);
    if (!db) return null;
    const token = getSessionCookie(request);
    if (!token) return null;
    const hash = await hashToken(token);

    // Coba semua kemungkinan tabel + kolom session
    let sess = null;
    const tries = [
      ["SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1", [hash]],
      ["SELECT user_id FROM sessions WHERE token = ? LIMIT 1", [token]],
      ["SELECT user_id FROM sessions WHERE session_token = ? LIMIT 1", [token]],
      ["SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1", [hash]],
      ["SELECT user_id FROM user_sessions WHERE token = ? LIMIT 1", [token]],
    ];
    for (const [sql, binds] of tries) {
      sess = await safeFirst(db, sql, binds);
      if (sess?.user_id) break;
    }
    if (!sess?.user_id) return null;

    const user = await safeFirst(db, "SELECT id, email, role FROM users WHERE id = ? LIMIT 1", [sess.user_id]);
    if (!user) return null;
    if (String(user.role || "").toLowerCase() !== "admin") return null;
    return user;
  } catch { return null; }
}

export async function onRequestGet(context) {
  try {
    const { request, env } = context;
    const db = getDB(env);
    if (!db) return json({ success: false, message: "DB binding tidak ditemukan (cek wrangler / D1 binding)" }, 500);

    const admin = await requireAdmin(request, env);
    if (!admin) return json({ success: false, message: "Unauthorized - admin only" }, 401);

    // Jumlah Pelanggan
    let jumlahPelanggan = 0;
    {
      const r = await safeFirst(db, "SELECT COUNT(*) AS c FROM users WHERE role IS NULL OR LOWER(role) != 'admin'");
      jumlahPelanggan = Number(r?.c || 0);
    }

    // Jumlah Undangan Aktif - coba beberapa nama status
    let undanganAktif = 0;
    {
      let r = await safeFirst(db, "SELECT COUNT(*) AS c FROM invitations WHERE status IN ('active','published')");
      if (!r) r = await safeFirst(db, "SELECT COUNT(*) AS c FROM invitations");
      undanganAktif = Number(r?.c || 0);
    }

    // Estimasi Pendapatan - coba beberapa nama kolom / tabel
    let estimasi = 0;
    {
      let r = await safeFirst(db, "SELECT COALESCE(SUM(amount),0) AS total FROM orders WHERE payment_status IN ('paid','success','completed')");
      if (!r) r = await safeFirst(db, "SELECT COALESCE(SUM(total_amount),0) AS total FROM orders WHERE status IN ('paid','success','completed')");
      if (!r) r = await safeFirst(db, "SELECT COALESCE(SUM(amount),0) AS total FROM orders");
      estimasi = Number(r?.total || 0);
    }

    // Revisi - kalau tabel belum ada, balikin []
    let revisi = [];
    {
      revisi = await safeAll(db, "SELECT * FROM revision_requests ORDER BY created_at DESC LIMIT 20");
      if (!revisi.length) revisi = await safeAll(db, "SELECT * FROM revisi ORDER BY created_at DESC LIMIT 20");
    }

    // Daftar Pelanggan terbaru
    let pelanggan = [];
    {
      pelanggan = await safeAll(db, "SELECT id, email, role, created_at FROM users WHERE role IS NULL OR LOWER(role) != 'admin' ORDER BY created_at DESC LIMIT 20");
      // Kalau kolom created_at tidak ada, fallback tanpa order
      if (!pelanggan.length) pelanggan = await safeAll(db, "SELECT id, email, role FROM users LIMIT 20");
    }

    // Jumlah Undangan total (buat debug, tidak dipakai frontend lama)
    let totalUndangan = 0;
    {
      const r = await safeFirst(db, "SELECT COUNT(*) AS c FROM invitations");
      totalUndangan = Number(r?.c || 0);
    }

    return json({
      success: true,
      data: {
        stats: {
          jumlahPelanggan,
          pelanggan: jumlahPelanggan,
          undanganAktif,
          undangan_aktif: undanganAktif,
          totalUndangan,
          estimasiPendapatan: estimasi,
          estimasi_pendapatan: estimasi,
          pendapatan: estimasi,
          revisiPending: revisi.filter(x => String(x.status || "").toLowerCase() === "pending").length,
          revisi_pending: revisi.filter(x => String(x.status || "").toLowerCase() === "pending").length,
        },
        revisi,
        pelanggan,
        customers: pelanggan,
        invitations_count: totalUndangan,
      }
    });
  } catch (e) {
    // JANGAN PERNAH throw 1101 lagi - selalu balikin JSON
    return json({ success: false, message: "Dashboard error: " + (e?.message || "unknown"), error: String(e?.message || e) }, 500);
  }
}
