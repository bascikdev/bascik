import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { USAGE, parseCliOptions } from "./cli.js";
import {
  CLOUDFLARE_E2E_APP_SPEC,
  CLOUDFLARE_GITIGNORE,
  E2E_APP_SPEC,
  FEATURE_CARD_CSS,
  FEATURE_CARD_HTML,
  FEATURE_CARD_TEST,
  GITIGNORE,
  HELLO_API_ROUTE,
  MY_COUNTER_CSS,
  NETLIFY_GITIGNORE,
  NETLIFY_TOML,
  MY_COUNTER_HTML,
  CONTACT_FORM_HTML,
  CONTACT_FORM_CSS,
  MY_COUNTER_TEST,
  PACKAGE_JSON,
  PLAYWRIGHT_CONFIG,
  SITE_FOOTER_CSS,
  SITE_FOOTER_HTML,
  SITE_FOOTER_TEST,
  SITE_HEADER_CSS,
  SITE_HEADER_HTML,
  SITE_HEADER_TEST,
  SITE_META_HTML,
  SITE_META_TEST,
  STYLES_CSS,
  VITE_CONFIG,
  VSCODE_LAUNCH_JSON,
  VSCODE_SETTINGS_JSON,
  ABOUT_PAGE,
  CONTACT_PAGE,
  edgePage,
  MANUAL_SETUP_URL,
  ScaffoldTargetError,
  indexPage,
  NOT_FOUND_PAGE,
  packageNameOf,
  scaffold,
  siteNameOf,
  validateProjectName,
  ADAPTERS,
  DEFAULT_TEMPLATE,
  escapeHtml,
} from "./scaffold.js";
import { CLAUDE_MD, agentsMd } from "./agent-setup.js";
import { parseJsonc } from "./vscode-settings.js";
import { TEMPLATES, TEMPLATE_ALIASES, templateNamed } from "./templates.js";

/** What an unknown or missing --template value is told to choose from. */
const TEMPLATE_CHOICES = [
  ...TEMPLATES.map((template) => template.name),
  ...Object.keys(TEMPLATE_ALIASES),
].join(", ");

// ─── Mocks ───────────────────────────────────────────────────────────────────

const enoent = (): never => {
  throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
};

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn(async () => undefined),
  // The project folder does not exist yet unless a test says otherwise.
  stat: vi.fn(async () => enoent()),
  lstat: vi.fn(async () => enoent()),
  // A new project folder has no files yet, so every read finds nothing.
  readFile: vi.fn(async () => {
    throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
  }),
  writeFile: vi.fn(async () => undefined),
}));

import { lstat, mkdir, readFile, stat, writeFile } from "node:fs/promises";

/** Whether a `^x.y.z` range admits `version`: the same major, at or above the floor. */
function caretAdmits(range: string, version: string): boolean {
  const floor = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range);
  const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!floor || !actual)
    throw new Error(`Not a caret range and version: ${range}, ${version}`);
  const [a, b] = [floor, actual].map((match) => match.slice(1).map(Number));
  if (a[0] !== b[0]) return false;
  for (let index = 1; index < 3; index++)
    if (a[index] !== b[index]) return b[index] > a[index];
  return true;
}

const mockMkdir = mkdir as ReturnType<typeof vi.fn>;
const mockStat = stat as ReturnType<typeof vi.fn>;
const mockLstat = lstat as ReturnType<typeof vi.fn>;
const mockReadFile = readFile as ReturnType<typeof vi.fn>;
const mockWriteFile = writeFile as ReturnType<typeof vi.fn>;

vi.spyOn(console, "log").mockImplementation(() => {});

const writtenTo = (suffix: string): string | undefined => {
  for (const call of mockWriteFile.mock.calls) {
    if (String(call[0]).replace(/\\/g, "/").endsWith(suffix))
      return call[1] as string;
  }
  return undefined;
};

const allWrittenPaths = (): string[] =>
  mockWriteFile.mock.calls.map((c) => String(c[0]).replace(/\\/g, "/"));

describe("parseCliOptions", () => {
  it("starts development by default for the non-interactive yes mode", () => {
    expect(parseCliOptions(["my-site", "-y"])).toEqual({
      yesFlag: true,
      noDevFlag: false,
      noInstallFlag: false,
      noSkillsFlag: false,
      template: undefined,
      projectName: "my-site",
      helpFlag: false,
    });
  });

  it("supports bounded non-interactive scaffolding without changing install behavior", () => {
    expect(parseCliOptions(["my-site", "--yes", "--no-dev"])).toEqual({
      yesFlag: true,
      noDevFlag: true,
      noInstallFlag: false,
      noSkillsFlag: false,
      template: undefined,
      projectName: "my-site",
      helpFlag: false,
    });
  });

  it("supports skipping install with --no-install", () => {
    expect(
      parseCliOptions(["my-site", "-y", "--no-install", "--no-dev"]),
    ).toEqual({
      yesFlag: true,
      noDevFlag: true,
      noInstallFlag: true,
      noSkillsFlag: false,
      template: undefined,
      projectName: "my-site",
      helpFlag: false,
    });
  });

  it("leaves the project name undefined when no positional is given", () => {
    expect(parseCliOptions(["-y"]).projectName).toBeUndefined();
    expect(parseCliOptions([]).template).toBeUndefined();
  });

  it("reads --template in both forms without consuming it as the project name", () => {
    const options = parseCliOptions(["--template", "default", "my-site"]);
    expect(options.template).toBe(DEFAULT_TEMPLATE);
    expect(options.adapter).toBeUndefined();
    expect(options.projectName).toBe("my-site");
    expect(parseCliOptions(["my-site", "--template", "default"])).toEqual(
      options,
    );
    expect(parseCliOptions(["my-site", "--template=default", "-y"])).toEqual({
      ...options,
      yesFlag: true,
    });
  });

  it("accepts every registered template by name, and static as the default's alias, ignoring case", () => {
    for (const template of TEMPLATES) {
      expect(parseCliOptions(["--template", template.name]).template).toBe(
        template,
      );
      expect(
        parseCliOptions([`--template=${template.name.toUpperCase()}`]).template,
      ).toBe(template);
    }
    expect(parseCliOptions(["--template=static"]).template).toBe(
      DEFAULT_TEMPLATE,
    );
  });

  it("reads the older --template cloudflare and --template netlify as the adapter, with the default template", () => {
    for (const args of [
      ["--template", "cloudflare", "my-site"],
      ["my-site", "--template=Cloudflare"],
    ]) {
      const options = parseCliOptions(args);
      expect(options.adapter).toBe("cloudflare");
      expect(options.template).toBeUndefined();
      expect(options.projectName).toBe("my-site");
    }
    expect(parseCliOptions(["--template", "netlify"]).adapter).toBe("netlify");
  });

  it("rejects an unknown template with the available choices", () => {
    expect(() => parseCliOptions(["--template", "vercel"])).toThrow(
      `Unknown template "vercel". Choose one of: ${TEMPLATE_CHOICES}.`,
    );
    expect(() => parseCliOptions(["--template=vercel"])).toThrow(
      /Unknown template/,
    );
  });

  it("rejects --template without a value, including when a flag follows it", () => {
    expect(() => parseCliOptions(["--template"])).toThrow(
      `--template needs a value. Choose one of: ${TEMPLATE_CHOICES}.`,
    );
    expect(() => parseCliOptions(["--template", "-y"])).toThrow(
      /--template needs a value/,
    );
    expect(() => parseCliOptions(["--template="])).toThrow(
      /--template needs a value/,
    );
  });

  // `npm create bascik my-site --template cloudflare` (no `--`) reaches the CLI
  // as ["my-site", "cloudflare"]: npm keeps the flag and forwards its value as a
  // plain argument, so a second positional must be reported, not dropped.
  it("rejects a stray second positional and points at the -- form", () => {
    expect(() => parseCliOptions(["my-site", "cloudflare", "-y"], {})).toThrow(
      'Unexpected argument "cloudflare". When running through npm create, put flags after "--": npm create bascik my-site -- --adapter cloudflare',
    );
  });

  it("honors npm's consumed -y through npm_config_yes", () => {
    expect(parseCliOptions(["my-site"], { npm_config_yes: "true" })).toEqual({
      yesFlag: true,
      noDevFlag: false,
      noInstallFlag: false,
      noSkillsFlag: false,
      template: undefined,
      projectName: "my-site",
      helpFlag: false,
    });
    expect(parseCliOptions(["my-site"], {}).yesFlag).toBe(false);
    expect(parseCliOptions(["my-site"], { npm_config_yes: "" }).yesFlag).toBe(
      false,
    );
  });

  it("honors npm's consumed --template=<name> through npm_config_template", () => {
    expect(
      parseCliOptions(["my-site"], { npm_config_template: "static" }).template,
    ).toBe(DEFAULT_TEMPLATE);
    expect(
      parseCliOptions(["my-site"], { npm_config_template: "cloudflare" })
        .adapter,
    ).toBe("cloudflare");
    expect(() =>
      parseCliOptions(["my-site"], { npm_config_template: "vercel" }),
    ).toThrow(/Unknown template "vercel"/);
  });

  it("prefers an explicit --template over npm_config_template", () => {
    const options = parseCliOptions(["my-site", "--template", "default"], {
      npm_config_template: "cloudflare",
    });
    expect(options.template).toBe(DEFAULT_TEMPLATE);
    expect(options.adapter).toBeUndefined();
  });

  it("reports the two-token form npm reduced to npm_config_template=true", () => {
    expect(() =>
      parseCliOptions(["my-site"], { npm_config_template: "true" }),
    ).toThrow(
      'npm kept --template for itself and dropped its value. Put flags after "--": npm create bascik my-site -- --adapter cloudflare',
    );
  });

  it("reads --adapter in both forms, ignoring case", () => {
    const options = parseCliOptions(["--adapter", "cloudflare", "my-site"]);
    expect(options.adapter).toBe("cloudflare");
    expect(options.template).toBeUndefined();
    expect(options.projectName).toBe("my-site");
    expect(parseCliOptions(["my-site", "--adapter", "cloudflare"])).toEqual(
      options,
    );
    expect(parseCliOptions(["my-site", "--adapter=netlify"]).adapter).toBe(
      "netlify",
    );
    expect(parseCliOptions(["--adapter", "Netlify"]).adapter).toBe("netlify");
  });

  it("--adapter none is no adapter", () => {
    expect(parseCliOptions(["--adapter", "none"]).adapter).toBeUndefined();
    expect(parseCliOptions(["--adapter=none"]).adapter).toBeUndefined();
  });

  it("combines --adapter with any template, in either order", () => {
    for (const template of TEMPLATES) {
      for (const args of [
        ["--template", template.name, "--adapter", "netlify"],
        ["--adapter=netlify", `--template=${template.name}`],
      ]) {
        const options = parseCliOptions(args);
        expect(options.template).toBe(template);
        expect(options.adapter).toBe("netlify");
      }
    }
    const none = parseCliOptions(["--template", "static", "--adapter", "none"]);
    expect(none.template).toBe(DEFAULT_TEMPLATE);
    expect(none.adapter).toBeUndefined();
  });

  it("accepts the older --template <adapter> next to the same --adapter", () => {
    expect(
      parseCliOptions(["--template", "cloudflare", "--adapter", "cloudflare"])
        .adapter,
    ).toBe("cloudflare");
  });

  it("misuse: --template and --adapter naming different adapters is refused", () => {
    expect(() =>
      parseCliOptions(["--template", "cloudflare", "--adapter", "netlify"]),
    ).toThrow(
      "--template cloudflare and --adapter netlify ask for different adapters. Pass only --adapter.",
    );
    expect(() =>
      parseCliOptions(["--adapter=none", "--template=netlify"]),
    ).toThrow(
      "--template netlify and --adapter none ask for different adapters. Pass only --adapter.",
    );
  });

  it("misuse: an unknown adapter is refused with the choices", () => {
    expect(() => parseCliOptions(["--adapter", "vercel"])).toThrow(
      'Unknown adapter "vercel". Choose one of: cloudflare, netlify, none.',
    );
    // Template names are not adapters.
    expect(() => parseCliOptions(["--adapter=default"])).toThrow(
      /Unknown adapter "default"/,
    );
  });

  it("misuse: --adapter without a value is refused, including when a flag follows it", () => {
    expect(() => parseCliOptions(["--adapter"])).toThrow(
      "--adapter needs a value. Choose one of: cloudflare, netlify, none.",
    );
    expect(() => parseCliOptions(["--adapter", "-y"])).toThrow(
      /--adapter needs a value/,
    );
    expect(() => parseCliOptions(["--adapter="])).toThrow(
      /--adapter needs a value/,
    );
  });

  it("misuse: a typo of --adapter is refused, pointing at --adapter", () => {
    expect(() => parseCliOptions(["--adaptor", "netlify"])).toThrow(
      'Unknown option "--adaptor". Did you mean "--adapter"?',
    );
  });

  it("honors npm's consumed --adapter=<name> through npm_config_adapter", () => {
    expect(
      parseCliOptions(["my-site"], { npm_config_adapter: "netlify" }).adapter,
    ).toBe("netlify");
    expect(() =>
      parseCliOptions(["my-site"], { npm_config_adapter: "vercel" }),
    ).toThrow(/Unknown adapter "vercel"/);
    // An explicit flag wins over what npm kept.
    expect(
      parseCliOptions(["my-site", "--adapter", "none"], {
        npm_config_adapter: "cloudflare",
      }).adapter,
    ).toBeUndefined();
  });

  it("reports the two-token form npm reduced to npm_config_adapter=true", () => {
    expect(() =>
      parseCliOptions(["my-site"], { npm_config_adapter: "true" }),
    ).toThrow(
      'npm kept --adapter for itself and dropped its value. Put flags after "--": npm create bascik my-site -- --adapter cloudflare',
    );
  });
});

describe("escapeHtml", () => {
  it("escapes the five characters that are markup in text and quoted attributes", () => {
    expect(escapeHtml(`Tom & "Jerry" <b>'s`)).toBe(
      "Tom &amp; &quot;Jerry&quot; &lt;b&gt;&#39;s",
    );
  });

  it("leaves plain names and replacement tokens alone, and escapes an ampersand once", () => {
    expect(escapeHtml("my-site")).toBe("my-site");
    expect(escapeHtml("$& $1 $`")).toBe("$&amp; $1 $`");
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
    expect(escapeHtml("")).toBe("");
  });
});

// The registry every template is added to: these hold for a template nobody has written yet.
describe("template registry", () => {
  it("lists the default template first, with unique lowercase names that are not adapter names or aliases", () => {
    expect(TEMPLATES[0]).toBe(DEFAULT_TEMPLATE);
    const names = TEMPLATES.map((template) => template.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toMatch(/^[a-z][a-z-]*$/);
      expect(ADAPTERS as readonly string[]).not.toContain(name);
      expect(name).not.toBe("none");
      expect(Object.keys(TEMPLATE_ALIASES)).not.toContain(name);
    }
    for (const target of Object.values(TEMPLATE_ALIASES))
      expect(names).toContain(target);
  });

  it("finds a template by name or alias without case, and nothing for an adapter or a typo", () => {
    expect(templateNamed("Default")).toBe(DEFAULT_TEMPLATE);
    expect(templateNamed("STATIC")).toBe(DEFAULT_TEMPLATE);
    expect(templateNamed("cloudflare")).toBeUndefined();
    expect(templateNamed("defaults")).toBeUndefined();
    expect(templateNamed("constructor")).toBeUndefined();
  });

  it("names every template with its summary in the usage text", () => {
    for (const template of TEMPLATES) {
      expect(template.summary.length).toBeGreaterThan(10);
      expect(USAGE).toContain(template.summary);
    }
  });

  it.each(
    TEMPLATES.flatMap((template) =>
      ([undefined, ...ADAPTERS] as const).map(
        (adapter) =>
          [template.name, adapter ?? "none", template, adapter] as const,
      ),
    ),
  )(
    "the %s template with adapter %s writes each path once, inside folders it declares, and leaves the shared files alone",
    (_name, _adapterName, template, adapter) => {
      const context = { siteName: "My Site", adapter };
      const files = template.files(context);
      const paths = files.map(([path]) => path);
      expect(new Set(paths).size).toBe(paths.length);
      const dirs = new Set([
        "e2e",
        "src/pages/assets",
        ...(adapter ? ["src/api"] : []),
        ...template.directories(context),
      ]);
      // A folder is made with its parents, so a file may sit in a declared folder or above one.
      const made = [...dirs].map((dir) => `${dir}/`);
      for (const path of paths) {
        expect(path).not.toMatch(/^\/|\\|\.\./);
        const folder = path.slice(0, path.lastIndexOf("/") + 1);
        expect(
          made.some((dir) => dir.startsWith(folder)),
          `${path} is in a folder the template does not declare`,
        ).toBe(true);
      }
      // Written for every template by scaffold itself.
      for (const shared of [
        "package.json",
        "vite.config.ts",
        ".gitignore",
        "netlify.toml",
        "e2e/playwright.config.ts",
        "src/api/hello.ts",
        "src/pages/favicon.ico",
        "src/pages/assets/favicon.svg",
        "AGENTS.md",
        "CLAUDE.md",
      ])
        expect(paths).not.toContain(shared);
      // What every site needs, whatever its kind.
      for (const required of [
        "e2e/app.spec.ts",
        "src/pages/index.html",
        "src/pages/404.html",
      ])
        expect(paths).toContain(required);
    },
  );
});

// ─── validateProjectName ──────────────────────────────────────────────────────

describe("validateProjectName", () => {
  it("accepts a simple name", () => {
    expect(validateProjectName("my-app")).toBeNull();
  });

  it("accepts names with numbers and dots", () => {
    expect(validateProjectName("app.v2")).toBeNull();
  });

  it("rejects an empty string", () => {
    expect(validateProjectName("")).not.toBeNull();
  });

  it("rejects invalid directory names with special characters", () => {
    const res = validateProjectName("my app*invalid");
    expect(res).not.toBeNull();
    expect(res).toContain("is not a valid directory name");
  });

  it("accepts a relative path, a scoped name and capitals", () => {
    expect(validateProjectName("sites/my-site")).toBeNull();
    expect(validateProjectName("@acme/site")).toBeNull();
    expect(validateProjectName("MySite")).toBeNull();
  });

  it.each([".", "..", "../sibling", "a/../..", "sites/./x"])(
    "misuse: refuses %j, which writes into the current or a parent folder, and points at the manual setup",
    (name) => {
      const res = validateProjectName(name);
      expect(res).toContain('"." or ".."');
      expect(res).toContain(MANUAL_SETUP_URL);
    },
  );

  it("misuse: refuses an absolute path, which would be created under the current folder instead", () => {
    expect(validateProjectName("/tmp/site")).toContain("is an absolute path");
  });

  it.each(["my site", " my-site", "my-site "])(
    "misuse: refuses %j, with a space the printed cd command and npm cannot use",
    (name) => {
      expect(validateProjectName(name)).toContain("contains a space");
    },
  );

  it.each([" ", "   ", "\t"])(
    "misuse: refuses the blank name %j as empty, not with an empty dashed suggestion",
    (name) => {
      const res = validateProjectName(name);
      expect(res).toBe("Project name cannot be empty.");
    },
  );

  it("suggests the dashed name for a name with spaces", () => {
    expect(validateProjectName("my  site")).toContain('"my-site"');
  });

  it.each(["a//b", "my-site/"])(
    "misuse: refuses %j, which has an empty path segment",
    (name) => {
      expect(validateProjectName(name)).toContain("empty path segment");
    },
  );

  it("misuse: refuses a hidden folder name", () => {
    expect(validateProjectName(".site")).toContain('with "."');
  });
});

describe("packageNameOf and siteNameOf", () => {
  it("uses the name as it is when it is already a package name", () => {
    expect(packageNameOf("my-site")).toBe("my-site");
    expect(siteNameOf("my-site")).toBe("my-site");
  });

  it("lowercases the package name and keeps the site name's capitals", () => {
    expect(packageNameOf("MySite")).toBe("mysite");
    expect(siteNameOf("MySite")).toBe("MySite");
  });

  it("uses the last segment of a nested path", () => {
    expect(packageNameOf("sites/My-Site")).toBe("my-site");
    expect(siteNameOf("sites/My-Site")).toBe("My-Site");
  });

  it("keeps a scoped name scoped", () => {
    expect(packageNameOf("@Acme/Site")).toBe("@acme/site");
  });

  it("drops a leading underscore, which npm does not allow", () => {
    expect(packageNameOf("_site")).toBe("site");
  });
});

// ─── Template exports ─────────────────────────────────────────────────────────

describe("PACKAGE_JSON", () => {
  it("is valid JSON", () => {
    expect(() => JSON.parse(PACKAGE_JSON("my-app"))).not.toThrow();
  });

  it("sets type:module, dev, build, lint, test, and e2e scripts", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    expect(pkg.type).toBe("module");
    expect(pkg.scripts.dev).toBe("bascik");
    expect(pkg.scripts.build).toBe("bascik --build");
    // One command for the whole project: `bascik --check` runs the per-file linter and the project-wide checks.
    expect(pkg.scripts.lint).toBe("bascik --check");
    expect(pkg.scripts.test).toBe("vitest run");
    expect(pkg.scripts["test:watch"]).toBe("vitest");
    expect(pkg.scripts["test:coverage"]).toBe("vitest run --coverage");
    expect(pkg.scripts.e2e).toBe(
      "playwright test --config e2e/playwright.config.ts",
    );
  });

  it("includes language-server, vitest, coverage-v8, and playwright in devDependencies", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    // `bascik --check` skips the per-file checks when the language server is not installed.
    expect(pkg.devDependencies["@bascik/language-server"]).toBeDefined();
    expect(pkg.devDependencies.vitest).toBeDefined();
    expect(pkg.devDependencies["@vitest/coverage-v8"]).toBeDefined();
    expect(pkg.devDependencies["@playwright/test"]).toBeDefined();
  });

  it("includes Bascik as a dependency", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    expect(pkg.dependencies["@bascik/bascik"]).toBeDefined();
  });

  it("depends on @bascik/bascik with ^1.4.0 and @bascik/language-server with ^1.0.0, which admit the current workspace versions", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const pkgJson = JSON.parse(
      readFileSync(resolve(repoRoot, "pkg/package.json"), "utf8"),
    ) as { version: string };
    const lspJson = JSON.parse(
      readFileSync(resolve(repoRoot, "lsp/package.json"), "utf8"),
    ) as { version: string };
    const adapterJson = JSON.parse(
      readFileSync(
        resolve(repoRoot, "adapters/cloudflare/package.json"),
        "utf8",
      ),
    ) as {
      version: string;
      peerDependencies: Record<string, string>;
    };
    const scaffolded = JSON.parse(PACKAGE_JSON("my-app"));
    const cloudflare = JSON.parse(PACKAGE_JSON("my-app", "cloudflare"));

    // npm installs the newest release the range admits, so the floor stays at
    // the oldest release a new project should run (1.4.0, for the starter's
    // pages.excludeFromBuild) instead of following each release.
    expect(scaffolded.dependencies["@bascik/bascik"]).toBe("^1.4.0");
    expect(scaffolded.devDependencies["@bascik/language-server"]).toBe(
      "^1.0.0",
    );
    expect(caretAdmits("^1.4.0", pkgJson.version)).toBe(true);
    expect(caretAdmits("^1.0.0", lspJson.version)).toBe(true);
    // The adapter's peer range names the oldest @bascik/bascik it needs, not the
    // newest one: a new pkg minor must not force an adapter release.
    expect(
      caretAdmits(
        adapterJson.peerDependencies["@bascik/bascik"],
        pkgJson.version,
      ),
    ).toBe(true);
    // The adapter's range is a floor too: an adapter patch must not force a
    // create-bascik release, as long as the range admits it.
    expect(cloudflare.devDependencies["@bascik/adapter-cloudflare"]).toBe(
      "^1.0.0",
    );
    expect(caretAdmits("^1.0.0", adapterJson.version)).toBe(true);
  });

  it("depends on @bascik/adapter-netlify with ^1.0.0, which admits the workspace version, for the netlify template", () => {
    const repoRoot = resolve(import.meta.dirname, "../..");
    const adapterJson = JSON.parse(
      readFileSync(resolve(repoRoot, "adapters/netlify/package.json"), "utf8"),
    ) as {
      version: string;
      peerDependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const pkgJson = JSON.parse(
      readFileSync(resolve(repoRoot, "pkg/package.json"), "utf8"),
    ) as { version: string };
    const netlify = JSON.parse(PACKAGE_JSON("my-app", "netlify"));
    expect(netlify.devDependencies["@bascik/adapter-netlify"]).toBe("^1.0.0");
    expect(caretAdmits("^1.0.0", adapterJson.version)).toBe(true);
    expect(netlify.devDependencies["netlify-cli"]).toBe(
      adapterJson.devDependencies["netlify-cli"],
    );
    expect(
      caretAdmits(
        adapterJson.peerDependencies["@bascik/bascik"],
        pkgJson.version,
      ),
    ).toBe(true);
    expect(netlify.scripts.build).toBe(
      "bascik --build --target netlify && bascik-netlify-install",
    );
    expect(netlify.scripts.dev).toBe("bascik");
    expect(netlify.scripts["dev:netlify"]).toBe("bascik --target netlify");
    expect(netlify.scripts["dev:cloudflare"]).toBeUndefined();
    expect(netlify.scripts.preview).toBe(
      "npx --yes netlify-cli dev --dir publish",
    );
    expect(netlify.scripts.deploy).toBe(
      "npx --yes netlify-cli deploy --build --prod",
    );
    expect(netlify.devDependencies).not.toHaveProperty("wrangler");
    for (const template of ["default", "cloudflare"] as const) {
      expect(
        JSON.parse(
          PACKAGE_JSON("my-app", template === "default" ? undefined : template),
        ).devDependencies,
      ).not.toHaveProperty("netlify-cli");
    }
  });

  it("parses --template netlify and ships its netlify.toml and ignores", () => {
    expect(parseCliOptions(["my-site", "--template", "netlify"]).adapter).toBe(
      "netlify",
    );
    expect(NETLIFY_TOML).toContain('publish = "publish"');
    expect(NETLIFY_TOML).toContain("BASCIK_SITE_URL=${BASCIK_SITE_URL:-$URL}");
    expect(NETLIFY_GITIGNORE).toContain("publish/\n");
    expect(NETLIFY_GITIGNORE).toContain(".netlify/\n");
    expect(NETLIFY_GITIGNORE.startsWith(GITIGNORE)).toBe(true);
  });

  it("uses the supplied name", () => {
    const pkg = JSON.parse(PACKAGE_JSON("cool-site"));
    expect(pkg.name).toBe("cool-site");
  });

  it("declares the same Node 24.21 engine floor as the bascik package", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    expect(pkg.engines.node).toBe(">=24.21.0");
  });

  it("treats the default template the same as no template", () => {
    expect(PACKAGE_JSON("my-app")).toBe(PACKAGE_JSON("my-app"));
  });

  it("leaves wrangler and the adapter out of the default template", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    expect(pkg.scripts.dev).toBe("bascik");
    expect(pkg.devDependencies["@bascik/adapter-cloudflare"]).toBeUndefined();
    expect(pkg.devDependencies.wrangler).toBeUndefined();
    expect(pkg.scripts.preview).toBeUndefined();
    expect(pkg.scripts.deploy).toBeUndefined();
  });

  describe("cloudflare template", () => {
    const pkg = JSON.parse(PACKAGE_JSON("my-app", "cloudflare"));

    it("builds the Cloudflare bundle, keeps dev on the Bascik dev server, and gives the watched platform runtime its own script", () => {
      expect(pkg.scripts.dev).toBe("bascik");
      expect(pkg.scripts["dev:cloudflare"]).toBe("bascik --target cloudflare");
      expect(pkg.scripts["dev:netlify"]).toBeUndefined();
      expect(pkg.scripts.build).toBe("bascik --build --target cloudflare");
    });

    it("previews and deploys from the emitted target directory", () => {
      expect(pkg.scripts.preview).toBe(
        "cd dist/.bascik/cloudflare && wrangler dev",
      );
      expect(pkg.scripts.deploy).toBe(
        "cd dist/.bascik/cloudflare && wrangler deploy",
      );
    });

    it("adds the adapter and a caret range on the current wrangler major", () => {
      expect(pkg.devDependencies["@bascik/adapter-cloudflare"]).toMatch(
        /^\^\d/,
      );
      expect(pkg.devDependencies.wrangler).toMatch(/^\^4\.\d+\.\d+$/);
    });

    it("keeps every default script and dependency", () => {
      const base = JSON.parse(PACKAGE_JSON("my-app"));
      for (const key of Object.keys(base.scripts)) {
        if (key !== "build" && key !== "dev")
          expect(pkg.scripts[key]).toBe(base.scripts[key]);
      }
      expect(pkg.dependencies).toEqual(base.dependencies);
      expect(pkg.devDependencies).toMatchObject(base.devDependencies);
      expect(pkg.engines).toEqual(base.engines);
    });
  });
});

describe("VITE_CONFIG", () => {
  it("includes test matchers and coverage config", () => {
    expect(VITE_CONFIG).toContain("src/**/*.test.ts");
    expect(VITE_CONFIG).toContain("provider: 'v8'");
  });

  it("imports defineConfig from vitest/config, the documented entry point, even though the project also declares vite", () => {
    expect(VITE_CONFIG).toContain(
      "import { defineConfig } from 'vitest/config';",
    );
    const pkg = JSON.parse(PACKAGE_JSON("my-app"));
    expect(pkg.devDependencies.vite).toBeTruthy();
  });

  it("misuse: the coverage report names the modules to cover, because Vitest 4 and later only count files a test loads, so an untested module would not show up as 0%", () => {
    expect(VITE_CONFIG).toContain("include: ['src/**/*.ts']");
    expect(VITE_CONFIG).toContain("exclude: ['src/**/*.test.ts']");
  });

  it("misuse: tells unit tests that call a route that tests are running, so the route can skip sending real mail", () => {
    expect(VITE_CONFIG).toMatch(
      /test:\s*\{[^}]*\benv:\s*\{\s*BASCIK_CHECKS:\s*(['"])1\1\s*\}/,
    );
  });

  it("misuse: every package the generated configs import is declared in the generated package.json", () => {
    for (const template of ["default", "cloudflare"] as const) {
      const pkg = JSON.parse(
        PACKAGE_JSON("my-app", template === "default" ? undefined : template),
      );
      const declared = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.devDependencies ?? {}),
      ]);
      for (const config of [VITE_CONFIG, PLAYWRIGHT_CONFIG]) {
        for (const [, spec] of config.matchAll(/\bfrom\s+'([^'.][^']*)'/g)) {
          if (spec.startsWith("node:")) continue;
          const parts = spec.split("/");
          const name = spec.startsWith("@")
            ? parts.slice(0, 2).join("/")
            : parts[0];
          expect(declared, `${template}: ${spec}`).toContain(name);
        }
      }
    }
  });
});

describe("places a template tells the reader to connect a service", () => {
  const PLACE =
    /^\s*(?:\/\/|\*)[^\n]*(?:endpoint|email provider|payment provider) here/gm;

  // Every template with every adapter: a new "send it here" comment is held to this with no test of its own.
  it("misuse: each one names BASCIK_CHECKS in the same place, because the generated tests submit there", () => {
    const found = new Set<string>();
    for (const template of TEMPLATES)
      for (const adapter of [undefined, ...ADAPTERS])
        for (const [path, content] of template.files({
          siteName: "Fieldnote",
          adapter,
        })) {
          const text = String(content);
          for (const { index } of text.matchAll(PLACE)) {
            found.add(`${template.name}: ${path}`);
            expect(
              text.slice(Math.max(0, index - 300), index + 900),
              `${template.name}: ${path}`,
            ).toContain("process.env.BASCIK_CHECKS");
          }
        }
    expect([...found].sort()).toEqual([
      "corporate: src/components/contact-form/contact-form.ts",
      "default: src/components/contact-form/contact-form.html",
      "landing: src/api/waitlist.ts",
      "landing: src/components/waitlist-signup/waitlist-signup.html",
      "portfolio: src/components/contact-form/contact-form.html",
      "shop: src/components/checkout-form/checkout-form.ts",
    ]);
  });
});

describe("PLAYWRIGHT_CONFIG", () => {
  it("configures port 8080 webServer and base URL", () => {
    expect(PLAYWRIGHT_CONFIG).toContain("http://localhost:8080");
    expect(PLAYWRIGHT_CONFIG).toContain(
      "npx bascik --build && npx bascik --server --port 8080",
    );
  });

  it("misuse: the webServer runs from the project root, not from e2e/ where Playwright starts it beside the config", () => {
    // Playwright runs webServer.command in the config file's directory, and
    // `npm run e2e` points it at e2e/playwright.config.ts: without a cwd the
    // build looks for e2e/src/pages and the run fails before any test.
    expect(PLAYWRIGHT_CONFIG).toMatch(
      /webServer:\s*\{[^}]*\bcwd:\s*(['"])\.\.\1/,
    );
  });

  it("misuse: falls back to the URL the e2e server runs on only when neither BASCIK_SITE_URL nor the project's .env sets one", () => {
    // A literal localhost here would beat a real BASCIK_SITE_URL and .env,
    // and the e2e build would rewrite dist/ with a localhost sitemap.
    expect(PLAYWRIGHT_CONFIG).not.toMatch(
      /BASCIK_SITE_URL:\s*'http:\/\/localhost:8080'/,
    );
    expect(PLAYWRIGHT_CONFIG).toContain("process.env.BASCIK_SITE_URL");
    expect(PLAYWRIGHT_CONFIG).toContain("new URL('../.env', import.meta.url)");
    expect(PLAYWRIGHT_CONFIG).toMatch(
      /webServer:\s*\{[^}]*\benv:\s*\{[^}]*\bBASCIK_SITE_URL:\s*siteUrl\b/,
    );
  });

  it("misuse: tells the server it starts that tests are running, so a handler can skip sending real mail", () => {
    // The value is a string because Playwright passes it through the environment.
    expect(PLAYWRIGHT_CONFIG).toMatch(
      /webServer:\s*\{[^}]*\benv:\s*\{[^}]*\bBASCIK_CHECKS:\s*(['"])1\1/,
    );
  });

  it("misuse: never tests a server that is already on the port, such as npm run dev, which would send real mail and is not the production build", () => {
    expect(PLAYWRIGHT_CONFIG).toMatch(
      /webServer:\s*\{[^}]*\{[^}]*\}[^}]*\breuseExistingServer:\s*false\b/,
    );
  });
});

describe("E2E_APP_SPEC", () => {
  it("includes tests for navigation, counter, and mobile menu toggle", () => {
    expect(E2E_APP_SPEC).toContain("navigates pages and checks titles");
    expect(E2E_APP_SPEC).toContain(
      "counter component increments and decrements count",
    );
    expect(E2E_APP_SPEC).toContain(
      "mobile navigation toggle expands and collapses menu",
    );
  });

  it("misuse: the mobile navigation test asserts the menu's visibility, never the literal is-open class the build scopes away", () => {
    for (const spec of [E2E_APP_SPEC, CLOUDFLARE_E2E_APP_SPEC]) {
      expect(spec).not.toMatch(/toHaveClass\(\s*\/is-open\//);
      expect(spec).not.toContain("'is-open'");
      expect(spec).toContain("await expect(menu).toBeVisible();");
      expect(spec).toContain("await expect(menu).toBeHidden();");
    }
  });

  it("finds only test ids the starter's components and pages write", () => {
    const markup = [
      SITE_HEADER_HTML,
      SITE_FOOTER_HTML,
      FEATURE_CARD_HTML,
      MY_COUNTER_HTML,
      CONTACT_FORM_HTML,
      indexPage({ adapter: "cloudflare" }),
      ABOUT_PAGE,
      CONTACT_PAGE,
      NOT_FOUND_PAGE,
      edgePage(),
    ].join("\n");
    for (const spec of [E2E_APP_SPEC, CLOUDFLARE_E2E_APP_SPEC])
      for (const [, id] of spec.matchAll(/getByTestId\('([^']+)'\)/g))
        expect(markup, id).toContain(`data-testid="${id}"`);
  });

  it("does not mention the edge page", () => {
    expect(E2E_APP_SPEC).not.toContain("/edge");
    // The feature cards' body rules reach the slot content in the browser.
    for (const spec of [E2E_APP_SPEC, CLOUDFLARE_E2E_APP_SPEC])
      expect(spec).toContain(
        "feature card styles the title and text passed through its slot",
      );
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain(
      "await expect(page.getByTestId('edge-greeting')).toHaveCSS('font-size', '16px');",
    );
    expect(E2E_APP_SPEC.endsWith("  });\n});\n")).toBe(true);
  });
});

describe("CLOUDFLARE_E2E_APP_SPEC", () => {
  it("extends the default spec with an edge page test", () => {
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain(
      "mobile navigation toggle expands and collapses menu",
    );
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain("page.goto('/edge?name=collin')");
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain("getByTestId('edge-greeting')");
    expect(CLOUDFLARE_E2E_APP_SPEC.endsWith("  });\n});\n")).toBe(true);
  });

  it("asserts the <feature-card> the server script returns is rendered, not sent as a tag", () => {
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain("getByTestId('edge-card')");
    // The component's scoped CSS reaches the browser: its article is a flex column.
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain(
      "toHaveCSS('flex-direction', 'column')",
    );
    expect(CLOUDFLARE_E2E_APP_SPEC).toContain(
      "expect(html).not.toContain('<feature-card')",
    );
  });
});

describe("VSCODE_LAUNCH_JSON", () => {
  it("is valid JSON and configures dev server and Chrome debugging", () => {
    expect(() => JSON.parse(VSCODE_LAUNCH_JSON)).not.toThrow();
    const config = JSON.parse(VSCODE_LAUNCH_JSON);
    expect(config.version).toBe("0.2.0");
    expect(
      config.configurations.some((c: { name: string }) =>
        c.name.includes("Debug Dev Server"),
      ),
    ).toBe(true);
    expect(
      config.configurations.some((c: { name: string }) =>
        c.name.includes("Launch Chrome"),
      ),
    ).toBe(true);
  });
});

describe("GITIGNORE", () => {
  it("ignores node_modules, dist, coverage, and pem files", () => {
    expect(GITIGNORE).toContain("node_modules/");
    expect(GITIGNORE).toContain("dist/");
    expect(GITIGNORE).toContain("coverage/");
    expect(GITIGNORE).toContain(".pem");
  });

  it("misuse: ignores the .env files Bascik loads, where secrets go, but keeps an example file", () => {
    const lines = GITIGNORE.split("\n");
    expect(lines).toContain(".env");
    expect(lines).toContain(".env.*");
    expect(lines).toContain("!.env.example");
    // A negation only works after the pattern it overrides.
    expect(lines.indexOf("!.env.example")).toBeGreaterThan(
      lines.indexOf(".env.*"),
    );
    expect(CLOUDFLARE_GITIGNORE.split("\n")).toContain(".env");
  });

  it("ignores hint-report/, which a webhint run with the editor .hintrc writes", () => {
    expect(GITIGNORE.split("\n")).toContain("hint-report/");
  });

  it("does not ignore .wrangler/ in the default template", () => {
    expect(GITIGNORE).not.toContain(".wrangler/");
  });
});

describe("CLOUDFLARE_GITIGNORE", () => {
  it("adds .wrangler/ after every default entry", () => {
    expect(CLOUDFLARE_GITIGNORE.startsWith(GITIGNORE)).toBe(true);
    expect(CLOUDFLARE_GITIGNORE).toBe(`${GITIGNORE}.wrangler/\n`);
  });
});

describe("edgePage", () => {
  const html = edgePage();

  it("uses the shared page shell", () => {
    expect(html).toContain("<title>Edge - ${SITE.name}</title>");
    expect(html).toContain('<main id="main" data-testid="edge-main">');
    expect(html).toContain("<site-meta />");
    expect(html).toContain("<site-header />");
    expect(html).toContain("<site-footer />");
  });

  it("renders the greeting from a TypeScript data-bascik-server script with a default export", () => {
    expect(html).toContain(
      '<script data-bascik-server type="text/typescript">',
    );
    expect(html).toContain(
      "export default function (request: Request): string",
    );
    expect(html).toContain('searchParams.get("name")');
    expect(html).toContain('data-testid="edge-greeting"');
  });

  it("returns the starter's <feature-card> around the greeting, so the Worker renders a component per request", () => {
    // The tag is only in the script's returned string: this page does not
    // use <feature-card> in its own markup, so the card is rendered at request
    // time, with the header, default, and footer slots filled.
    const script = html.slice(
      html.indexOf('<script data-bascik-server type="text/typescript">'),
      html.indexOf("</script>", html.indexOf("data-bascik-server")),
    );
    expect(script).toContain('<feature-card data-testid="edge-card">');
    expect(script).toContain('<div data-bascik-slot="header">');
    expect(script).toContain('<div data-bascik-slot="footer">');
    expect(script).toContain("</feature-card>");
    expect(script.indexOf('data-testid="edge-greeting"')).toBeGreaterThan(
      script.indexOf("<feature-card"),
    );
    expect(script.indexOf('data-testid="edge-greeting"')).toBeLessThan(
      script.indexOf("</feature-card>"),
    );
    expect(html.replace(script, "")).not.toContain("<feature-card");
  });

  it("does not skip a heading level between the page h1 and the card's h3", () => {
    // The card styles an h3 greeting, so an h2 sits between it and the h1.
    const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) =>
      Number(m[1]),
    );
    expect(levels).toEqual([1, 2, 3]);
  });

  it("escapes the query parameter with html from @bascik/bascik/html, not a handwritten escaper", () => {
    const script = html.slice(
      html.indexOf('<script data-bascik-server type="text/typescript">'),
      html.indexOf("</script>", html.indexOf("data-bascik-server")),
    );
    expect(script).toContain('import { html } from "@bascik/bascik/html";');
    expect(script).toMatch(/return html`/);
    expect(script).toContain("${name}");
    expect(script).not.toContain('"&": "&amp;"');
    expect(script).not.toMatch(/const escape\b/);
    // One template, so no string concatenation of markup around the value.
    expect(script).not.toMatch(/'\s*\+\s*\w+\(?name/);
  });

  it("links to the API route", () => {
    expect(html).toContain('href="/api/hello"');
    expect(html).toContain("src/api/hello.ts");
  });
});

describe("HELLO_API_ROUTE", () => {
  it("exports a GET handler returning JSON that names the host platform", () => {
    expect(HELLO_API_ROUTE).toContain("export const GET = async (");
    expect(HELLO_API_ROUTE).toContain("request: Request");
    expect(HELLO_API_ROUTE).toContain("Promise<Response>");
    expect(HELLO_API_ROUTE).toContain("Response.json({");
    expect(HELLO_API_ROUTE).toContain("context.platform?.name");
  });
});

describe("semantic HTML in the starter", () => {
  const pages = {
    index: indexPage(),
    about: ABOUT_PAGE,
    contact: CONTACT_PAGE,
    notFound: NOT_FOUND_PAGE,
  };
  const levels = (html: string) =>
    [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));

  it('every page has lang, a <main id="main"> for the skip link with a test id named for the page, and one <h1>', () => {
    const testIds = {
      index: "home-main",
      about: "about-main",
      contact: "contact-main",
      notFound: "404-main",
    };
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).toContain('<html lang="en">');
      expect(html.match(/<main id="main"[^>]*>/g), name).toEqual([
        `<main id="main" data-testid="${testIds[name as keyof typeof testIds]}">`,
      ]);
      expect(html.match(/<h1[\s>]/g), name).toHaveLength(1);
    }
  });

  it("no page skips a heading level, counting the headings it passes into <feature-card>", () => {
    for (const [name, html] of Object.entries(pages)) {
      let previous = 1;
      for (const level of levels(html)) {
        expect(
          level,
          `${name}: h${level} after h${previous}`,
        ).toBeLessThanOrEqual(previous + 1);
        previous = level;
      }
    }
    expect(levels(pages.about)).toEqual([1, 2, 2]);
  });

  it("the 404 page's <h1> names the page, and the code is not a heading", () => {
    expect(pages.notFound).toMatch(/<h1[^>]*>Page not found<\/h1>/);
    expect(pages.notFound).not.toMatch(/<h[1-6][^>]*>404<\/h[1-6]>/);
  });

  it("the header starts with a skip link to #main, names its nav, and its menu button is a real toggle", () => {
    const skip = SITE_HEADER_HTML.indexOf('href="#main"');
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(SITE_HEADER_HTML.indexOf("<nav"));
    expect(SITE_HEADER_HTML).toMatch(
      /<a href="#main" class="skip-link"[^>]*>Skip to content<\/a>/,
    );
    // Hidden by clipping until focused. A negative offset shows the link
    // as soon as anything is placed above the header.
    const hidden = /\.skip-link:not\(:focus\)\s*\{([^}]*)\}/.exec(
      SITE_HEADER_CSS,
    );
    expect(hidden).not.toBeNull();
    expect(hidden![1]).toMatch(/clip-path:\s*inset\(50%\)/);
    expect(hidden![1]).toMatch(/overflow:\s*hidden/);
    expect(SITE_HEADER_CSS).not.toMatch(/top:\s*-\d/);
    expect(SITE_HEADER_HTML).toMatch(/<nav aria-label="Main"[\s>]/);
    const toggle = /<button id="nav-toggle"[^>]*>/.exec(SITE_HEADER_HTML)![0];
    expect(toggle).toContain('type="button"');
    expect(toggle).toContain('aria-controls="nav-menu"');
    expect(toggle).toContain('aria-expanded="false"');
  });

  it("the counter's buttons are type=button with names a screen reader reads, and the count is announced", () => {
    for (const id of ["btn-dec", "btn-inc"]) {
      const button = new RegExp(`<button id="${id}"[^>]*>`).exec(
        MY_COUNTER_HTML,
      )![0];
      expect(button, id).toContain('type="button"');
      expect(button, id).toMatch(/aria-label="(Decrease|Increase)"/);
    }
    expect(MY_COUNTER_HTML).toMatch(
      /<output id="count-val"[^>]*aria-live="polite"/,
    );
    expect(MY_COUNTER_HTML).toMatch(/role="group" aria-label="Counter"/);
  });

  it("the card styles the h2 and h3 that pages pass into its body", () => {
    expect(FEATURE_CARD_CSS).toMatch(/\.body :is\(h2, h3\) \{/);
  });
});

describe("the starter does not rely on name scoping", () => {
  // `name` ships as written by default, so the contact form's keys are its
  // literal names: no data-bascik-preserve, no getElementsByName, and no radio
  // group that would need a <form> of its own per copy.
  it("CONTACT_FORM_HTML names its fields with literal keys inside its own form", () => {
    expect(CONTACT_FORM_HTML).not.toContain("data-bascik-preserve");
    expect(CONTACT_FORM_HTML).not.toContain("getElementsByName");
    for (const key of ["name", "email", "message"])
      expect(CONTACT_FORM_HTML).toContain(`name="${key}"`);
    const openAt = CONTACT_FORM_HTML.indexOf("<form");
    const closeAt = CONTACT_FORM_HTML.indexOf("</form>");
    for (const match of CONTACT_FORM_HTML.matchAll(/\sname="/g))
      expect(match.index).toBeGreaterThan(openAt);
    expect(
      [...CONTACT_FORM_HTML.matchAll(/\sname="/g)].every(
        (match) => match.index! < closeAt,
      ),
    ).toBe(true);
    expect(CONTACT_FORM_HTML).not.toMatch(/type="radio"/);
  });
});

describe("component test templates", () => {
  it("SITE_META_TEST asserts head tags", () => {
    expect(SITE_META_TEST).toContain("charset");
    expect(SITE_META_TEST).toContain("styles.css");
  });

  it("SITE_HEADER_TEST asserts the name and links", () => {
    expect(SITE_HEADER_TEST).toContain("<site-name />");
    expect(SITE_HEADER_TEST).toContain("nav-toggle");
  });

  it("SITE_FOOTER_TEST asserts the name and year script", () => {
    expect(SITE_FOOTER_TEST).toContain("getFullYear");
  });

  it("FEATURE_CARD_TEST asserts slot zones", () => {
    expect(FEATURE_CARD_TEST).toContain('data-bascik-slot="header"');
  });

  it("MY_COUNTER_TEST asserts counter controls", () => {
    expect(MY_COUNTER_TEST).toContain("btn-dec");
  });
});

describe("STYLES_CSS", () => {
  it("defines core CSS variables", () => {
    expect(STYLES_CSS).toContain("--bg:");
    expect(STYLES_CSS).toContain("--accent:");
    expect(STYLES_CSS).toContain("--text:");
  });

  it("includes button and card rules, and leaves form rules to <contact-form>", () => {
    expect(STYLES_CSS).toContain(".btn");
    expect(STYLES_CSS).toContain(".card");
    // A component's classes are scoped, so a global .form-group would never match its fields.
    expect(STYLES_CSS).not.toContain(".form-group");
    expect(CONTACT_FORM_CSS).toContain(".field input");
  });
});

describe("SITE_META_HTML", () => {
  it("contains charset and viewport meta tags", () => {
    expect(SITE_META_HTML).toContain('charset="UTF-8"');
    expect(SITE_META_HTML).toContain("viewport");
  });

  it("leaves global CSS to the inline asset configuration", () => {
    expect(SITE_META_HTML).not.toContain('rel="stylesheet"');
  });
});

describe("SITE_HEADER_HTML", () => {
  it("prints the site's name", () => {
    expect(SITE_HEADER_HTML).toContain("<site-name />");
  });

  it("interpolates SITE_HEADER_CSS inside style block without escaping", () => {
    expect(SITE_HEADER_HTML).toContain("header {");
    expect(SITE_HEADER_HTML).not.toContain("${SITE_HEADER_CSS}");
  });

  it("contains nav links to all three pages", () => {
    expect(SITE_HEADER_HTML).toContain('href="/"');
    expect(SITE_HEADER_HTML).toContain('href="/about"');
    expect(SITE_HEADER_HTML).toContain('href="/contact"');
  });

  it("has a mobile toggle with aria-expanded", () => {
    expect(SITE_HEADER_HTML).toContain("aria-expanded");
  });

  it("uses id-based DOM lookups (not class-based) in the script", () => {
    expect(SITE_HEADER_HTML).toContain("getElementById");
    expect(SITE_HEADER_HTML).not.toContain("querySelector(");
  });
});

describe("SITE_HEADER_CSS", () => {
  it("makes the header sticky", () => {
    expect(SITE_HEADER_CSS).toContain("position: sticky");
  });

  it("has responsive styles", () => {
    expect(SITE_HEADER_CSS).toContain("@media");
  });
});

describe("SITE_FOOTER_HTML", () => {
  it("prints the site's name", () => {
    expect(SITE_FOOTER_HTML).toContain("<site-name />");
  });

  it("interpolates SITE_FOOTER_CSS inside style block without escaping", () => {
    expect(SITE_FOOTER_HTML).toContain("footer {");
    expect(SITE_FOOTER_HTML).not.toContain("${SITE_FOOTER_CSS}");
  });

  it("uses a TypeScript build-once script for the year", () => {
    expect(SITE_FOOTER_HTML).toContain(
      '<script data-bascik-build-once type="text/typescript">',
    );
    expect(SITE_FOOTER_HTML).toContain("export default (): string =>");
    expect(SITE_FOOTER_HTML).toContain("getFullYear");
  });
});

describe("SITE_FOOTER_CSS", () => {
  it("has footer layout rules", () => {
    expect(SITE_FOOTER_CSS).toContain("footer {");
    expect(SITE_FOOTER_CSS).toContain(".inner");
  });
});

describe("MY_COUNTER_HTML", () => {
  it("interpolates MY_COUNTER_CSS inside style block without escaping", () => {
    expect(MY_COUNTER_HTML).toContain(".counter {");
    expect(MY_COUNTER_HTML).not.toContain("${MY_COUNTER_CSS}");
  });

  it("uses id-based DOM lookups for instance safety", () => {
    expect(MY_COUNTER_HTML).toContain("getElementById");
    expect(MY_COUNTER_HTML).not.toContain("querySelector(");
  });

  it("has increment and decrement buttons", () => {
    expect(MY_COUNTER_HTML).toContain("btn-dec");
    expect(MY_COUNTER_HTML).toContain("btn-inc");
  });

  it("writes its script in TypeScript and leaves the per-instance wrapper to Bascik", () => {
    expect(MY_COUNTER_HTML).toContain('<script type="text/typescript">');
    expect(MY_COUNTER_HTML).toContain("let count: number = 0;");
    expect(MY_COUNTER_HTML).not.toMatch(/\(function\s*\(\)/);
  });
});

describe("FEATURE_CARD_HTML", () => {
  it("interpolates FEATURE_CARD_CSS inside style block without escaping", () => {
    expect(FEATURE_CARD_HTML).toContain('<article data-testid="feature-card">');
    expect(FEATURE_CARD_HTML).not.toContain("${FEATURE_CARD_CSS}");
  });

  it("defines three slot zones: header, default, and footer", () => {
    expect(FEATURE_CARD_HTML).toContain('data-bascik-slot="header"');
    expect(FEATURE_CARD_HTML).toContain("data-bascik-slot>");
    expect(FEATURE_CARD_HTML).toContain('data-bascik-slot="footer"');
  });
});

describe("FEATURE_CARD_CSS", () => {
  it("styles the semantic card zones and uses a concise body class", () => {
    expect(FEATURE_CARD_CSS).toContain("article {");
    expect(FEATURE_CARD_CSS).toContain("header {");
    expect(FEATURE_CARD_CSS).toContain(".body");
    expect(FEATURE_CARD_CSS).toContain("footer {");
    expect(FEATURE_CARD_CSS).not.toMatch(/\.(?:feature-card|fcard)-[a-z-]+/);
  });

  it("has hover lift effect", () => {
    expect(FEATURE_CARD_CSS).toContain("translateY");
  });

  it("styles the slot content's h3 and p through :is(), since scoping turns a bare element selector into a class the usage site's elements never carry", () => {
    // `.body h3` scopes to `.<body> .<h3>`, a class only the
    // component's own <h3> elements get; slot content keeps plain tags.
    expect(FEATURE_CARD_CSS).not.toMatch(/\.body +[a-z][a-z0-9]* *[{,]/);
    expect(FEATURE_CARD_CSS).toMatch(
      /\.body :is\(h2, h3\) \{[^}]*font-size: 1rem/,
    );
    expect(FEATURE_CARD_CSS).toMatch(
      /\.body :is\(p\) \{[^}]*font-size: 0\.88rem/,
    );
  });
});

describe("MY_COUNTER_CSS", () => {
  it("uses the mono CSS variable for the count display", () => {
    expect(MY_COUNTER_CSS).toContain("var(--mono)");
  });
});

describe("the starter passes the linters the docs give, unchanged", () => {
  const pages = {
    index: indexPage(),
    cloudflareIndex: indexPage({ adapter: "cloudflare" }),
    about: ABOUT_PAGE,
    contact: CONTACT_PAGE,
    notFound: NOT_FOUND_PAGE,
    edge: edgePage(),
  };

  it("has no inline style attributes, which webhint's no-inline-styles reports", () => {
    for (const [name, html] of Object.entries(pages)) {
      expect(html, name).not.toMatch(/\sstyle=/);
    }
  });

  it("writes the doctype in lowercase, as Prettier does and html-validate's doctype-style asks", () => {
    for (const [name, html] of Object.entries(pages)) {
      expect(html.startsWith("<!doctype html>\n"), name).toBe(true);
    }
  });

  it("puts <site-meta />, which starts with the charset, before <title>, so the built charset comes first", () => {
    expect(SITE_META_HTML.trimStart()).toMatch(/^<meta charset=/);
    for (const [name, html] of Object.entries(pages)) {
      const meta = html.indexOf("<site-meta />");
      expect(meta, name).toBeGreaterThan(-1);
      expect(meta, name).toBeLessThan(html.indexOf("<title>"));
    }
  });

  it("gives every class the pages use for spacing a rule in STYLES_CSS", () => {
    for (const name of [
      "counter-row",
      "mt-28",
      "mt-32",
      "mt-40",
      "not-found",
      "not-found-code",
      "edge-greeting",
    ]) {
      expect(STYLES_CSS, name).toContain(`.${name} `);
    }
  });

  it("lists a vendor-prefixed property before the standard one, as webhint's css-prefix-order asks", () => {
    const css = [
      SITE_HEADER_CSS,
      STYLES_CSS,
      SITE_FOOTER_CSS,
      FEATURE_CARD_CSS,
      MY_COUNTER_CSS,
      CONTACT_FORM_CSS,
    ].join("\n");
    for (const match of css.matchAll(/-(?:webkit|moz|ms)-([a-z-]+)\s*:/g)) {
      const prefixed = match.index!;
      const standard = css.slice(0, prefixed).lastIndexOf(`\n  ${match[1]}:`);
      const block = css.lastIndexOf("{", prefixed);
      expect(standard < block, match[0]).toBe(true);
    }
  });
});

describe("page templates", () => {
  it("indexPage uses feature-card with named slots for the features section", () => {
    const html = indexPage();
    expect(html).toContain('<feature-card data-testid="feature-zero-runtime">');
    expect(html).toContain('data-bascik-slot="header"');
    expect(html).toContain('data-bascik-slot="footer"');
  });

  it("indexPage contains hero, features, and counter demo", () => {
    const html = indexPage();
    expect(html).toContain("hero");
    expect(html).toContain("<my-counter />");
    expect(html).toContain("<site-header");
    expect(html).toContain("<site-footer");
    expect(html).toContain("<site-meta />");
  });

  it("indexPage adds an edge feature card only for the cloudflare template", () => {
    const plain = indexPage();
    const cloudflare = indexPage({ adapter: "cloudflare" });
    expect(plain).not.toContain('href="/edge"');
    expect(plain.match(/<feature-card /g)).toHaveLength(3);
    expect(indexPage({})).toBe(plain);
    expect(cloudflare).toContain('href="/edge"');
    expect(cloudflare.match(/<feature-card /g)).toHaveLength(4);
    // The extra card is an insertion: everything else on the page is unchanged.
    const edgeCard =
      /\n\s*<feature-card data-testid="feature-edge">\s*<div data-bascik-slot="header">Edge<\/div>[\s\S]*?<\/feature-card>/;
    expect(cloudflare.replace(edgeCard, "")).toBe(plain);
  });

  it("ABOUT_PAGE composes two <feature-card> components with test ids", () => {
    const html = ABOUT_PAGE;
    expect(html).toContain("<site-header");
    expect(html).toContain('<feature-card data-testid="about-mission">');
    expect(html).toContain('<feature-card data-testid="about-approach">');
    expect(html).not.toContain('class="card"');
    expect(html).toContain("/contact");
  });

  it("CONTACT_PAGE places the <contact-form> component, which has the name, email, and message fields", () => {
    const html = CONTACT_PAGE;
    expect(html).toContain("<contact-form />");
    expect(html).not.toContain("onsubmit");
    expect(CONTACT_FORM_HTML).toContain('<input type="text"');
    expect(CONTACT_FORM_HTML).toContain('<input type="email"');
    expect(CONTACT_FORM_HTML).toContain("<textarea");
    expect(CONTACT_FORM_HTML).toContain('<script type="text/typescript">');
  });

  it.each([
    [
      "SITE_HEADER_HTML",
      SITE_HEADER_HTML,
      [
        "site-header",
        "site-header-skip-link",
        "site-header-nav",
        "site-header-logo",
        "site-header-nav-toggle",
        "site-header-nav-menu",
        "site-header-home",
        "site-header-about",
        "site-header-contact",
      ],
    ],
    [
      "SITE_FOOTER_HTML",
      SITE_FOOTER_HTML,
      [
        "site-footer",
        "site-footer-nav",
        "site-footer-home",
        "site-footer-about",
        "site-footer-contact",
      ],
    ],
    [
      "MY_COUNTER_HTML",
      MY_COUNTER_HTML,
      ["my-counter", "my-counter-dec", "my-counter-value", "my-counter-inc"],
    ],
    [
      "CONTACT_FORM_HTML",
      CONTACT_FORM_HTML,
      [
        "contact-form",
        "contact-form-name",
        "contact-form-email",
        "contact-form-message",
        "contact-form-submit",
        "contact-form-status",
      ],
    ],
  ])(
    "%s gives its root and interactive parts a data-testid",
    (_name, html, ids) => {
      for (const id of ids) expect(html).toContain(`data-testid="${id}"`);
      // Every test id names its component: the root's is the component name, and each part's starts with it.
      const component = ids[0];
      for (const [, id] of html.matchAll(/data-testid="([^"]+)"/g))
        expect(id === component || id.startsWith(`${component}-`), id).toBe(
          true,
        );
    },
  );

  it("gives <feature-card>'s root a data-testid, which each usage's own data-testid replaces", () => {
    expect(FEATURE_CARD_HTML).toMatch(/<article data-testid="feature-card">/);
  });

  it("writes every component script in TypeScript", () => {
    for (const html of [SITE_HEADER_HTML, MY_COUNTER_HTML, CONTACT_FORM_HTML])
      expect(html.match(/<script\b[^>]*>/gi)).toEqual([
        '<script type="text/typescript">',
      ]);
  });

  it("NOT_FOUND_PAGE contains 404 and a home link", () => {
    const html = NOT_FOUND_PAGE;
    expect(html).toContain("404");
    expect(html).toContain('href="/"');
  });

  it("no page passes the header or the footer a name: they read it from src/lib/site.ts", () => {
    for (const html of [
      indexPage(),
      ABOUT_PAGE,
      CONTACT_PAGE,
      NOT_FOUND_PAGE,
      edgePage(),
    ]) {
      expect(html).toContain("<site-header />");
      expect(html).toContain("<site-footer />");
    }
  });

  it("all pages use site-meta head component", () => {
    for (const html of [
      indexPage(),
      ABOUT_PAGE,
      CONTACT_PAGE,
      NOT_FOUND_PAGE,
    ]) {
      expect(html).toContain("<site-meta />");
    }
  });
});

// ─── scaffold ─────────────────────────────────────────────────────────────────

describe("scaffold", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockReadFile.mockImplementation(async () => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
  });

  it("creates all component, page, and e2e directories", async () => {
    await scaffold("my-app", "/tmp");
    const dirs = mockMkdir.mock.calls.map((c) =>
      String(c[0]).replace(/\\/g, "/"),
    );
    // The skills CLI creates the skills folders when the reader says yes.
    expect(dirs.some((d) => d.includes("skills"))).toBe(false);
    expect(dirs.some((d) => d.endsWith("e2e"))).toBe(true);
    expect(dirs.some((d) => d.includes("src/pages/assets"))).toBe(true);
    expect(dirs.some((d) => d.includes("src/pages/css"))).toBe(true);
    expect(dirs.some((d) => d.includes("site-header"))).toBe(true);
    expect(dirs.some((d) => d.includes("site-footer"))).toBe(true);
    expect(dirs.some((d) => d.includes("my-counter"))).toBe(true);
    expect(dirs.some((d) => d.includes("site-meta"))).toBe(true);
  });

  it("writes all 36 expected files", async () => {
    await scaffold("my-app", "/tmp");
    expect(mockWriteFile.mock.calls.length).toBe(36);
  });

  it("writes E2E config and spec files", async () => {
    await scaffold("my-app", "/tmp");
    const paths = allWrittenPaths();
    expect(paths.some((p) => p.endsWith("e2e/playwright.config.ts"))).toBe(
      true,
    );
    expect(paths.some((p) => p.endsWith("e2e/app.spec.ts"))).toBe(true);
  });

  it("writes AGENTS.md and a CLAUDE.md that imports it, with the template's preview command", async () => {
    await scaffold("my-app", "/tmp");
    expect(writtenTo("/tmp/my-app/AGENTS.md")).toBe(agentsMd());
    expect(writtenTo("/tmp/my-app/CLAUDE.md")).toBe(CLAUDE_MD);
    vi.clearAllMocks();
    await scaffold("edge-app", "/tmp", { adapter: "cloudflare" });
    expect(writtenTo("/tmp/edge-app/AGENTS.md")).toBe(
      agentsMd({ template: "cloudflare" }),
    );
  });

  it("merges into an AGENTS.md and CLAUDE.md the folder already has, and notes what it added", async () => {
    mockReadFile.mockImplementation(async (path: unknown) => {
      const file = String(path).replace(/\\/g, "/");
      if (file.endsWith("/AGENTS.md")) return "# Team rules\n";
      if (file.endsWith("/CLAUDE.md")) return "# Notes\n";
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const { notes } = await scaffold("my-app", "/tmp");
    expect(writtenTo("AGENTS.md")).toMatch(/^# Team rules\n\n## Bascik\n/);
    expect(writtenTo("CLAUDE.md")).toBe("# Notes\n\n@AGENTS.md\n");
    expect(notes).toContain('AGENTS.md: added a "## Bascik" section');
    expect(notes).toContain("CLAUDE.md: added @AGENTS.md");
  });

  it("no longer copies agent skills: the CLI installs them with the skills CLI", async () => {
    await scaffold("my-app", "/tmp");
    expect(allWrittenPaths().some((p) => p.includes("skills/"))).toBe(false);
  });

  it("no longer writes skills into .github/skills", async () => {
    await scaffold("my-app", "/tmp");
    expect(allWrittenPaths().some((p) => p.includes(".github/skills"))).toBe(
      false,
    );
    expect(
      mockMkdir.mock.calls.some((c) => String(c[0]).includes(".github/skills")),
    ).toBe(false);
  });

  it("writes root config files", async () => {
    await scaffold("my-app", "/tmp");
    expect(writtenTo("package.json")).toBeDefined();
    expect(writtenTo("bascik.config.ts")).toContain("inlineStyles");
    expect(writtenTo("bascik.config.ts")).toContain(
      "pages: { excludeFromBuild: ['drafts/**'] }",
    );
    // The build warns about an entry that matches nothing, so the folder is never empty.
    expect(writtenTo("src/pages/drafts/README.md")).toMatch(/^# Drafts\n/);
    expect(writtenTo("vite.config.ts")).toBeDefined();
    expect(writtenTo("vite.config.js")).toBeUndefined();
    expect(writtenTo(".gitignore")).toBeDefined();
    expect(writtenTo(".hintrc")).toBeUndefined();
    expect(writtenTo(".hintrc.dist.json")).toBeUndefined();
    expect(writtenTo(".vscode/launch.json")).toBeDefined();
    const extensionsJson = writtenTo(".vscode/extensions.json");
    expect(extensionsJson).toBeDefined();
    expect(JSON.parse(extensionsJson!).recommendations).toContain(
      "bascik.bascik-vscode",
    );
    expect(writtenTo(".vscode/settings.json")).toBe(VSCODE_SETTINGS_JSON);
  });

  for (const template of ["default", "cloudflare"] as const) {
    it(`turns off VS Code's inline-script check in the ${template} template`, async () => {
      await scaffold("my-app", "/tmp", {
        adapter: template === "default" ? undefined : template,
      });
      const settings = writtenTo(".vscode/settings.json");
      expect(parseJsonc(settings!)).toEqual({
        "html.validate.scripts": false,
      });
      expect(JSON.parse(writtenTo(".vscode/extensions.json")!)).toEqual({
        recommendations: ["bascik.bascik-vscode"],
      });
    });
  }

  it("misuse: merges into .vscode files the target folder already has", async () => {
    const existing: Record<string, string> = {
      "settings.json": '{\n  // mine\n  "editor.tabSize": 4\n}\n',
      "extensions.json": '{ "recommendations": ["esbenp.prettier-vscode"] }',
    };
    mockReadFile.mockImplementation(async (path: unknown) => {
      const name = String(path).replace(/\\/g, "/").split("/").pop()!;
      if (String(path).includes(".vscode") && name in existing) {
        return existing[name];
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const result = await scaffold("my-app", "/tmp");
    const settings = writtenTo(".vscode/settings.json")!;
    expect(settings).toContain("// mine");
    expect(parseJsonc(settings)).toEqual({
      "html.validate.scripts": false,
      "editor.tabSize": 4,
    });
    expect(parseJsonc(writtenTo(".vscode/extensions.json")!)).toEqual({
      recommendations: ["bascik.bascik-vscode", "esbenp.prettier-vscode"],
    });
    expect(result.notes.join("\n")).toContain(
      '.vscode/settings.json: added "html.validate.scripts": false',
    );
  });

  it("misuse: leaves an unreadable settings file alone and says what to add", async () => {
    mockReadFile.mockImplementation(async (path: unknown) => {
      if (String(path).replace(/\\/g, "/").endsWith(".vscode/settings.json")) {
        return "{ broken";
      }
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });
    const result = await scaffold("my-app", "/tmp");
    expect(writtenTo(".vscode/settings.json")).toBeUndefined();
    expect(result.notes.join("\n")).toContain('"html.validate.scripts": false');
  });

  it("misuse: keeps a launch.json the target folder already has", async () => {
    mockWriteFile.mockImplementation(async (path: unknown, _data, options) => {
      if (
        String(path).replace(/\\/g, "/").endsWith(".vscode/launch.json") &&
        (options as { flag?: string } | undefined)?.flag === "wx"
      ) {
        throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
      }
    });
    const result = await scaffold("my-app", "/tmp");
    mockWriteFile.mockImplementation(async () => undefined);
    const launchCall = mockWriteFile.mock.calls.find((c) =>
      String(c[0]).replace(/\\/g, "/").endsWith(".vscode/launch.json"),
    );
    expect(launchCall?.[2]).toMatchObject({ flag: "wx" });
    expect(result.notes).toEqual([]);
  });

  it("writes all four pages", async () => {
    await scaffold("my-app", "/tmp");
    const paths = allWrittenPaths();
    expect(paths.some((p) => p.endsWith("index.html"))).toBe(true);
    expect(paths.some((p) => p.endsWith("about.html"))).toBe(true);
    expect(paths.some((p) => p.endsWith("contact.html"))).toBe(true);
    expect(paths.some((p) => p.endsWith("404.html"))).toBe(true);
  });

  it("writes all component files and tests", async () => {
    await scaffold("my-app", "/tmp");
    const paths = allWrittenPaths();
    expect(paths.some((p) => p.includes("site-meta"))).toBe(true);
    expect(paths.some((p) => p.includes("site-header"))).toBe(true);
    expect(paths.some((p) => p.includes("site-footer"))).toBe(true);
    expect(paths.some((p) => p.includes("feature-card"))).toBe(true);
    expect(paths.some((p) => p.includes("my-counter"))).toBe(true);
    expect(paths.some((p) => p.endsWith(".css"))).toBe(true);
    expect(paths.some((p) => p.endsWith(".test.ts"))).toBe(true);
  });

  it("writes styles.css", async () => {
    await scaffold("my-app", "/tmp");
    expect(writtenTo("styles.css")).toBeDefined();
  });

  it("writes favicon assets", async () => {
    await scaffold("my-app", "/tmp");
    expect(allWrittenPaths().some((p) => p.endsWith("favicon.ico"))).toBe(true);
    expect(allWrittenPaths().some((p) => p.endsWith("favicon-32x32.png"))).toBe(
      true,
    );
    expect(
      allWrittenPaths().some((p) => p.endsWith("apple-touch-icon.png")),
    ).toBe(true);
    expect(allWrittenPaths().some((p) => p.endsWith("favicon.svg"))).toBe(true);
  });

  it("scopes everything under targetDir/projectName", async () => {
    await scaffold("cool-site", "/projects");
    expect(
      allWrittenPaths().every((p) => p.startsWith("/projects/cool-site")),
    ).toBe(true);
  });

  it("uses cwd as default targetDir", async () => {
    await scaffold("app");
    expect(allWrittenPaths().every((p) => p.includes("app"))).toBe(true);
  });

  describe("an existing target folder", () => {
    /** Make `paths` (relative to /tmp/my-app, "" for the folder itself) exist; a trailing "/" makes a folder. */
    const existing = (paths: string[]) => {
      const lookup = async (path: unknown) => {
        const rel = String(path)
          .replace(/\\/g, "/")
          .replace(/^\/tmp\/my-app\/?/, "");
        if (rel === "" && !paths.includes(""))
          return { isDirectory: () => true };
        if (paths.includes(`${rel}/`)) return { isDirectory: () => true };
        if (paths.includes(rel)) return { isDirectory: () => false };
        return enoent();
      };
      mockStat.mockImplementation(lookup);
      mockLstat.mockImplementation(lookup);
    };

    beforeEach(() => {
      mockStat.mockImplementation(async () => enoent());
      mockLstat.mockImplementation(async () => enoent());
    });

    it("misuse: refuses a folder that already has a package.json and pages, and writes nothing", async () => {
      existing(["package.json", "src/pages/index.html"]);
      await expect(scaffold("my-app", "/tmp")).rejects.toThrow(
        '"my-app" already has package.json, src/pages/index.html, which the starter would replace. Nothing was written.',
      );
      expect(mockMkdir).not.toHaveBeenCalled();
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("misuse: the refusal is a ScaffoldTargetError that points at the manual setup", async () => {
      existing([".gitignore"]);
      const err = await scaffold("my-app", "/tmp").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ScaffoldTargetError);
      expect((err as Error).message).toContain(MANUAL_SETUP_URL);
    });

    it("misuse: lists five files and counts the rest", async () => {
      existing([
        "package.json",
        "vite.config.ts",
        ".gitignore",
        "e2e/playwright.config.ts",
        "e2e/app.spec.ts",
        "src/pages/index.html",
        "src/pages/about.html",
      ]);
      await expect(scaffold("my-app", "/tmp")).rejects.toThrow(
        /already has (?:[^,]+, ){4}[^,]+ and 2 more, which/,
      );
    });

    it("misuse: refuses a file where one of the starter's folders goes", async () => {
      existing(["src/pages/css"]);
      await expect(scaffold("my-app", "/tmp")).rejects.toThrow(
        '"my-app" already has src/pages/css,',
      );
    });

    it("misuse: refuses a project name that is an existing file", async () => {
      existing([""]);
      mockStat.mockImplementation(async (path: unknown) =>
        String(path).replace(/\\/g, "/") === "/tmp/my-app"
          ? { isDirectory: () => false }
          : enoent(),
      );
      await expect(scaffold("my-app", "/tmp")).rejects.toThrow(
        '"my-app" already exists and is not a folder.',
      );
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("misuse: refuses the cloudflare starter's own files, which the default starter does not write", async () => {
      existing(["src/api/hello.ts"]);
      await expect(scaffold("my-app", "/tmp")).resolves.toBeDefined();
      vi.clearAllMocks();
      await expect(
        scaffold("my-app", "/tmp", { adapter: "cloudflare" }),
      ).rejects.toThrow('"my-app" already has src/api/hello.ts,');
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it("scaffolds into a folder with unrelated files, mergeable files and empty folders", async () => {
      existing([
        "AGENTS.md",
        "CLAUDE.md",
        ".vscode/",
        ".vscode/settings.json",
        ".hintrc",
        "README.md",
        ".git/",
        "src/",
        "src/pages/",
      ]);
      await scaffold("my-app", "/tmp");
      expect(writtenTo("/tmp/my-app/package.json")).toBeDefined();
      expect(mockWriteFile.mock.calls.length).toBe(36);
    });
  });

  it("names the package and brands the pages after the last segment of a nested name", async () => {
    await scaffold("sites/My-Site", "/tmp");
    expect(
      allWrittenPaths().every((p) => p.startsWith("/tmp/sites/My-Site/")),
    ).toBe(true);
    expect(JSON.parse(writtenTo("/tmp/sites/My-Site/package.json")!).name).toBe(
      "my-site",
    );
    const index = writtenTo("/tmp/sites/My-Site/src/pages/index.html")!;
    expect(writtenTo("/tmp/sites/My-Site/src/lib/site.ts")).toContain(
      'name: "My-Site"',
    );
    expect(index).not.toContain("My-Site");
  });

  it.each([undefined, ...ADAPTERS])(
    "writes the site's name in src/lib/site.ts and in no other file under src/ (adapter %s)",
    (adapter) => {
      const siteName = 'Tom & "Runa" $& Books';
      const holders = DEFAULT_TEMPLATE.files({ siteName, adapter }).filter(
        ([, data]) => String(data).includes("Runa"),
      );
      expect(holders.map(([path]) => path)).toEqual(["src/lib/site.ts"]);
      expect(holders[0][1]).toContain(`name: ${JSON.stringify(siteName)},`);
    },
  );

  const writtenFiles = (): Map<string, string> =>
    new Map(
      mockWriteFile.mock.calls.map((c) => [
        String(c[0]).replace(/\\/g, "/"),
        typeof c[1] === "string" ? c[1] : Buffer.from(c[1]).toString("base64"),
      ]),
    );

  it("writes the same files for an explicit default template as for none", async () => {
    await scaffold("my-app", "/tmp");
    const implicit = writtenFiles();
    vi.clearAllMocks();
    await scaffold("my-app", "/tmp", {});
    expect(writtenFiles()).toEqual(implicit);
    expect(
      mockMkdir.mock.calls.some((c) => String(c[0]).endsWith("src/api")),
    ).toBe(false);
  });

  it("keeps the Cloudflare pieces out of the default template", async () => {
    await scaffold("my-app", "/tmp");
    const files = writtenFiles();
    expect(allWrittenPaths().some((p) => p.endsWith("edge.html"))).toBe(false);
    expect(allWrittenPaths().some((p) => p.includes("src/api/"))).toBe(false);
    expect(files.get("/tmp/my-app/package.json")).not.toContain("wrangler");
    expect(files.get("/tmp/my-app/.gitignore")).not.toContain(".wrangler/");
    expect(files.get("/tmp/my-app/src/pages/index.html")).not.toContain(
      "/edge",
    );
    expect(files.get("/tmp/my-app/e2e/app.spec.ts")).not.toContain("/edge");
  });

  describe("cloudflare template", () => {
    beforeEach(() => scaffold("my-app", "/tmp", { adapter: "cloudflare" }));

    it("writes the 36 default files plus the edge page and API route", () => {
      expect(mockWriteFile.mock.calls.length).toBe(38);
      const paths = allWrittenPaths();
      expect(paths).toContain("/tmp/my-app/src/pages/edge.html");
      expect(paths).toContain("/tmp/my-app/src/api/hello.ts");
    });

    it("creates the src/api directory", () => {
      expect(
        mockMkdir.mock.calls.some((c) =>
          String(c[0]).replace(/\\/g, "/").endsWith("/tmp/my-app/src/api"),
        ),
      ).toBe(true);
    });

    it("writes the Cloudflare package.json, .gitignore, index page, and E2E spec", () => {
      const files = writtenFiles();
      expect(files.get("/tmp/my-app/package.json")).toBe(
        PACKAGE_JSON("my-app", "cloudflare"),
      );
      expect(files.get("/tmp/my-app/.gitignore")).toBe(CLOUDFLARE_GITIGNORE);
      expect(files.get("/tmp/my-app/src/pages/index.html")).toBe(
        indexPage({ adapter: "cloudflare" }),
      );
      expect(files.get("/tmp/my-app/src/pages/edge.html")).toBe(edgePage());
      expect(files.get("/tmp/my-app/src/api/hello.ts")).toBe(HELLO_API_ROUTE);
      expect(files.get("/tmp/my-app/e2e/app.spec.ts")).toBe(
        CLOUDFLARE_E2E_APP_SPEC,
      );
    });

    it("writes the brief with the Worker preview command", () => {
      expect(writtenFiles().get("/tmp/my-app/AGENTS.md")).toBe(
        agentsMd({ template: "cloudflare" }),
      );
    });
  });
});

describe("parseCliOptions --no-skills", () => {
  it("reads --no-skills, which skips the agent skills question and install", () => {
    expect(parseCliOptions(["my-site", "--no-skills"]).noSkillsFlag).toBe(true);
    expect(parseCliOptions(["my-site", "-y", "--no-skills"])).toMatchObject({
      yesFlag: true,
      noSkillsFlag: true,
      projectName: "my-site",
    });
  });

  it("honors npm's consumed --no-skills through npm_config_skills, as npm keeps flags written before --", () => {
    expect(
      parseCliOptions(["my-site"], { npm_config_skills: "false" }).noSkillsFlag,
    ).toBe(true);
    expect(
      parseCliOptions(["my-site"], { npm_config_skills: "true" }).noSkillsFlag,
    ).toBe(false);
  });

  it("misuse: honors --no-skills and --no-install written before --, which npm exports as empty npm_config_* values", () => {
    // What npm 11 sets for `npm create bascik my-site --no-skills --no-install`.
    expect(
      parseCliOptions(["my-site"], {
        npm_config_skills: "",
        npm_config_install: "",
      }),
    ).toMatchObject({ noSkillsFlag: true, noInstallFlag: true });
    expect(
      parseCliOptions(["my-site"], { npm_config_install: "false" })
        .noInstallFlag,
    ).toBe(true);
    expect(
      parseCliOptions(["my-site"], {
        npm_config_skills: "true",
        npm_config_install: "true",
      }),
    ).toMatchObject({ noSkillsFlag: false, noInstallFlag: false });
    expect(parseCliOptions(["my-site"], {})).toMatchObject({
      noSkillsFlag: false,
      noInstallFlag: false,
    });
  });

  it("misuse: a typo'd flag such as --no-skill is refused with the flag it meant, instead of installing the skills", () => {
    expect(() => parseCliOptions(["my-site", "--no-skill"])).toThrow(
      'Unknown option "--no-skill". Did you mean "--no-skills"?',
    );
    expect(() => parseCliOptions(["my-site", "--no-instal"])).toThrow(
      /Did you mean "--no-install"\?/,
    );
  });

  it.each([["--help"], ["-h"], ["my-site", "--help"], ["--no-skill", "-h"]])(
    "%s asks for help, which wins over everything else on the line",
    (...args) => {
      expect(parseCliOptions(args).helpFlag).toBe(true);
    },
  );

  it("documents every flag it accepts in the usage text", () => {
    for (const flag of [
      "--template",
      "--adapter",
      "-y",
      "--yes",
      "--no-skills",
      "--no-install",
      "--no-dev",
      "-h",
      "--help",
    ])
      expect(USAGE).toContain(flag);
    expect(USAGE).toContain(
      "npm create bascik my-site -- --adapter cloudflare",
    );
  });

  it("misuse: --helps is refused, pointing at --help", () => {
    expect(() => parseCliOptions(["--helps"])).toThrow(
      'Unknown option "--helps". Did you mean "--help"?',
    );
  });

  it("misuse: an unrelated flag is refused with the list of flags and no guess", () => {
    expect(() =>
      parseCliOptions(["my-site", "--typescript-everywhere"]),
    ).toThrow(
      'Unknown option "--typescript-everywhere". create-bascik accepts -h, --help, -y, --yes, --no-install, --no-dev, --no-skills, --template, --adapter.',
    );
  });
});
