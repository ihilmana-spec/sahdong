// functions/api/admin/reseller.js
// ADMIN RESELLER — khusus kelola reseller SAHDONG.
// TERPISAH dari /api/admin/dashboard. File ini + admin-reseller.html aja yang baru.
// Deploy: salin file ini ke functions/api/admin/reseller.js
//
// Aksi (query ?action=):
//   GET  ?action=overview  -> ringkasan + daftar reseller (beserta order & payout-nya) + pengajuan payout menunggu
//   POST ?action=create    -> { name, wa, code } — daftarin reseller baru, password awal = kode
//   POST ?action=payout    -> { id, decision: "Cair" | "Ditolak" } — ACC / tolak payout
//   POST ?action=toggle    -> { code, active: 0 | 1 } — nonaktifkan / aktifkan reseller
//   POST ?action=password  -> { code, password } — ganti password reseller

async function hashToken(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function getSessionCookie(request) {
  const c = request.headers.get("Cookie") || "";
  const m = c.match(/(?:^|;\s*)sahdong_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}
// Pola auth SAMA kayak API admin yang udah jalan (dashboard, revisi, bypass).
async function requireAdmin(request, env) {
  const token = getSessionCookie(request);
  if (!token) return null;
  const hash = await hashToken(token);
  let sess = null;
  try { sess = await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {}
  if (!sess) { try { sess = await env.DB.prepare("SELECT user_id FROM user_sessions WHERE token_hash = ? LIMIT 1").bind(hash).first(); } catch {} }
  if (!sess) return null;
  // Skema tabel users di live: cuma id + role yang dijamin ada (sama kayak file bypass).
  // Jangan SELECT full_name / name — kolom itu enggak ada, query-nya langsung error.
  const user = await env.DB.prepare("SELECT id, role FROM users WHERE id = ? LIMIT 1").bind(sess.user_id).first();
  if (!user) return null;
  if (String(user.role || "").toLowerCase() !== "admin") return null;
  return user;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
function cleanCode(v) {
  return String(v || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const action = url.searchParams.get("action") || "overview";
  const method = request.method.toUpperCase();

  // DIAGNOSTIK DEPLOY: buka /api/admin/reseller?action=ping di browser.
  // Kalau balik JSON {ping:"ok"} = file fungsi udah ke-deploy.
  // Kalau balik halaman HTML 404 = file salah folder / belum ke-deploy.
  if (action === "ping") return json({ success: true, ping: "ok", time: new Date().toISOString() });

  // Cek admin dibungkus try/catch: kalau cek sesi aja error, tetap balik JSON
  // (bukan crash jadi halaman HTML 500 yang bikin dashboard bilang "Respon server tidak valid").
  let admin = null;
  try {
    admin = await requireAdmin(request, env);
  } catch (e) {
    return json({ success: false, message: "Gagal cek sesi admin: " + e.message }, 500);
  }
  if (!admin) return json({ success: false, message: "Unauthorized - admin only" }, 401);

  try {
    // ---------- OVERVIEW ----------
    if (action === "overview" && method === "GET") {
      const resellers = (await env.DB.prepare(
        "SELECT id, code, name, wa, clicks, active, created_at FROM resellers ORDER BY created_at DESC"
      ).all()).results || [];

      let totalCommission = 0, totalAvailable = 0, totalPayoutCair = 0;
      let pendingCount = 0, pendingAmount = 0;
      let totalAccounts = 0;
      const out = [];

      for (const r of resellers) {
        const orders = (await env.DB.prepare(
          "SELECT id, order_number, customer, template, price, commission, status, created_at FROM reseller_orders WHERE reseller_code = ? ORDER BY created_at DESC LIMIT 200"
        ).bind(r.code).all()).results || [];
        const payouts = (await env.DB.prepare(
          "SELECT id, amount, bank, account, holder, status, created_at FROM reseller_payouts WHERE reseller_code = ? ORDER BY created_at DESC LIMIT 200"
        ).bind(r.code).all()).results || [];

        // RESELLER AKUN: akun pelanggan yang daftar lewat link reseller ini (reseller_code di users).
        // try/catch: kalau kolom reseller_code / wa belum ditambahin (akun-reseller.sql belum jalan), list-nya kosong — dashboard tetap kebuka.
        let accounts = [];
        try {
          accounts = (await env.DB.prepare(
            "SELECT id, email, full_name, wa, created_at FROM users WHERE reseller_code = ? ORDER BY created_at DESC LIMIT 200"
          ).bind(r.code).all()).results || [];
        } catch {}

        const sumOrders = orders.reduce((t, o) => t + Number(o.commission || 0), 0);
        const available = orders.filter(o => o.status === "Komisi Tersedia").reduce((t, o) => t + Number(o.commission || 0), 0);
        const paidOrders = orders.filter(o => o.status === "Lunas").reduce((t, o) => t + Number(o.commission || 0), 0);
        const pending = payouts.filter(p => p.status === "Diajukan").reduce((t, p) => t + Number(p.amount || 0), 0);
        const cair = payouts.filter(p => p.status === "Cair").reduce((t, p) => t + Number(p.amount || 0), 0);

        totalCommission += sumOrders;
        totalAvailable += available;
        totalPayoutCair += cair;
        pendingCount += payouts.filter(p => p.status === "Diajukan").length;
        pendingAmount += pending;
        totalAccounts += accounts.length;

        out.push({
          ...r,
          total_orders: orders.length,
          registered_accounts: accounts.length,
          accounts: accounts.map(a => ({ id: a.id, name: a.full_name || a.email || "", email: a.email || "", wa: a.wa || "", created_at: a.created_at })),
          total_commission: sumOrders,
          available_commission: available,
          paid_commission: paidOrders,
          pending_payout: pending,
          total_payout_cair: cair,
          orders, payouts
        });
      }

      const pendingPayouts = (await env.DB.prepare(
        "SELECT p.id, p.reseller_code, p.amount, p.bank, p.account, p.holder, p.status, p.created_at, r.name AS reseller_name " +
        "FROM reseller_payouts p LEFT JOIN resellers r ON r.code = p.reseller_code " +
        "WHERE p.status = 'Diajukan' ORDER BY p.created_at ASC"
      ).all()).results || [];

      return json({ success: true, data: {
        summary: {
          total_resellers: resellers.length,
          total_registered_accounts: totalAccounts,
          active_resellers: resellers.filter(r => Number(r.active) === 1).length,
          total_commission: totalCommission,
          total_available: totalAvailable,
          pending_payout_count: pendingCount,
          pending_payout_amount: pendingAmount,
          total_payout_cair: totalPayoutCair
        },
        resellers: out,
        pending_payouts: pendingPayouts
      }});
    }

    // ---------- CREATE RESELLER ----------
    if (action === "create" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const name = String(body.name || "").trim();
      const wa = String(body.wa || "").trim();
      const code = cleanCode(body.code);
      if (!name) return json({ success: false, message: "Nama reseller wajib diisi" }, 400);
      if (!code) return json({ success: false, message: "Kode reseller wajib diisi" }, 400);
      if (!/^SAH-[A-Z0-9]+$/.test(code)) return json({ success: false, message: "Kode harus pola SAH-NAMA99 (huruf besar, angka, strip)" }, 400);

      // Password awal = kode. Sama kayak Rina dulu.
      const run = await env.DB.prepare(
        "INSERT OR IGNORE INTO resellers (code, name, wa, password, clicks, active) VALUES (?, ?, ?, ?, 0, 1)"
      ).bind(code, name, wa, code).run();
      if (!run.meta || run.meta.changes === 0) {
        return json({ success: false, message: "Kode " + code + " sudah dipakai reseller lain. Ganti angka belakangnya." }, 409);
      }
      const row = await env.DB.prepare("SELECT id, code, name, wa, clicks, active, created_at FROM resellers WHERE code = ?").bind(code).first();
      return json({ success: true, message: "Reseller " + name + " terdaftar. Kode + password: " + code, reseller: row });
    }

    // ---------- PAYOUT: ACC / TOLAK ----------
    if (action === "payout" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const id = Number(body.id);
      const decision = String(body.decision || "");
      if (!id || (decision !== "Cair" && decision !== "Ditolak")) {
        return json({ success: false, message: "id + decision (Cair / Ditolak) wajib diisi" }, 400);
      }
      const payout = await env.DB.prepare("SELECT * FROM reseller_payouts WHERE id = ?").bind(id).first();
      if (!payout) return json({ success: false, message: "Pengajuan payout tidak ketemu" }, 404);
      if (payout.status !== "Diajukan") {
        return json({ success: false, message: "Pengajuan ini sudah diproses (status: " + payout.status + "). Jangan ACC 2x." }, 409);
      }

      await env.DB.prepare("UPDATE reseller_payouts SET status = ? WHERE id = ?").bind(decision, id).run();

      // Kalau ACC (Cair): kunci komisinya — order "Komisi Tersedia" yang terlama
      // diubah jadi "Lunas" sampai nominal payout tertutup. Biar enggak bisa diajukan 2x.
      let locked = 0;
      if (decision === "Cair") {
        const ords = (await env.DB.prepare(
          "SELECT id, commission FROM reseller_orders WHERE reseller_code = ? AND status = 'Komisi Tersedia' ORDER BY created_at ASC"
        ).bind(payout.reseller_code).all()).results || [];
        for (const o of ords) {
          if (locked >= Number(payout.amount || 0)) break;
          await env.DB.prepare("UPDATE reseller_orders SET status = 'Lunas' WHERE id = ?").bind(o.id).run();
          locked += Number(o.commission || 0);
        }
      }
      return json({ success: true, message: decision === "Cair" ? "Payout di-ACC (Cair). Komisi terkunci Rp" + locked.toLocaleString("id-ID") : "Payout ditolak. Reseller bisa ajukan ulang.", payout_id: id, status: decision });
    }

    // ---------- TOGGLE AKTIF / NONAKTIF ----------
    if (action === "toggle" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const code = cleanCode(body.code);
      const active = Number(body.active) === 1 ? 1 : 0;
      if (!code) return json({ success: false, message: "Kode reseller wajib diisi" }, 400);
      const run = await env.DB.prepare("UPDATE resellers SET active = ?, updated_at = datetime('now') WHERE code = ?").bind(active, code).run();
      if (!run.meta || run.meta.changes === 0) return json({ success: false, message: "Reseller tidak ketemu" }, 404);
      return json({ success: true, message: "Reseller " + code + (active ? " diaktifkan" : " dinonaktifkan"), code, active });
    }

    // ---------- GANTI PASSWORD RESELLER ----------
    if (action === "password" && method === "POST") {
      const body = await request.json().catch(() => ({}));
      const code = cleanCode(body.code);
      const password = String(body.password || "");
      if (!code || !password) return json({ success: false, message: "Kode + password baru wajib diisi" }, 400);
      if (password.length < 4) return json({ success: false, message: "Password minimal 4 karakter" }, 400);
      const run = await env.DB.prepare("UPDATE resellers SET password = ?, updated_at = datetime('now') WHERE code = ?").bind(password, code).run();
      if (!run.meta || run.meta.changes === 0) return json({ success: false, message: "Reseller tidak ketemu" }, 404);
      return json({ success: true, message: "Password " + code + " diganti" });
    }

    return json({ success: false, message: "Aksi tidak dikenal: " + action }, 400);
  } catch (e) {
    return json({ success: false, message: "Gagal: " + e.message }, 500);
  }
}
