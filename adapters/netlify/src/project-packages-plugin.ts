/**
 * @module project-packages-plugin
 *
 * esbuild looks for a package above the file that imports it. A file in a
 * folder outside the project, such as shared components, has no node_modules
 * there, so its packages are found from the project instead.
 *
 * The rule is the one `bascik --build` and `bascik --server` follow
 * (`project-packages-hook.ts` in `@bascik/bascik`), so a deployed page holds
 * the same package as a local one: the project is tried only for an `import`,
 * only outside node_modules, and only when no folder above the file holds the
 * package. A copy that is there but broken stays an error. esbuild's own
 * `nodePaths` option keeps none of these.
 *
 * The Cloudflare and Netlify adapters each have a copy of this file, which
 * `pkg/e2e/scripts/adapter-copies.test.ts` keeps the same.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin } from "esbuild";

/** Marks a resolve this plugin asked for, which it must not answer itself. */
const ASKED = Symbol("project-packages");

const isAbove = (folder: string, packageName: string): boolean =>
  existsSync(join(folder, "node_modules", packageName)) ||
  (dirname(folder) !== folder && isAbove(dirname(folder), packageName));

/** Place it last, so a plugin that answers a specifier itself does so first. */
export const projectPackagesPlugin = (projectRoot: string): Plugin => ({
  name: "project-packages",
  setup(build) {
    // A package name: not a path, a URL or a `#` import.
    build.onResolve({ filter: /^[^./#\\:][^:]*$/ }, async (args) => {
      const { path, importer, kind, namespace, resolveDir } = args;
      if (
        args.pluginData === ASKED ||
        (kind !== "import-statement" && kind !== "dynamic-import") ||
        /[\\/]node_modules[\\/]/.test(importer)
      )
        return undefined;
      const packageName = /^(?:@[^/]+\/)?[^/]+/.exec(path)![0];
      if (isAbove(resolveDir, packageName)) return undefined;
      const from = (folder: string) =>
        build.resolve(path, {
          importer,
          kind,
          namespace,
          resolveDir: folder,
          pluginData: ASKED,
        });
      // The folder's own package can import itself by name.
      if (!(await from(resolveDir)).errors.length) return undefined;
      const found = await from(projectRoot);
      // Not in the project either: esbuild's own error names the file.
      return found.errors.length ? undefined : found;
    });
  },
});
