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
      SELECT code, name, active
      FROM resellers
      WHERE code = ?
      LIMIT 1
    `)
      .bind(code)
      .first();

    if (!reseller || reseller.active !== 1) {
      return jsonResponse({
        success: false,
        valid: false,
        message: "Kode reseller tidak valid."
      }, 404);
    }

    return jsonResponse({
      success: true,
      valid: true,
      reseller: {
        code: reseller.code,
        name: reseller.name
      }
    });

  } catch (error) {
    console.error("RESELLER VALIDATE ERROR:", error);

    return jsonResponse({
      success: false,
      message: "Terjadi kesalahan saat memvalidasi kode."
    }, 500);
  }
}
