import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { changeElement, describeElement, readChange } from "./element.ts";
import { checkedSetting, schemeOf, settingsOf } from "./settings.ts";
import { parseSource, positionOf, walk, type SourceElement } from "./source.ts";
import { testProject } from "./test-project.ts";

const PAGE = "src/pages/index.html";
const CARD = "src/components/book-link/book-link.html";

const first = (html: string, tag: string): SourceElement =>
  [...walk(parseSource(html))].find((each) => each.tag === tag)!;

const markOf = (html: string, tag: string, file = PAGE): string =>
  positionOf(html, file, first(html, tag).start);

test("each kind of element lists its own settings, with what is written", () => {
  const link = first('<a href="/books" target="_blank">Books</a>', "a");
  expect(
    settingsOf(link).map(({ name, value, plain }) => [name, value, plain]),
  ).toEqual([
    ["href", "/books", "Goes to"],
    ["target", "_blank", "Opens in a new tab"],
  ]);
  expect(
    settingsOf(first('<img src="/cover.webp" />', "img")).map(
      ({ name, value }) => [name, value],
    ),
  ).toEqual([
    ["src", "/cover.webp"],
    // Not written is null, which is not the same as alt="".
    ["alt", null],
  ]);
  expect(settingsOf(first("<h1>Books</h1>", "h1"))).toEqual([]);
  expect(settingsOf(first("<book-card />", "book-card"))).toEqual([]);
});

test("a setting the component fills from a prop names the prop and is refused", () => {
  const link = first('<a data-bascik-attr-href="link">Read</a>', "a");
  expect(settingsOf(link)[0]).toMatchObject({ name: "href", prop: "link" });
  expect(() => checkedSetting(link, "href", "/x")).toThrow(
    'href is filled from the prop "link" (data-bascik-attr-href), so it is set where the component is used: change that prop on the component\'s tag.',
  );
});

test("a binding that names no prop is still a binding", () => {
  const link = first('<a data-bascik-attr-href="">Read</a>', "a");
  expect(() => checkedSetting(link, "href", "/x")).toThrow(
    "href is filled from a prop (data-bascik-attr-href)",
  );
});

test("an address is read as a browser reads it", () => {
  expect(schemeOf("/about")).toBeNull();
  expect(schemeOf("#contact")).toBeNull();
  expect(schemeOf("about:blank")).toBe("about");
  expect(schemeOf("https://example.com")).toBe("https");
  expect(schemeOf("  JavaScript:alert(1)")).toBe("javascript");
  expect(schemeOf("java\tscr\nipt:alert(1)")).toBe("javascript");
  expect(schemeOf("\u0001javascript:alert(1)")).toBe("javascript");
  // A colon later in a path is not a scheme.
  expect(schemeOf("/a/b:c")).toBeNull();
});

test("a value the setting does not take is refused with the reason", () => {
  const link = first("<a>Books</a>", "a");
  for (const address of [
    "javascript:alert(1)",
    " JAVASCRIPT:alert(1)",
    "java\nscript:alert(1)",
    "vbscript:x",
  ]) {
    expect(() => checkedSetting(link, "href", address)).toThrow(
      /cannot be a (javascript|vbscript): address/,
    );
  }
  expect(() => checkedSetting(link, "href", "data:text/html,x")).toThrow(
    "href on <a> cannot be a data: address. Use a file of the site or a web address.",
  );
  const image = first("<img />", "img");
  expect(checkedSetting(image, "src", "data:image/png;base64,AAAA")).toBe(
    "data:image/png;base64,AAAA",
  );
  expect(() => checkedSetting(link, "href", "a\u0000b")).toThrow(
    "href cannot hold a control character.",
  );
  expect(() => checkedSetting(link, "onclick", "x")).toThrow(
    '<a> has no setting "onclick". Its settings: href, target. Any other attribute is edited in the source.',
  );
  expect(() => checkedSetting(first("<h1>x</h1>", "h1"), "id", "top")).toThrow(
    "<h1> has no settings here. Its attributes are edited in the source.",
  );
  const field = first("<input />", "input");
  expect(() => checkedSetting(field, "type", "color-wheel")).toThrow(
    /type on <input> is one of: text, email, .*"color-wheel" is not\./,
  );
  expect(() => checkedSetting(field, "required", "yes")).toThrow(
    'required is on or off: send "on" or "off".',
  );
});

test("empty takes a setting off, except an image's description", () => {
  const link = first('<a href="/x">Books</a>', "a");
  expect(checkedSetting(link, "href", "")).toBeNull();
  expect(checkedSetting(link, "href", null)).toBeNull();
  expect(checkedSetting(link, "target", "on")).toBe("_blank");
  expect(checkedSetting(link, "target", "off")).toBeNull();
  const image = first('<img alt="A cover" />', "img");
  expect(checkedSetting(image, "alt", "")).toBe("");
  expect(checkedSetting(image, "alt", null)).toBeNull();
  expect(checkedSetting(first("<input />", "input"), "required", "on")).toBe(
    "",
  );
});

test("a setting is written on the element in its file, and nothing else moves", async () => {
  const html = `<main>
  <a href="/books">All books</a>
  <img src="/cover.webp" />
</main>
`;
  const project = testProject({ [PAGE]: html });
  const read = () => readFileSync(join(project.root, PAGE), "utf8");
  const described = await describeElement(project, markOf(html, "a"));
  expect(described.settings.map((each) => each.name)).toEqual([
    "href",
    "target",
  ]);
  let done = await changeElement(
    project,
    markOf(html, "a"),
    described.version,
    readChange({
      op: "setting",
      name: "href",
      value: 'https://example.com/?a=1&b="2"',
    }),
  );
  expect(read()).toBe(`<main>
  <a href="https://example.com/?a=1&amp;b=&quot;2&quot;">All books</a>
  <img src="/cover.webp" />
</main>
`);
  done = await changeElement(
    project,
    done.at!,
    done.version,
    readChange({ op: "setting", name: "target", value: "on" }),
  );
  expect(read()).toContain('target="_blank"');
  done = await changeElement(
    project,
    done.at!,
    done.version,
    readChange({ op: "setting", name: "target", value: "off" }),
  );
  expect(read()).not.toContain("target");
  // An image's empty description is written: alt="" says decoration.
  const now = read();
  await changeElement(
    project,
    markOf(now, "img"),
    done.version,
    readChange({ op: "setting", name: "alt", value: "" }),
  );
  expect(read()).toContain('<img alt="" src="/cover.webp" />');
});

test("a refused setting writes nothing, and the same value writes nothing", async () => {
  const html = '<a href="/books">All books</a>\n';
  const project = testProject({ [PAGE]: html });
  const { version } = await describeElement(project, markOf(html, "a"));
  await expect(
    changeElement(
      project,
      markOf(html, "a"),
      version,
      readChange({ op: "setting", name: "href", value: "javascript:alert(1)" }),
    ),
  ).rejects.toThrow("href cannot be a javascript: address");
  expect(readFileSync(join(project.root, PAGE), "utf8")).toBe(html);
  const same = await changeElement(
    project,
    markOf(html, "a"),
    version,
    readChange({ op: "setting", name: "href", value: "/books" }),
  );
  expect(same.version).toBe(version);
});

test("inside a component, a bound setting is refused and a written one is set for every use", async () => {
  const card = `<a class="more" href="/books" data-testid="book-link">More</a>
<a class="buy" data-bascik-attr-href="shop">Buy</a>
`;
  const project = testProject({
    [PAGE]: "<book-link />\n",
    [CARD]: card,
  });
  const at = markOf(card, "a", CARD);
  const { version, kind } = await describeElement(project, at);
  expect(kind).toBe("component");
  await changeElement(
    project,
    at,
    version,
    readChange({ op: "setting", name: "href", value: "/all-books" }),
  );
  const now = readFileSync(join(project.root, CARD), "utf8");
  expect(now).toContain('href="/all-books"');
  const bound = [...walk(parseSource(now))].filter((e) => e.tag === "a")[1]!;
  await expect(
    changeElement(
      project,
      positionOf(now, CARD, bound.start),
      (await describeElement(project, positionOf(now, CARD, bound.start)))
        .version,
      readChange({ op: "setting", name: "href", value: "/x" }),
    ),
  ).rejects.toThrow('href is filled from the prop "shop"');
});

test("a setting change is read only with a name and a text or null value", () => {
  expect(readChange({ op: "setting", name: "href", value: null })).toEqual({
    op: "setting",
    name: "href",
    value: null,
  });
  for (const body of [
    { op: "setting", name: 1, value: "x" },
    { op: "setting", name: "a b", value: "x" },
    { op: "setting", name: "href", value: 3 },
    { op: "setting", name: "href" },
  ]) {
    expect(() => readChange(body)).toThrow();
  }
});
