import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addComponents } from "./add.ts";
import { recursivelyTranspile } from "./processing.ts";

describe("bascik add", () => {
  let testDir: string;
  let componentsDir: string;
  let nodeModulesDir: string;
  let prevCwd: string;

  beforeEach(async () => {
    prevCwd = process.cwd();
    testDir = join(
      tmpdir(),
      `bascik-add-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    componentsDir = join(testDir, "src", "components");
    nodeModulesDir = join(testDir, "node_modules");

    await mkdir(componentsDir, { recursive: true });
    await mkdir(nodeModulesDir, { recursive: true });
    process.chdir(testDir);
  });

  afterEach(async () => {
    process.chdir(prevCwd);
    await rm(testDir, { recursive: true, force: true });
  });

  const setupFixturePackage = async (
    pkgName: string,
    packageJsonContent: Record<string, unknown>,
    files: Record<string, string>,
  ) => {
    const pkgDir = join(nodeModulesDir, ...pkgName.split("/"));
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify(packageJsonContent, null, 2),
      "utf8",
    );
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = join(pkgDir, relPath);
      await mkdir(join(fullPath, ".."), { recursive: true });
      await writeFile(fullPath, content, "utf8");
    }
    return pkgDir;
  };

  // 1. bascik add @acme/ui copies every component from a fixture package.
  it("copies every component from a fixture package", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button><slot></slot></button>",
        "components/button.css": "button { color: red; }",
        "components/card.html": '<div class="card"><slot></slot></div>',
      },
    );

    const result = await addComponents(["@acme/ui"], { cwd: testDir });
    expect(result.copiedFiles.length).toBe(3);

    const buttonHtml = await readFile(
      join(componentsDir, "button.html"),
      "utf8",
    );
    expect(buttonHtml).toBe("<button><slot></slot></button>");
    const buttonCss = await readFile(join(componentsDir, "button.css"), "utf8");
    expect(buttonCss).toBe("button { color: red; }");
    const cardHtml = await readFile(join(componentsDir, "card.html"), "utf8");
    expect(cardHtml).toBe('<div class="card"><slot></slot></div>');
  });

  // 2. bascik add @acme/ui/card copies one.
  it("copies a single component when specified as @pkg/comp", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button><slot></slot></button>",
        "components/card.html": '<div class="card"><slot></slot></div>',
        "components/card.css": ".card { border: 1px solid black; }",
      },
    );

    const result = await addComponents(["@acme/ui/card"], { cwd: testDir });
    expect(result.copiedFiles.length).toBe(2);

    const cardHtml = await readFile(join(componentsDir, "card.html"), "utf8");
    expect(cardHtml).toBe('<div class="card"><slot></slot></div>');
    const cardCss = await readFile(join(componentsDir, "card.css"), "utf8");
    expect(cardCss).toBe(".card { border: 1px solid black; }");

    // Button should not have been copied
    await expect(
      readFile(join(componentsDir, "button.html"), "utf8"),
    ).rejects.toThrow();
  });

  // 3. A package with no bascik.components field fails with a publisher-actionable message.
  it("fails with a publisher-actionable message when package has no bascik.components field", async () => {
    await setupFixturePackage(
      "@acme/no-field",
      {
        name: "@acme/no-field",
        version: "1.0.0",
      },
      {
        "index.js": "export default {}",
      },
    );

    await expect(
      addComponents(["@acme/no-field"], { cwd: testDir }),
    ).rejects.toThrow(
      /package "@acme\/no-field" is missing a "bascik\.components" field in its package\.json/,
    );
  });

  // 4. A malformed field fails clearly.
  it("fails clearly when bascik.components field is malformed", async () => {
    await setupFixturePackage(
      "@acme/bad-shape",
      {
        name: "@acme/bad-shape",
        version: "1.0.0",
        bascik: { components: 123 },
      },
      {},
    );

    await expect(
      addComponents(["@acme/bad-shape"], { cwd: testDir }),
    ).rejects.toThrow(
      /"bascik\.components" field in "@acme\/bad-shape" must be a string/,
    );
  });

  // 5. A package that is not installed fails with an install hint.
  it("fails with an install hint when package is not installed", async () => {
    await expect(
      addComponents(["@acme/missing-pkg"], { cwd: testDir }),
    ).rejects.toThrow(
      /Package "@acme\/missing-pkg" is not installed\. Please install it first/,
    );
  });

  // 6. A name collision with an existing component refuses, naming both paths, and writes nothing.
  it("refuses when a component name collides with an existing component, naming both paths, and writes nothing", async () => {
    await writeFile(
      join(componentsDir, "card.html"),
      "<div>local card</div>",
      "utf8",
    );

    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/card.html": "<div>pkg card</div>",
        "components/button.html": "<button>btn</button>",
      },
    );

    await expect(addComponents(["@acme/ui"], { cwd: testDir })).rejects.toThrow(
      /error: component name collision for <card>/,
    );

    // Assert button was not copied (atomic refusal, nothing written)
    await expect(
      readFile(join(componentsDir, "button.html"), "utf8"),
    ).rejects.toThrow();

    // Assert local card was not modified
    const cardContent = await readFile(
      join(componentsDir, "card.html"),
      "utf8",
    );
    expect(cardContent).toBe("<div>local card</div>");
  });

  // 7. The collision check uses listComponents' derivation, proven by a subfolder case where naive basename logic would disagree.
  it("uses listComponents derivation for collision check in subfolder case", async () => {
    // In Bascik, src/components/marketing/card.html derives tag <card>
    const subfolder = join(componentsDir, "marketing");
    await mkdir(subfolder, { recursive: true });
    await writeFile(
      join(subfolder, "card.html"),
      "<div>marketing card</div>",
      "utf8",
    );

    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/admin/card.html": "<div>admin card</div>",
      },
    );

    // Naive relative path collision would check "admin/card.html" vs "marketing/card.html" (no file path collision)
    // But listComponents derives <card> for both, which must collide!
    await expect(addComponents(["@acme/ui"], { cwd: testDir })).rejects.toThrow(
      /collision for <card>/,
    );
  });

  // 8. The lockfile records package, version, files, and per-file hashes.
  it("records package, version, files, and per-file hashes in lockfile", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.2.3",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>Click</button>",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir });

    const lockRaw = await readFile(join(testDir, "bascik-lock.json"), "utf8");
    const lock = JSON.parse(lockRaw);

    expect(lock.components).toBeDefined();
    expect(lock.components["@acme/ui"]).toBeDefined();
    expect(lock.components["@acme/ui"].version).toBe("1.2.3");
    expect(lock.components["@acme/ui"].files["button.html"]).toBeDefined();
    expect(lock.components["@acme/ui"].files["button.html"].hash).toMatch(
      /^[a-f0-9]{64}$/,
    );
  });

  // 9. Re-adding an unmodified file overwrites cleanly.
  it("overwrites cleanly when re-adding an unmodified file", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v1</button>",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir });

    // Update package to v2 with updated file
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "2.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v2</button>",
      },
    );

    // Re-add without force: local file was not modified since v1 add, so it should cleanly update
    await addComponents(["@acme/ui"], { cwd: testDir });
    const buttonHtml = await readFile(
      join(componentsDir, "button.html"),
      "utf8",
    );
    expect(buttonHtml).toBe("<button>v2</button>");
  });

  // 10. Re-adding a locally modified file refuses, naming it.
  it("refuses when re-adding a locally modified file without --force, naming the file", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v1</button>",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir });

    // Modify local file
    await writeFile(
      join(componentsDir, "button.html"),
      "<button>customized</button>",
      "utf8",
    );

    // Update package to v2
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "2.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v2</button>",
      },
    );

    await expect(addComponents(["@acme/ui"], { cwd: testDir })).rejects.toThrow(
      /button\.html.*modified locally/,
    );

    const buttonHtml = await readFile(
      join(componentsDir, "button.html"),
      "utf8",
    );
    expect(buttonHtml).toBe("<button>customized</button>");
  });

  // 11. --force overwrites a modified file.
  it("overwrites a locally modified file when --force is used", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v1</button>",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir });

    // Modify local file
    await writeFile(
      join(componentsDir, "button.html"),
      "<button>customized</button>",
      "utf8",
    );

    // Update package to v2
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "2.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>v2</button>",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir, force: true });
    const buttonHtml = await readFile(
      join(componentsDir, "button.html"),
      "utf8",
    );
    expect(buttonHtml).toBe("<button>v2</button>");
  });

  // 12. --dry-run writes nothing and lists everything.
  it("writes nothing and lists operations when --dry-run is specified", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/button.html": "<button>Click</button>",
      },
    );

    const result = await addComponents(["@acme/ui"], {
      cwd: testDir,
      dryRun: true,
    });
    expect(result.copiedFiles.length).toBe(1);

    await expect(
      readFile(join(componentsDir, "button.html"), "utf8"),
    ).rejects.toThrow();
    await expect(
      readFile(join(testDir, "bascik-lock.json"), "utf8"),
    ).rejects.toThrow();
  });

  // 13. A ../ in a package file path is rejected and nothing is written outside the components directory.
  it("rejects path traversal with ../ in package file path and writes nothing", async () => {
    await setupFixturePackage(
      "@acme/evil",
      {
        name: "@acme/evil",
        version: "1.0.0",
        bascik: { components: "../../outside" },
      },
      {},
    );

    await expect(
      addComponents(["@acme/evil"], { cwd: testDir }),
    ).rejects.toThrow(/Path traversal detected/);

    await expect(
      readFile(join(testDir, "evil.html"), "utf8"),
    ).rejects.toThrow();
  });

  // 14. A mid-copy failure leaves no partial state.
  it("leaves no partial state if a failure occurs mid-copy", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/btn.html": "<button>1</button>",
        "components/card.html": "<div>2</div>",
      },
    );

    // Make card destination a directory so writing to card.html fails with EISDIR
    await mkdir(join(componentsDir, "card.html"), { recursive: true });

    await expect(
      addComponents(["@acme/ui"], { cwd: testDir }),
    ).rejects.toThrow();

    // btn.html must NOT remain on disk
    await expect(
      readFile(join(componentsDir, "btn.html"), "utf8"),
    ).rejects.toThrow();

    // Lockfile must NOT be written
    await expect(
      readFile(join(testDir, "bascik-lock.json"), "utf8"),
    ).rejects.toThrow();
  });

  // 15. Non-TTY execution never blocks on stdin.
  it("executes without prompting or blocking on stdin in non-TTY mode", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/badge.html": "<span>badge</span>",
      },
    );

    // Call without force/yes in non-interactive environment - should succeed or fail without hanging
    const result = await addComponents(["@acme/ui"], {
      cwd: testDir,
      isTTY: false,
    });
    expect(result.copiedFiles.length).toBe(1);
  });

  // 16. After a successful add, bascik --build succeeds and the copied component renders.
  it("succeeds in bascik --build after an add and renders the copied component", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/fancy-button.html":
          '<button class="btn"><div data-bascik-slot></div></button>',
        "components/fancy-button.css": ".btn { background: blue; }",
      },
    );

    await addComponents(["@acme/ui"], { cwd: testDir });

    const fancyButtonHtml = await readFile(
      join(componentsDir, "fancy-button.html"),
      "utf8",
    );
    const fancyButtonCss = await readFile(
      join(componentsDir, "fancy-button.css"),
      "utf8",
    );

    const pageSource =
      "<!DOCTYPE html><html><body><fancy-button>Click Me</fancy-button></body></html>";
    const componentList = {
      "fancy-button": {
        fileContent: fancyButtonHtml,
        cssFileContent: fancyButtonCss,
      },
    };

    const result = recursivelyTranspile(pageSource, componentList);

    expect(result.transpiledHtmlBody).toContain("Click Me");
    expect(result.transpiledHtmlBody).toContain("bascik__fancy-button__btn");
    expect(result.usedComponents.length).toBe(1);
  });

  // 17. Destination path collisions for non-HTML files across multiple targets refuse and write nothing.
  it("refuses when non-HTML files from different targets collide at destination path, and writes nothing", async () => {
    await setupFixturePackage(
      "@pkg1/card",
      {
        name: "@pkg1/card",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/card1.html": "<div>card 1</div>",
        "components/shared.css": ".shared { color: red; }",
      },
    );

    await setupFixturePackage(
      "@pkg2/card",
      {
        name: "@pkg2/card",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/card2.html": "<div>card 2</div>",
        "components/shared.css": ".shared { color: blue; }",
      },
    );

    await expect(
      addComponents(["@pkg1/card", "@pkg2/card"], { cwd: testDir }),
    ).rejects.toThrow(/error: destination file collision for .*shared\.css/);

    // Verify nothing was written
    await expect(
      readFile(join(componentsDir, "card1.html"), "utf8"),
    ).rejects.toThrow();
    await expect(
      readFile(join(componentsDir, "card2.html"), "utf8"),
    ).rejects.toThrow();
    await expect(
      readFile(join(componentsDir, "shared.css"), "utf8"),
    ).rejects.toThrow();
  });

  // 18. Case-insensitive component selector matching works consistently.
  it("matches component selector case-insensitively across mixed-case file paths", async () => {
    await setupFixturePackage(
      "@acme/ui",
      {
        name: "@acme/ui",
        version: "1.0.0",
        bascik: { components: "./components" },
      },
      {
        "components/UserProfile/UserProfile.html": "<div>User Profile</div>",
        "components/UserProfile/UserProfile.css":
          ".profile { font-size: 14px; }",
        "components/Button.html": "<button>Btn</button>",
      },
    );

    const result = await addComponents(["@acme/ui/userprofile"], {
      cwd: testDir,
    });
    expect(result.copiedFiles.length).toBe(2);

    const profileHtml = await readFile(
      join(componentsDir, "UserProfile", "UserProfile.html"),
      "utf8",
    );
    expect(profileHtml).toBe("<div>User Profile</div>");
  });
  // A published component's .mts companion is copied like .ts, so the copied
  // <script src="x.mts"> resolves at build time instead of shipping as-is.
  it("copies a .mts companion script, and still skips extensions Bascik never reads", async () => {
    await setupFixturePackage(
      "mts-kit",
      {
        name: "mts-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/kit-counter/kit-counter.html":
          '<button>0</button><script src="kit-counter.mts"></script>',
        "components/kit-counter/kit-counter.mts":
          "const start: number = 0;\nconsole.log(start);\n",
        "components/kit-counter/kit-counter.cts": "module.exports = {};\n",
      },
    );

    const all = await addComponents(["mts-kit"], { cwd: testDir });
    const copied = all.copiedFiles.map((file) =>
      file.destPath.replace(/\\/g, "/").replace(/^.*\/src\/components\//, ""),
    );
    expect(copied.sort()).toEqual([
      "kit-counter/kit-counter.html",
      "kit-counter/kit-counter.mts",
    ]);
    expect(
      await readFile(
        join(componentsDir, "kit-counter", "kit-counter.mts"),
        "utf8",
      ),
    ).toContain("const start: number = 0;");
  });

  it("copies a .mts companion when one component is selected", async () => {
    await setupFixturePackage(
      "mts-kit",
      {
        name: "mts-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/kit-counter/kit-counter.html":
          '<script src="kit-counter.mts"></script>',
        "components/kit-counter/kit-counter.mts": "export {};\n",
        "components/kit-other/kit-other.html": "<p>other</p>",
      },
    );

    const result = await addComponents(["mts-kit/kit-counter"], {
      cwd: testDir,
    });
    expect(result.copiedFiles.length).toBe(2);
    expect(
      result.copiedFiles.some((file) =>
        file.destPath.endsWith("kit-counter.mts"),
      ),
    ).toBe(true);
  });

  it("copies the modules in the folder named after a selected component", async () => {
    await setupFixturePackage(
      "voice-kit",
      {
        name: "voice-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/chat/voice-call.html":
          '<script type="text/typescript">import "./voice-call/audio.ts";</script>',
        "components/chat/voice-call/audio.ts": "export {};\n",
        "components/chat/voice-call/deep/more.ts": "export {};\n",
        "components/chat/voice-call/audio.test.ts": "export {};\n",
        "components/chat/voice-caller.html": "<p>other</p>",
        "components/chat/voice-caller/x.ts": "export {};\n",
        "components/chat/other.html": "<p>other</p>",
      },
    );

    const result = await addComponents(["voice-kit/voice-call"], {
      cwd: testDir,
    });
    const copied = result.copiedFiles
      .map((file) =>
        file.destPath.slice(componentsDir.length + 1).replace(/\\/g, "/"),
      )
      .sort();
    expect(copied).toEqual([
      "chat/voice-call.html",
      "chat/voice-call/audio.ts",
      "chat/voice-call/deep/more.ts",
    ]);
    expect(
      await readFile(join(componentsDir, "chat/voice-call/audio.ts"), "utf8"),
    ).toBe("export {};\n");
  });

  it("copies a module two components share, and what it imports, with either one", async () => {
    await setupFixturePackage(
      "chat-kit",
      {
        name: "chat-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/chat/chat-enhance.html":
          '<script type="text/typescript">\n  import {\n    findPart,\n  } from "./chat-root/parts.ts";\n</script>',
        "components/chat/voice-call.html":
          '<script type="text/typescript">import "./voice-call/requests.ts";</script>',
        "components/chat/voice-call/requests.ts":
          "import { partIn } from '../chat-root/parts.ts';\nexport { partIn };\n",
        "components/chat/chat-root/parts.ts":
          'export const lazy = () => import("../../shared/names.ts");\n',
        "components/chat/chat-root/parts.test.ts": 'import "./parts.ts";\n',
        "components/chat/chat-root/unused.ts": "export {};\n",
        "components/shared/names.ts": 'import "./missing.ts";\nexport {};\n',
        "components/chat/other.html": "<p>other</p>",
      },
    );
    const copiedBy = async (target: string): Promise<string[]> => {
      const result = await addComponents([target], {
        cwd: testDir,
        dryRun: true,
      });
      return result.copiedFiles
        .map((file) =>
          file.destPath.slice(componentsDir.length + 1).replace(/\\/g, "/"),
        )
        .sort();
    };

    expect(await copiedBy("chat-kit/chat-enhance")).toEqual([
      "chat/chat-enhance.html",
      "chat/chat-root/parts.ts",
      "shared/names.ts",
    ]);
    // Reached through a module in the component's folder, not the component.
    expect(await copiedBy("chat-kit/voice-call")).toEqual([
      "chat/chat-root/parts.ts",
      "chat/voice-call.html",
      "chat/voice-call/requests.ts",
      "shared/names.ts",
    ]);
  });

  it("copies a module two requested components share once, in one add", async () => {
    await setupFixturePackage(
      "chat-kit",
      {
        name: "chat-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/chat/chat-enhance.html":
          '<script type="text/typescript">import "./chat-root/parts.ts";</script>',
        "components/chat/voice-call.html":
          '<script type="text/typescript">import "./chat-root/parts.ts";</script>',
        "components/chat/chat-root/parts.ts": "export {};\n",
      },
    );

    const result = await addComponents(
      ["chat-kit/chat-enhance", "chat-kit/voice-call"],
      { cwd: testDir },
    );
    const copied = result.copiedFiles
      .map((file) =>
        file.destPath.slice(componentsDir.length + 1).replace(/\\/g, "/"),
      )
      .sort();
    expect(copied).toEqual([
      "chat/chat-enhance.html",
      "chat/chat-root/parts.ts",
      "chat/voice-call.html",
    ]);
    expect(
      await readFile(join(componentsDir, "chat/chat-root/parts.ts"), "utf8"),
    ).toBe("export {};\n");
    const lockfile = JSON.parse(
      await readFile(join(testDir, "bascik-lock.json"), "utf8"),
    );
    expect(Object.keys(lockfile.components["chat-kit"].files).sort()).toEqual(
      [
        "chat/chat-enhance.html",
        "chat/chat-root/parts.ts",
        "chat/voice-call.html",
      ].map((rel) => join(rel)),
    );
  });

  it("a folder selector copies every file below that folder, and nothing else", async () => {
    await setupFixturePackage(
      "@kit/ai",
      {
        name: "@kit/ai",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/catalog/note-box.html": "<p>note</p>",
        "components/catalog/charts/bar-row.html": "<p>bar</p>",
        "components/catalog/charts/bar-row.ts": "export {};\n",
        "components/catalog-old/other.html": "<p>other</p>",
        "components/chat/voice-call.html": "<p>voice</p>",
        "components/chat/voice-call/gemini.ts": "export {};\n",
      },
    );

    for (const target of ["@kit/ai/catalog", "@kit/ai/catalog/"]) {
      const result = await addComponents([target], {
        cwd: testDir,
        dryRun: true,
      });
      const copied = result.copiedFiles
        .map((file) =>
          file.destPath.slice(componentsDir.length + 1).replace(/\\/g, "/"),
        )
        .sort();
      expect(copied, target).toEqual([
        "catalog/charts/bar-row.html",
        "catalog/charts/bar-row.ts",
        "catalog/note-box.html",
      ]);
    }
  });

  it("copies the helpers in a component's own folder (name/name.html)", async () => {
    await setupFixturePackage(
      "rating-kit",
      {
        name: "rating-kit",
        version: "1.0.0",
        bascik: { components: "components" },
      },
      {
        "components/chat/book-rating/book-rating.html":
          '<script src="book-rating.ts"></script>',
        "components/chat/book-rating/book-rating.ts":
          'import "./format-rating.ts";\n',
        "components/chat/book-rating/format-rating.ts": "export {};\n",
        "components/chat/book-rating/format-rating.test.ts": "export {};\n",
        "components/chat/other.html": "<p>other</p>",
        "components/chat/other-helper.ts": "export {};\n",
      },
    );

    const result = await addComponents(["rating-kit/book-rating"], {
      cwd: testDir,
    });
    const copied = result.copiedFiles
      .map((file) =>
        file.destPath.slice(componentsDir.length + 1).replace(/\\/g, "/"),
      )
      .sort();
    expect(copied).toEqual([
      "chat/book-rating/book-rating.html",
      "chat/book-rating/book-rating.ts",
      "chat/book-rating/format-rating.ts",
    ]);
  });

  // A workspace hoists the package to the repo root node_modules, and its
  // exports map does not list package.json. Node's own resolution walks up
  // from the project, so `bascik add` must find it there too.
  it("finds a package hoisted to an ancestor node_modules even when its exports map omits package.json", async () => {
    const siteDir = join(testDir, "packages", "site");
    await mkdir(join(siteDir, "src", "components"), { recursive: true });
    await setupFixturePackage(
      "@acme/hoisted",
      {
        name: "@acme/hoisted",
        version: "2.1.0",
        exports: { ".": "./index.js" },
        bascik: { components: "./components" },
      },
      {
        "index.js": "export {};\n",
        "components/hoisted-card.html": "<article>hoisted</article>",
      },
    );

    const result = await addComponents(["@acme/hoisted"], { cwd: siteDir });
    expect(result.copiedFiles.map((file) => file.componentTag)).toEqual([
      "hoisted-card",
    ]);
    expect(
      await readFile(
        join(siteDir, "src", "components", "hoisted-card.html"),
        "utf8",
      ),
    ).toBe("<article>hoisted</article>");
    const lock = JSON.parse(
      await readFile(join(siteDir, "bascik-lock.json"), "utf8"),
    );
    expect(lock.components["@acme/hoisted"].version).toBe("2.1.0");
  });

  it("prefers the nearest node_modules copy over a hoisted one", async () => {
    const siteDir = join(testDir, "packages", "site");
    await mkdir(join(siteDir, "src", "components"), { recursive: true });
    await setupFixturePackage(
      "near-kit",
      { name: "near-kit", version: "1.0.0", bascik: { components: "c" } },
      { "c/kit-badge.html": "<span>hoisted</span>" },
    );
    const nearDir = join(siteDir, "node_modules", "near-kit");
    await mkdir(join(nearDir, "c"), { recursive: true });
    await writeFile(
      join(nearDir, "package.json"),
      JSON.stringify({
        name: "near-kit",
        version: "3.0.0",
        bascik: { components: "c" },
      }),
      "utf8",
    );
    await writeFile(join(nearDir, "c", "kit-badge.html"), "<span>near</span>");

    await addComponents(["near-kit"], { cwd: siteDir });
    expect(
      await readFile(
        join(siteDir, "src", "components", "kit-badge.html"),
        "utf8",
      ),
    ).toBe("<span>near</span>");
  });

  // Misuse: a typo'd package name still reports "not installed", naming the
  // project folder the lookup started from.
  it("reports a typo'd package name as not installed, naming where it looked", async () => {
    const siteDir = join(testDir, "packages", "site");
    await mkdir(siteDir, { recursive: true });
    await setupFixturePackage(
      "@acme/hoisted",
      { name: "@acme/hoisted", version: "1.0.0", bascik: { components: "c" } },
      { "c/hoisted-card.html": "<p></p>" },
    );
    const failure = addComponents(["@acme/hoistd"], { cwd: siteDir });
    await expect(failure).rejects.toThrow(
      /Package "@acme\/hoistd" is not installed\. Please install it first/,
    );
    await expect(failure).rejects.toThrow(siteDir);
  });

  // A merge conflict or hand edit corrupts bascik-lock.json. Replacing it
  // with only the current package's entries would drop every other package's
  // version and hash records, so `bascik add` refuses and names the file.
  it("refuses to overwrite a bascik-lock.json it cannot parse, and copies nothing", async () => {
    const corrupt =
      '{\n  "components": {\n<<<<<<< HEAD\n    "@acme/old": {}\n=======\n>>>>>>> branch\n  }\n}\n';
    await writeFile(join(testDir, "bascik-lock.json"), corrupt, "utf8");
    await setupFixturePackage(
      "@acme/ui",
      { name: "@acme/ui", version: "1.0.0", bascik: { components: "c" } },
      { "c/ui-card.html": "<article></article>" },
    );

    const failure = addComponents(["@acme/ui"], { cwd: testDir });
    await expect(failure).rejects.toThrow(/bascik-lock\.json/);
    await expect(failure).rejects.toThrow(/could not be parsed/);
    expect(await readFile(join(testDir, "bascik-lock.json"), "utf8")).toBe(
      corrupt,
    );
    await expect(
      readFile(join(componentsDir, "ui-card.html"), "utf8"),
    ).rejects.toThrow();
  });

  it("refuses a bascik-lock.json whose components field is not an object", async () => {
    await writeFile(
      join(testDir, "bascik-lock.json"),
      '{ "components": [] }\n',
      "utf8",
    );
    await setupFixturePackage(
      "@acme/ui",
      { name: "@acme/ui", version: "1.0.0", bascik: { components: "c" } },
      { "c/ui-card.html": "<article></article>" },
    );
    await expect(addComponents(["@acme/ui"], { cwd: testDir })).rejects.toThrow(
      /bascik-lock\.json/,
    );
  });

  it("starts a fresh lockfile when none exists and keeps other packages' records", async () => {
    await setupFixturePackage(
      "@acme/ui",
      { name: "@acme/ui", version: "1.0.0", bascik: { components: "c" } },
      { "c/ui-card.html": "<article></article>" },
    );
    await setupFixturePackage(
      "@acme/forms",
      { name: "@acme/forms", version: "4.0.0", bascik: { components: "c" } },
      { "c/form-field.html": "<label></label>" },
    );
    await addComponents(["@acme/forms"], { cwd: testDir });
    await addComponents(["@acme/ui"], { cwd: testDir });
    const lock = JSON.parse(
      await readFile(join(testDir, "bascik-lock.json"), "utf8"),
    );
    expect(Object.keys(lock.components).sort()).toEqual([
      "@acme/forms",
      "@acme/ui",
    ]);
  });
});
