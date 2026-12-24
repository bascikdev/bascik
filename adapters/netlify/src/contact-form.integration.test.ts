/**
 * The contact form example (examples/components/contact-form, with its route
 * and its store) built for Netlify and called as Netlify calls the function.
 * Netlify gives the site no store, so every message must be answered "not
 * sent", with the visitor's words, and nothing may be written to the
 * function's own disk, where it would be lost.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FUNCTION_DIR, FUNCTION_FILE } from "./paths.js";

const execFileAsync = promisify(execFile);
const repoRoot = resolve(fileURLToPath(import.meta.url), "../../../..");

type NetlifyFunction = {
  default: (
    request: Request,
    context: { waitUntil: (p: Promise<unknown>) => void },
  ) => Promise<Response>;
};

describe("the contact form example on Netlify", () => {
  let root: string;
  let fn: NetlifyFunction;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "bascik-contact-nf-"));
    await mkdir(join(root, "node_modules/@bascik"), { recursive: true });
    for (const [name, target] of [
      ["bascik", "pkg"],
      ["adapter-netlify", "adapters/netlify"],
    ])
      await symlink(
        join(repoRoot, target),
        join(root, "node_modules/@bascik", name),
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
      [join(repoRoot, "pkg/dist/index.js"), "--build", "--target", "netlify"],
      {
        cwd: root,
        env: { ...process.env, BASCIK_SITE_URL: "https://books.test" },
      },
    );
    fn = (await import(
      pathToFileURL(
        join(root, "dist/.bascik/netlify", FUNCTION_DIR, FUNCTION_FILE),
      ).href
    )) as NetlifyFunction;
  }, 120_000);

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it("says the form is not ready, repeats the words, writes no file and logs none of them", async () => {
    const calls = (["log", "info", "warn", "error"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {}).mock,
    );
    const post = (accept: string) =>
      fn.default(
        new Request("https://books.test/api/contact", {
          method: "POST",
          headers: { accept },
          body: new URLSearchParams({
            name: "Mara Quill",
            email: "mara@example.com",
            message: "Is Persuasion in stock?",
          }),
        }),
        { waitUntil: () => {} },
      );
    const scripted = await post("application/json");
    expect(scripted.status).toBe(503);
    expect(await scripted.json()).toEqual({
      message:
        "Your message was not sent. This form is not ready to take messages yet. Please reach us another way.",
    });
    const plain = await post("text/html");
    expect(plain.status).toBe(503);
    expect(await plain.text()).toContain("Is Persuasion in stock?</textarea>");
    expect(existsSync(join(root, ".messages"))).toBe(false);
    expect(existsSync(join(process.cwd(), ".messages"))).toBe(false);
    const logged = JSON.stringify(calls.flatMap((mock) => mock.calls));
    expect(logged).toContain("no store");
    expect(logged).not.toMatch(/Mara|mara@|Persuasion/);
  });
});
