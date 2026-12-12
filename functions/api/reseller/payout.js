function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({
        success: false,
        message: "Database tidak tersedia."
      }, 500);
    }

    let data;

    try {
      data = await request.json();
    } catch {
      return jsonResponse({
        success: false,
        message: "Format JSON tidak valid."
      }, 400);
    }

    const code = String(
      data.reseller_code || data.code || ""
    ).trim().toUpperCase();

    const amount = Number(data.amount);
    const bank = String(data.bank || "").trim();
    const account = String(data.account || "").trim();
    const holder = String(data.holder || "").trim();

    if (
      !code ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !bank ||
      !account ||
      !holder
    ) {
      return jsonResponse({
        success: false,
        message: "Data pengajuan payout tidak lengkap."
      }, 400);
    }

    const reseller = await env.DB.prepare(`
      SELECT code, active
      FROM resellers
      WHERE code = ?
      LIMIT 1
    `)
      .bind(code)
      .first();

    if (!reseller || reseller.active !== 1) {
      return jsonResponse({
        success: false,
        message: "Kode reseller tidak valid."
      }, 404);
    }

    // Komisi yang bisa dicairkan = Komisi Tersedia - payout yang masih Diajukan
    const availableRow = await env.DB.prepare(`
      SELECT COALESCE(SUM(commission), 0) AS total
      FROM reseller_orders
      WHERE reseller_code = ?
        AND status = 'Komisi Tersedia'
    `)
      .bind(code)
      .first();

    const pendingRow = await env.DB.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM reseller_payouts
      WHERE reseller_code = ?
        AND status = 'Diajukan'
    `)
      .bind(code)
      .first();

    const availableCommission = Number(availableRow?.total || 0);
    const pendingPayout = Number(pendingRow?.total || 0);
    const maxPayout = availableCommission - pendingPayout;

    if (amount > maxPayout) {
      return jsonResponse({
        success: false,
        message: "Nominal melebihi komisi yang bisa dicairkan (Rp " + maxPayout.toLocaleString("id-ID") + ")."
      }, 400);
    }

    const result = await env.DB.prepare(`
      INSERT INTO reseller_payouts
        (reseller_code, amount, bank, account, holder, status)
      VALUES (?, ?, ?, ?, ?, 'Diajukan')
    `)
      .bind(code, amount, bank, account, holder)
      .run();

    return jsonResponse({
      success: true,
      message: "Pengajuan payout berhasil dikirim.",
      payout_id: result?.meta?.last_row_id ?? null
    });

  } catch (error) {
    console.error("RESELLER PAYOUT ERROR:", error);

    return jsonResponse({
      success: false,
      message: "Terjadi kesalahan saat mengajukan payout."
    }, 500);
  }
}
