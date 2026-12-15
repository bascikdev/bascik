import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createPage, pageFileName, pageFromLayout } from "./new-page.ts";
import { openProject, type Project } from "./project.ts";

const HOME = `<!doctype html>
<html lang="en">
  <head>
    <title>Corner Bookshop</title>
    <link rel="stylesheet" href="/css/styles.css" />
  </head>
  <body>
    <site-header />
    <main id="main" class="container">
      <h1>Corner Bookshop</h1>
      <book-card data-bascik-prop-title="Refactoring the Monolith" />
    </main>
    <site-footer />
  </body>
</html>
`;

test("the file name is the name in lowercase words joined by hyphens", () => {
  expect(pageFileName("Our Menu")).toBe("our-menu.html");
  expect(pageFileName("  Café hours! ")).toBe("cafe-hours.html");
  expect(pageFileName("FAQ & help")).toBe("faq-help.html");
  expect(pageFileName("2027 events")).toBe("2027-events.html");
});

test("a name that is empty, too long or has no letter or number is refused", () => {
  expect(() => pageFileName("   ")).toThrow("Give the page a name.");
  expect(() => pageFileName("x".repeat(61))).toThrow(/at most 60 characters/);
  expect(() => pageFileName("!!!")).toThrow(/at least one letter or number/);
});

test("the layout is kept outside <main>; inside is one heading with the name", () => {
  const { source, titled } = pageFromLayout(HOME, "index.html", "Our <Menu>");
  expect(titled).toBe(true);
  expect(source).toBe(
    HOME.replace(
      `
      <h1>Corner Bookshop</h1>
      <book-card data-bascik-prop-title="Refactoring the Monolith" />
    </main>`,
      `
      <h1>Our &lt;Menu&gt;</h1>
    </main>`,
    ).replace(
      "<title>Corner Bookshop</title>",
      "<title>Our &lt;Menu&gt;</title>",
    ),
  );
});

test("a title a build script writes is left, and said", () => {
  const layout = HOME.replace(
    "<title>Corner Bookshop</title>",
    "<site-head />",
  );
  const { source, titled } = pageFromLayout(layout, "index.html", "Hours");
  expect(titled).toBe(false);
  expect(source).toContain("<site-head />");
  expect(source).toContain("<h1>Hours</h1>");
});

test("a layout with no <main> is refused with what to do", () => {
  expect(() =>
    pageFromLayout("<body><h1>Hi</h1></body>", "landing.html", "Hours"),
  ).toThrow(/landing\.html has no <main> element/);
});

let root: string;
let project: Project;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "studio-new-page-"));
  await mkdir(join(root, "src/pages"), { recursive: true });
  await writeFile(join(root, "src/pages/index.html"), HOME);
  await writeFile(join(root, "src/pages/plain.html"), "<body><p>x</p></body>");
  project = openProject(root, ["src/components"]);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test("createPage writes the page from the page in view, else the home page", async () => {
  const made = await createPage(project, "Opening hours", "plain.html");
  expect(made).toEqual({
    page: "opening-hours.html",
    layout: "index.html",
    note: "",
  });
  const source = await readFile(
    join(root, "src/pages/opening-hours.html"),
    "utf8",
  );
  expect(source).toContain("<site-header />");
  expect(source).toContain("<h1>Opening hours</h1>");
});

test("createPage refuses a name whose page exists, and replaces nothing", async () => {
  await expect(createPage(project, "Index")).rejects.toThrow(
    "There is already a page index.html. Give the new page another name.",
  );
  expect(await readFile(join(root, "src/pages/index.html"), "utf8")).toBe(HOME);
});

test("a page whose search title a script writes gets a note saying so", async () => {
  await writeFile(
    join(root, "src/pages/index.html"),
    HOME.replace("<title>Corner Bookshop</title>", "<site-head />"),
  );
  const made = await createPage(project, "Hours");
  expect(made.note).toMatch(/still the one index\.html has/);
});
