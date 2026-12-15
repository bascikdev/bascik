import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  catalogPrompt,
  describeComponent,
  readCatalog,
  signature,
} from "./catalog.ts";

const BOOK_CARD = `<!-- @bascik
One book. Mention data-bascik-prop-ignored here: prose is not a prop.
-->
<article>
  <h3 data-bascik-prop-title>Untitled</h3>
  <p data-bascik-prop-author></p>
  <a data-bascik-attr-href="link" data-bascik-attr-title="title">More</a>
  <span data-bascik-slot></span>
</article>`;

describe("describeComponent", () => {
  it("reads the name, description, props, and slot from the file", () => {
    expect(
      describeComponent("/abs/src/genui/book-card.html", BOOK_CARD),
    ).toEqual({
      name: "book-card",
      description:
        "One book. Mention data-bascik-prop-ignored here: prose is not a prop.",
      props: ["title", "author", "link"],
      slot: true,
    });
  });

  it("reports no slot for a component that only has named slots or none", () => {
    const entry = describeComponent(
      "bar-row.html",
      `<li data-bascik-prop-label></li><div data-bascik-slot-name="x"></div>`,
    );
    expect(entry?.slot).toBe(false);
  });

  it("reads a file with many unclosed comments in one pass", () => {
    const source = `${"<!--".repeat(200_000)}<p data-bascik-prop-title></p>`;
    const started = performance.now();
    const entry = describeComponent("book-card.html", source);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(entry?.props).toEqual(["title"]);
    expect(entry?.description).toBe("");
  });

  it("refuses a file whose name is not a component tag", () => {
    expect(describeComponent("index.html", "<p></p>")).toBeNull();
    expect(describeComponent("Book-Card.html", "<p></p>")).toBeNull();
  });
});

describe("readCatalog", () => {
  let directory: string | undefined;
  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("reads flat files and folder components, sorted by name", async () => {
    directory = await mkdtemp(join(tmpdir(), "genui-catalog-"));
    await writeFile(join(directory, "stat-tile.html"), "<dl></dl>");
    await mkdir(join(directory, "book-card"));
    await writeFile(join(directory, "book-card", "book-card.html"), BOOK_CARD);
    await writeFile(join(directory, "book-card", "book-card.css"), "");
    await writeFile(join(directory, "notes.md"), "");
    const catalog = await readCatalog(directory);
    expect([...catalog.keys()]).toEqual(["book-card", "stat-tile"]);
  });
});

describe("catalogPrompt", () => {
  it("keeps a prop bound to where a form posts away from the model", () => {
    const entry = describeComponent(
      "ask-button.html",
      `<form action="/api/send" data-bascik-attr-action="target">
  <input type="hidden" name="text" data-bascik-attr-value="say" />
  <button data-bascik-attr-formaction="send-to"><span data-bascik-slot></span></button>
</form>`,
    )!;
    expect(entry.props).toEqual(["say"]);
    expect(entry.appProps).toEqual(["target", "send-to"]);
    expect(signature(entry)).toBe(`<ask-button say="…">content</ask-button>`);
    expect(catalogPrompt(new Map([[entry.name, entry]]))).not.toContain(
      "send-to",
    );
    expect(describeComponent("book-card.html", BOOK_CARD)).not.toHaveProperty(
      "appProps",
    );
  });

  it("gives every form in the package catalog a send-to the app sets", async () => {
    const catalog = await readCatalog(
      join(import.meta.dirname, "..", "components", "catalog"),
    );
    const forms = [...catalog.values()].filter(
      (entry) => entry.appProps && entry.name !== "frame-view",
    );
    expect(forms.map((entry) => entry.name).sort()).toEqual([
      "ask-button",
      "choice-form",
      "choice-pair",
      "input-form",
      "swipe-deck",
    ]);
    for (const entry of forms) expect(entry.appProps).toEqual(["send-to"]);
    // The one other component with app props: a frame the app resolves.
    expect(catalog.get("frame-view")).toMatchObject({
      props: ["name", "title"],
      appProps: ["src", "allow", "sandbox", "height", "eager"],
      slot: false,
    });
  });

  it("lists each component as a line a model can copy", () => {
    const entry = describeComponent("book-card.html", BOOK_CARD)!;
    const leaf = describeComponent(
      "bar-row.html",
      `<li data-bascik-prop-label></li>`,
    )!;
    expect(signature(entry)).toBe(
      `<book-card title="…" author="…" link="…">content</book-card>`,
    );
    expect(signature(leaf)).toBe(`<bar-row label="…" />`);
    const prompt = catalogPrompt(new Map([[entry.name, entry]]));
    expect(prompt).toContain(signature(entry));
    expect(prompt).toContain("  One book.");
    expect(catalogPrompt(new Map([[entry.name, entry]]))).toBe(prompt);
  });

  it("tells the model about the fences that are drawn", () => {
    const prompt = catalogPrompt(new Map(), {
      fencePrompts: { mermaid: "Write Mermaid in it." },
    });
    expect(prompt).toContain(
      "A ```mermaid fence is drawn, not shown as code. Write Mermaid in it.",
    );
    expect(catalogPrompt(new Map())).not.toContain("is drawn");
  });

  it("teaches data-table only when the app passes table elements through", () => {
    const table = describeComponent(
      "data-table.html",
      `<figure><figcaption data-bascik-prop-caption></figcaption><span data-bascik-slot></span></figure>`,
    )!;
    const catalog = new Map([[table.name, table]]);
    expect(catalogPrompt(catalog)).not.toContain("<data-table");
    expect(
      catalogPrompt(catalog, { elements: ["table", "tr", "td"] }),
    ).toContain(signature(table));
  });

  it("tells the model not to repeat a component in prose", () => {
    expect(catalogPrompt(new Map())).toContain(
      "do not repeat in text what it shows",
    );
  });

  it("sends links to a component only when one takes an href", () => {
    const link = describeComponent(
      "doc-link.html",
      `<a data-bascik-attr-href="href"><span data-bascik-prop-title></span></a>`,
    )!;
    const linked = catalogPrompt(new Map([[link.name, link]]));
    expect(linked).toContain("never write a URL or a path to a page as text");
    expect(linked).toContain("a component that has an href");
    const plain = catalogPrompt(new Map());
    expect(plain).not.toContain("a component that has an href");
    expect(plain).toContain("do not write a URL unless the reader asks");
  });
});

describe("@app-props", () => {
  it("makes the props a file lists the app's, kept out of the prompt", () => {
    const entry = describeComponent(
      "embed-card.html",
      `<!-- @bascik
An embedded page, by name.
-->
<!-- @app-props src  allow Bad_Name -->
<figure data-bascik-attr-data-name="name"><a data-bascik-attr-href="src" data-bascik-prop-title></a></figure>`,
    )!;
    expect(entry.description).toBe("An embedded page, by name.");
    expect(entry.props).toEqual(["name", "title"]);
    expect(entry.appProps).toEqual(["src", "allow"]);
    expect(signature(entry)).toBe(`<embed-card name="…" title="…" />`);
    expect(catalogPrompt(new Map([[entry.name, entry]]))).not.toMatch(
      /\bsrc\b|\ballow\b/,
    );
  });
});

describe("catalogPrompt with frames", () => {
  const frameView = describeComponent(
    "frame-view.html",
    `<!-- @bascik
A page the app offers.
-->
<!-- @app-props src -->
<figure data-bascik-attr-data-name="name" data-bascik-attr-data-src="src"><figcaption data-bascik-prop-title></figcaption></figure>`,
  )!;
  const catalog = new Map([[frameView.name, frameView]]);

  it("leaves frame-view out when no frame is registered", () => {
    expect(catalogPrompt(catalog)).not.toContain("frame-view");
    expect(catalogPrompt(catalog, { frames: {} })).not.toContain("frame-view");
  });

  it("lists each frame's name and what it shows, never its address", () => {
    const prompt = catalogPrompt(catalog, {
      frames: {
        atlas: { description: "The system map,\n one block at a time." },
        shelf: {},
      },
    });
    expect(prompt).toContain(`<frame-view name="…" title="…" />`);
    expect(prompt).toContain(
      "  The frames you may name:\n  - atlas: The system map, one block at a time.\n  - shelf\n",
    );
    expect(prompt).not.toContain("src");
  });
});
