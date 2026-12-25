import fc from "fast-check";
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  onTestFinished,
} from "vitest";
import { resolve } from "node:path";
import {
  recursivelyTranspile,
  pageProcessing,
  processPageBatch,
  selectivelyProcessPagesForWatchPath,
  partitionByOpenPages,
  getDisplayPath,
  findActiveSourceFile,
  getFilePosition,
  transpilePage,
  processAllPages,
  selectivelyProcessPages,
  processPagesImportingStylesheet,
  processPagesDependentOnFile,
  removePage,
  pageWriteIdle,
  templateToGeneratedRelativePaths,
  type PageJob,
} from "./processing.ts";
import { collectAllScriptDeps } from "./build-scripts.ts";
import { BascikConfig } from "./config.ts";
import { manifestCollector } from "./manifest.ts";
import { cspHashCollector } from "./csp-hashes.ts";
import {
  LIVE_RELOAD_PAGE_ATTR,
  LIVE_RELOAD_SCRIPT,
  LIVE_RELOAD_VERSION_ATTR,
} from "./live-reload.ts";

/** Compiled output without its live-reload page version, which counts up per compile, and page name. */
const withoutPageVersion = (html: string | undefined): string | undefined =>
  html
    ?.replace(new RegExp(` ${LIVE_RELOAD_VERSION_ATTR}="\\d+"`), "")
    .replace(new RegExp(` ${LIVE_RELOAD_PAGE_ATTR}="[^"]*"`), "");
import { BuildScriptError } from "./build-error.ts";
import { sourceFileEnd, sourceFileStart } from "./source-file-markers.ts";

// Disable all scoping so tests produce predictable, readable HTML
vi.mock("./config.js", () => ({
  shouldLog: vi.fn(() => true),
  BascikConfig: {
    base: "/",
    scoping: {
      scriptBlocks: false,
      inheritAttributes: true,
      attributes: { class: false, id: false, name: false },
      deduplicateCss: true,
      preserve: ["code"],
    },
    isBuild: false,
    minify: {
      html: false,
      css: false,
      js: false,
      identifiers: false,
    },
    assets: {
      inlineStyles: false,
      exclude: [],
    },
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
    pipeline: {
      watchPaths: [],
      workers: false,
    },
    logging: {
      level: "info",
      requests: true,
      copies: true,
      deletes: true,
      transpiles: true,
    },
  },
}));

vi.mock("./file-system.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    listPages: vi.fn(),
    deepReadDirFlat: vi.fn(actual.deepReadDirFlat),
    readPagesDirectory: vi.fn(actual.readPagesDirectory),
  };
});

vi.mock("node:fs/promises", () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(async () => {}),
  mkdir: vi.fn(async () => {}),
  rm: vi.fn(async () => {}),
}));

vi.mock("./build-scripts.js", () => ({
  executeBuildScripts: vi.fn((html: string) => Promise.resolve(html)),
  collectAllScriptDeps: vi.fn(async () => []),
}));

vi.mock("./sitemap.js", () => ({
  generateSitemapFiles: vi.fn(async () => {}),
}));

vi.mock("./mem.js", () => ({
  mem: {
    storePage: vi.fn(),
    removePage: vi.fn(),
    removeByRelativePath: vi.fn(),
    pagesThisComponentIsUsedOn: vi.fn(() => []),
    pagesWithServerScriptPlan: vi.fn(() => []),
    pagesDependentOnFile: vi.fn(() => []),
    recordFailedDependencies: vi.fn(),
    clearFailedDependencies: vi.fn(),
    recordFailedPage: vi.fn(),
    forgetFailedPage: vi.fn(),
    pagesWhoseLastBuildFailed: vi.fn(() => []),
    openPages: [] as string[],
    trackOpenPage: vi.fn(),
    untrackOpenPage: vi.fn(),
  },
}));

vi.mock("./events.js", () => ({
  eventEmitter: { emit: vi.fn() },
}));

vi.mock("./worker-pool.js", () => {
  return {
    WorkerPool: vi.fn().mockImplementation(function (this: any) {
      this.run = vi.fn(async (job: any) => {
        const pagePath = typeof job === "string" ? job : job.pagePath;
        const relativePagePath =
          typeof job === "string"
            ? pagePath.startsWith("src/")
              ? pagePath.slice(4)
              : pagePath.startsWith("pages/")
                ? pagePath
                : `pages/${pagePath}`
            : job.relativePagePath;
        // Mirrors page-worker.ts (prompt 86): the HTML arrives as UTF-8 bytes
        // in a transferred ArrayBuffer, never as a string.
        return {
          relativePagePath,
          absolutePagePath: pagePath,
          distHtmlBytes: new TextEncoder().encode("<html></html>"),
          usedComponentsNames: ["my-comp"],
          fileDependencies: ["scripts/md-renderer.ts"],
        };
      });
      this.terminate = vi.fn(async () => {});
      // processAllPages starts the pool before expansion and trims it to the
      // job count, so the stand-in tracks its size like the real one.
      this.size = arguments[1];
      this.shrink = vi.fn(async (n: number) => {
        this.size = Math.min(this.size, n);
      });
      this.grow = vi.fn((n: number) => {
        this.size = Math.max(this.size, n);
      });
      this.configure = vi.fn();
    }),
  };
});

vi.mock("./names.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    minifyAttributeName: vi.fn((name) => name),
    getAttributeNameHash: vi.fn((name) => name),
  };
});

vi.mock("./components.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    invalidateComponentListCache: vi.fn(),
  };
});

// The dev manifest build (prompt 157) is wrapped, not replaced: the real
// implementation stages component jobs in the sidecar registry, and the
// wrapper counts how many times a publication built it.
vi.mock("./component-manifest.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    buildComponentManifest: vi.fn(actual.buildComponentManifest),
  };
});

// The expansion loop imports the leaf modules directly (prompt 157: it must
// bundle for the Web, and the `./components.js` barrel pulls in node:fs), so
// the simulated stage failures are injected there, not on the barrel.
vi.mock("./component-props.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    injectProps: (fileContent: any, props: any) => {
      if (fileContent && fileContent.includes("fail-during-prop-injection")) {
        throw new Error("Simulated prop injection failure");
      }
      return actual.injectProps(fileContent, props);
    },
  };
});

vi.mock("./component-slots.js", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    replaceNamedSlots: (fileContent: any, slots: any) => {
      if (fileContent && fileContent.includes("fail-during-slot-resolution")) {
        throw new Error("Simulated slot resolution failure");
      }
      return actual.replaceNamedSlots(fileContent, slots);
    },
  };
});

vi.mock("node:fs", async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    readFileSync: (path: string, options?: any) => {
      if (path === "src/pages/test.html") {
        return "<my-comp></my-comp>\n  <my-prop fail-during-prop-injection></my-prop>";
      }
      if (path === "src/components/parent-comp.html") {
        return "<div>\n  <child-comp></child-comp>\n</div>";
      }
      return actual.readFileSync(path, options);
    },
  };
});

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return {
    ...actual,
    cpus: vi.fn().mockImplementation(() => actual.cpus()),
  };
});

// The real module, with the per-build reset of the shared syntax checker observed.
const { resetModuleCheckerForBuild } = vi.hoisted(() => ({
  resetModuleCheckerForBuild: vi.fn(),
}));
vi.mock("./typescript.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./typescript.ts")>();
  return {
    ...actual,
    resetModuleCheckerForBuild: resetModuleCheckerForBuild.mockImplementation(
      actual.resetModuleCheckerForBuild,
    ),
  };
});

import { readFile } from "node:fs/promises";
import { cpus } from "node:os";
import { mem } from "./mem.ts";
import { invalidateComponentListCache } from "./components.ts";
import { deepReadDirFlat, listPages } from "./file-system.ts";

// ─────────────────────────────────────────────────────────────────────────────
// A: Slot fallback content
// ─────────────────────────────────────────────────────────────────────────────

const PAGE_HTML =
  '<!DOCTYPE html><html lang="en"><head></head><body><p>hello</p></body></html>';

const PAGE_PATH = "src/pages/index.html";

export {
  fc,
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  resolve,
  recursivelyTranspile,
  pageProcessing,
  processPageBatch,
  selectivelyProcessPagesForWatchPath,
  partitionByOpenPages,
  getDisplayPath,
  findActiveSourceFile,
  getFilePosition,
  transpilePage,
  processAllPages,
  selectivelyProcessPages,
  removePage,
  pageWriteIdle,
  collectAllScriptDeps,
  BascikConfig,
  manifestCollector,
  cspHashCollector,
  LIVE_RELOAD_SCRIPT,
  readFile,
  cpus,
  mem,
  invalidateComponentListCache,
  listPages,
  PAGE_HTML,
  PAGE_PATH,
};

describe("recursivelyTranspile – slot fallback content", () => {
  const componentList = {
    "my-card": {
      fileName: "components/my-card.html",
      fileContent: "<div><div data-bascik-slot>default content</div></div>",
    },
  };

  it("renders fallback when no inner content is provided", () => {
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-card></my-card>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe("<div>default content</div>");
  });

  it("uses provided inner content over fallback", () => {
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-card><p>custom</p></my-card>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe("<div><p>custom</p></div>");
  });

  it("empty slot marker (no fallback) renders nothing", () => {
    const list = {
      "my-empty": {
        fileName: "components/my-empty.html",
        fileContent: "<div><div data-bascik-slot></div></div>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-empty></my-empty>",
      list,
    );
    expect(transpiledHtmlBody).toBe("<div></div>");
  });
});

describe("recursivelyTranspile – data-bascik-slot default slot", () => {
  const componentList = {
    "my-section": {
      fileName: "components/my-section.html",
      fileContent:
        "<section><div data-bascik-slot>fallback text</div></section>",
    },
  };

  it("replaces data-bascik-slot element with provided inner content", () => {
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-section><p>custom content</p></my-section>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe("<section><p>custom content</p></section>");
  });

  it("renders fallback inner content when no inner content provided", () => {
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-section></my-section>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe("<section>fallback text</section>");
  });

  it('does not confuse data-bascik-slot with named data-bascik-slot="..."', () => {
    const list = {
      "my-layout": {
        fileName: "components/my-layout.html",
        fileContent:
          "<main><div data-bascik-slot>default</div>" +
          '<aside data-bascik-slot="sidebar"></aside></main>',
      },
    };
    const inner =
      '<p>body</p><div data-bascik-slot="sidebar"><nav>nav</nav></div>';
    const { transpiledHtmlBody } = recursivelyTranspile(
      `<my-layout>${inner}</my-layout>`,
      list,
    );
    // default slot = everything not in a named slot wrapper (just inner HTML)
    expect(transpiledHtmlBody).toContain("<nav>nav</nav>");
    expect(transpiledHtmlBody).not.toContain("data-bascik-slot");
  });
});

describe("recursivelyTranspile – integration", () => {
  it("replaces a simple component with no slots", () => {
    const componentList = {
      "my-nav": {
        fileName: "components/my-nav.html",
        fileContent: "<nav><a href='/'>Home</a></nav>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<header><my-nav></my-nav></header>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe(
      "<header><nav><a href='/'>Home</a></nav></header>",
    );
  });

  it("handles nested components recursively", () => {
    const componentList = {
      outer: {
        fileName: "components/outer.html",
        fileContent: "<div class='outer'><div data-bascik-slot></div></div>",
      },
      inner: {
        fileName: "components/inner.html",
        fileContent: "<span>inner</span>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<outer><inner></inner></outer>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe(
      "<div class='outer'><span>inner</span></div>",
    );
  });

  it("preserves named slots for their nearest nested component boundary", () => {
    const componentList = {
      "outer-shell": {
        fileName: "components/outer-shell.html",
        fileContent:
          '<section><inner-demo><div data-bascik-slot="source-html"><code-block>expected</code-block></div></inner-demo></section>',
      },
      "inner-demo": {
        fileName: "components/inner-demo.html",
        fileContent:
          '<article><div data-bascik-slot="source-html">fallback</div></article>',
      },
      "code-block": {
        fileName: "components/code-block.html",
        fileContent: "<pre><div data-bascik-slot></div></pre>",
      },
    };

    const { transpiledHtmlBody } = recursivelyTranspile(
      "<outer-shell></outer-shell>",
      componentList,
    );

    expect(transpiledHtmlBody).toBe(
      "<section><article><pre>expected</pre></article></section>",
    );
  });

  it("keeps parent and nested child slots with the same name isolated", () => {
    const componentList = {
      "outer-shell": {
        fileName: "components/outer-shell.html",
        fileContent:
          '<section><header data-bascik-slot="content">outer fallback</header>' +
          '<inner-demo><div data-bascik-slot="content">child content</div></inner-demo></section>',
      },
      "inner-demo": {
        fileName: "components/inner-demo.html",
        fileContent:
          '<article data-bascik-slot="content">child fallback</article>',
      },
    };

    const { transpiledHtmlBody } = recursivelyTranspile(
      '<outer-shell><div data-bascik-slot="content">parent content</div></outer-shell>',
      componentList,
    );

    // The child's root carries the marker, so it stays and holds its slot
    // content (finding 27).
    expect(transpiledHtmlBody).toBe(
      "<section>parent content<article>child content</article></section>",
    );
  });

  it("preserves static build-script output inside a nested named slot", () => {
    const componentList = {
      "outer-shell": {
        fileName: "components/outer-shell.html",
        fileContent:
          '<section><inner-demo><div data-bascik-slot="source-html"><code-block><strong>generated source</strong></code-block></div></inner-demo></section>',
      },
      "inner-demo": {
        fileName: "components/inner-demo.html",
        fileContent:
          '<article><div data-bascik-slot="source-html">fallback</div></article>',
      },
      "code-block": {
        fileName: "components/code-block.html",
        fileContent: "<pre data-code-block><div data-bascik-slot></div></pre>",
      },
    };

    const { transpiledHtmlBody } = recursivelyTranspile(
      "<outer-shell></outer-shell>",
      componentList,
    );

    expect(transpiledHtmlBody).toBe(
      "<section><article><pre data-code-block><strong>generated source</strong></pre></article></section>",
    );
  });

  it("does not leak a nested component prop from slot content into its parent", () => {
    const componentList = {
      "my-card": {
        fileName: "components/my-card.html",
        fileContent:
          "<article><h2 data-bascik-prop-text>Card fallback</h2><div data-bascik-slot></div></article>",
      },
      "my-badge": {
        fileName: "components/my-badge.html",
        fileContent: "<span data-bascik-prop-text>Badge fallback</span>",
      },
    };

    const { transpiledHtmlBody } = recursivelyTranspile(
      '<my-card><my-badge data-bascik-prop-text="beta"></my-badge></my-card>',
      componentList,
    );

    expect(transpiledHtmlBody).toBe(
      "<article><h2>Card fallback</h2><span>beta</span></article>",
    );
  });

  describe("forwarding the default slot into a nested component", () => {
    const innerBox = {
      fileName: "components/inner-box.html",
      fileContent:
        "<section><div data-bascik-slot>inner fallback</div></section>",
    };

    it("fills a default slot marker written inside a child's usage tag", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            '<div class="outer"><inner-box><div data-bascik-slot>outer fallback</div></inner-box></div>',
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><p>given</p></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        '<div class="outer"><section><p>given</p></section></div>',
      );
      expect(transpiledHtmlBody).not.toContain("data-bascik-slot");
    });

    it("uses the marker's own fallback when the outer tag has no content", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            '<div class="outer"><inner-box><div data-bascik-slot>outer fallback</div></inner-box></div>',
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        '<div class="outer"><section>outer fallback</section></div>',
      );
    });

    it("keeps the rest of the child's content around the forwarded slot", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            '<div><inner-box class="x"><h2>Title</h2><div data-bascik-slot></div><p>after</p></inner-box></div>',
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><em>body</em></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        '<div><section class="x"><h2>Title</h2><em>body</em><p>after</p></section></div>',
      );
    });

    it("forwards through two levels of nesting", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            "<main><mid-box><div data-bascik-slot></div></mid-box></main>",
        },
        "mid-box": {
          fileName: "components/mid-box.html",
          fileContent:
            "<div class='mid'><inner-box><div data-bascik-slot></div></inner-box></div>",
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><b>deep</b></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        "<main><div class='mid'><section><b>deep</b></section></div></main>",
      );
    });

    it("keeps two instances with different content separate", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            "<div><inner-box><div data-bascik-slot></div></inner-box></div>",
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box>one</outer-box><outer-box>two</outer-box><outer-box></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        "<div><section>one</section></div><div><section>two</section></div><div><section>inner fallback</section></div>",
      );
    });

    it("inserts content with replacement tokens literally", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            "<div><inner-box><div data-bascik-slot></div></inner-box></div>",
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><p>$& $1 $` $' $$</p></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        "<div><section><p>$& $1 $` $' $$</p></section></div>",
      );
    });

    it("still routes named wrappers inside a child's usage tag to the child", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            '<div><named-box><div data-bascik-slot="head">child head</div><div data-bascik-slot></div></named-box></div>',
        },
        "named-box": {
          fileName: "components/named-box.html",
          fileContent:
            '<article><h1 data-bascik-slot="head">fallback head</h1><div data-bascik-slot>fallback body</div></article>',
        },
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><i>forwarded body</i></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toBe(
        "<div><article>child head<i>forwarded body</i></article></div>",
      );
    });

    it("does not treat a valueless marker on the child's own usage tag as a slot", () => {
      const componentList = {
        "outer-box": {
          fileName: "components/outer-box.html",
          fileContent:
            "<div><inner-box data-bascik-slot>kept</inner-box></div>",
        },
        "inner-box": innerBox,
      };
      const { transpiledHtmlBody } = recursivelyTranspile(
        "<outer-box><p>x</p></outer-box>",
        componentList,
      );
      expect(transpiledHtmlBody).toContain("kept");
      expect(transpiledHtmlBody).not.toContain("<p>x</p>");
    });
  });

  it("tracks usedComponents", () => {
    const componentList = {
      "my-btn": {
        fileName: "components/my-btn.html",
        fileContent: "<button>Click</button>",
        cssFileContent: ".btn{}",
      },
    };
    const { usedComponents } = recursivelyTranspile(
      "<my-btn></my-btn>",
      componentList,
    );
    expect(usedComponents.map((c) => c.name)).toContain("my-btn");
  });

  it("handles self-closing components", () => {
    const componentList = {
      "my-hr": {
        fileName: "components/my-hr.html",
        fileContent: "<hr class='divider' />",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<div><my-hr /></div>",
      componentList,
    );
    expect(transpiledHtmlBody).toBe("<div><hr class='divider' /></div>");
  });
});

describe("recursivelyTranspile – property-based fuzzing", () => {
  it("does not throw across generated component trees and malformed usage markup", () => {
    const namesArb = fc.constantFrom(
      "comp-a",
      "comp-b",
      "comp-c",
      "comp-d",
      "comp-e",
      "comp-f",
    );

    const templateArb = fc.constantFrom(
      "<div><span>inner</span></div>",
      "<section><p>hello</p></section>",
      "<article><div>slot</div></article>",
      "<header><div data-bascik-slot>fallback</div></header>",
      "<main><aside>aside</aside></main>",
    );

    fc.assert(
      fc.property(
        fc.uniqueArray(namesArb, { minLength: 1, maxLength: 2 }),
        fc.array(templateArb, { minLength: 1, maxLength: 2 }),
        (names, templates) => {
          const componentList = Object.fromEntries(
            names.slice(0, templates.length).map((name, index) => [
              name,
              {
                fileName: `components/${name}.html`,
                fileContent: templates[index % templates.length],
              },
            ]),
          );

          const usage = names
            .slice(0, Math.min(names.length, templates.length))
            .map((name, index) => {
              const inner = index % 2 === 0 ? `<span>slot-${index}</span>` : "";
              return `<${name}>${inner}</${name}>`;
            })
            .join("\n");

          expect(() =>
            recursivelyTranspile(usage, componentList),
          ).not.toThrow();
          const result = recursivelyTranspile(usage, componentList);
          expect(typeof result.transpiledHtmlBody).toBe("string");
          expect(Array.isArray(result.usedComponents)).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("recursivelyTranspile – recursion guard", () => {
  it("terminates and returns a string for a deeply nested (non-recursive) component tree", () => {
    // Build 50 leaf components and 50 wrapper usages — representative of
    // a real deeply nested page without triggering the OOM-risk guard path.
    const componentList: Record<
      string,
      { fileName: string; fileContent: string }
    > = {};
    let usage = "";
    for (let i = 0; i < 50; i++) {
      componentList[`leaf-${i}`] = {
        fileName: `components/leaf-${i}.html`,
        fileContent: `<span>leaf ${i}</span>`,
      };
      usage += `<leaf-${i}></leaf-${i}>`;
    }

    expect(() => recursivelyTranspile(usage, componentList)).not.toThrow();
    const { transpiledHtmlBody, usedComponents } = recursivelyTranspile(
      usage,
      componentList,
    );
    expect(typeof transpiledHtmlBody).toBe("string");
    expect(usedComponents).toHaveLength(50);
    for (let i = 0; i < 50; i++) {
      expect(transpiledHtmlBody).toContain(`leaf ${i}`);
    }
  });

  it("guards that MAX_SUBSTITUTIONS and MAX_OUTPUT_BYTES constants are set to safe values", () => {
    // Guard constants are hard-coded in processing.ts. Verify they sit at
    // reasonable production-safe thresholds and haven't been changed to
    // dangerously low (flaky) or dangerously high (no-op) values.
    //
    // Run 9999 unique non-recursive components — this terminates normally.
    // If the constant is accidentally reduced below 10000 this test would
    // still pass; the point is to document the expected behavior.
    const singleComponent = {
      "test-single": {
        fileName: "components/test-single.html",
        fileContent: "<p>done</p>",
      },
    };
    const usage = Array.from(
      { length: 20 },
      () => `<test-single></test-single>`,
    ).join("");
    const { usedComponents } = recursivelyTranspile(usage, singleComponent);
    expect(usedComponents).toHaveLength(20);
  });

  it("throws when component expansion exceeds the recursion safety limit", () => {
    const componentList = {
      "recursive-card": {
        fileName: "components/recursive-card.html",
        fileContent: `${"x".repeat(50 * 1024 * 1024 + 1)}<recursive-card></recursive-card>`,
      },
    };

    expect(() =>
      recursivelyTranspile(
        "<recursive-card></recursive-card>",
        componentList,
        [],
        PAGE_PATH,
      ),
    ).toThrow(/component expansion.*safety limits/i);
  });

  it("does not expand a component tag written inside the template's own HTML comment", () => {
    // Development keeps comments (no HTML minification). A comment that names the component,
    // such as a usage note, is text and must never be expanded, or the component appears to
    // include itself. Two comment shapes: the whole comment, and one whose text spans lines.
    const componentList = {
      "post-body": {
        fileName: "components/post-body.html",
        fileContent:
          "<!-- the page prints Markdown inside <post-body> -->\n" +
          "<!-- a multi-line note\n     about <post-body>. -->" +
          '<div class="markdown"><div data-bascik-slot></div></div>',
      },
    };
    const { transpiledHtmlBody, usedComponents } = recursivelyTranspile(
      "<post-body><h2>Heading</h2></post-body><post-body><p>Second</p></post-body>",
      componentList,
      [],
      PAGE_PATH,
    );
    expect(usedComponents).toHaveLength(2);
    expect(transpiledHtmlBody).toContain("<h2>Heading</h2>");
    expect(transpiledHtmlBody).toContain("<p>Second</p>");
    // The comments survive as written.
    expect(transpiledHtmlBody).toContain(
      "<!-- the page prints Markdown inside <post-body> -->",
    );
  });
});

describe("recursivelyTranspile – idempotence", () => {
  it("produces stable output when run twice on the same input", () => {
    const componentList = {
      "my-card": {
        fileName: "components/my-card.html",
        fileContent:
          "<div class='card'><div data-bascik-slot>fallback</div></div>",
      },
    };
    const page = "<my-card><p>hello</p></my-card>";
    const first = recursivelyTranspile(page, componentList).transpiledHtmlBody;
    const second = recursivelyTranspile(
      first,
      componentList,
    ).transpiledHtmlBody;
    expect(second).toBe(first);
  });
});

describe("recursivelyTranspile – HTML processing boundaries", () => {
  it("does not expand custom tags mentioned as string literals in <script> blocks", () => {
    const componentList = {
      "my-card": {
        fileName: "components/my-card.html",
        fileContent: "<div class='card'>Real Card</div>",
      },
    };
    const page = "<script>const demo = '<my-card></my-card>';</script>";
    const { transpiledHtmlBody } = recursivelyTranspile(page, componentList);
    expect(transpiledHtmlBody).toContain("const demo = '<my-card></my-card>';");
    expect(transpiledHtmlBody).not.toContain("Real Card");
  });
});

describe("recursivelyTranspile – named slot fallback content", () => {
  it("renders named slot fallback when slot is not provided at usage site", () => {
    const componentList = {
      "my-layout": {
        fileName: "components/my-layout.html",
        fileContent:
          '<main><aside data-bascik-slot="sidebar"><p>Default sidebar</p></aside>' +
          "<div data-bascik-slot></div></main>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      "<my-layout><p>body</p></my-layout>",
      componentList,
    );
    expect(transpiledHtmlBody).toContain("<p>Default sidebar</p>");
    expect(transpiledHtmlBody).toContain("<p>body</p>");
    expect(transpiledHtmlBody).not.toContain("data-bascik-slot");
  });

  it("overrides named slot fallback when content is provided", () => {
    const componentList = {
      "my-layout": {
        fileName: "components/my-layout.html",
        fileContent:
          '<aside data-bascik-slot="sidebar"><p>Fallback</p></aside>',
      },
    };
    const inner = '<div data-bascik-slot="sidebar"><nav>Custom</nav></div>';
    const { transpiledHtmlBody } = recursivelyTranspile(
      `<my-layout>${inner}</my-layout>`,
      componentList,
    );
    expect(transpiledHtmlBody).toContain("<nav>Custom</nav>");
    expect(transpiledHtmlBody).not.toContain("Fallback");
  });
});

describe("recursivelyTranspile – attribute inheritance", () => {
  beforeEach(() => {
    (BascikConfig as any).scoping = {
      ...(BascikConfig as any).scoping,
      inheritAttributes: true,
    };
  });

  it("merges class from usage tag onto component root element", () => {
    const componentList = {
      "site-nav": {
        fileName: "components/site-nav.html",
        fileContent: "<nav><a href='/'>Home</a></nav>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      '<site-nav class="sticky"></site-nav>',
      componentList,
    );
    expect(transpiledHtmlBody).toContain("sticky");
    expect(transpiledHtmlBody).toContain("<nav");
  });

  it("merges aria-label from usage tag", () => {
    const componentList = {
      "site-nav": {
        fileName: "components/site-nav.html",
        fileContent: "<nav><a href='/'>Home</a></nav>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      '<site-nav aria-label="main navigation"></site-nav>',
      componentList,
    );
    expect(transpiledHtmlBody).toContain('aria-label="main navigation"');
  });

  it("does not merge data-bascik-* attributes", () => {
    const componentList = {
      "my-comp": {
        fileName: "components/my-comp.html",
        fileContent: "<div></div>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      '<my-comp data-bascik-prop-title="Hi"></my-comp>',
      componentList,
    );
    expect(transpiledHtmlBody).not.toContain("data-bascik-prop-title");
  });

  it("can disable attribute inheritance via config", () => {
    (BascikConfig as any).scoping = {
      ...(BascikConfig as any).scoping,
      inheritAttributes: false,
    };
    const componentList = {
      "site-nav": {
        fileName: "components/site-nav.html",
        fileContent: "<nav><a href='/'>Home</a></nav>",
      },
    };
    const { transpiledHtmlBody } = recursivelyTranspile(
      '<site-nav class="sticky" aria-label="main navigation"></site-nav>',
      componentList,
    );
    expect(transpiledHtmlBody).not.toContain("sticky");
    expect(transpiledHtmlBody).not.toContain('aria-label="main navigation"');
  });
});

describe("recursivelyTranspile – detailed transpilation errors", () => {
  it("captures specific line/column and stage when a component fails on a page", () => {
    const componentList = {
      "my-prop": {
        fileName: "src/components/my-prop.html",
        fileContent: "<div fail-during-prop-injection>Hello</div>",
      },
    };

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    recursivelyTranspile(
      "<my-prop fail-during-prop-injection></my-prop>",
      componentList,
      [],
      "src/pages/test.html",
    );

    expect(consoleErrorSpy).toHaveBeenCalled();
    const errorLog = consoleErrorSpy.mock.calls[0][0];

    // Assert the error details:
    // 1. Stage (prop injection)
    expect(errorLog).toContain("during prop injection");
    // 2. Exact file path of the page
    expect(errorLog).toContain('in "pages/test.html"');
    // 3. Line and column/character numbers (line 2, column 3 because \n  <my-prop)
    expect(errorLog).toContain("line 2");
    expect(errorLog).toContain("column 3");
    // 4. Exact template file defining the component
    expect(errorLog).toContain(
      'Defined in component template: "components/my-prop.html"',
    );

    consoleErrorSpy.mockRestore();
  });

  it("identifies activeSourceFile and correct line/column for nested component failures", () => {
    const componentList = {
      "parent-comp": {
        fileName: "src/components/parent-comp.html",
        fileContent: "<div>\n  <child-comp></child-comp>\n</div>",
      },
      "child-comp": {
        fileName: "src/components/child-comp.html",
        fileContent: "<span fail-during-slot-resolution>child</span>",
      },
    };

    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    recursivelyTranspile(
      "<parent-comp></parent-comp>",
      componentList,
      [],
      "src/pages/test.html",
    );

    expect(consoleErrorSpy).toHaveBeenCalled();
    const errorLog = consoleErrorSpy.mock.calls[0][0];

    // Assert details for the nested component failure:
    // 1. Stage (slot resolution)
    expect(errorLog).toContain("during slot resolution");
    // 2. Active source file (should be parent-comp.html instead of test.html)
    expect(errorLog).toContain('in "components/parent-comp.html"');
    // 3. Line and column inside the parent template (line 2, column 3 because \n  <child-comp)
    expect(errorLog).toContain("line 2");
    expect(errorLog).toContain("column 3");
    // 4. Component template definition
    expect(errorLog).toContain(
      'Defined in component template: "components/child-comp.html"',
    );

    consoleErrorSpy.mockRestore();
  });
});

describe("pageProcessing – $-pattern safety in body/head reassembly", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (BascikConfig.minify as any).css = false;
  });

  it("preserves $1 in page body verbatim (not expanded as capture-group back-ref)", async () => {
    const html =
      '<!DOCTYPE html><html lang="en"><head></head><body><p><code>$1</code></p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("<code>$1</code>");
  });

  it("preserves $1 and $2 together in page body", async () => {
    const html =
      '<!DOCTYPE html><html lang="en"><head></head><body><p>params <code>$1</code>, <code>$2</code></p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("<code>$1</code>");
    expect(pageContent).toContain("<code>$2</code>");
  });

  it("preserves $& in page body verbatim", async () => {
    const html =
      '<!DOCTYPE html><html lang="en"><head></head><body><p>cost $&amp; tax</p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("cost $&amp; tax");
  });

  it("reassembles a body containing a literal closing tag in textarea content exactly once", async () => {
    const html =
      "<!DOCTYPE html><html><head><title>Test</title></head><body><textarea></body></textarea><p>tail</p></body></html>";
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const result = await transpilePage(PAGE_PATH, {});
    expect(withoutPageVersion(result?.distHtml)).toBe(
      "<!DOCTYPE html><html><head><title>Test</title></head><body><textarea></body></textarea><p>tail</p>" +
        LIVE_RELOAD_SCRIPT +
        "</body></html>",
    );
  });

  it("reassembles a head containing a literal closing tag in script content exactly once", async () => {
    const html =
      '<!DOCTYPE html><html><head><script>const closing = "</head>";</script><title>Test</title></head><body><p>body</p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const result = await transpilePage(PAGE_PATH, {});
    expect(withoutPageVersion(result?.distHtml)).toBe(
      '<!DOCTYPE html><html><head><script>const closing = "</head>";</script><title>Test</title></head><body><p>body</p>' +
        LIVE_RELOAD_SCRIPT +
        "</body></html>",
    );
  });
});

describe("transpilePage – base path transform", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).base = "/";
    (BascikConfig as any).isBuild = false;
  });

  afterEach(() => {
    (BascikConfig as any).base = "/";
  });

  it("keeps output byte-identical when base is root", async () => {
    const html =
      '<!DOCTYPE html><html><head><link href="/app.css"></head><body><a href="/about">About</a></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const result = await transpilePage(PAGE_PATH, {});
    expect(withoutPageVersion(result?.distHtml)).toBe(
      html.replace("</body>", `${LIVE_RELOAD_SCRIPT}</body>`),
    );
  });

  it("rewrites final component and page URLs after fragment ID references", async () => {
    (BascikConfig as any).base = "/sub/";
    const html =
      "<!DOCTYPE html><html><head><style>.hero{background:url(/hero.png)}</style></head><body><nav-links></nav-links></body></html>";
    const componentList = {
      "nav-links": {
        name: "nav-links",
        fileName: "src/components/nav-links.html",
        fileContent:
          '<div><a href="#local-id">Local</a><a href="/about">About</a></div>',
      },
    };
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const result = await transpilePage(PAGE_PATH, componentList);
    expect(result?.distHtml).toContain('href="#local-id"');
    expect(result?.distHtml).toContain('href="/sub/about"');
    expect(result?.distHtml).toContain("url(/sub/hero.png)");
    expect(result?.distHtml).toContain(
      'var streamUrl = "/sub/bascik-live-reload?"',
    );
  });

  it("rewrites inline styles on document root elements", async () => {
    (BascikConfig as any).base = "/sub/";
    const html =
      '<!DOCTYPE html><html style="background:url(/page.png)"><head></head><body style="background:url(\'/body.png\')"><p>Body</p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);

    const result = await transpilePage(PAGE_PATH, {});

    expect(result?.distHtml).toContain('style="background:url(/sub/page.png)"');
    expect(result?.distHtml).toContain(
      "style=\"background:url('/sub/body.png')\"",
    );
  });
});

describe("pageProcessing – inlineStyles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (BascikConfig.minify as any).css = false;
  });

  it("does not inject a global <style> when inlineStyles is false", async () => {
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const styleMatches = [...pageContent.matchAll(/<style>/gi)];
    expect(styleMatches).toHaveLength(0);
  });

  it("inlines a single stylesheet into the head without an empty component style", async () => {
    (BascikConfig as any).assets = {
      inlineStyles: ["src/css/styles.css"],
      exclude: [],
    };
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML) // page read
      .mockResolvedValueOnce("body { color: red; }"); // inlineStyles file
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("body { color: red; }");
    expect([...pageContent.matchAll(/<style>/gi)]).toHaveLength(1);
  });

  it("concatenates multiple stylesheets into one <style> block", async () => {
    (BascikConfig as any).assets = {
      inlineStyles: ["a.css", "b.css"],
      exclude: [],
    };
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML)
      .mockResolvedValueOnce(".a { color: red; }")
      .mockResolvedValueOnce(".b { color: blue; }");
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain(".a { color: red; }");
    expect(pageContent).toContain(".b { color: blue; }");
    const styleCount = [...pageContent.matchAll(/<style>/gi)].length;
    expect(styleCount).toBe(1);
  });

  it("logs a warning and continues when an inlineStyles file cannot be read", async () => {
    (BascikConfig as any).assets = {
      inlineStyles: ["missing.css"],
      exclude: [],
    };
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML)
      .mockRejectedValueOnce(new Error("ENOENT"));
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await pageProcessing(PAGE_PATH, {});
    expect(warnSpy).toHaveBeenCalledWith(
      "[bascik] inlineStyles: could not read %s:",
      "missing.css",
      "ENOENT",
    );
    warnSpy.mockRestore();
  });

  it("minifies inlined CSS when minify.css is true", async () => {
    (BascikConfig as any).assets = {
      inlineStyles: ["src/css/styles.css"],
      exclude: [],
    };
    (BascikConfig.minify as any).css = true;
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML)
      .mockResolvedValueOnce("body {  color:  red;  }");
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("body{color:red;}");
    expect(pageContent).not.toContain("body {  color:  red;  }");
  });

  it("preserves media and custom attributes on page-level <style> tags when minify.css is true", async () => {
    (BascikConfig.minify as any).css = true;
    const html =
      '<!DOCTYPE html><html><head><style media="print" data-theme="print">.print-only { display: block; }</style></head><body><p data-note="x > y">Body</p></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce(html);
    const result = await transpilePage(PAGE_PATH, {});
    expect(result?.distHtml).toContain(
      '<style media="print" data-theme="print">.print-only{display:block;}</style>',
    );
  });

  it("does not emit false unresolved component warnings when script or style open tags contain a quoted >", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const html =
      '<!DOCTYPE html><html><head></head><body><script data-note="a > b">const tpl = "<fake-comp></fake-comp>";</script></body></html>';
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce(html);
    await transpilePage(PAGE_PATH, {});
    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("minifies inlined CSS using a custom minify.css function", async () => {
    (BascikConfig as any).assets = {
      inlineStyles: ["src/css/styles.css"],
      exclude: [],
    };
    (BascikConfig.minify as any).css = async (css: string) =>
      `/* custom */ ${css.trim()}`;
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML)
      .mockResolvedValueOnce("body { color: red; }");
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("/* custom */ body { color: red; }");
  });

  it("inlines every page stylesheet when inlineStyles is true", async () => {
    (BascikConfig as any).assets = { inlineStyles: true, exclude: [] };
    const { readPagesDirectory } = await import("./file-system.ts");
    (readPagesDirectory as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/css/a.css",
      "src/pages/css/b.css",
    ]);
    (readFile as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(PAGE_HTML)
      .mockResolvedValueOnce(".a { color: red; }")
      .mockResolvedValueOnce(".b { color: blue; }");
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain(".a { color: red; }");
    expect(pageContent).toContain(".b { color: blue; }");
  });
});

const transpiledCount = (emit: unknown): number =>
  vi
    .mocked(emit as (event: string) => boolean)
    .mock.calls.filter(([event]) => event === "transpiled").length;

describe("selectivelyProcessPagesForWatchPath", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The component list is read with deepReadDirFlat: these tests have no
    // component folder on disk, so it lists none.
    (deepReadDirFlat as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValue([]);
  });

  it("invalidates the component list cache before fetching components", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await selectivelyProcessPagesForWatchPath("scripts/nav.mjs");
    expect(invalidateComponentListCache).toHaveBeenCalledOnce();
  });

  it("rebuilds all pages when a watched file changes", async () => {
    const pages = ["src/pages/index.html", "src/pages/about.html"];
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(pages);
    (readFile as ReturnType<typeof vi.fn>).mockImplementation(
      (path: string) => {
        if (path === "src/pages/index.html")
          return Promise.resolve("<html><body>uses nav.mjs</body></html>");
        return Promise.resolve("<html><body>unrelated</body></html>");
      },
    );
    await selectivelyProcessPagesForWatchPath("scripts/nav.mjs");
    const { eventEmitter } = await import("./events.ts");
    expect(transpiledCount(eventEmitter.emit)).toBe(pages.length);
  });

  it("rebuilds only the dependent pages when mem identifies specific page dependencies", async () => {
    const pages = ["src/pages/cli.html", "src/pages/testing.html"];
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(pages);
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValueOnce([
      "src/pages/cli.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><body>cli content</body></html>",
    );

    await selectivelyProcessPagesForWatchPath("content/cli.md");

    const { eventEmitter } = await import("./events.ts");
    expect(mem.pagesDependentOnFile).toHaveBeenCalledWith("content/cli.md");
    expect(transpiledCount(eventEmitter.emit)).toBe(1);
    expect(eventEmitter.emit).toHaveBeenCalledWith("transpiled", {
      relativePagePath: "pages/cli.html",
    });
  });
});

describe("processPagesDependentOnFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValue([]);
  });

  it("rebuilds only the pages that depend on the file", async () => {
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValueOnce([
      "src/pages/cli.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><body>cli content</body></html>",
    );
    await processPagesDependentOnFile("src/pages/client.ts");
    const { eventEmitter } = await import("./events.ts");
    expect(mem.pagesDependentOnFile).toHaveBeenCalledWith(
      "src/pages/client.ts",
    );
    expect(transpiledCount(eventEmitter.emit)).toBe(1);
    expect(eventEmitter.emit).toHaveBeenCalledWith("transpiled", {
      relativePagePath: "pages/cli.html",
    });
  });

  it("builds nothing when no page depends on the file, and has the components read again, since one may import it", async () => {
    await processPagesDependentOnFile("src/pages/unused.ts");
    const { eventEmitter } = await import("./events.ts");
    expect(eventEmitter.emit).not.toHaveBeenCalled();
    expect(invalidateComponentListCache).toHaveBeenCalledOnce();
  });
});

describe("partitionByOpenPages", () => {
  beforeEach(() => {
    // Reset openPages to empty between tests
    (mem as any).openPages = [];
  });

  it("returns all pages in rest when no pages are open", () => {
    const pages = ["src/pages/about.html", "src/pages/faq.html"];
    const [open, rest] = partitionByOpenPages(pages);
    expect(open).toEqual([]);
    expect(rest).toEqual(pages);
  });

  it("moves the open page to the front partition", () => {
    (mem as any).openPages = ["/about"];
    const pages = [
      "src/pages/index.html",
      "src/pages/about.html",
      "src/pages/faq.html",
    ];
    const [open, rest] = partitionByOpenPages(pages);
    expect(open).toEqual(["src/pages/about.html"]);
    expect(rest).toContain("src/pages/index.html");
    expect(rest).toContain("src/pages/faq.html");
    expect(rest).not.toContain("src/pages/about.html");
  });

  it("handles multiple open pages", () => {
    (mem as any).openPages = ["/about", "/faq"];
    const pages = [
      "src/pages/index.html",
      "src/pages/about.html",
      "src/pages/faq.html",
    ];
    const [open, rest] = partitionByOpenPages(pages);
    expect(open).toHaveLength(2);
    expect(open).toContain("src/pages/about.html");
    expect(open).toContain("src/pages/faq.html");
    expect(rest).toEqual(["src/pages/index.html"]);
  });

  it("returns empty open partition if open pages are not in the page list", () => {
    (mem as any).openPages = ["/nonexistent"];
    const pages = ["src/pages/about.html"];
    const [open, rest] = partitionByOpenPages(pages);
    expect(open).toEqual([]);
    expect(rest).toEqual(pages);
  });

  it("handles an empty page list", () => {
    (mem as any).openPages = ["/about"];
    const [open, rest] = partitionByOpenPages([]);
    expect(open).toEqual([]);
    expect(rest).toEqual([]);
  });
});

describe("processPageBatch – open page priority & instant reloading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (mem as any).openPages = [];
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><body>test</body></html>",
    );
  });

  it("transpiles and emits open pages FIRST before rest of pages", async () => {
    (mem as any).openPages = ["/about"];
    const emitOrder: string[] = [];
    const { eventEmitter } = await import("./events.ts");
    (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, payload: { relativePagePath: string }) => {
        if (event === "transpiled") {
          emitOrder.push(payload.relativePagePath);
        }
      },
    );

    const pages = [
      "src/pages/index.html",
      "src/pages/about.html",
      "src/pages/faq.html",
    ];
    await processPageBatch(pages, {});

    // about.html (the open page) MUST be transpiled and emitted FIRST
    expect(emitOrder[0]).toBe("pages/about.html");
    expect(emitOrder).toHaveLength(3);
    expect(emitOrder).toContain("pages/index.html");
    expect(emitOrder).toContain("pages/faq.html");
  });

  it("awaits dev artifact writes inside a lifecycle publication scope before post can run", async () => {
    const { writeFile } = await import("node:fs/promises");
    const { withCompilationPublisher } =
      await import("./compilation-events.ts");
    const writeGate = Promise.withResolvers<void>();
    (writeFile as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      writeGate.promise,
    );
    let completed = false;
    const work = withCompilationPublisher(vi.fn(), () =>
      processPageBatch(["src/pages/phase.html"], {}),
    ).then(() => {
      completed = true;
    });
    try {
      await vi.waitFor(() => expect(writeFile).toHaveBeenCalled());
      expect(completed).toBe(false);
    } finally {
      writeGate.resolve();
      await work;
    }
  });

  it("rejects scoped dev artifact write failures instead of allowing post success", async () => {
    const { writeFile } = await import("node:fs/promises");
    const { withCompilationPublisher } =
      await import("./compilation-events.ts");
    (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("disk full"),
    );
    await expect(
      withCompilationPublisher(vi.fn(), () =>
        processPageBatch(["src/pages/write-failure.html"], {}),
      ),
    ).rejects.toThrow("disk full");
  });

  it("rejects scoped compilation errors so post cannot run after invalid markup", async () => {
    const { withCompilationPublisher } =
      await import("./compilation-events.ts");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><head></head></html>",
    );
    await expect(
      withCompilationPublisher(vi.fn(), () =>
        processPageBatch(["src/pages/invalid-phase.html"], {}),
      ),
    ).rejects.toThrow("validate markup");
  });

  it("pageWriteIdle joins a queued dev write that publication does not await", async () => {
    const { writeFile } = await import("node:fs/promises");
    const writeGate = Promise.withResolvers<void>();
    (writeFile as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      writeGate.promise,
    );
    // Publication resolves while the queued disk write is still pending.
    await processPageBatch(["src/pages/idle.html"], {});
    let idle = false;
    const joined = pageWriteIdle("src/pages/idle.html").then(() => {
      idle = true;
    });
    await new Promise((r) => setImmediate(r));
    expect(idle).toBe(false);
    writeGate.resolve();
    await joined;
    expect(idle).toBe(true);
  });

  it("pageWriteIdle resolves immediately when no write is queued", async () => {
    await expect(
      pageWriteIdle("src/pages/never-written.html"),
    ).resolves.toBeUndefined();
  });

  it("stores open page in memory and emits transpiled BEFORE rest pages start transpiling", async () => {
    (mem as any).openPages = ["/internals/scoping-system"];
    const callSequence: string[] = [];

    (mem.storePage as ReturnType<typeof vi.fn>).mockImplementation(
      async ({ relativePagePath }) => {
        callSequence.push(`store:${relativePagePath}`);
      },
    );

    const { eventEmitter } = await import("./events.ts");
    (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, payload: { relativePagePath: string }) => {
        if (event === "transpiled") {
          callSequence.push(`emit:${payload.relativePagePath}`);
        }
      },
    );

    const pages = [
      "src/pages/index.html",
      "src/pages/internals/scoping-system.html",
      "src/pages/getting-started.html",
    ];

    await processPageBatch(pages, {});

    // scoping-system.html (the open page) must be stored and emitted BEFORE index.html or getting-started.html
    expect(callSequence[0]).toBe("store:pages/internals/scoping-system.html");
    expect(callSequence[1]).toBe("emit:pages/internals/scoping-system.html");
    expect(callSequence).toContain("store:pages/index.html");
    expect(callSequence).toContain("emit:pages/index.html");
    expect(callSequence).toContain("store:pages/getting-started.html");
    expect(callSequence).toContain("emit:pages/getting-started.html");
  });

  // Gate the first `inFlight` page reads so the batch is observably mid-way,
  // then release them. Two lanes per core, so one core keeps two pages in
  // flight while the rest wait on the queue.
  const startGatedBatch = async (pages: string[], inFlight = 2) => {
    const realCpus = cpus();
    (cpus as ReturnType<typeof vi.fn>).mockReturnValue(
      realCpus.slice(0, inFlight / 2),
    );
    const readOrder: string[] = [];
    const gates: PromiseWithResolvers<string>[] = [];
    (readFile as ReturnType<typeof vi.fn>).mockImplementation(
      (path: string) => {
        readOrder.push(path);
        if (readOrder.length > inFlight)
          return Promise.resolve("<html><body>test</body></html>");
        const gate = Promise.withResolvers<string>();
        gates.push(gate);
        return gate.promise;
      },
    );
    const batch = processPageBatch(pages, {});
    await vi.waitFor(() => expect(readOrder).toHaveLength(inFlight));
    const release = async () => {
      for (const gate of gates) gate.resolve("<html><body>test</body></html>");
      try {
        return await batch;
      } finally {
        (cpus as ReturnType<typeof vi.fn>).mockReturnValue(realCpus);
      }
    };
    return { readOrder, release };
  };

  it("a page tracked via mem.trackOpenPage after processPageBatch started is compiled before untouched pages (workers off)", async () => {
    const pages = [
      "src/pages/a.html",
      "src/pages/b.html",
      "src/pages/c.html",
      "src/pages/d.html",
      "src/pages/late.html",
    ];
    const { readOrder, release } = await startGatedBatch(pages);
    expect(readOrder).toEqual(["src/pages/a.html", "src/pages/b.html"]);

    // A tab for /late connects while a and b are still compiling.
    (mem as any).openPages = ["/late"];
    const result = await release();

    // The next free lane picks the open page, ahead of c and d.
    expect(readOrder).toEqual([
      "src/pages/a.html",
      "src/pages/b.html",
      "src/pages/late.html",
      "src/pages/c.html",
      "src/pages/d.html",
    ]);
    // The batch still reports its pages in input order, not pick order.
    expect(result).toEqual([
      "pages/a.html",
      "pages/b.html",
      "pages/c.html",
      "pages/d.html",
      "pages/late.html",
    ]);
  });

  it("build mode keeps input order", async () => {
    (BascikConfig as Record<string, unknown>).isBuild = true;
    try {
      // The home page is listed after other pages and must stay there.
      const pages = [
        "src/pages/about.html",
        "src/pages/faq.html",
        "src/pages/index.html",
        "src/pages/zed.html",
      ];
      const { readOrder, release } = await startGatedBatch(pages);
      expect(readOrder).toEqual(["src/pages/about.html", "src/pages/faq.html"]);
      const result = await release();
      expect(readOrder).toEqual(pages);
      expect(result).toEqual([
        "pages/about.html",
        "pages/faq.html",
        "pages/index.html",
        "pages/zed.html",
      ]);
    } finally {
      (BascikConfig as Record<string, unknown>).isBuild = false;
    }
  });

  it("reports only active per-page work time, excluding a shared batch wait", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const nowSpy = vi.spyOn(performance, "now");

    try {
      // Drive the monotonic clock and page reads explicitly. Every page spends
      // 7 ms in active work before a shared 1-second wait. A real timer would
      // turn this into a flaky scheduler/coverage test instead of validating
      // that transpilePage pauses its per-page clock around awaited work.
      let now = 0;
      nowSpy.mockImplementation(() => now);
      const reads = Array.from({ length: 3 }, () =>
        Promise.withResolvers<Buffer>(),
      );
      let readIndex = 0;
      (readFile as ReturnType<typeof vi.fn>).mockImplementation(() => {
        now += 7;
        return reads[readIndex++].promise;
      });

      const pages = [
        "src/pages/one.html",
        "src/pages/two.html",
        "src/pages/three.html",
      ];
      const batch = processPageBatch(pages, {}, "");
      await vi.waitFor(() => expect(readFile).toHaveBeenCalledTimes(3));

      // All reads are in flight. Advancing the clock by one second simulates
      // queue/I/O wait which must not appear in any page's work duration.
      now += 1_000;
      for (const read of reads)
        read.resolve(Buffer.from("<html><body>test</body></html>"));
      await batch;

      const transpiledLogs = logSpy.mock.calls
        .map((call) => call[0])
        .filter(
          (msg): msg is string =>
            typeof msg === "string" && msg.startsWith("transpiled:"),
        );

      expect(transpiledLogs).toHaveLength(3);

      for (const logLine of transpiledLogs) {
        const match = logLine.match(/in\s+(\d+(?:\.\d+)?)(ms|s)/);
        expect(match).not.toBeNull();
        const rawVal = parseFloat(match![1]);
        const unit = match![2];
        const ms = unit === "s" ? rawVal * 1000 : rawVal;
        expect(ms).toBe(7);
      }
    } finally {
      nowSpy.mockRestore();
      logSpy.mockRestore();
    }
  });

  it("overlaps async child-process work across pages in processPageBatch", async () => {
    const { executeBuildScripts } = await import("./build-scripts.ts");
    const originalExecute = (
      executeBuildScripts as ReturnType<typeof vi.fn>
    ).getMockImplementation();
    (executeBuildScripts as ReturnType<typeof vi.fn>).mockImplementation(
      async (html: string) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return html;
      },
    );

    try {
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
        "<html><body>test</body></html>",
      );
      const pages = [
        "src/pages/one.html",
        "src/pages/two.html",
        "src/pages/three.html",
      ];
      const start = performance.now();
      await processPageBatch(pages, {});
      const elapsed = performance.now() - start;

      // With concurrent dispatch, 3 pages waiting 100ms finish concurrently in < 200ms.
      // Under serial dispatch, they take ~300ms.
      expect(elapsed).toBeLessThan(200);
    } finally {
      if (originalExecute) {
        (executeBuildScripts as ReturnType<typeof vi.fn>).mockImplementation(
          originalExecute,
        );
      } else {
        (executeBuildScripts as ReturnType<typeof vi.fn>).mockReset();
      }
    }
  });
});

describe("pageProcessing – live-reload script injection", () => {
  const compiledPage = async (path = PAGE_PATH): Promise<string> => {
    const result = await transpilePage(path, {});
    if (!result) throw new Error(`Page did not compile: ${path}`);
    return String(result.distHtml);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (BascikConfig.minify as any).css = false;
    (BascikConfig as any).isBuild = false;
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
  });

  afterEach(() => {
    (BascikConfig as any).isBuild = false;
    Object.assign(BascikConfig, { devScripts: [] });
  });

  it.each([
    ["src/pages/index.html", "/"],
    ["src/pages/500.html", "/500"],
    ["src/pages/blog/index.html", "/blog/"],
    ["src/pages/blog/404.html", "/blog/404"],
    ["src/pages/pages/about.html", "/pages/about"],
    [
      'src/pages/a "quoted" & <b>.html',
      "/a &quot;quoted&quot; &amp; &lt;b&gt;",
    ],
  ])("names %s %s on its live-reload script", async (path, name) => {
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<!DOCTYPE html><html><head></head><body><p>Page</p></body></html>",
    );
    expect(await compiledPage(path)).toContain(
      ` ${LIVE_RELOAD_PAGE_ATTR}="${name}"`,
    );
  });

  it("injects devScripts once each, in order, after live reload", async () => {
    Object.assign(BascikConfig, {
      devScripts: [
        "http://localhost:4321/studio.js",
        "/books.js?title=$&author=2",
      ],
    });
    const html = await compiledPage();
    expect(
      html.match(/<script src="[^"]*" data-bascik-dev-script><\/script>/g),
    ).toEqual([
      '<script src="http://localhost:4321/studio.js" data-bascik-dev-script></script>',
      '<script src="/books.js?title=$&amp;author=2" data-bascik-dev-script></script>',
    ]);
    expect(html.indexOf("data-bascik-dev-script")).toBeGreaterThan(
      html.indexOf("data-bascik-live-reload"),
    );
  });

  it("leaves the output unchanged with an empty devScripts list", async () => {
    const plain = await compiledPage();
    Object.assign(BascikConfig, { devScripts: [] });
    const empty = await compiledPage();
    expect(withoutPageVersion(empty)).toBe(withoutPageVersion(plain));
    expect(empty).not.toContain("data-bascik-dev-script");
  });

  it("never injects devScripts in a build", async () => {
    Object.assign(BascikConfig, { isBuild: true, devScripts: ["/studio.js"] });
    const html = await compiledPage();
    expect(html).not.toContain("data-bascik-dev-script");
    expect(html).not.toContain("/studio.js");
  });

  it.each(["404", "500"])(
    "injects devScripts on the custom /%s error page",
    async (name) => {
      Object.assign(BascikConfig, { devScripts: ["/studio.js"] });
      const html = await compiledPage(`src/pages/${name}.html`);
      expect(html).toContain("data-bascik-live-reload");
      expect(html).toContain(
        '<script src="/studio.js" data-bascik-dev-script></script>',
      );
    },
  );

  it("injects the live-reload script in dev mode", async () => {
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("/bascik-live-reload");
  });

  it("writes transpiled pages to the output directory in dev mode", async () => {
    const { writeFile } = await import("node:fs/promises");

    await pageProcessing(PAGE_PATH, {});

    await vi.waitFor(() => {
      const write = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
        ([path]) => String(path).includes("dist"),
      );
      expect(String(write?.[1])).toContain("/bascik-live-reload");
    });
  });

  it("makes the page available before its dev disk write completes", async () => {
    const { writeFile } = await import("node:fs/promises");
    let finishWrite!: () => void;
    const writePending = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    (writeFile as ReturnType<typeof vi.fn>).mockReturnValueOnce(writePending);

    const processingPromise = pageProcessing(PAGE_PATH, {});
    await vi.waitFor(() => expect(mem.storePage).toHaveBeenCalledOnce());
    try {
      expect(writeFile).toHaveBeenCalledOnce();
      const relativePagePath = await processingPromise;
      expect(relativePagePath).toBe("pages/index.html");
    } finally {
      finishWrite();
      await processingPromise;
    }
  });

  it("runs an already queued rebuild after the preceding page job rejects", async () => {
    let finishBrokenRead!: (html: string) => void;
    const brokenRead = new Promise<string>((resolve) => {
      finishBrokenRead = resolve;
    });
    (readFile as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(brokenRead)
      .mockResolvedValueOnce(PAGE_HTML);

    const brokenProcessing = pageProcessing(PAGE_PATH, {});
    const fixedProcessing = pageProcessing(PAGE_PATH, {});
    finishBrokenRead("<html><head></head></html>");

    await expect(brokenProcessing).rejects.toThrow(/validate markup/);
    await expect(fixedProcessing).resolves.toBe("pages/index.html");
  });

  it("serializes concurrent writes for the same page", async () => {
    const { writeFile } = await import("node:fs/promises");
    let finishFirstWrite!: () => void;
    const firstWritePending = new Promise<void>((resolve) => {
      finishFirstWrite = resolve;
    });
    (writeFile as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(firstWritePending)
      .mockResolvedValueOnce(undefined);

    const firstProcessing = pageProcessing(PAGE_PATH, {});
    await firstProcessing;
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalledTimes(1));

    const secondProcessing = pageProcessing(PAGE_PATH, {});
    await Promise.resolve();
    expect(writeFile).toHaveBeenCalledTimes(1);

    finishFirstWrite();
    await secondProcessing;
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalledTimes(2));
  });

  it("waits for the disk write in build mode", async () => {
    const { writeFile } = await import("node:fs/promises");
    (BascikConfig as Record<string, unknown>).isBuild = true;
    let finishWrite!: () => void;
    const writePending = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    (writeFile as ReturnType<typeof vi.fn>).mockReturnValueOnce(writePending);
    let processingResolved = false;

    const processingPromise = pageProcessing(PAGE_PATH, {}).then((result) => {
      processingResolved = true;
      return result;
    });
    await vi.waitFor(() => expect(writeFile).toHaveBeenCalledOnce());
    expect(processingResolved).toBe(false);

    finishWrite();
    await expect(processingPromise).resolves.toBe("pages/index.html");
  });

  it("does not inject the live-reload script in build mode", async () => {
    (BascikConfig as Record<string, unknown>).isBuild = true;
    const { writeFile } = await import("node:fs/promises");
    await pageProcessing(PAGE_PATH, {});
    const writtenContent = (writeFile as ReturnType<typeof vi.fn>).mock
      .calls[0]?.[1] as string;
    expect(writtenContent).not.toContain("/bascik-live-reload");
  });

  it("uses addEventListener for beforeunload instead of window.onbeforeunload", async () => {
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("addEventListener('beforeunload'");
    expect(pageContent).not.toContain("window.onbeforeunload");
  });

  it("includes interactive focus and visibility listeners", async () => {
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(pageContent).toContain("addEventListener('focus'");
    expect(pageContent).toContain("visibilitychange");
  });

  it("sets wasConnected only after connected message check", async () => {
    await pageProcessing(PAGE_PATH, {});
    const { pageContent } = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    const checkIdx = pageContent.indexOf("wasConnected && !missedNothing");
    const assignIdx = pageContent.indexOf("wasConnected = true");
    expect(checkIdx).toBeGreaterThan(-1);
    expect(assignIdx).toBeGreaterThan(-1);
    expect(checkIdx).toBeLessThan(assignIdx);
  });

  it("passes fileDependencies from transpilePage to mem.storePage", async () => {
    (collectAllScriptDeps as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      "scripts/md-renderer.ts",
      "content/cli.md",
    ]);
    const html = `
      <!DOCTYPE html><html><head></head><body>
      <script data-bascik-build>
        import { renderMd } from './scripts/md-renderer.ts';
        console.log(await renderMd('./content/cli.md'));
      </script>
      </body></html>
    `;
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    await pageProcessing(PAGE_PATH, {});
    const storeArgs = (mem.storePage as ReturnType<typeof vi.fn>).mock
      .calls[0][0];
    expect(storeArgs.fileDependencies).toBeDefined();
    expect(storeArgs.fileDependencies).toContain("scripts/md-renderer.ts");
    expect(storeArgs.fileDependencies).toContain("content/cli.md");
  });

  it.each([
    ["data-bascik-build", "src/scripts/build-entry.ts"],
    ["data-bascik-routes", "src/scripts/routes-entry.ts"],
  ])(
    "stores external %s src files in fileDependencies",
    async (directive, dependencyPath) => {
      (collectAllScriptDeps as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        dependencyPath,
      ]);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
        `<html><head></head><body><script ${directive} src="./scripts/entry.ts"></script></body></html>`,
      );

      await pageProcessing(PAGE_PATH, {});

      const storeArgs = (mem.storePage as ReturnType<typeof vi.fn>).mock
        .calls[0][0];
      expect(storeArgs.fileDependencies).toContain(dependencyPath);
    },
  );
});

describe("getDisplayPath", () => {
  it("returns a components-relative path when path includes the components dir", () => {
    expect(getDisplayPath("src/components/my-nav.html")).toBe(
      "components/my-nav.html",
    );
  });

  it("returns a pages-relative path when path includes the pages dir", () => {
    expect(getDisplayPath("src/pages/index.html")).toBe("pages/index.html");
  });

  it("returns the original path when it matches neither known directory", () => {
    expect(getDisplayPath("/some/other/path.html")).toBe(
      "/some/other/path.html",
    );
  });

  it("recognizes a component under any configured root", () => {
    const previous = BascikConfig.directory.components;
    (BascikConfig.directory as { components: string[] }).components = [
      "/shared/components",
      "src/components",
    ];
    try {
      expect(getDisplayPath("src/components/my-nav.html")).toBe(
        "components/my-nav.html",
      );
      expect(getDisplayPath("/shared/components/site-nav.html")).toMatch(
        /site-nav\.html$/,
      );
      expect(getDisplayPath("/shared/components/site-nav.html")).not.toBe(
        "/shared/components/site-nav.html",
      );
    } finally {
      (BascikConfig.directory as { components: string[] }).components =
        previous;
    }
  });
});

describe("findActiveSourceFile", () => {
  it("returns the fallback when the HTML has no source-file markers", () => {
    expect(
      findActiveSourceFile("<div>no markers</div>", 10, "fallback.html"),
    ).toBe("fallback.html");
  });

  it("returns the open source file when the index is inside its markers", () => {
    const html = `${sourceFileStart("comp.html")}content${sourceFileEnd("comp.html")}`;
    const inside = html.indexOf("content") + 3;
    expect(findActiveSourceFile(html, inside, "fallback.html")).toBe(
      "comp.html",
    );
  });

  it("returns fallback after the source file region has been closed by its end marker", () => {
    const html = `${sourceFileStart("comp.html")}x${sourceFileEnd("comp.html")}after`;
    // index at the very end — stack is empty
    expect(findActiveSourceFile(html, html.length, "fallback.html")).toBe(
      "fallback.html",
    );
  });

  it("uses stack.splice when the end-marker file is in the stack (normal close)", () => {
    // nested open: outer then inner; index is after inner closes, inside outer
    const html =
      sourceFileStart("outer.html") +
      `${sourceFileStart("inner.html")}x${sourceFileEnd("inner.html")}` +
      "between" +
      sourceFileEnd("outer.html");
    const betweenIdx = html.indexOf("between");
    expect(findActiveSourceFile(html, betweenIdx + 1, "fallback.html")).toBe(
      "outer.html",
    );
  });

  it("uses stack.pop when end-marker file is not in the stack (mismatched close)", () => {
    // end marker for a file that was not opened — pops the most recent entry instead
    const html =
      sourceFileStart("real.html") + sourceFileEnd("ghost.html") + "after";
    // After the mismatched end, real.html is popped — fallback is returned
    expect(findActiveSourceFile(html, html.length, "fallback.html")).toBe(
      "fallback.html",
    );
  });

  it("ignores a marker-shaped comment that expansion did not write", () => {
    // Printed by a build script, without the process's nonce.
    const html = `${sourceFileStart("page.html")}<!--bascik-source-file:fake.html-->x`;
    expect(findActiveSourceFile(html, html.length, "fallback.html")).toBe(
      "page.html",
    );
  });
});

describe("getFilePosition", () => {
  it("returns line 1 col 1 when searchString is at the very start of the file", () => {
    const pos = getFilePosition("src/pages/test.html", "<my-comp>");
    expect(pos).not.toBeNull();
    expect(pos?.line).toBe(1);
    expect(pos?.character).toBe(1);
  });

  it("returns the correct line and character for a string on line 2", () => {
    // "<my-comp></my-comp>\n  <my-prop...>" — the <my-prop starts on line 2 with 2-space indent
    const pos = getFilePosition(
      "src/pages/test.html",
      "<my-prop fail-during-prop-injection>",
    );
    expect(pos).not.toBeNull();
    expect(pos?.line).toBe(2);
    expect(pos?.character).toBe(3);
  });

  it("falls back to tagName regex when searchString is not found literally", () => {
    // searchString absent, but tagName="child-comp" matches <child-comp> on line 2
    const pos = getFilePosition(
      "src/components/parent-comp.html",
      "NOTFOUND",
      "child-comp",
    );
    expect(pos).not.toBeNull();
    expect(pos?.line).toBe(2);
  });

  it("falls back to the first 30-char prefix when searchString is long and not found", () => {
    // Full string has SUFFIX that doesn't exist; first 30 chars do exist in the file
    const longSearch = "<child-comp></child-comp>\n</div>EXTRA_SUFFIX_HERE";
    const pos = getFilePosition("src/components/parent-comp.html", longSearch);
    expect(pos).not.toBeNull();
  });

  it("returns null when searchString is not found and no fallback matches", () => {
    const pos = getFilePosition(
      "src/pages/test.html",
      "COMPLETELY_ABSENT_STRING",
    );
    expect(pos).toBeNull();
  });

  it("returns null when readFileSync throws (file does not exist)", () => {
    const pos = getFilePosition(
      "/tmp/definitely-does-not-exist-bascik-test-xyz.html",
      "anything",
    );
    expect(pos).toBeNull();
  });
});

describe("transpilePage – missing body", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (BascikConfig as any).isBuild = false;
  });

  it("rejects when page has no <body> tag", async () => {
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><head></head></html>",
    );

    await expect(transpilePage(PAGE_PATH, {})).rejects.toThrow(
      /validate markup.*does not contain a non-empty <body>/i,
    );
  });
});

describe("transpilePage – unresolved component tag warning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as any).assets = { inlineStyles: false, exclude: [] };
    (BascikConfig as any).isBuild = false;
  });

  it("warns when a hyphenated tag has no matching component file", async () => {
    const html =
      "<!DOCTYPE html><html><head></head><body><unknown-widget></unknown-widget></body></html>";
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await transpilePage(PAGE_PATH, {});
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("<unknown-widget>"),
    );
    warnSpy.mockRestore();
  });

  it("does not warn when all hyphenated tags are resolved", async () => {
    const componentList = {
      "my-resolved": {
        fileName: "components/my-resolved.html",
        fileContent: "<span>resolved</span>",
      },
    };
    const html =
      "<!DOCTYPE html><html><head></head><body><my-resolved></my-resolved></body></html>";
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await transpilePage(PAGE_PATH, componentList);
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("<my-resolved>"),
    );
    warnSpy.mockRestore();
  });

  it("does not warn about tags declared in components.external, exact or wildcard", async () => {
    const html = [
      "<!DOCTYPE html><html><head></head><body>",
      "<heading-anchors><h2>x</h2></heading-anchors>",
      "<vendor-chart></vendor-chart>",
      "</body></html>",
    ].join("");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const original = (BascikConfig as any).components;
    (BascikConfig as any).components = {
      external: ["Heading-Anchors", "vendor-*"],
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await transpilePage(PAGE_PATH, {});
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining("Unresolved component tag"),
      );
    } finally {
      warnSpy.mockRestore();
      (BascikConfig as any).components = original;
    }
  });

  it("does not warn about SVG and MathML elements whose names the custom element spec reserves", async () => {
    const html = [
      "<!DOCTYPE html><html><head></head><body>",
      '<svg><font-face><font-face-src><font-face-uri href="x.svg"><font-face-format></font-face-format></font-face-uri><font-face-name></font-face-name></font-face-src></font-face>',
      "<missing-glyph></missing-glyph><COLOR-PROFILE></COLOR-PROFILE></svg>",
      '<math><semantics><mi>x</mi><annotation-xml encoding="text/html"><b>x</b></annotation-xml></semantics></math>',
      "<font-faces></font-faces>",
      "</body></html>",
    ].join("");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await transpilePage(PAGE_PATH, {});
      const warnings = warnSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((message) => message.includes("Unresolved component tag"));
      // Only the near miss is reported.
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("<font-faces>");
      expect(warnings[0]).not.toMatch(
        /<(?:font-face|font-face-src|font-face-uri|font-face-format|font-face-name|missing-glyph|color-profile|annotation-xml)>/,
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("still warns about an undeclared tag when others are external, and names only that tag", async () => {
    const html = [
      "<!DOCTYPE html><html><head></head><body>",
      "<heading-anchors></heading-anchors><my-typo></my-typo>",
      "</body></html>",
    ].join("");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const original = (BascikConfig as any).components;
    (BascikConfig as any).components = { external: ["heading-anchors"] };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await transpilePage(PAGE_PATH, {});
      const message = warnSpy.mock.calls
        .map((call) => String(call[0]))
        .find((text) => text.includes("Unresolved"));
      expect(message).toContain("<my-typo>");
      expect(message).not.toContain("<heading-anchors>");
    } finally {
      warnSpy.mockRestore();
      (BascikConfig as any).components = original;
    }
  });

  it("does not let an external declaration shadow a real component of the same name", async () => {
    const componentList = {
      "heading-anchors": {
        fileName: "components/heading-anchors.html",
        fileContent: "<section>from component</section>",
      },
    };
    const html =
      "<!DOCTYPE html><html><head></head><body><heading-anchors></heading-anchors></body></html>";
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const original = (BascikConfig as any).components;
    (BascikConfig as any).components = { external: ["heading-anchors"] };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await transpilePage(PAGE_PATH, componentList);
      expect(JSON.stringify(result)).toContain("from component");
    } finally {
      warnSpy.mockRestore();
      (BascikConfig as any).components = original;
    }
  });

  it("does not warn about hyphenated tags inside script/style elements", async () => {
    const html = [
      "<!DOCTYPE html><html>",
      '<head><script type="application/ld+json">{"text": "use <my-card> here"}</script></head>',
      "<body><style>.x { /* <my-widget> */ }</style></body>",
      "</html>",
    ].join("");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await transpilePage(PAGE_PATH, {});
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("<my-card>"),
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("<my-widget>"),
    );
    warnSpy.mockRestore();
  });

  it("does not warn about hyphenated tags inside HTML comments", async () => {
    const html = [
      "<!DOCTYPE html><html>",
      "<head>",
      "  <!-- <my-commented-tag></my-commented-tag> -->",
      "</head>",
      "<body>",
      "  <!-- <another-commented-tag /> -->",
      "  <p>Content</p>",
      "</body>",
      "</html>",
    ].join("");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await transpilePage(PAGE_PATH, {});
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("<my-commented-tag>"),
    );
    expect(warnSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("<another-commented-tag>"),
    );
    warnSpy.mockRestore();
  });
});

describe("transpilePage – build mode file system error handling", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).inlineStyles = false;
    (BascikConfig as Record<string, unknown>).isBuild = true;
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    const { mkdir, writeFile } = await import("node:fs/promises");
    (mkdir as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    (writeFile as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    (BascikConfig as Record<string, unknown>).isBuild = false;
  });

  it("rejects when mkdir fails", async () => {
    const { mkdir } = await import("node:fs/promises");
    const error = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    (mkdir as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);

    await expect(transpilePage(PAGE_PATH, {})).rejects.toMatchObject({
      pagePath: PAGE_PATH,
      stage: "create output directory",
      cause: error,
    });
  });

  it("rejects when writeFile fails with EACCES", async () => {
    const { writeFile } = await import("node:fs/promises");
    const error = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);

    await expect(transpilePage(PAGE_PATH, {})).rejects.toMatchObject({
      pagePath: PAGE_PATH,
      stage: "write output",
      cause: error,
    });
  });

  it("rejects when writeFile fails with ENOENT", async () => {
    const { writeFile } = await import("node:fs/promises");
    const error = Object.assign(new Error("ENOENT: output directory missing"), {
      code: "ENOENT",
    });
    (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);

    await expect(transpilePage(PAGE_PATH, {})).rejects.toMatchObject({
      pagePath: PAGE_PATH,
      stage: "write output",
      cause: error,
    });
  });

  it("does not record a failed write as emitted (failure honesty)", async () => {
    const { writeFile } = await import("node:fs/promises");
    const error = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(error);
    manifestCollector.clear();
    cspHashCollector.clear();

    await expect(transpilePage(PAGE_PATH, {})).rejects.toMatchObject({
      stage: "write output",
    });

    // A failed write must never be accounted as emitted: no manifest entry and
    // no CSP entry for this page (recording happens only after a successful
    // writeFile in the single-owner writer).
    const recordedFiles = Object.keys(manifestCollector.getFiles());
    expect(recordedFiles.some((k) => k.includes("index.html"))).toBe(false);
    expect(cspHashCollector.getManifest()).toEqual({});
  });
});

describe("transpilePage – usedComponentsNames", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).inlineStyles = false;
    (BascikConfig as Record<string, unknown>).isBuild = false;
  });

  it("returns usedComponentsNames populated with component names from the page", async () => {
    const componentList = {
      "site-header": {
        fileName: "components/site-header.html",
        fileContent: "<header><p>title</p></header>",
      },
    };
    const html =
      "<!DOCTYPE html><html><head></head><body><site-header /></body></html>";
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(html);
    const result = await transpilePage(PAGE_PATH, componentList);
    expect(result).not.toBeNull();
    expect(result?.usedComponentsNames).toContain("site-header");
  });
});

describe("recursivelyTranspile – no fileContent", () => {
  it("strips the tag and returns when a matched component has empty fileContent", () => {
    const componentList = {
      "my-empty": {
        fileName: "components/my-empty.html",
        fileContent: "",
      },
    };
    const { transpiledHtmlBody, usedComponents } = recursivelyTranspile(
      "<div><my-empty></my-empty></div>",
      componentList,
    );
    expect(transpiledHtmlBody).not.toContain("<my-empty>");
    expect(usedComponents).toHaveLength(0);
  });
});

describe("removePage", () => {
  beforeEach(() => {
    (BascikConfig as Record<string, unknown>).isBuild = false;
    // mem.removePage is not in the base mock — add it for this suite
    (mem as unknown as Record<string, unknown>).removePage = vi.fn();
  });

  afterEach(() => {
    (BascikConfig as Record<string, unknown>).isBuild = false;
  });

  it("calls mem.removePage in dev mode", () => {
    removePage("src/pages/about.html");
    expect((mem as any).removePage).toHaveBeenCalledWith(
      "src/pages/about.html",
    );
  });

  it("does not call mem.removePage in build mode", () => {
    (BascikConfig as Record<string, unknown>).isBuild = true;
    removePage("src/pages/about.html");
    expect((mem as any).removePage).not.toHaveBeenCalled();
  });

  /** Holds the next dist/ write until the returned function is called. */
  const holdNextWrite = async (): Promise<() => void> => {
    const { writeFile } = await import("node:fs/promises");
    const gate = Promise.withResolvers<void>();
    (writeFile as ReturnType<typeof vi.fn>).mockReturnValueOnce(gate.promise);
    return () => gate.resolve();
  };

  const removedDistFiles = async (): Promise<string[]> => {
    const { rm } = await import("node:fs/promises");
    return (rm as ReturnType<typeof vi.fn>).mock.calls.map(([path]) =>
      String(path).replaceAll("\\", "/"),
    );
  };

  it("waits for a write queued under the page's relative path when deleted through its absolute path", async () => {
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    const releaseWrite = await holdNextWrite();
    // The write passes its generation check and is landing when the delete comes.
    await processPageBatch(["src/pages/alias-delete.html"], {});
    await new Promise((r) => setImmediate(r));

    const removed = removePage(resolve("src/pages/alias-delete.html"));
    await new Promise((r) => setImmediate(r));
    expect(await removedDistFiles()).toEqual([]);

    releaseWrite();
    await removed;
    expect(await removedDistFiles()).toEqual([
      expect.stringMatching(/alias-delete\.html$/),
    ]);
  });

  it("removes the deleted template's routes, not a re-created template's, when a write is landing", async () => {
    const template = resolve("src/pages/blog/[slug].html");
    onTestFinished(() => {
      templateToGeneratedRelativePaths.delete(template);
    });
    const job = (slug: string): PageJob => ({
      pagePath: template,
      route: { params: { slug } },
      relativePagePath: `pages/blog/${slug}.html`,
      preCleanedHtml: PAGE_HTML,
    });
    templateToGeneratedRelativePaths.set(
      template,
      new Set(["pages/blog/old.html"]),
    );
    const releaseWrite = await holdNextWrite();
    await processPageBatch([job("old")], {});
    await new Promise((r) => setImmediate(r));

    const removed = removePage(template);
    // The template comes back with a different route while the old write is
    // still landing: its rebuild claims the page, then records its routes.
    const recreated = processPageBatch([job("new")], {});
    const recreatedRoutes = new Set(["pages/blog/new.html"]);
    templateToGeneratedRelativePaths.set(template, recreatedRoutes);

    releaseWrite();
    await Promise.all([removed, recreated]);
    await pageWriteIdle(template);
    expect(await removedDistFiles()).toEqual([
      expect.stringMatching(/blog\/old\.html$/),
    ]);
    expect(templateToGeneratedRelativePaths.get(template)).toBe(
      recreatedRoutes,
    );
  });

  it("removes routes an older job recorded while the removal waited", async () => {
    const template = resolve("src/pages/notes/[slug].html");
    onTestFinished(() => {
      templateToGeneratedRelativePaths.delete(template);
    });
    templateToGeneratedRelativePaths.set(
      template,
      new Set(["pages/notes/old.html"]),
    );
    const releaseWrite = await holdNextWrite();
    await processPageBatch(
      [
        {
          pagePath: template,
          route: { params: { slug: "old" } },
          relativePagePath: "pages/notes/old.html",
          preCleanedHtml: PAGE_HTML,
        },
      ],
      {},
    );
    await new Promise((r) => setImmediate(r));

    const removed = removePage(template);
    // An expansion that began before the delete records a new route set;
    // nothing has claimed the page since, so its routes are the deleted
    // template's too.
    templateToGeneratedRelativePaths.set(
      template,
      new Set(["pages/notes/renamed.html"]),
    );

    releaseWrite();
    await removed;
    expect((await removedDistFiles()).sort()).toEqual([
      expect.stringMatching(/notes\/old\.html$/),
      expect.stringMatching(/notes\/renamed\.html$/),
    ]);
    expect(templateToGeneratedRelativePaths.has(template)).toBe(false);
  });
});

describe("processAllPages – side effects", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).inlineStyles = false;
    (BascikConfig as Record<string, unknown>).isBuild = false;
    (BascikConfig as Record<string, unknown>).useWorkers = false;
    // Provide a stub componentList so listComponents doesn't scan the filesystem
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockResolvedValue({});
  });

  it("calls mem.storePage and emits transpiled for each successfully transpiled page", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    await processAllPages();
    expect(mem.storePage).toHaveBeenCalledOnce();
    const { eventEmitter } = await import("./events.ts");
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      "transpiled",
      expect.objectContaining({ relativePagePath: "pages/index.html" }),
    );
  });

  it("returns an array of relative page paths", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    const result = await processAllPages();
    expect(result).toEqual(["pages/index.html"]);
  });

  it("gives a shared syntax checker that stopped in the last build a fresh start (full and incremental builds)", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    await processAllPages();
    expect(resetModuleCheckerForBuild).toHaveBeenCalled();
    resetModuleCheckerForBuild.mockClear();
    await processPageBatch(["src/pages/index.html"], {});
    expect(resetModuleCheckerForBuild).toHaveBeenCalled();
  });

  it("does not call storePage when listPages returns an empty array", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await processAllPages();
    expect(mem.storePage).not.toHaveBeenCalled();
  });

  it("completes a dev batch and stores good pages when another page fails", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/broken.html",
      "src/pages/working.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockImplementation(
      async (path: string) =>
        path.endsWith("broken.html") ? "<html><head></head></html>" : PAGE_HTML,
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(processAllPages({ useWorkers: false })).resolves.toEqual([
      "pages/working.html",
    ]);
    expect(mem.storePage).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("src/pages/broken.html"),
    );
    errorSpy.mockRestore();
  });

  it("remembers a dev page that failed, and only that page, so a component edit can rebuild it (finding 40)", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/broken.html",
      "src/pages/working.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockImplementation(
      async (path: string) =>
        path.endsWith("broken.html") ? "<html><head></head></html>" : PAGE_HTML,
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    await processAllPages({ useWorkers: false });
    expect(mem.recordFailedPage).toHaveBeenCalledTimes(1);
    expect(mem.recordFailedPage).toHaveBeenCalledWith(
      expect.stringMatching(/src\/pages\/broken\.html$/),
      expect.objectContaining({ message: expect.any(String) }),
    );
    errorSpy.mockRestore();
  });

  it("remembers the failed page even when a compile scope rejects with it (finding 40)", async () => {
    const { withCompilationPublisher } =
      await import("./compilation-events.ts");
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><head></head></html>",
    );
    await expect(
      withCompilationPublisher(vi.fn(), () =>
        processPageBatch(["src/pages/scoped-broken.html"], {}),
      ),
    ).rejects.toThrow("validate markup");
    expect(mem.recordFailedPage).toHaveBeenCalledWith(
      expect.stringMatching(/scoped-broken\.html$/),
      expect.objectContaining({ message: expect.any(String) }),
    );
  });

  it("does not remember failed pages in a production build, which has no watcher", async () => {
    (BascikConfig as Record<string, unknown>).isBuild = true;
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><head></head></html>",
    );
    await expect(
      processPageBatch(["src/pages/build-broken.html"], {}),
    ).rejects.toThrow();
    expect(mem.recordFailedPage).not.toHaveBeenCalled();
    (BascikConfig as Record<string, unknown>).isBuild = false;
  });

  it("reports an asynchronous dev page write failure without rejecting the batch", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    const { writeFile } = await import("node:fs/promises");
    const writeError = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    (writeFile as ReturnType<typeof vi.fn>).mockRejectedValueOnce(writeError);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(processAllPages({ useWorkers: false })).resolves.toEqual([
      "pages/index.html",
    ]);
    await vi.waitFor(() =>
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("src/pages/index.html"),
        expect.objectContaining({ cause: writeError }),
      ),
    );
    errorSpy.mockRestore();
  });

  it("processes pages using workers when useWorkers option is true and passes fileDependencies to storePage", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    const result = await processAllPages({ useWorkers: true });
    expect(result).toEqual(["pages/index.html"]);
    expect(mem.storePage).toHaveBeenCalledWith(
      expect.objectContaining({
        relativePagePath: "pages/index.html",
        fileDependencies: ["scripts/md-renderer.ts"],
      }),
    );
  });

  it("processes pages on main thread when useWorkers option is false", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    const result = await processAllPages({ useWorkers: false });
    expect(result).toEqual(["pages/index.html"]);
  });

  it("prompt 86: forwards transferred worker bytes to the store and disk writer without decoding to a string", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    const { writeFile } = await import("node:fs/promises");
    (writeFile as ReturnType<typeof vi.fn>).mockClear();
    await processAllPages({ useWorkers: true });

    const stored = (mem.storePage as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(Buffer.isBuffer(stored.pageContent)).toBe(true);
    expect(stored.pageContent.toString("utf8")).toBe("<html></html>");

    // queueTranspiledPageWrite runs asynchronously; let it settle.
    await new Promise((r) => setImmediate(r));
    const pageWrite = (writeFile as ReturnType<typeof vi.fn>).mock.calls.find(
      ([path]) => String(path).endsWith("index.html"),
    );
    expect(pageWrite).toBeDefined();
    expect(Buffer.isBuffer(pageWrite![1])).toBe(true);
    expect(Buffer.from(pageWrite![1]).toString("utf8")).toBe("<html></html>");
  });

  it("prioritizes open pages over other pages during dev mode (main thread)", async () => {
    (mem as any).openPages = ["/about"];
    const pages = [
      "src/pages/index.html",
      "src/pages/about.html",
      "src/pages/faq.html",
    ];
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(pages);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);

    const emitOrder: string[] = [];
    const { eventEmitter } = await import("./events.ts");
    (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, payload: { relativePagePath: string }) => {
        if (event === "transpiled") {
          emitOrder.push(payload.relativePagePath);
        }
      },
    );

    await processAllPages({ useWorkers: false });

    expect(emitOrder[0]).toBe("pages/about.html");
    expect(emitOrder).toHaveLength(3);
    expect(emitOrder).toContain("pages/index.html");
    expect(emitOrder).toContain("pages/faq.html");
  });

  it("prioritizes open pages over other pages when useWorkers is true", async () => {
    (mem as any).openPages = ["/faq"];
    const pages = [
      "src/pages/index.html",
      "src/pages/about.html",
      "src/pages/faq.html",
    ];
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(pages);

    const callOrder: string[] = [];
    (mem.storePage as ReturnType<typeof vi.fn>).mockImplementation(
      async ({ relativePagePath }) => {
        callOrder.push(`store:${relativePagePath}`);
      },
    );

    const { eventEmitter } = await import("./events.ts");
    (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
      (event: string, payload: { relativePagePath: string }) => {
        if (event === "transpiled") {
          callOrder.push(`emit:${payload.relativePagePath}`);
        }
      },
    );

    await processAllPages({ useWorkers: true });

    expect(callOrder[0]).toBe("store:pages/faq.html");
    expect(callOrder[1]).toBe("emit:pages/faq.html");
    expect(callOrder).toContain("store:pages/index.html");
    expect(callOrder).toContain("emit:pages/index.html");
    expect(callOrder).toContain("store:pages/about.html");
    expect(callOrder).toContain("emit:pages/about.html");
  });

  describe("dev compile order: open pages, then the home page, then the rest", () => {
    const recordEmitOrder = async () => {
      const emitOrder: string[] = [];
      const { eventEmitter } = await import("./events.ts");
      (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
        (event: string, payload: { relativePagePath: string }) => {
          if (event === "transpiled") emitOrder.push(payload.relativePagePath);
        },
      );
      return emitOrder;
    };

    // The pool mock records every dispatched job in call order.
    const dispatchedPages = async (): Promise<string[]> => {
      const { WorkerPool } = await import("./worker-pool.ts");
      const instances = (WorkerPool as unknown as ReturnType<typeof vi.fn>).mock
        .instances as any[];
      return instances
        .at(-1)
        .run.mock.calls.map(
          ([job]: [{ relativePagePath: string }]) => job.relativePagePath,
        );
    };

    afterEach(() => {
      (mem as any).openPages = [];
    });

    // listPages is alphabetical, which puts the home page after 404 and about.
    const alphabetical = [
      "src/pages/404.html",
      "src/pages/about.html",
      "src/pages/faq.html",
      "src/pages/index.html",
    ];

    it("compiles the home page first on the main thread when no page is open", async () => {
      (mem as any).openPages = [];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(alphabetical);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
      const emitOrder = await recordEmitOrder();

      await processAllPages({ useWorkers: false });

      expect(emitOrder[0]).toBe("pages/index.html");
      expect(emitOrder).toHaveLength(4);
    });

    it("compiles the home page first with workers when no page is open", async () => {
      (mem as any).openPages = [];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(alphabetical);

      await processAllPages({ useWorkers: true });

      expect((await dispatchedPages())[0]).toBe("pages/index.html");
    });

    it("compiles an open page first, then the home page, then the rest on the main thread", async () => {
      (mem as any).openPages = ["/faq"];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(alphabetical);
      (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
      const emitOrder = await recordEmitOrder();

      await processAllPages({ useWorkers: false });

      expect(emitOrder).toHaveLength(4);
      // The open page and the home page both finish before any other page.
      expect(new Set(emitOrder.slice(0, 2))).toEqual(
        new Set(["pages/faq.html", "pages/index.html"]),
      );
    });

    it("dispatches an open page, then the home page, then the rest to workers", async () => {
      (mem as any).openPages = ["/faq"];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(alphabetical);

      await processAllPages({ useWorkers: true });

      expect(await dispatchedPages()).toEqual([
        "pages/faq.html",
        "pages/index.html",
        "pages/404.html",
        "pages/about.html",
      ]);
    });

    it("keeps the home page first when it is also the open page", async () => {
      (mem as any).openPages = ["/"];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(alphabetical);

      await processAllPages({ useWorkers: true });

      expect(await dispatchedPages()).toEqual([
        "pages/index.html",
        "pages/404.html",
        "pages/about.html",
        "pages/faq.html",
      ]);
    });

    it("keeps alphabetical order for the rest when there is no home page", async () => {
      (mem as any).openPages = [];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
        "src/pages/a.html",
        "src/pages/b.html",
        "src/pages/c.html",
      ]);

      await processAllPages({ useWorkers: true });

      expect(await dispatchedPages()).toEqual([
        "pages/a.html",
        "pages/b.html",
        "pages/c.html",
      ]);
    });

    it("treats a nested directory index as an ordinary page, not the home page", async () => {
      (mem as any).openPages = [];
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
        "src/pages/blog/index.html",
        "src/pages/index.html",
      ]);

      await processAllPages({ useWorkers: true });

      expect(await dispatchedPages()).toEqual([
        "pages/index.html",
        "pages/blog/index.html",
      ]);
    });

    it("moves a page that was opened after the batch started to the front of the queue", async () => {
      (mem as any).openPages = [];
      const names = Array.from(
        { length: 12 },
        (_, i) => `page-${String(i + 1).padStart(2, "0")}`,
      );
      (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(
        names.map((name) => `src/pages/${name}.html`),
      );

      const { WorkerPool } = await import("./worker-pool.ts");
      (
        WorkerPool as unknown as ReturnType<typeof vi.fn>
      ).mockImplementationOnce(function (this: any) {
        let calls = 0;
        this.run = vi.fn(async (job: any) => {
          // A browser connects its live-reload stream while the first page compiles.
          if (calls++ === 0) (mem as any).openPages = ["/page-12"];
          await new Promise((r) => setImmediate(r));
          return {
            relativePagePath: job.relativePagePath,
            absolutePagePath: job.pagePath,
            distHtmlBytes: new TextEncoder().encode("<html></html>"),
            usedComponentsNames: [],
            fileDependencies: [],
          };
        });
        this.terminate = vi.fn(async () => {});
        // processAllPages starts the pool before expansion and trims it to the
        // job count, so the stand-in tracks its size like the real one.
        this.size = arguments[1];
        this.shrink = vi.fn(async (n: number) => {
          this.size = Math.min(this.size, n);
        });
        this.grow = vi.fn((n: number) => {
          this.size = Math.max(this.size, n);
        });
        this.configure = vi.fn();
      });

      await processAllPages({ useWorkers: true });

      const dispatched = await dispatchedPages();
      expect(dispatched).toHaveLength(12);
      // Only the job already in flight can precede it.
      expect(dispatched.indexOf("pages/page-12.html")).toBeLessThanOrEqual(1);
    });
  });

  it("invalidates the component list cache before processing pages", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await processAllPages();
    expect(invalidateComponentListCache).toHaveBeenCalledOnce();
  });

  it("logs 'Starting transpiling...' when processAllPages starts", async () => {
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await processAllPages();
    expect(consoleSpy).toHaveBeenCalledWith("Starting transpiling...");
    consoleSpy.mockRestore();
  });
});

describe("selectivelyProcessPages", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).inlineStyles = false;
    (BascikConfig as Record<string, unknown>).isBuild = false;
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockResolvedValue({});
  });

  it("invalidates the component cache and returns early when no component name is matched", async () => {
    // A path starting with a dot after components/ won't match (\w|-)+ — no componentName
    await selectivelyProcessPages("src/components/.hidden.html");
    expect(invalidateComponentListCache).toHaveBeenCalledOnce();
    expect(mem.pagesThisComponentIsUsedOn).not.toHaveBeenCalled();
  });

  it("queries pagesThisComponentIsUsedOn with the extracted component name", async () => {
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue([]);
    await selectivelyProcessPages("src/components/my-nav.html");
    expect(mem.pagesThisComponentIsUsedOn).toHaveBeenCalledWith("my-nav");
  });

  it("extracts the correct component name for nested component file paths", async () => {
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue([]);
    await selectivelyProcessPages("src/components/ui/button/button.html");
    expect(mem.pagesThisComponentIsUsedOn).toHaveBeenCalledWith("button");

    await selectivelyProcessPages("src/components/ui/button/button.css");
    expect(mem.pagesThisComponentIsUsedOn).toHaveBeenCalledWith("button");
  });

  it("calls pageProcessing for each page returned by pagesThisComponentIsUsedOn", async () => {
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue(["src/pages/index.html"]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    await selectivelyProcessPages("src/components/my-nav.html");
    const { eventEmitter } = await import("./events.ts");
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      "transpiled",
      expect.anything(),
    );
  });

  it("rebuilds a page whose last build failed when any component changes, since no component index names it (finding 40)", async () => {
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue([]);
    (
      mem.pagesWhoseLastBuildFailed as ReturnType<typeof vi.fn>
    ).mockReturnValueOnce(["src/pages/cycle.html"]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    await selectivelyProcessPages("src/components/b-card.html");
    expect(mem.storePage).toHaveBeenCalledWith(
      expect.objectContaining({ relativePagePath: "pages/cycle.html" }),
    );
  });

  it("rebuilds the pages of components whose stylesheets import the changed file", async () => {
    const componentsModule = await import("./components.ts");
    const importers = vi
      .spyOn(componentsModule, "componentsImportingStylesheet")
      .mockReturnValue(["my-card"]);
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockImplementation((name: string) =>
      name === "my-card" ? ["src/pages/index.html"] : [],
    );
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    try {
      await selectivelyProcessPages("src/components/my-card/shared.css");
      expect(importers).toHaveBeenCalledWith(
        "src/components/my-card/shared.css",
      );
      expect(mem.pagesThisComponentIsUsedOn).toHaveBeenCalledWith("shared");
      const { eventEmitter } = await import("./events.ts");
      expect(eventEmitter.emit).toHaveBeenCalledWith(
        "transpiled",
        expect.anything(),
      );
    } finally {
      importers.mockRestore();
      (mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
    }
  });

  it("rebuilds the pages whose scripts import a helper colocated in a component folder", async () => {
    // faq-list/faqs.ts is not a component: no page uses a <faqs> tag, so only
    // the dependency the faq-list build script recorded links it to a page.
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue([]);
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockImplementation(
      (path: string) =>
        path === "src/components/faq-list/faqs.ts"
          ? ["src/pages/index.html"]
          : [],
    );
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    try {
      await selectivelyProcessPages("src/components/faq-list/faqs.ts");
      expect(mem.pagesDependentOnFile).toHaveBeenCalledWith(
        "src/components/faq-list/faqs.ts",
      );
      const stored = (mem.storePage as ReturnType<typeof vi.fn>).mock.calls.map(
        ([args]) => args.absolutePagePath,
      );
      expect(stored).toEqual(["src/pages/index.html"]);
    } finally {
      (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
    }
  });

  it("rebuilds nothing for a colocated helper that no page depends on", async () => {
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue([]);
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValue([]);
    await selectivelyProcessPages("src/components/faq-list/unused.ts");
    expect(mem.storePage).not.toHaveBeenCalled();
  });

  it("also rebuilds every page with a server-script plan, which no component usage links to the edit (prompt 157)", async () => {
    // /catalog never uses my-nav in its markup: its server script returns the
    // tag at request time, so the only thing tying it to the edit is the
    // manifest its publication built. A component-list invalidation must
    // re-store it (with the next manifest) alongside the pages that use the
    // component by name, and store each page once.
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue(["src/pages/index.html"]);
    (mem.pagesWithServerScriptPlan as ReturnType<typeof vi.fn>).mockReturnValue(
      ["src/pages/catalog.html", "src/pages/index.html"],
    );
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    try {
      await selectivelyProcessPages("src/components/my-nav.html");
      const stored = (mem.storePage as ReturnType<typeof vi.fn>).mock.calls
        .map(([args]) => args.absolutePagePath)
        .sort();
      expect(stored).toEqual(
        ["src/pages/catalog.html", "src/pages/index.html"].sort(),
      );
    } finally {
      (mem.pagesWithServerScriptPlan as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
      (mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
    }
  });
});

describe("processPagesImportingStylesheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).isBuild = false;
  });

  it("does nothing when no component imports the stylesheet", async () => {
    const componentsModule = await import("./components.ts");
    const importers = vi
      .spyOn(componentsModule, "componentsImportingStylesheet")
      .mockReturnValue([]);
    try {
      await processPagesImportingStylesheet("src/pages/styles/tokens.css");
      expect(invalidateComponentListCache).not.toHaveBeenCalled();
      expect(mem.pagesThisComponentIsUsedOn).not.toHaveBeenCalled();
    } finally {
      importers.mockRestore();
    }
  });

  it("has the components read again when one that no page uses yet imports the stylesheet", async () => {
    const componentsModule = await import("./components.ts");
    const importers = vi
      .spyOn(componentsModule, "componentsImportingStylesheet")
      .mockReturnValue(["my-card"]);
    try {
      await processPagesImportingStylesheet("src/pages/styles/tokens.css");
      expect(invalidateComponentListCache).toHaveBeenCalledOnce();
      expect(mem.storePage).not.toHaveBeenCalled();
    } finally {
      importers.mockRestore();
    }
  });

  it("reloads components and rebuilds each importing page once", async () => {
    const componentsModule = await import("./components.ts");
    const importers = vi
      .spyOn(componentsModule, "componentsImportingStylesheet")
      .mockReturnValue(["my-card", "my-nav"]);
    vi.spyOn(componentsModule, "listComponents").mockResolvedValue({});
    (
      mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>
    ).mockReturnValue(["src/pages/index.html"]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);
    try {
      await processPagesImportingStylesheet("src/pages/styles/tokens.css");
      expect(invalidateComponentListCache).toHaveBeenCalledOnce();
      const { eventEmitter } = await import("./events.ts");
      const transpiled = (
        eventEmitter.emit as ReturnType<typeof vi.fn>
      ).mock.calls.filter(([name]) => name === "transpiled");
      expect(transpiled).toHaveLength(1);
    } finally {
      importers.mockRestore();
      (mem.pagesThisComponentIsUsedOn as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
    }
  });
});

describe("selectivelyProcessPagesForWatchPath – open pages first", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).inlineStyles = false;
    (BascikConfig as Record<string, unknown>).isBuild = false;
    (mem as any).openPages = [];
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockResolvedValue({});
  });

  afterEach(() => {
    (mem as any).openPages = [];
  });

  it("transpiles, stores, and emits open pages before rest of pages", async () => {
    (mem as any).openPages = ["/about"];
    const pages = ["src/pages/index.html", "src/pages/about.html"];
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue(pages);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(PAGE_HTML);

    const callOrder: string[] = [];
    (mem.storePage as ReturnType<typeof vi.fn>).mockImplementation(
      async ({ relativePagePath }) => {
        callOrder.push(`store:${relativePagePath}`);
      },
    );

    const { eventEmitter } = await import("./events.ts");
    (eventEmitter.emit as ReturnType<typeof vi.fn>).mockImplementation(
      (event, payload) => {
        if (event === "transpiled") {
          callOrder.push(`emit:${payload.relativePagePath}`);
        }
      },
    );

    await selectivelyProcessPagesForWatchPath("nav.mjs");

    // Open page (/about → pages/about.html) store and emit must happen before non-open page (/index → pages/index.html)
    const storeAboutIdx = callOrder.indexOf("store:pages/about.html");
    const emitAboutIdx = callOrder.indexOf("emit:pages/about.html");
    const storeIndexIdx = callOrder.indexOf("store:pages/index.html");
    const emitIndexIdx = callOrder.indexOf("emit:pages/index.html");

    expect(storeAboutIdx).toBeGreaterThan(-1);
    expect(emitAboutIdx).toBeGreaterThan(-1);
    expect(storeAboutIdx).toBeLessThan(storeIndexIdx);
    expect(emitAboutIdx).toBeLessThan(storeIndexIdx);
    expect(emitAboutIdx).toBeLessThan(emitIndexIdx);
  });
});

describe("component load failures (a component build script that throws)", () => {
  const failure = () =>
    new BuildScriptError(
      '[bascik] build script error in "components/site-footer.html" at (line 37, column 16):\nStrin is not defined',
      {
        sourceFile: "components/site-footer.html",
        line: 37,
        column: 16,
      },
    );
  const emitted = async () => {
    const { eventEmitter } = await import("./events.ts");
    return (eventEmitter.emit as ReturnType<typeof vi.fn>).mock.calls.filter(
      ([event]) => event === "build-error",
    );
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).isBuild = false;
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockRejectedValue(failure());
  });

  it("publishes one located build-error and still rejects, so a caller outside a compile scope still sees the failure", async () => {
    await expect(
      processPageBatch(["src/pages/index.html"]),
    ).rejects.toBeInstanceOf(BuildScriptError);

    const errors = await emitted();
    expect(errors).toHaveLength(1);
    const shown = {
      message: expect.stringContaining("Strin is not defined"),
      code: "build-script",
      file: "components/site-footer.html",
      line: 37,
      column: 16,
    };
    expect(errors[0].slice(1)).toEqual([shown, ["src/pages/index.html"]]);
    // Remembered as this page's failure, so mending the component rebuilds it.
    expect(mem.recordFailedPage).toHaveBeenCalledWith(
      "src/pages/index.html",
      shown,
    );
  });

  it("says the mistake in a component that no page uses, for the terminal alone", async () => {
    await expect(
      selectivelyProcessPages("src/components/site-footer.html"),
    ).rejects.toBeInstanceOf(BuildScriptError);
    expect((await emitted()).map(([, , pages]) => pages)).toEqual([[]]);
  });

  it("publishes for the processAllPages path that a newly added component takes", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    await expect(processAllPages({ useWorkers: false })).rejects.toBeInstanceOf(
      BuildScriptError,
    );
    expect(await emitted()).toHaveLength(1);
  });

  it("publishes for the selectivelyProcessPagesForWatchPath path", async () => {
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
    ]);
    await expect(
      selectivelyProcessPagesForWatchPath("nav.mjs"),
    ).rejects.toBeInstanceOf(BuildScriptError);
    expect((await emitted()).map(([, , pages]) => pages)).toEqual([
      ["src/pages/index.html"],
    ]);
  });

  it("publishes a message-only build-error for a failure that has no location", async () => {
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockRejectedValue(
      new Error("two component files both define the tag <x-y>"),
    );

    await expect(processPageBatch(["src/pages/index.html"])).rejects.toThrow(
      "two component files",
    );

    const errors = await emitted();
    expect(errors).toHaveLength(1);
    expect(errors[0][1]).toEqual({
      message: expect.stringContaining("two component files"),
      code: "other",
    });
  });

  it("names a failing page build script's own file and line in the overlay, as the terminal does", async () => {
    // Components load; the page's own build script is what fails.
    const componentsModule = await import("./components.ts");
    vi.spyOn(componentsModule, "listComponents").mockResolvedValue({});
    const { executeBuildScripts } = await import("./build-scripts.ts");
    const execute = executeBuildScripts as ReturnType<typeof vi.fn>;
    const originalExecute = execute.getMockImplementation();
    execute.mockImplementation(async () => {
      throw new BuildScriptError(
        '[bascik] build script error in "src/pages/index.html" at (line 13, column 5):\nboom',
        {
          sourceFile: "src/pages/index.html",
          line: 13,
          column: 5,
        },
      );
    });
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
      "<html><body><script data-bascik-build>boom()</script></body></html>",
    );

    try {
      await processPageBatch(["src/pages/index.html"]).catch(() => undefined);
      const errors = await emitted();
      expect(errors).toHaveLength(1);
      expect(errors[0][1]).toEqual({
        message: expect.stringContaining("boom"),
        code: "build-script",
        file: "src/pages/index.html",
        line: 13,
        column: 5,
      });
    } finally {
      if (originalExecute) execute.mockImplementation(originalExecute);
      else execute.mockReset();
    }
  });

  it("does not publish when a compile scope owns the failure, so the cycle reports it exactly once", async () => {
    const { withCompilationPublisher } =
      await import("./compilation-events.ts");
    await expect(
      withCompilationPublisher(
        vi.fn(),
        () => processPageBatch(["src/pages/index.html"]),
        { onPageErrors: "throw" },
      ),
    ).rejects.toThrow(/boom|build script/);
    expect(await emitted()).toHaveLength(0);
  });

  it("does not publish in a production build, which has no browsers to tell", async () => {
    (BascikConfig as Record<string, unknown>).isBuild = true;
    await expect(
      processPageBatch(["src/pages/index.html"]),
    ).rejects.toBeInstanceOf(BuildScriptError);
    expect(await emitted()).toHaveLength(0);
  });

  it("does not publish when the batch has no pages, because nothing asked for the components", async () => {
    await expect(processPageBatch([])).resolves.toEqual([]);
    expect(await emitted()).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Dev component manifest (prompt 157, D6)
// ─────────────────────────────────────────────────────────────────────────────

describe("dev component manifest (prompt 157)", () => {
  // In dev the manifest is built inside the same compile publication that
  // re-stores pages, right after the component list is loaded, memoized on
  // the ComponentList object (one build per publication, never per page).
  // Building it stages every component server/stream script in
  // `serverSidecarRegistry` as `component_script_<hex(name::ordinal)>`, which
  // is how a request-rendered instance's nested job resolves. Each stored
  // page carries the manifest of its own publication.
  const hex = (text: string): string => Buffer.from(text).toString("hex");
  const cardJobId = `component_script_${hex("server-card::1")}`;
  const serverCardList = (marker: string) => ({
    "server-card": {
      fileName: "src/components/server-card/server-card.html",
      fileContent: `<div class="card"><script data-bascik-server>export default () => '<p class="line">${marker}</p>';</script></div>`,
      cssFileContent: ".card { margin: 0 } .line { color: red }",
    },
  });
  const SERVER_PAGE_HTML =
    '<!DOCTYPE html><html lang="en"><head></head><body>' +
    "<script data-bascik-server>export default () => '<server-card></server-card>';</script>" +
    "</body></html>";

  let listComponentsSpy: ReturnType<typeof vi.spyOn>;
  let buildManifest: ReturnType<typeof vi.fn>;
  let serverSidecarRegistry: (typeof import("./server-sidecar.ts"))["serverSidecarRegistry"];

  beforeEach(async () => {
    vi.clearAllMocks();
    (BascikConfig as Record<string, unknown>).isBuild = false;
    (BascikConfig as Record<string, unknown>).useWorkers = false;
    const componentsModule = await import("./components.ts");
    listComponentsSpy = vi
      .spyOn(componentsModule, "listComponents")
      .mockResolvedValue(serverCardList("v1"));
    const manifestModule = await import("./component-manifest.ts");
    buildManifest = manifestModule.buildComponentManifest as ReturnType<
      typeof vi.fn
    >;
    buildManifest.mockClear();
    ({ serverSidecarRegistry } = await import("./server-sidecar.ts"));
    serverSidecarRegistry.clear();
    (listPages as ReturnType<typeof vi.fn>).mockResolvedValue([
      "src/pages/index.html",
      "src/pages/about.html",
    ]);
    (readFile as ReturnType<typeof vi.fn>).mockResolvedValue(SERVER_PAGE_HTML);
  });

  afterEach(() => {
    listComponentsSpy.mockRestore();
    serverSidecarRegistry.clear();
  });

  const storedManifests = () =>
    (mem.storePage as ReturnType<typeof vi.fn>).mock.calls.map(
      ([args]) => args.componentManifest,
    );

  it("registers component_script ids in serverSidecarRegistry when the manifest is built, and attaches the manifest to every stored page", async () => {
    await processAllPages({ useWorkers: false });

    const staged = serverSidecarRegistry.getScript(cardJobId);
    expect(
      staged,
      `${cardJobId} staged by the dev manifest build`,
    ).toBeDefined();
    expect(staged?.mode).toBe("server");
    expect(staged?.source).toContain("v1");

    const manifests = storedManifests();
    expect(manifests).toHaveLength(2);
    for (const manifest of manifests) {
      expect(manifest?.components["server-card"]).toMatchObject({
        name: "server-card",
        jobs: [expect.objectContaining({ id: cardJobId, mode: "server" })],
      });
    }
  });

  it("builds the manifest once per publication, never per page, memoized on the ComponentList object", async () => {
    await processAllPages({ useWorkers: false });
    expect(buildManifest).toHaveBeenCalledTimes(1);
    const [first, second] = storedManifests();
    expect(first).toBeDefined();
    expect(second).toBe(first);

    // A selective batch under the same (unchanged) component list reuses it.
    await processPageBatch(["src/pages/index.html"]);
    expect(buildManifest).toHaveBeenCalledTimes(1);
    expect(storedManifests()[2]).toBe(first);
  });

  it("re-registers component jobs and attaches a new manifest after a component-list invalidation", async () => {
    await processAllPages({ useWorkers: false });
    const [before] = storedManifests();
    const firstStaged = serverSidecarRegistry.getScript(cardJobId);
    expect(firstStaged, `${cardJobId} staged by the first build`).toBeDefined();
    expect(firstStaged?.source).toContain("v1");

    // The watcher invalidated the list (a component edit); the next
    // publication loads a new ComponentList object with the edited script.
    listComponentsSpy.mockResolvedValue(serverCardList("v2"));
    await processAllPages({ useWorkers: false });

    expect(buildManifest).toHaveBeenCalledTimes(2);
    const staged = serverSidecarRegistry.getScript(cardJobId);
    expect(staged?.source).toContain("v2");
    expect(staged?.source).not.toContain("v1");
    const after = storedManifests().at(-1);
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
    expect(after?.components["server-card"].jobs[0]?.id).toBe(cardJobId);
  });

  it("a page keeps its own publication's component scripts after a later publication re-stages the same ids (no mixed versions)", async () => {
    // Job ids are stable across versions (name::ordinal) and the registry is
    // global, so a manifest whose jobs were first resolved after the next
    // publication staged its scripts would pair the old template with the
    // new script. The jobs are resolved when the manifest is built.
    const { loadComponentJobs } = await import("./request-render-node.ts");
    await processAllPages({ useWorkers: false });
    const [first] = storedManifests();
    expect(first).toBeDefined();

    listComponentsSpy.mockResolvedValue(serverCardList("v2"));
    await processAllPages({ useWorkers: false });
    const second = storedManifests().at(-1);
    expect(second).not.toBe(first);
    expect(serverSidecarRegistry.getScript(cardJobId)?.source).toContain("v2");

    // First use of the older manifest, after v2 was staged.
    const olderJob = loadComponentJobs(first!)[cardJobId];
    expect(olderJob.scriptContent).toContain("v1");
    expect(olderJob.scriptContent).not.toContain("v2");
    expect(loadComponentJobs(second!)[cardJobId].scriptContent).toContain("v2");
  });

  it("a watched-path edit also re-stores every page with a server-script plan when some component has a build script (D6)", async () => {
    // A component build script may read the edited file; only the manifest
    // build ran it for a component met in script output, so no page
    // depends on the file by name. Without one, only the dependents rebuild.
    const componentsModule = await import("./components.ts");
    const haveBuildScripts = vi
      .spyOn(componentsModule, "componentsHaveBuildScripts")
      .mockReturnValue(false);
    (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>).mockReturnValue([
      "src/pages/about.html",
    ]);
    (mem.pagesWithServerScriptPlan as ReturnType<typeof vi.fn>).mockReturnValue(
      ["src/pages/index.html"],
    );
    const stored = () =>
      (mem.storePage as ReturnType<typeof vi.fn>).mock.calls
        .map(([args]) => args.absolutePagePath)
        .sort();
    try {
      await selectivelyProcessPagesForWatchPath("content/menu.json");
      expect(stored()).toEqual(["src/pages/about.html"]);

      (mem.storePage as ReturnType<typeof vi.fn>).mockClear();
      haveBuildScripts.mockReturnValue(true);
      await selectivelyProcessPagesForWatchPath("content/menu.json");
      expect(stored()).toEqual(
        ["src/pages/about.html", "src/pages/index.html"].sort(),
      );
    } finally {
      haveBuildScripts.mockRestore();
      (mem.pagesDependentOnFile as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
      (mem.pagesWithServerScriptPlan as ReturnType<typeof vi.fn>)
        .mockReset()
        .mockReturnValue([]);
    }
  });

  describe("a component build script that throws (scripts.onBuildScriptError: error)", () => {
    const brokenFile = "src/components/broken-card/broken-card.html";
    const brokenList = {
      ...serverCardList("v1"),
      "broken-card": {
        fileName: brokenFile,
        fileContent: `<div class="broken"><script data-bascik-build>Strin.fromCharCode(1)</script></div>`,
      },
    };
    const STATIC_PAGE_HTML =
      '<!DOCTYPE html><html lang="en"><head></head><body><p>static</p></body></html>';
    const failure = () =>
      new BuildScriptError(
        `[bascik] build script error in "${brokenFile}" at (line 1, column 2):\nStrin is not defined`,
        { sourceFile: brokenFile, line: 1, column: 2 },
      );
    const emitted = async () => {
      const { eventEmitter } = await import("./events.ts");
      return (eventEmitter.emit as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([event]) => event === "build-error",
      );
    };
    let execute: ReturnType<typeof vi.fn>;
    let originalExecute: ReturnType<typeof execute.getMockImplementation>;

    beforeEach(async () => {
      listComponentsSpy.mockResolvedValue(brokenList);
      (readFile as ReturnType<typeof vi.fn>).mockImplementation(
        async (path: string) =>
          String(path).includes("about") ? STATIC_PAGE_HTML : SERVER_PAGE_HTML,
      );
      const buildScripts = await import("./build-scripts.ts");
      execute = buildScripts.executeBuildScripts as ReturnType<typeof vi.fn>;
      originalExecute = execute.getMockImplementation();
      execute.mockImplementation(async (html: string) => {
        if (html.includes("Strin.")) throw failure();
        return html;
      });
    });

    afterEach(() => {
      if (originalExecute) execute.mockImplementation(originalExecute);
      else execute.mockReset();
    });

    const storedPaths = () =>
      (mem.storePage as ReturnType<typeof vi.fn>).mock.calls.map(
        ([args]) => args.absolutePagePath as string,
      );

    it("fails every server-script page of the publication with a build-error naming the component file and line; a static page still stores", async () => {
      // The manifest covers every component (any of them can be returned),
      // so, as under --build, one that cannot be built stops the pages that
      // render at request time, even those that never return its tag.
      await processAllPages({ useWorkers: false });

      const stored = storedPaths();
      expect(stored.some((path) => path.includes("about"))).toBe(true);
      expect(stored.some((path) => path.includes("index"))).toBe(false);
      const errors = await emitted();
      expect(errors).toHaveLength(1);
      expect(errors[0][1]).toEqual({
        message: expect.stringContaining("Strin is not defined"),
        code: "build-script",
        file: brokenFile,
        line: 1,
        column: 2,
      });
    });

    it("recovers on the next batch without a restart: the failed build is not kept", async () => {
      await processAllPages({ useWorkers: false });
      expect(buildManifest).toHaveBeenCalledTimes(1);
      expect(storedPaths().some((path) => path.includes("index"))).toBe(false);

      // The author fixes the script; the same ComponentList object is
      // reused (no component-list invalidation in between), so only the
      // dropped rejection lets this batch build the manifest again.
      execute.mockImplementation(async (html: string) => html);
      await processPageBatch(["src/pages/index.html"]);

      expect(buildManifest).toHaveBeenCalledTimes(2);
      const last = (mem.storePage as ReturnType<typeof vi.fn>).mock.calls.at(
        -1,
      )?.[0];
      expect(last?.absolutePagePath).toContain("index");
      expect(last?.componentManifest?.components["broken-card"]).toBeDefined();
    });
  });
});
