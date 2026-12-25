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
 *   looks first, so a folder with its own node_modules keeps its own copy, and
 *   from the project only when the package was not found.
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
    // A package name or `#...`, not a relative path, an absolute path or a URL.
    const isPackage = !/^(?:\.{0,2}\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(
      specifier,
    );
    const parent = context.parentURL ?? "";
    const fromProject = () =>
      next(specifier, { ...context, parentURL: projectUrl });
    if (isPackage && parent.startsWith("data:")) return fromProject();
    // An installed package declares what it needs; a package it probes for
    // and does not find stays missing.
    if (!isPackage || parent.includes("/node_modules/"))
      return next(specifier, context);
    try {
      return next(specifier, context);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND")
        throw error;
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
