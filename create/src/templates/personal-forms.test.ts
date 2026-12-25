/**
 * A form without `method="post"` is sent with GET, which puts every field in
 * the page's address: the browser's history, server logs and the next site's
 * referrer. A script that sends the form hides that until it has not loaded.
 * So no form with personal fields, in any template or example, may lack it.
 */
import { describe, expect, it } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { ADAPTERS, scaffold } from "../scaffold.ts";
import { TEMPLATES } from "../templates.ts";

const EXAMPLES = resolve(import.meta.dirname, "../../../examples");

/** A field a person types something private into, also through a component's `data-bascik-prop-type`. */
const PERSONAL_FIELD =
  /<textarea\b|type=["']?(?:email|tel|password)\b|name=["']?(?:email|phone|tel|password|message)\b/i;

/** The opening tag of each form in `source` that has a personal field, but not `method="post"`. */
const leakyForms = (source: string): string[] =>
  [...source.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form>/gi)]
    .filter(
      ([, tag, body]) =>
        PERSONAL_FIELD.test(body!) &&
        !/\smethod=(["']?)post\1[\s>]/i.test(tag!),
    )
    .map(([, tag]) => tag!);

/** Every form in a folder's pages, components and scripts, with the leaky ones by file. */
async function formsIn(folder: string) {
  const leaky: string[] = [];
  let personal = 0;
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (
      !entry.isFile() ||
      path.includes("node_modules") ||
      ![".html", ".ts", ".js", ".md"].includes(extname(path)) ||
      /\.(?:test|spec)\.ts$/.test(path)
    )
      continue;
    const source = await readFile(path, "utf8");
    if (/<form\b/i.test(source) && PERSONAL_FIELD.test(source)) personal++;
    for (const tag of leakyForms(source)) leaky.push(`${path}: ${tag}`);
  }
  return { leaky, personal };
}

describe("forms with personal fields are sent with POST", () => {
  it("tells a leaky form from a safe one, however it is written", () => {
    const field = '<input type="email" name="email">';
    expect(leakyForms(`<form id="a">${field}</form>`)).toHaveLength(1);
    expect(leakyForms(`<form method="get">${field}</form>`)).toHaveLength(1);
    expect(
      leakyForms('<form><form-field data-bascik-prop-type="tel" /></form>'),
    ).toHaveLength(1);
    expect(leakyForms("<form><textarea></textarea></form>")).toHaveLength(1);
    expect(
      leakyForms(`<form\n  id="a"\n  method="post"\n>${field}</form>`),
    ).toEqual([]);
    expect(leakyForms(`<FORM METHOD=POST>${field}</FORM>`)).toEqual([]);
    // A search or a filter stays on GET, so its address can be shared.
    expect(
      leakyForms('<form action="/"><input type="search" name="q"></form>'),
    ).toEqual([]);
  });

  it.each(
    TEMPLATES.flatMap((template) =>
      [undefined, ...ADAPTERS].map((adapter) => ({ template, adapter })),
    ).map((site) => ({
      ...site,
      name: `${site.template.name}, ${site.adapter ?? "no adapter"}`,
    })),
  )("template: $name", async ({ template, adapter }) => {
    const root = await mkdtemp(join(tmpdir(), "bascik personal forms-"));
    try {
      await scaffold("site", root, { template, adapter });
      expect((await formsIn(join(root, "site"))).leaky).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the examples", async () => {
    const { leaky, personal } = await formsIn(EXAMPLES);
    expect(leaky).toEqual([]);
    expect(personal).toBeGreaterThan(0);
  });
});
