import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { rememberUndo } from "./own-changes.ts";
import { openProject } from "./project.ts";
import { fromMark, openSource, saveSource } from "./source-file.ts";

const ME = "ada";

function project() {
  const base = mkdtempSync(join(tmpdir(), "studio-source-file-"));
  const root = join(base, "site");
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  mkdirSync(join(base, "components", "site-header"), { recursive: true });
  writeFileSync(join(root, "src", "pages", "index.html"), "<p>Home</p>\n");
  writeFileSync(
    join(base, "components", "site-header", "site-header.html"),
    "<header>Books</header>\n",
  );
  return {
    root,
    base,
    project: openProject(root, [join(base, "components")]),
  };
}

describe("the source editor's files", () => {
  it("names files as marks do", () => {
    expect(fromMark("src/pages/index.html")).toBe("pages/index.html");
    expect(fromMark("../components/a-b/a-b.html")).toBe(
      "../components/a-b/a-b.html",
    );
  });

  it("opens a page and a shared component with their versions, and saves over them", async () => {
    const { root, base, project: site } = project();
    const page = await openSource(site, "src/pages/index.html");
    expect(page.text).toBe("<p>Home</p>\n");
    const saved = await saveSource(
      site,
      "src/pages/index.html",
      "<p>Books</p>\n",
      page.version,
      ME,
    );
    expect(readFileSync(join(root, "src/pages/index.html"), "utf8")).toBe(
      "<p>Books</p>\n",
    );
    expect(saved.version).not.toBe(page.version);
    const header = await openSource(
      site,
      "../components/site-header/site-header.html",
    );
    await saveSource(
      site,
      header.file,
      "<header>Authors</header>\n",
      header.version,
      ME,
    );
    expect(
      readFileSync(
        join(base, "components/site-header/site-header.html"),
        "utf8",
      ),
    ).toBe("<header>Authors</header>\n");
  });

  it("refuses a save over a file that changed since it was opened, and writes nothing", async () => {
    const { root, project: site } = project();
    const page = await openSource(site, "src/pages/index.html");
    writeFileSync(join(root, "src/pages/index.html"), "<p>Agent's</p>\n");
    await expect(
      saveSource(
        site,
        "src/pages/index.html",
        "<p>Mine</p>\n",
        page.version,
        ME,
      ),
    ).rejects.toThrow("changed since you opened it");
    expect(readFileSync(join(root, "src/pages/index.html"), "utf8")).toBe(
      "<p>Agent's</p>\n",
    );
  });

  it.each([
    ["src/pages/index.html", "site/src/pages/index.html"],
    [
      "../components/site-header/site-header.html",
      "components/site-header/site-header.html",
    ],
  ])(
    "saves %s after an Undo of the person's own save, and not after anyone's change",
    async (file, on) => {
      const { base, project: site } = project();
      const path = join(realpathSync(base), on);
      const { text: first, version } = await openSource(site, file);
      const save = (text: string, over: string, person = ME) =>
        saveSource(site, file, text, over, person);
      const undo = (from: string, to: string) => {
        rememberUndo(ME, path, from, to);
        writeFileSync(path, to);
      };
      const two = await save("two\n", version);
      undo("two\n", first);
      await expect(save("theirs\n", two.version, "sam")).rejects.toThrow(
        "changed since you opened it",
      );
      const three = await save("three\n", two.version);
      expect(readFileSync(path, "utf8")).toBe("three\n");
      // Made again (Redo) is a text the editor does not show.
      undo("three\n", first);
      undo(first, "three\n");
      await expect(save("four\n", version)).rejects.toThrow("changed since");
      undo("three\n", first);
      writeFileSync(path, "theirs\n");
      await expect(save("four\n", three.version)).rejects.toThrow(
        "changed since",
      );
      expect(readFileSync(path, "utf8")).toBe("theirs\n");
    },
  );

  it("takes a save that changes nothing for no change", async () => {
    const { base, project: site } = project();
    const file = "src/pages/index.html";
    const path = join(realpathSync(base), "site", file);
    const { text: first, version } = await openSource(site, file);
    const two = await saveSource(site, file, "two\n", version, ME);
    rememberUndo(ME, path, "two\n", first);
    writeFileSync(path, first);
    await saveSource(site, file, first, version, ME);
    // An editor that still shows "two" saves over the Undo, as before it.
    await saveSource(site, file, "three\n", two.version, ME);
    expect(readFileSync(path, "utf8")).toBe("three\n");
  });

  it("reaches nothing outside the project's folders", async () => {
    const { project: site } = project();
    await expect(openSource(site, "../../etc/passwd")).rejects.toThrow();
    await expect(openSource(site, "/etc/hosts")).rejects.toThrow();
  });
});

describe("the editor reaches the whole project", () => {
  it("opens the config, a script and an article; refuses .env, node_modules and dist", async () => {
    const { root, project: site } = project();
    writeFileSync(join(root, "bascik.config.ts"), "export default {};\n");
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts", "feed.ts"), "// feed\n");
    writeFileSync(join(root, ".env"), "BASCIK_SITE_URL=https://example.test\n");
    expect((await openSource(site, "bascik.config.ts")).text).toBe(
      "export default {};\n",
    );
    const script = await openSource(site, "scripts/feed.ts");
    await saveSource(
      site,
      "scripts/feed.ts",
      "// feed 2\n",
      script.version,
      ME,
    );
    expect(readFileSync(join(root, "scripts/feed.ts"), "utf8")).toBe(
      "// feed 2\n",
    );
    await expect(openSource(site, ".env")).rejects.toThrow(/secrets/);
    await expect(openSource(site, "node_modules/x/index.js")).rejects.toThrow(
      /not the site's own code/,
    );
    await expect(openSource(site, "dist/index.html")).rejects.toThrow(
      /not the site's own code/,
    );
    await expect(openSource(site, "src/../.env")).rejects.toThrow(/\.\./);
    await expect(openSource(site, "photo.png")).rejects.toThrow(/text files/);
  });
});
