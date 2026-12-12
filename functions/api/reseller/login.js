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

    const code = String(data.code || "").trim().toUpperCase();
    const password = String(data.password || "").trim();

    if (!code || !password) {
      return jsonResponse({
        success: false,
        message: "Kode dan password wajib diisi."
      }, 400);
    }

    const reseller = await env.DB.prepare(`
      SELECT code, name, active, password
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

    if (reseller.password !== password) {
      return jsonResponse({
        success: false,
        message: "Password salah."
      }, 401);
    }

    return jsonResponse({
      success: true,
      reseller: {
        code: reseller.code,
        name: reseller.name
      }
    });

  } catch (error) {
    console.error("RESELLER LOGIN ERROR:", error);

    return jsonResponse({
      success: false,
      message: "Terjadi kesalahan saat login."
    }, 500);
  }
}
