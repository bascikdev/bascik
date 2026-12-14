import { defineConfig } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// STUDIO_E2E_PORT moves both, for a machine where another studio holds 4800.
export const PORT = Number(process.env.STUDIO_E2E_PORT ?? 4800);
export const PROJECT_PORT = PORT + 1;

/**
 * An existing project where the person opened Home and About (src/canvas.ts,
 * R2): its studio.json (version 3) frames both, and the studio keeps those
 * frames. A page a spec writes is opened with openPages (e2e/menu.ts), as
 * the navigator opens it. (A file from before version 3 is upgraded, R2a:
 * e2e/navigator.spec.ts, "an old canvas".)
 */
export function existingCanvas(project: string): void {
  writeFileSync(
    join(project, "studio.json"),
    JSON.stringify({
      version: 3,
      frames: [
        { id: "f1", page: "index.html", x: 0, y: 0, width: 1280, height: 800 },
        {
          id: "f2",
          page: "about.html",
          x: 1360,
          y: 0,
          width: 1280,
          height: 800,
        },
      ],
    }),
  );
}

// The specs change the project (pages, studio.json), so each run works on a
// fresh copy of the fixture, outside the repository, with the shared
// component folder beside it as the fixture's config names it
// (../shared-components). Only this process makes the copy: Playwright loads
// the config again in each worker.
process.env.STUDIO_E2E_PROJECT ??= (() => {
  const base = mkdtempSync(join(tmpdir(), "bascik-studio-e2e-"));
  const copy = join(base, "fixture");
  for (const folder of ["fixture", "shared-components"]) {
    cpSync(join(import.meta.dirname, "e2e", folder), join(base, folder), {
      recursive: true,
    });
  }
  // An upgrade removes the retired generated copy, not the author's files.
  mkdirSync(join(copy, ".bascik/studio/src"), { recursive: true });
  writeFileSync(
    join(copy, ".bascik/studio/src/legacy.html"),
    "<p>Old copy</p>",
  );
  writeFileSync(join(copy, ".bascik/studio.config.mjs"), "export default {};");
  existingCanvas(copy);
  return copy;
})();

export default defineConfig({
  testDir: "./e2e",
  reporter: "line",
  // One project on disk: keep the specs in one worker, in order.
  workers: 1,
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1440, height: 900 },
    // In CI a failed test keeps its trace (uploaded with test-results), so a timeout shows the step it stopped at.
    trace: process.env.CI ? "retain-on-failure" : "off",
    launchOptions: process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {},
  },
  webServer: {
    command: `node src/cli.ts "${process.env.STUDIO_E2E_PROJECT}" --port ${PORT} --project-port ${PROJECT_PORT}`,
    url: `http://localhost:${PORT}/api/canvas`,
    reuseExistingServer: false,
  },
});
