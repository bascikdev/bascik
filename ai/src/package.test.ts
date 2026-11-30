import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeComponent, readCatalog } from "./catalog.ts";

const root = join(import.meta.dirname, "..");
const manifest = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
) as {
  files: string[];
  devDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  bascik: { components: string };
  exports: Record<string, string>;
  publishConfig: {
    exports: Record<string, { types: string; default: string }>;
  };
};
const components = join(root, manifest.bascik.components);

/** Every file under components/, by absolute path. */
async function packageFiles(): Promise<string[]> {
  const entries = await readdir(components, {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** The components: one HTML file each. */
async function componentFiles(): Promise<string[]> {
  return (await packageFiles()).filter((file) => file.endsWith(".html"));
}

/** The browser modules the components' scripts import, without their tests. */
async function moduleFiles(): Promise<string[]> {
  return (await packageFiles()).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
}

/**
 * The components that read the project's chat at request time, and the one
 * project module they may import: `src/lib/chat.ts`.
 */
const DATA_PARTS = [
  "chat-conversations",
  "chat-find",
  "chat-memories",
  "chat-models",
  "chat-turns",
];
const PROJECT_MODULE = "@/lib/chat.ts";

describe("the package", () => {
  it("offers its components to `bascik add`, and ships them", () => {
    expect(manifest.bascik.components).toBe("./components");
    expect(manifest.files).toContain("components/");
    expect(manifest.files).toContain("dist/");
    // The components' module tests stay in the repository.
    expect(manifest.files).toContain("!components/**/*.test.ts");
  });

  it("carries the metadata a published package needs", () => {
    const full = manifest as unknown as Record<string, unknown> & {
      publishConfig: { access: string; types: string };
      engines: { node: string };
    };
    expect(full.name).toBe("@bascik/ai");
    expect(full.license).toBe("MIT");
    expect(full.sideEffects).toBe(false);
    expect(full.engines.node).toBe(">=24.21.0");
    expect(full.publishConfig.access).toBe("public");
    expect(full.publishConfig.types).toBe("./dist/index.d.ts");
    expect(full.repository).toMatchObject({ directory: "ai" });
    // The lab notebook stays in the repository; npm gets the README.
    expect(manifest.files).toContain("README.md");
    expect(manifest.files).not.toContain("NOTES.md");
  });

  it("requires @bascik/bascik 1.2.0, the release with the security fixes, and develops against the workspace core", async () => {
    expect(manifest.peerDependencies["@bascik/bascik"]).toBe("^1.2.0");
    // The workspace core, whatever its version until 1.2.0 is published;
    // `yarn pack` writes it as a caret range on that version.
    expect(manifest.devDependencies["@bascik/bascik"]).toBe("workspace:^");
    const starter = JSON.parse(
      await readFile(join(root, "examples", "starter", "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect(starter.dependencies["@bascik/bascik"]).toBe(
      manifest.peerDependencies["@bascik/bascik"],
    );
    expect(await readFile(join(root, "README.md"), "utf8")).toContain(
      "`@bascik/bascik` 1.2.0 or newer",
    );
  });

  it("publishes built JavaScript for every entry it has in source", () => {
    // Node does not strip types under node_modules, so what is published is
    // dist/, while this repository runs src/ as it is.
    expect(Object.keys(manifest.publishConfig.exports)).toEqual(
      Object.keys(manifest.exports),
    );
    for (const [entry, source] of Object.entries(manifest.exports)) {
      const name = /^\.\/src\/(.+)\.ts$/.exec(source)![1]!;
      expect(manifest.publishConfig.exports[entry]).toEqual({
        types: `./dist/${name}.d.ts`,
        default: `./dist/${name}.js`,
      });
    }
  });

  it("ships components that work in any project", async () => {
    const files = await componentFiles();
    expect(files.length).toBeGreaterThan(15);
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const described = describeComponent(file, source);
      // A component a model or an editor can be told about.
      expect(described, file).not.toBeNull();
      expect(described!.description, file).not.toBe("");
      // No import of the project it came from: `@/` is the reader's own
      // root. The data parts are the exception, and theirs is one module.
      const project = [...source.matchAll(/["'](@\/[^"']*)["']/g)].map(
        ([, specifier]) => specifier,
      );
      const name = file.slice(file.lastIndexOf("/") + 1, -".html".length);
      if (DATA_PARTS.includes(name)) {
        expect(project.length, file).toBeGreaterThan(0);
        expect(new Set(project), file).toEqual(new Set([PROJECT_MODULE]));
        // Its script is a call into the package, with nothing to fork.
        expect(source, file).toMatch(/from "@bascik\/ai\/app"/);
        expect(source, file).not.toMatch(/<style/);
      } else {
        expect(project, file).toEqual([]);
        // A data part with no element of its own prints tags that carry
        // their own hooks; every other component has one.
        expect(source, file).toMatch(/data-testid="/);
      }
    }
  });

  it("has exactly the data parts it says read the project's chat", async () => {
    const names: string[] = [];
    for (const file of await componentFiles()) {
      const source = await readFile(file, "utf8");
      if (/<script[^>]*data-bascik-(server|stream)/.test(source)) {
        names.push(file.slice(file.lastIndexOf("/") + 1, -".html".length));
      }
    }
    // No other package component runs a script on the server.
    expect(names.sort()).toEqual([...DATA_PARTS].sort());
  });

  it("keeps a starter that is the all-in-one and what it needs, and nothing else", async () => {
    const starter = join(root, "examples", "starter");
    const page = await readFile(
      join(starter, "src", "pages", "index.html"),
      "utf8",
    );
    // The page's body is one tag.
    // Comments go until none is left, so one cannot hide inside another.
    let body = /<body>([\s\S]*)<\/body>/.exec(page)![1]!;
    for (let before = ""; before !== body;) {
      before = body;
      body = body.replace(/<!--[\s\S]*?-->/g, "");
    }
    expect(body.trim()).toBe("<chat-app />");
    // The head link a component cannot carry, and the theme.
    expect(page).toMatch(
      /<link rel="expect" href="#thread-ready" blocking="render" \/>/,
    );
    expect(page).toContain('<link rel="stylesheet" href="/style.css" />');
    // The module the data parts read, where they look for it.
    const chat = await readFile(join(starter, "src", "lib", "chat.ts"), "utf8");
    expect(chat).toMatch(/^export default \{\n {2}chat,/m);
    expect(chat).toContain("satisfies ChatProject");
    // One route file for every route chat-app's default parts post to.
    const app = await readFile(
      join(components, "chat", "chat-app.html"),
      "utf8",
    );
    const routes = (await readdir(join(starter, "src", "api")))
      .map((file) => file.replace(/\.ts$/, ""))
      .sort();
    expect(routes).toEqual(["file", "open", "send", "stop"]);
    for (const route of routes)
      expect(app, route).toContain(`\`/api/${route}\``);
    // Every theme token chat-app's reference names is one the starter sets.
    const style = await readFile(
      join(starter, "src", "pages", "style.css"),
      "utf8",
    );
    const tokens = [
      ...app.slice(0, app.indexOf("-->")).matchAll(/`(--[a-z-]+)`/g),
    ];
    expect(tokens.length).toBeGreaterThan(5);
    for (const [, token] of tokens) expect(style, token).toContain(`${token}:`);
    // chat-app holds parts that import modules beside them, which Bascik
    // bundles with esbuild: a copy of the starter must install it.
    expect(
      await readFile(join(components, "chat", "chat-enhance.html"), "utf8"),
    ).toMatch(/from "\.\/chat-root\//);
    const starterManifest = JSON.parse(
      await readFile(join(starter, "package.json"), "utf8"),
    ) as { devDependencies?: Record<string, string> };
    expect(starterManifest.devDependencies?.esbuild).toBe(
      manifest.devDependencies.esbuild,
    );
    expect(await readFile(join(starter, "README.md"), "utf8")).toContain(
      "npm i -D esbuild",
    );
    // The examples stay in the repository: a project copies one from there.
    expect(manifest.files).toContain("!examples/**");
  });

  it("ships browser modules that bundle into the components", async () => {
    const modules = await moduleFiles();
    expect(modules.length).toBeGreaterThan(0);
    for (const file of modules) {
      const source = await readFile(file, "utf8");
      // Each says what it is for, first thing.
      expect(source, file).toMatch(/^\/\*/);
      // Bascik bundles relative imports only: a package or `@/` import
      // would not resolve in the reader's project.
      for (const [, specifier] of source.matchAll(
        /^import\b[^"']*["']([^"']+)["']/gm,
      )) {
        expect(specifier, file).toMatch(/^\.\.?\//);
      }
    }
  });

  it("does not take a component's module folder for a component", async () => {
    const folder = join(components, "chat");
    const chat = await readCatalog(folder);
    const html = (await componentFiles())
      .filter((file) => file.startsWith(`${folder}/`))
      .map((file) => file.slice(folder.length + 1).replace(/\.html$/, ""))
      .sort();
    expect([...chat.keys()].sort()).toEqual(html);
  });

  it("brings a catalog a model can be taught as it is", async () => {
    const catalog = await readCatalog(join(components, "catalog"));
    expect([...catalog.keys()]).toContain("ask-button");
    expect([...catalog.keys()]).toContain("data-table");
    // The chat's own pieces are not a model's to write.
    expect(catalog.has("tool-approval")).toBe(false);
    expect(catalog.has("chat-enhance")).toBe(false);
  });

  it("names only components it brings in its descriptions", async () => {
    // A description is part of the prompt: a tag it names that the catalog
    // does not have teaches the model a component that is dropped.
    const catalog = await readCatalog(join(components, "catalog"));
    const prose = new Set(["plain-text", "self-closed", "single-choice"]);
    for (const entry of catalog.values()) {
      for (const [word] of entry.description.matchAll(
        /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b/g,
      )) {
        if (prose.has(word)) continue;
        expect(catalog.has(word), `${entry.name} names ${word}`).toBe(true);
      }
    }
  });

  it("gives no catalog component a vertical outer margin", async () => {
    // A reply is one spacing stack: the page spaces its parts, so a
    // component with a margin of its own sits twice as far from the next.
    // An ask-button is the exception: its buttons wrap in a row.
    const dir = join(components, "catalog");
    for (const file of (await readdir(dir)).filter((name) =>
      name.endsWith(".html"),
    )) {
      if (file === "ask-button.html") continue;
      const source = await readFile(join(dir, file), "utf8");
      const [, style = "", markup = ""] =
        /<style>([\s\S]*?)<\/style>([\s\S]*)/.exec(source) ?? [];
      const root = /<[a-z][a-z0-9-]*\s[^>]*?class="([^"\s]+)/.exec(markup);
      if (!root) continue;
      const rule = new RegExp(
        `(?:^|[\\s,}])\\.${root[1]}\\s*\\{([^}]*)\\}`,
      ).exec(style)?.[1];
      for (const [, property, value] of (rule ?? "").matchAll(
        /(margin(?:-top|-bottom|-block(?:-start|-end)?)?)\s*:\s*([^;]+);/g,
      )) {
        const values = value.trim().split(/\s+/);
        // The top and bottom of each shorthand: margin is top right bottom
        // left, margin-block is start end, each repeating when left out.
        const vertical =
          property === "margin"
            ? [values[0], values[2] ?? values[0]]
            : property === "margin-block"
              ? [values[0], values[1] ?? values[0]]
              : [values[0]];
        expect(
          vertical.every((length) => /^0[a-z%]*$/.test(length ?? "")),
          `${file}: .${root[1]} { ${property}: ${value} }`,
        ).toBe(true);
      }
    }
  });

  it("reads several catalog folders, the later one winning", async () => {
    const both = await readCatalog([
      join(components, "catalog"),
      join(root, "demo", "src", "genui"),
    ]);
    expect(both.has("ask-button")).toBe(true);
    expect(both.has("book-card")).toBe(true);
  });
});
