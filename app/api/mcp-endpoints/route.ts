// Only public opaque IDs belong on the frontend server. The agent owns URLs.
export async function GET() {
  try {
    const ids: unknown = JSON.parse(process.env.MCP_PUBLIC_ENDPOINT_IDS || "[]");
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) {
      throw new Error("Invalid public catalog");
    }
    return Response.json({ ids: [...new Set(ids)] }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ids: [] }, { status: 503 });
  }
}
