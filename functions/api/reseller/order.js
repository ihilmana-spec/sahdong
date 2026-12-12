function jsonResponse(data, status = 200) {
  return Response.json(data, { status });
}

const COMMISSION_RATE = 20;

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

    const resellerCode = String(
      data.reseller_code || data.code || ""
    ).trim().toUpperCase();

    const customer = String(data.customer || "").trim();
    const template = String(data.template || "").trim().toUpperCase();
    const price = Number(data.price);
    const orderNumber = String(data.order_number || "").trim();

    if (
      !resellerCode ||
      !customer ||
      !template ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      return jsonResponse({
        success: false,
        message: "Data order reseller tidak lengkap."
      }, 400);
    }

    const reseller = await env.DB.prepare(`
      SELECT code, name, active
      FROM resellers
      WHERE code = ?
      LIMIT 1
    `)
      .bind(resellerCode)
      .first();

    if (!reseller || reseller.active !== 1) {
      return jsonResponse({
        success: false,
        message: "Kode reseller tidak valid."
      }, 404);
    }

    // Idempotensi: order_number yang sama tidak dicatat 2x.
    if (orderNumber) {
      const existing = await env.DB.prepare(`
        SELECT id
        FROM reseller_orders
        WHERE order_number = ?
        LIMIT 1
      `)
        .bind(orderNumber)
        .first();

      if (existing) {
        return jsonResponse({
          success: true,
          message: "Order reseller sudah pernah dicatat.",
          duplicate: true
        });
      }
    }

    const commission = Math.round(price * COMMISSION_RATE / 100);

    const result = await env.DB.prepare(`
      INSERT INTO reseller_orders
        (reseller_code, order_number, customer, template, price, commission, status)
      VALUES (?, ?, ?, ?, ?, ?, 'pending')
    `)
      .bind(resellerCode, orderNumber || null, customer, template, price, commission)
      .run();

    return jsonResponse({
      success: true,
      message: "Order reseller berhasil dicatat.",
      commission: commission,
      rate: COMMISSION_RATE,
      order_id: result?.meta?.last_row_id ?? null
    });

  } catch (error) {
    console.error("RESELLER ORDER ERROR:", error);

    return jsonResponse({
      success: false,
      message: "Terjadi kesalahan saat mencatat order reseller."
    }, 500);
  }
}
