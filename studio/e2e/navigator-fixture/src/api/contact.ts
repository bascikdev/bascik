// POST /api/contact: a note to the shop from the About page's form.
export const POST = async (request: Request): Promise<Response> => {
  const form = await request.formData();
  const message = String(form.get("message") ?? "").trim();
  if (message === "") {
    return Response.json({ error: "Write a message first." }, { status: 400 });
  }
  return Response.json({ ok: true });
};
