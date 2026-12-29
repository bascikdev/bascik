import { basename, resolve } from "node:path";
import { isSameOrInside } from "./path-containment.ts";
import { loadChokidar } from "./dev-watcher.ts";
import { BascikConfig } from "./config.ts";
import { eventEmitter, registerShutdownHandler } from "./events.ts";
import { createSourceCycle } from "./source-cycle.ts";
import { execWatchCoversPath, runScript } from "./exec.ts";
import { getExecErrorAction, stopAfterExecFailure } from "./exec-policy.ts";
import {
  publishFileRemoved,
  withCompilationPublisher,
} from "./compilation-events.ts";
import { clearBuildScriptCaches } from "./build-scripts.ts";
import {
  componentsHaveBuildScripts,
  componentsImportingStylesheet,
  invalidateComponentListCache,
} from "./components.ts";
import { mem } from "./mem.ts";
import { getHttpPath } from "./paths.ts";
import {
  checkComponentsLoad,
  processAllPages,
  processPageBatch,
  recordEdit,
  removePage,
} from "./processing.ts";
import {
  copyStaticAssets,
  copyReplicatePath,
  deleteDistFile,
  deleteDistDir,
} from "./file-system.ts";
import { isInlineStylesheet, isStaticAssetPath } from "./asset-filter.ts";
import { createSourceWatchIgnore, sourceWatchRoot } from "./watch-root.ts";
import { privateDirFor } from "./private-dir.ts";
import { watchForGonePages } from "./gone-pages.ts";
import { createPagesRootRemoval } from "./pages-root-removal.ts";
import { createUnreadableWatchFolders } from "./watch-permission.ts";

import { createWriteGuard } from "./edit-queue.ts";
import { UNLINK_HOLD_MS } from "./edit-timing.ts";
import type { Stats } from "node:fs";

/** One filesystem observer owns source/exec overlap, including page edits.
 * Outputs are ignored unconditionally. No timestamp or self-write heuristic
 * suppresses legitimate source edits, including edits to a watched script.
 */
export const watchSourceCycles = async (
  invalidateRuntimeModule: (path: string) => void,
  bootCompile?: (compileInitialSources: () => Promise<void>) => Promise<void>,
): Promise<void> => {
  const entries = BascikConfig.pipeline?.exec ?? [];
  const watchPaths = BascikConfig.pipeline?.watchPaths ?? [];
  const execPatterns = entries.flatMap((entry) =>
    entry.watch
      ? Array.isArray(entry.watch)
        ? entry.watch
        : [entry.watch]
      : [],
  );
  const pagesRootRemoval = createPagesRootRemoval();
  const pagesRoot = pagesRootRemoval.root;
  const componentRoots = BascikConfig.directory.components.map((root) =>
    resolve(root),
  );
  const outRoot = resolve(BascikConfig.directory.out);
  // Bascik's private build folder beside the output (private-dir.ts) is
  // output too: a watch path over the project root must not see its writes.
  const privateRoot = privateDirFor(outRoot);
  const removedFolders = new Map<string, ReturnType<typeof setTimeout>>();
  const deferred = new Map<string, { since: number; kind: string }>();
  const guard = createWriteGuard();
  const removedPages = new Set<string>();
  let booted = false;
  const cycle = createSourceCycle({
    entries,
    run: runScript,
    emitter: eventEmitter,
    // A page open in a browser reloads the moment it is stored, ahead of the pages still compiling,
    // and a tab that shows an error the moment that is mended.
    publishEarly: (event, payload) => {
      if (event === "file-built") return true;
      if (event !== "transpiled") return false;
      const { relativePagePath } = payload as { relativePagePath?: string };
      if (typeof relativePagePath !== "string") return false;
      const route = (path: string) => path.replace(/\/$/, "") || "/";
      const pageRoute = route(getHttpPath(relativePagePath));
      return mem.openPages.some((open) => route(open) === pageRoute);
    },
    // A deleted page waits for no post script, and for no other page to build.
    onSettled: () => {
      removedPages.forEach(publishFileRemoved);
      removedPages.clear();
    },
    // Under the default dev action ('warn') the cycle already reported a
    // build-error and retries on the next edit. Under 'error' the session ends.
    onExecFailure: (error) => {
      if (getExecErrorAction() === "error") stopAfterExecFailure(error);
    },
    compile: async (paths, publish, batchChanges) =>
      withCompilationPublisher(
        publish,
        async () => {
          const pages = new Set<string>();
          let all = false;
          let staticAssetsInvalidated = false;
          let shouldInvalidateComponents = false;
          let componentEdited = false;
          let shouldClearAllBuildCaches = entries.some((entry) => {
            const patterns = entry.watch
              ? Array.isArray(entry.watch)
                ? entry.watch
                : [entry.watch]
              : [];
            return (
              (entry.phase ?? "pre") === "pre" &&
              paths.some((path) => execWatchCoversPath(patterns, path))
            );
          });
          for (const path of paths) {
            const kind = batchChanges.get(path)!;
            const inPages = isSameOrInside(path, pagesRoot);
            const inComponents = componentRoots.some((root) =>
              isSameOrInside(path, root),
            );
            const isDirectPageHtmlEdit =
              inPages && path.endsWith(".html") && kind === "change";
            if (inComponents || kind === "addDir" || kind === "unlinkDir") {
              shouldInvalidateComponents = true;
            } else if (
              !isDirectPageHtmlEdit &&
              componentsImportingStylesheet(path).length > 0
            ) {
              shouldInvalidateComponents = true;
            }
            if (
              !isDirectPageHtmlEdit &&
              (kind === "change" || kind === "add" || kind === "unlink")
            )
              recordEdit(path);
            if (isDirectPageHtmlEdit || inComponents) {
              if (!shouldClearAllBuildCaches) clearBuildScriptCaches(path);
            } else {
              shouldClearAllBuildCaches = true;
            }
          }
          // Invalidate input-content memoization once after pre writes. Script
          // result caching remains enabled and rechecks the actual dependency bytes.
          if (shouldClearAllBuildCaches) {
            clearBuildScriptCaches();
          }
          if (shouldInvalidateComponents || shouldClearAllBuildCaches) {
            invalidateComponentListCache();
          }
          // A page with a server-script plan renders component tags from its
          // scripts' output with the manifest of the component list it was
          // stored against (prompt 157, D6). When the list is invalidated by
          // a component input, every such page is rebuilt with the next one,
          // which re-stores it with the new manifest and reloads its open
          // tabs: a component used only in script output, which no page
          // depends on by name, still live-reloads. A cache clear (a watched
          // input or asset) can change a component only through its build
          // script, which may read that file and which only the manifest
          // build ran, so it counts when some component has one; otherwise
          // these pages stay as they are, like any page not depending on it.
          if (
            shouldInvalidateComponents ||
            (shouldClearAllBuildCaches && componentsHaveBuildScripts())
          ) {
            for (const page of mem.pagesWithServerScriptPlan())
              pages.add(resolve(page));
          }
          for (const path of paths) {
            const kind = batchChanges.get(path)!;
            invalidateRuntimeModule(path);
            const inPages = isSameOrInside(path, pagesRoot);
            const inComponents = componentRoots.some((root) =>
              isSameOrInside(path, root),
            );
            const extra =
              execWatchCoversPath(watchPaths, path) ||
              execWatchCoversPath(execPatterns, path);
            const dependents = mem.pagesDependentOnFile(path);
            for (const page of dependents) pages.add(resolve(page));
            // Component stylesheets inline their imports, so an imported file
            // reaches the pages of every component that imports it.
            for (const name of componentsImportingStylesheet(path)) {
              for (const page of mem.pagesThisComponentIsUsedOn(name))
                pages.add(resolve(page));
            }
            if (kind === "unlinkDir") {
              // The pages folder itself maps to the output root.
              if (inPages && path !== pagesRoot) {
                await deleteDistDir(path);
              }
              all = true;
            } else if (kind === "addDir" && inPages) {
              // An editor or pipeline can replace a directory atomically. Its
              // nested add events are not guaranteed on every filesystem, so
              // rescan on recreation instead of relying on them for recovery.
              staticAssetsInvalidated = true;
              all = true;
            } else if (inPages && path.endsWith(".html")) {
              if (kind === "unlink") {
                await removePage(path);
                removedPages.add(path);
                // A failure elsewhere retries the full build. The deletion
                // has already happened and must be announced only once.
                batchChanges.set(path, "removed");
                all = true;
              } else if (kind === "add" || kind === "removed") all = true;
              else pages.add(path);
            } else if (inPages && isInlineStylesheet(path)) {
              all = true;
            } else if (inComponents) {
              if (kind === "add") all = true;
              componentEdited = true;
              for (const page of mem.pagesThisComponentIsUsedOn(
                basename(path).split(".")[0].toLowerCase(),
              ))
                pages.add(resolve(page));
            } else if (extra && dependents.length === 0) {
              // External input or watched script with no known page dependencies:
              // conservatively rebuild pages, but never rerun unmatched exec entries.
              all = true;
            }
            if (
              inPages &&
              isStaticAssetPath(path) &&
              !isInlineStylesheet(path) &&
              kind !== "unlinkDir"
            ) {
              if (kind === "unlink") await deleteDistFile(path);
              else await copyReplicatePath(path, BascikConfig.directory.out);
              publish("asset-changed");
            }
          }
          // A page that failed during expansion is in no component index.
          if (componentEdited && !all)
            for (const page of mem.pagesWhoseLastBuildFailed())
              pages.add(resolve(page));
          // Nothing to compile from a removed pages folder, and a compile
          // that started before it went fails on it: the warning says so.
          if (pagesRootRemoval.isMissing()) return;
          try {
            if (staticAssetsInvalidated) await copyStaticAssets();
            if (all) await processAllPages();
            else if (pages.size) await processPageBatch([...pages]);
            else if (shouldInvalidateComponents) await checkComponentsLoad();
          } catch (error) {
            if (pagesRootRemoval.isMissing()) return;
            throw error;
          }
        },
        { onPageErrors: "throw" },
      ),
  });
  const onBoot = () => {
    booted = true;
    for (const [path, { since, kind }] of deferred)
      cycle.enqueue(path, since, kind);
    deferred.clear();
  };
  eventEmitter.once("boot-done", onBoot);
  const chokidar = await loadChokidar();
  const watchRoots = [
    ...new Set([
      pagesRoot,
      ...componentRoots,
      ...watchPaths.map(sourceWatchRoot),
      ...execPatterns.map(sourceWatchRoot),
    ]),
  ];
  const watcher = chokidar.watch(watchRoots, {
    ignoreInitial: true,
    followSymlinks: true,
    atomic: UNLINK_HOLD_MS,
    alwaysStat: true,
    ignored: createSourceWatchIgnore(watchRoots, [outRoot, privateRoot]),
  });
  const onWatchEvent = (kind: string, changed: string, stats?: Stats): void => {
    if (!["add", "change", "unlink", "unlinkDir", "addDir"].includes(kind))
      return;
    const path = resolve(changed);
    const owned =
      isSameOrInside(path, pagesRoot) ||
      componentRoots.some((root) => isSameOrInside(path, root));
    if (!owned && !execWatchCoversPath([...watchPaths, ...execPatterns], path))
      return;
    const enqueue = (since: number) => {
      if (!booted)
        deferred.set(path, { kind, since: deferred.get(path)?.since ?? since });
      else cycle.enqueue(path, since, kind);
    };
    clearTimeout(removedFolders.get(path));
    removedFolders.delete(path);
    if (kind === "change" || kind === "add") {
      void guard.write(path, stats, enqueue);
      return;
    }
    guard.cancel(path);
    // Folders arrive before their files. Group both sides of the atomic hold.
    const now = Date.now();
    if (kind === "unlinkDir") {
      removedFolders.set(
        path,
        setTimeout(() => {
          removedFolders.delete(path);
          enqueue(now);
        }, UNLINK_HOLD_MS),
      );
    } else enqueue(now);
  };
  watcher.on("all", onWatchEvent);
  registerShutdownHandler(
    watchForGonePages(
      (page) => onWatchEvent("unlink", page),
      (error) => console.error("[bascik] watch error:", error),
    ),
  );
  // `rm -rf src` (a folder above the pages folder), and putting it back,
  // can reach the watcher as no event at all: the folder coming back is
  // handled as if it had been re-created in place.
  registerShutdownHandler(
    pagesRootRemoval.poll(() => {
      if (!booted) return;
      onWatchEvent("addDir", pagesRoot);
    }),
  );
  // A folder watched again once it is readable (Linux): the watcher ignores
  // the files already in it, so a page or stylesheet written to it before
  // the new watch started is never reported. Rescan, as for the pages
  // folder coming back.
  const unreadableFolders = createUnreadableWatchFolders({
    onWatchedAgain: () => {
      onWatchEvent("addDir", pagesRoot);
    },
  });
  registerShutdownHandler(async () => {
    unreadableFolders.close();
    for (const timer of removedFolders.values()) clearTimeout(timer);
    guard.close();
    cycle.close();
    eventEmitter.removeListener("boot-done", onBoot);
    await watcher.close();
    await cycle.idle();
  });
  // Chokidar 6 reports scan failures as `error` events, and an `error` event
  // without a listener throws, so one listener stays for the watcher's life:
  // the first failure before `ready` rejects boot, every other one is reported.
  await new Promise<void>((resolveReady, reject) => {
    let settled = false;
    watcher.once("ready", () => {
      settled = true;
      resolveReady();
    });
    watcher.on("error", (error) => {
      // A folder it cannot read (Linux refuses to watch it) is warned about
      // once, as the page scan does, and does not fail boot.
      if (unreadableFolders.handle(watcher, error)) return;
      if (!settled) {
        settled = true;
        reject(error);
        return;
      }
      eventEmitter.emit("build-error", {
        code: "watch",
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });
  const compileInitialSources = (): Promise<void> =>
    pagesRootRemoval.compileAtBoot(async () => {
      await Promise.all([copyStaticAssets(), processAllPages()]);
    });
  if (bootCompile) {
    await bootCompile(compileInitialSources);
  } else {
    await compileInitialSources();
  }
};
