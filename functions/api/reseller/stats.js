function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

export async function onRequestGet({ request, env }) {
  try {
    if (!env.DB) {
      return jsonResponse({
        success: false,
        message: "Database tidak tersedia."
      }, 500);
    }

    const url = new URL(request.url);
    const code = String(
      url.searchParams.get("code") || ""
    ).trim().toUpperCase();

    if (!code) {
      return jsonResponse({
        success: false,
        message: "Kode reseller wajib diisi."
      }, 400);
    }

    const reseller = await env.DB.prepare(`
      SELECT code, name, wa, clicks, active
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

    const orders = await env.DB.prepare(`
      SELECT
        id,
        order_number,
        customer,
        template,
        price,
        commission,
        status,
        created_at
      FROM reseller_orders
      WHERE reseller_code = ?
      ORDER BY created_at DESC
      LIMIT 100
    `)
      .bind(code)
      .all();

    const payouts = await env.DB.prepare(`
      SELECT
        id,
        amount,
        bank,
        account,
        holder,
        status,
        created_at
      FROM reseller_payouts
      WHERE reseller_code = ?
      ORDER BY created_at DESC
      LIMIT 100
    `)
      .bind(code)
      .all();

    // RESELLER AKUN: akun pelanggan yang daftar lewat link reseller ini.
    // WA pelanggan DITAMPILIN di dashboard reseller — reseller yang follow-up referral-nya.
    // (Sebelumnya cuma dihitung, datanya enggak dikirim — itu yang bikin dashboard reseller
    // enggak pernah nampilin WA. Udah dibenerin.)
    // try/catch: kalau kolom reseller_code / wa belum ditambahin, list-nya kosong — dashboard tetap kebuka.
    let accounts = [];
    try {
      accounts = (await env.DB.prepare(
        "SELECT id, email, full_name, wa, created_at FROM users WHERE reseller_code = ? ORDER BY created_at DESC LIMIT 200"
      ).bind(code).all()).results || [];
    } catch {}
    const registeredAccounts = accounts.length;

    const orderList = orders?.results ?? [];
    const payoutList = payouts?.results ?? [];

    const sumBy = (list, status) => list
      .filter((row) => row.status === status)
      .reduce((total, row) => total + Number(row.commission || 0), 0);

    const totalCommission = orderList
      .reduce((total, row) => total + Number(row.commission || 0), 0);

    const totalPayoutCair = payoutList
      .filter((row) => row.status === "Cair")
      .reduce((total, row) => total + Number(row.amount || 0), 0);

    return jsonResponse({
      success: true,
      reseller: {
        code: reseller.code,
        name: reseller.name,
        clicks: reseller.clicks ?? 0
      },
      summary: {
        total_orders: orderList.length,
        registered_accounts: registeredAccounts,
        total_commission: totalCommission,
        available_commission: sumBy(orderList, "Komisi Tersedia"),
        paid_commission: sumBy(orderList, "Lunas"),
        total_payout_cair: totalPayoutCair
      },
      orders: orderList,
      accounts: accounts.map((a) => ({ id: a.id, name: a.full_name || a.email || "", email: a.email || "", wa: a.wa || "", created_at: a.created_at })),
      payouts: payoutList
    });

  } catch (error) {
    console.error("RESELLER STATS ERROR:", error);

    return jsonResponse({
      success: false,
      message: "Terjadi kesalahan saat mengambil data reseller."
    }, 500);
  }
}
