/**
 * The contact form example (examples/components/contact-form, with its route
 * and its store) built for Cloudflare and run in local workerd: the build has
 * no trouble with a store that uses node:sqlite on a person's own server, and
 * the route keeps a message only at the store the host gives the site.
 */
import { execFile } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Miniflare, type WorkerOptions } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLOUDFLARE_COMPATIBILITY_DATE,
  CLOUDFLARE_COMPATIBILITY_FLAGS,
} from "./compat.ts";

const execFileAsync = promisify(execFile);
const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../..");

const fields = {
  name: "Mara Quill",
  email: "mara@example.com",
  message: "Is Persuasion in stock?",
};

/** A made-up store of the host's, in a Worker of its own. The visitor's name says how it answers. */
const HOST_STORE = `
import { WorkerEntrypoint } from "cloudflare:workers";
const kept = [];
export class Messages extends WorkerEntrypoint {
  async add(fields, options) {
    if (fields.name === "returns a limit") return { limit: "no-room" };
    if (fields.name === "throws a limit")
      throw Object.assign(new Error("full"), { limit: "too-many-today" });
    if (fields.name === "fails") throw new Error(fields.message);
    if (fields.name === "answers something else") return { accepted: false };
    if (fields.name === "never answers") await new Promise((r) => setTimeout(r, 20_000));
    kept.push({ fields, options });
    return fields.name === "answers ok" ? { ok: true } : undefined;
  }
}
export default { fetch: () => Response.json(kept) };
`;

describe("the contact form example on Cloudflare (local workerd)", () => {
  let root: string;
  let withStore: Miniflare;
  let withoutStore: Miniflare;

  beforeAll(async () => {
    // workerd rejects a symlinked prefix such as macOS /var/folders.
    root = await realpath(await mkdtemp(join(tmpdir(), "bascik-contact-cf-")));
    await mkdir(join(root, "node_modules/@bascik"), { recursive: true });
    await symlink(
      join(repoRoot, "pkg"),
      join(root, "node_modules/@bascik/bascik"),
      "dir",
    );
    await symlink(
      join(repoRoot, "adapters/cloudflare"),
      join(root, "node_modules/@bascik/adapter-cloudflare"),
      "dir",
    );
    for (const [from, to] of [
      ["components/contact-form", "src/components/contact-form"],
      ["starter-site/src/api", "src/api"],
      ["starter-site/src/lib/messages.ts", "src/lib/messages.ts"],
    ])
      await cp(join(repoRoot, "examples", from), join(root, to), {
        recursive: true,
      });
    await writeFile(join(root, "package.json"), '{"type":"module"}');
    await mkdir(join(root, "src/pages"));
    await writeFile(
      join(root, "src/pages/index.html"),
      '<!doctype html><html lang="en"><head><title>Contact</title></head><body><contact-form /></body></html>',
    );
    await execFileAsync(
      process.execPath,
      [
        join(repoRoot, "pkg/dist/index.js"),
        "--build",
        "--target",
        "cloudflare",
      ],
      {
        cwd: root,
        env: { ...process.env, BASCIK_SITE_URL: "https://books.test" },
      },
    );

    const targetDir = join(root, "dist/.bascik/cloudflare");
    const site: WorkerOptions["config"] = {
      name: "site",
      compatibilityDate: CLOUDFLARE_COMPATIBILITY_DATE,
      compatibilityFlags: [...CLOUDFLARE_COMPATIBILITY_FLAGS],
      manifest: {
        mainModule: "worker.js",
        modulesRoot: targetDir,
        modules: {
          "worker.js": {
            type: "esm",
            contents: await readFile(join(targetDir, "worker.js"), "utf8"),
          },
        },
      },
    };
    // Two Workers named "site" run at once; neither may find the other.
    withoutStore = new Miniflare({
      enableDevRegistry: false,
      workers: [{ config: site }],
    });
    withStore = new Miniflare({
      enableDevRegistry: false,
      workers: [
        {
          config: {
            ...site,
            env: {
              MESSAGES: {
                type: "worker",
                worker: "host",
                exportName: "Messages",
              },
              KEPT: { type: "worker", worker: "host" },
            },
          },
        },
        {
          config: {
            name: "host",
            compatibilityDate: CLOUDFLARE_COMPATIBILITY_DATE,
            manifest: {
              mainModule: "host.js",
              modules: { "host.js": { type: "esm", contents: HOST_STORE } },
            },
          },
        },
      ],
    });
    await Promise.all([withStore.ready, withoutStore.ready]);
  }, 120_000);

  afterAll(async () => {
    await withStore?.dispose();
    await withoutStore?.dispose();
    if (root) await rm(root, { recursive: true, force: true });
  });

  const post = (
    worker: Miniflare,
    body: Record<string, string>,
    accept = "application/json",
  ) =>
    worker.dispatchFetch("https://books.test/api/contact", {
      method: "POST",
      redirect: "manual",
      headers: {
        accept,
        origin: "https://books.test",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(body).toString(),
    });
  const answer = async (name: string) => {
    const response = await post(withStore, { ...fields, name });
    const { message } = (await response.json()) as { message: string };
    return [response.status, message];
  };
  const kept = async () =>
    (
      await (await withStore.getWorker("host")).fetch("https://host.test/")
    ).json() as Promise<Array<{ fields: Record<string, string> }>>;

  it("hands the message to the host's store, then says it was sent", async () => {
    expect(await answer("Mara Quill")).toEqual([
      201,
      "Thanks. Your message was sent.",
    ]);
    expect(await kept()).toEqual([
      { fields, options: { replyTo: fields.email } },
    ]);
    expect((await answer("answers ok"))[0]).toBe(201);
  });

  it("without JavaScript goes to the route's own page", async () => {
    const response = await post(withStore, fields, "text/html");
    expect(response.status).toBe(303);
    const next = new URL(
      response.headers.get("location")!,
      "https://books.test/api/contact",
    );
    expect(next.href).toBe("https://books.test/api/contact?sent");
    const page = await withStore.dispatchFetch(next.href);
    expect(await page.text()).toContain("Thanks. Your message was sent.");
  });

  it("does not keep a junk post, and answers it as if it worked", async () => {
    const before = (await kept()).length;
    const response = await post(withStore, { ...fields, website: "x" });
    expect(response.status).toBe(201);
    expect(await kept()).toHaveLength(before);
  });

  it.each([
    ["returns a limit", 503, /^Your message was not sent\. We have no room/],
    ["throws a limit", 429, /^Your message was not sent\. We cannot take more/],
    ["fails", 503, /^Your message was not sent\. Something went wrong/],
    [
      "answers something else",
      503,
      /^Your message was not sent\. Something went wrong/,
    ],
    [
      "never answers",
      503,
      /^We could not tell whether your message was sent\./,
    ],
  ])(
    "misuse: a store that %s",
    async (name, status, told) => {
      const [actual, message] = await answer(name);
      expect(message).toMatch(told);
      expect(actual).toBe(status);
    },
    15_000,
  );

  it("misuse: with no store, says the form is not ready and repeats the words", async () => {
    const response = await post(withoutStore, fields, "text/html");
    expect(response.status).toBe(503);
    const page = await response.text();
    expect(page).toContain("This form is not ready to take messages yet.");
    expect(page).toContain("Is Persuasion in stock?</textarea>");
  });
});
