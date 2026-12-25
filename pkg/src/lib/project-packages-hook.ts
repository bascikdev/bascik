/**
 * @module project-packages-hook
 *
 * Node looks for a package beside the file that imports it. That fails for
 * two kinds of file Bascik runs, so this resolve hook looks from the project
 * for them, through the same package.json and node_modules a file in the
 * project gets:
 *
 * - An inline server or stream script runs as a `data:` URL module (its text
 *   is its identity). It has no folder, so its package names and package
 *   `imports` (`#lib/format.ts`) always resolve from the project.
 * - A helper or `src=` script in a folder outside the project, such as shared
 *   components, has no node_modules above it. Its import is tried where Node
 *   looks first, and from the project only when no folder there holds the
 *   package. A copy that is there but broken (an unbuilt `dist`), or a `#...`
 *   import whose file is gone, stays an error: the project's file of the same
 *   name is a different file.
 *
 * It covers `import`, not `require()`: Node ignores the folder a resolve hook
 * passes on for `require()`. The adapters' bundles follow the same rule
 * (`project-packages-plugin.ts` in each adapter).
 *
 * Installed once per process, in development and production alike, and in the
 * child process of every build script (`handler-runner.ts`).
 */
import { registerHooks, type ResolveHookSync } from "node:module";
import { pathToFileURL } from "node:url";

let installed = false;

/**
 * The resolve hook for a project, given its folder as a `file:` URL that ends
 * with a slash. The build-script runner is JavaScript text that holds this
 * function's source, so the function uses nothing from outside itself.
 */
export const projectPackagesHook =
  (projectUrl: string): ResolveHookSync =>
  (specifier, context, next) => {
    const parent = context.parentURL ?? "";
    const fromProject = () =>
      next(specifier, { ...context, parentURL: projectUrl });
    if (parent.startsWith("data:")) {
      // A package name or `#...`, not a relative path, an absolute path or a URL.
      const isPackage = !/^(?:\.{0,2}\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(
        specifier,
      );
      return isPackage ? fromProject() : next(specifier, context);
    }
    try {
      return next(specifier, context);
    } catch (error) {
      // An installed package declares what it needs; a package it probes for
      // and does not find stays missing.
      if (parent.includes("/node_modules/")) throw error;
      // Node uses one code for a missing package and for a missing file inside
      // a package it found. Only its message tells them apart: it quotes the
      // package name of the import, or else a file.
      const { code, message } = error as NodeJS.ErrnoException;
      const missing =
        code === "ERR_MODULE_NOT_FOUND" &&
        /^Cannot find package '([^']+)'/.exec(message)?.[1];
      if (!missing || !`${specifier}/`.startsWith(`${missing}/`)) throw error;
      try {
        return fromProject();
      } catch {
        // Not in the project either: the first error names the importing file.
        throw error;
      }
    }
  };

/** Install the hook for the project at `projectRoot`. Idempotent. */
export const installProjectPackagesHook = (projectRoot: string): void => {
  if (installed) return;
  installed = true;
  const projectUrl = pathToFileURL(
    `${projectRoot.replace(/[\\/]$/, "")}/`,
  ).href;
  registerHooks({ resolve: projectPackagesHook(projectUrl) });
};
