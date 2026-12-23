import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

// 0x turns V8's isolate log into ticks with `node --prof-process --preprocess`. That preprocess writes
// warnings such as "Could not find SFI 0x…" to stderr. Unpatched 0x passed the first one on as a stream
// error, which closed the pipe, so a second warning written later killed the preprocess with EPIPE, and
// 0x's error handler then threw on a missing path and hid why (.yarn/patches/0x-npm-*.patch). On CI this
// failed the real 0x capture in profile-workload.integration.test.ts now and then. These tests stand a
// script in for Node that writes its warnings apart in time, so the failure is certain, not a race.

const require = createRequire(import.meta.url);
/** Both copies of 0x in the tree: the one the profile runner calls, and the one inside clinic flame. */
const copies = [
  ["0x", dirname(require.resolve("0x/package.json"))],
  [
    "@clinic/flame's 0x",
    dirname(
      createRequire(require.resolve("@clinic/flame/package.json")).resolve(
        "0x/package.json",
      ),
    ),
  ],
] as const;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "bascik-0x-test-"));
  roots.push(root);
  return root;
}

/** An executable that runs `script` with this Node, passing every argument (and inherited descriptor) on. */
async function executable(root: string, name: string, body: string) {
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

describe.skipIf(process.platform === "win32")(
  "0x's V8 log conversion (shell stand-ins need POSIX)",
  () => {
    it.each(copies)(
      "%s keeps converting when the preprocess writes a second warning after the first",
      async (_name, directory) => {
        const root = await temporaryRoot();
        const preprocess = join(root, "preprocess.mjs");
        await writeFile(
          preprocess,
          [
            "const pause = () => new Promise((resolve) => setTimeout(resolve, 300));",
            "process.stdout.write('{\"code\":[');",
            "process.stderr.write('Could not find SFI 0x1\\n');",
            "await pause();",
            "process.stderr.write('Could not find SFI 0x2\\n');",
            "await pause();",
            // Two ticks: 0x keeps those after the first, so a preprocess killed by the second warning loses it.
            'process.stdout.write(\'],"ticks":[{"tm":1,"s":[]},{"tm":2,"s":[]}]}\');',
          ].join("\n"),
        );
        const node = await executable(
          root,
          "node",
          `exec "${process.execPath}" "${preprocess}"`,
        );
        const log = join(root, "isolate-0x1-1-1-v8.log");
        await writeFile(log, "v8-version,13,0,0,0,0,0\n");
        const toTicks = require(join(directory, "lib", "v8-log-to-ticks.js"));

        await expect(
          toTicks(log, { pathToNodeBinary: node, collectDelay: 0 }),
        ).resolves.toEqual([[]]);
      },
    );

    it("0x reports a failed conversion as itself and exits 1", async () => {
      const root = await temporaryRoot();
      const target = join(root, "target.js");
      await writeFile(target, "console.log('profiled');\n");
      // Runs the profiled script with the real Node, and makes the conversion print what cannot be parsed.
      const node = await executable(
        root,
        "node",
        [
          'case " $* " in',
          `  *" --prof-process "*) printf '{"code":[broken preprocess'; exit 2 ;;`,
          "esac",
          `exec "${process.execPath}" "$@"`,
        ].join("\n"),
      );
      const cli = join(copies[0][1], "cmd.js");

      const failure = await promisify(execFile)(
        process.execPath,
        [cli, "--output-dir", join(root, "profiles"), "--", node, target],
        { cwd: root, timeout: 60_000 },
      ).then(
        () => undefined,
        (error: { code: unknown; stderr: string }) => error,
      );

      expect(failure?.code).toBe(1);
      // The error the conversion raised, not one from 0x's handler that hid it.
      expect(failure?.stderr).toMatch(/at [^\n]*lib[\\/]v8-log-to-ticks\.js/);
      expect(failure?.stderr).not.toContain('The "path" argument');
      expect(failure?.stderr).not.toContain('The "code" argument');
    });
  },
);
