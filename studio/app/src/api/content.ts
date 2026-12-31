// /api/content: the content panel. GET lists the project's collections
// (folders of Markdown entries in content/, other than the articles in
// content/posts); GET ?collection= lists one's entries; GET
// ?collection=&slug= reads an entry with its version. POST { collection,
// slug, fields, body, version } saves an entry's fields and words, only
// over that version; POST { collection, title } starts a new entry.
// src/collections.ts states the rules.
import {
  listCollections,
  listEntries,
  newEntry,
  readEntry,
  saveEntry,
} from "../../../src/collections.ts";
import { answer, userOf } from "../lib/guard.ts";
import { project } from "../lib/studio.ts";

export const GET = async (request: Request): Promise<Response> => {
  const asked = new URL(request.url).searchParams;
  const collection = asked.get("collection");
  const slug = asked.get("slug");
  const headers = { "cache-control": "no-store" };
  try {
    if (collection === null) {
      return Response.json(
        { collections: await listCollections(project) },
        { headers },
      );
    }
    if (slug === null) {
      return Response.json(
        { collection, entries: await listEntries(project, collection) },
        { headers },
      );
    }
    return Response.json(await readEntry(project, collection, slug), {
      headers,
    });
  } catch (error) {
    // A missing folder or entry is not found; one that cannot be read is bad.
    const message = (error as Error).message;
    const missing =
      message.startsWith("There is no entry") ||
      message.startsWith("This project has no content/");
    return Response.json(
      { error: message },
      { status: missing ? 404 : 400, headers },
    );
  }
};

export const POST = (request: Request): Promise<Response> =>
  answer(request, (body) => {
    const collection = String(body.collection ?? "");
    if (body.slug === undefined) {
      // Dated by the person's own calendar day (their browser sends it),
      // else the server's day in UTC.
      const today =
        typeof body.today === "string" && /^\d{4}-\d\d-\d\d$/.test(body.today)
          ? body.today
          : new Date().toISOString().slice(0, 10);
      return newEntry(project, collection, body.title, today);
    }
    if (
      typeof body.fields !== "object" ||
      body.fields === null ||
      Array.isArray(body.fields)
    ) {
      throw new Error("fields must be the entry's fields, by key.");
    }
    return saveEntry(
      project,
      collection,
      String(body.slug),
      { fields: body.fields as Record<string, unknown>, body: body.body },
      String(body.version ?? ""),
      userOf(request) ?? "",
    );
  });
