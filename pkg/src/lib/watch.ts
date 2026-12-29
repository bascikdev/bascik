import { existsSync, realpathSync, statSync } from "node:fs";
import type { Stats } from "node:fs";
import { relative, resolve } from "node:path";
import { isSameOrInside } from "./path-containment.ts";
import { fileURLToPath } from "node:url";
import type { FSWatcher } from "chokidar";
import { createEditQueue, createWriteGuard } from "./edit-queue.ts";
import { UNLINK_HOLD_MS } from "./edit-timing.ts";
import { loadChokidar } from "./dev-watcher.ts";
import { isComponentSourceFile } from "./components.ts";
import {
  pageProcessing,
  processEditedPages,
  type EditKind,
  processAllPages,
  processPagesDependentOnFile,
  processPagesImportingStylesheet,
  removePage,
  selectivelyProcessPages,
  selectivelyProcessPagesForWatchPath,
  stopPagePools,
} from "./processing.ts";
import {
  copyReplicatePath,
  copyStaticAssets,
  deleteDistDir,
  deleteDistFile,
} from "./file-system.ts";
import { watchForGonePages } from "./gone-pages.ts";
import { createPagesRootRemoval } from "./pages-root-removal.ts";
import { createUnreadableWatchFolders } from "./watch-permission.ts";
import { isInlineStylesheet, isStaticAssetPath } from "./asset-filter.ts";
import { clearBuildScriptCaches } from "./build-scripts.ts";
import { BascikConfig, shouldLog } from "./config.ts";
import { CONFIG_FILE_NAMES, findConfigFile } from "./config-file-names.ts";
import { eventEmitter, registerShutdownHandler } from "./events.ts";
import { apiRouteRegistry } from "./server-api.ts";
import { scriptRegistry } from "./script-registry.ts";
import { moduleGraph } from "./module-graph.ts";
import { getImportRoot } from "./import-root.ts";
import { watchSourceCycles } from "./watch-source.ts";
import { createSourceWatchIgnore, sourceWatchRoot } from "./watch-root.ts";
import { privateDirFor } from "./private-dir.ts";
import { execWatchCoversPath } from "./exec.ts";
import { coalesceRuns } from "./coalesced-run.ts";
import { publishFileRemoved } from "./compilation-events.ts";
import {
  isComponentLoadFailure,
  PageProcessingAggregateError,
  PageProcessingError,
} from "./page-diagnostics.ts";
import { locateBuildError } from "./build-error.ts";
import { elapsedMs, emitEvent, eventsRecorded } from "./event-stream.ts";
import {
  clearBootFailure,
  getBootFailure,
  setBootFailure,
} from "./boot-failure.ts";

/**
 * A Bascik error whose message already names the file and line prints as that message alone; the stack
 * of Bascik's own frames and the `[cause]` chain only buried it (audit 159 finding 48). Anything else
 * keeps the full object, since its stack is the only clue to where it came from.
 */
const isLocatedBascikError = (err: unknown): err is Error =>
  err instanceof Error &&
  (err.message.startsWith("[bascik]") ||
    (err as { located?: unknown }).located === true);

export interface WatchFilesOptions {
  bootCompile?: (compileInitialSources: () => Promise<void>) => Promise<void>;
}

const logInfo = (message: string): void => {
  if (shouldLog(BascikConfig.logging?.level, "info")) console.log(message);
};

/** A script file a page can read from source: TypeScript or a Node module. */
const isPageScriptSource = (path: string): boolean =>
  /\.(?:[cm]?ts|mjs|cjs)$/i.test(path) &&
  !/\.d\.[cm]?ts$/i.test(path) &&
  !/\.(?:test|spec)\.[a-z]+$/i.test(path);

export const watchFiles = async (options: WatchFilesOptions = {}) => {
  if (BascikConfig.isBuild) {
    try {
      await Promise.all([copyStaticAssets(), processAllPages()]);
    } catch (error) {
      // Promise.all rejects on the first failure, and the CLI exits right
      // after. When the asset copy fails first, page processing is still
      // running, and its workers may still be loading the compiler, which
      // can abort Node 24 at exit. Stopping them first waits until they have
      // loaded; a failure to stop must not replace the build's error.
      await stopPagePools().catch(() => {});
      throw error;
    }
    return;
  }

  // `rm -rf src/pages` while the dev server runs: said once, its rebuilds
  // skipped, and the pages picked up again when the folder comes back.
  const pagesRootRemoval = createPagesRootRemoval();
  const pagesRoot = pagesRootRemoval.root;
  const pagesRootIsMissing = pagesRootRemoval.isMissing;

  const onWatchError = (err: unknown) => {
    // A rebuild that started before the folder went, and every one after,
    // fails on the missing folder: the warning above says it once.
    if (pagesRootIsMissing()) return;
    if (isLocatedBascikError(err)) console.error(err.message);
    // A page that failed on save (a half-written file with no <body>, say)
    // reads as it does at boot and in a build: the page and the reason.
    else if (err instanceof PageProcessingError)
      console.error(new PageProcessingAggregateError([err]).message);
    else console.error("[bascik] watch error:", err);
  };
  const recordBootFailure = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error));
    setBootFailure({
      message: error instanceof Error ? error.message : String(error),
      ...(locateBuildError(error) ?? {}),
    });
  };
  // No page compiled at boot, so the dependency graph knows no page that uses
  // the edited component: compile them all, and keep the failure (with its
  // new message) while the components still do not load.
  const recoverFromBootFailure = async (): Promise<void> => {
    try {
      await processAllPages();
      clearBootFailure();
    } catch (error) {
      if (!isComponentLoadFailure(error)) throw error;
      recordBootFailure(error);
    }
  };
  // Adding, deleting or renaming many files at once (a git checkout, an
  // unzip, a script writing pages) fires one watcher event per file, and
  // each of these events rebuilds every page. Run one rebuild at a time and
  // fold the events that arrive meanwhile into one more rebuild after it;
  // overlapping rebuilds of a large site ran out of file handles and memory.
  const rebuildAllPages = coalesceRuns(
    async () => (pagesRootIsMissing() ? undefined : processAllPages()),
    onWatchError,
  );
  // Request-time modules (`src=` server scripts, their helpers, API routes)
  // are imported by the runtime registry, not by the build, so the page
  // dependency graph knows nothing about them. Any file event under a watched
  // source root therefore advances the runtime identity first; the registry
  // ignores identities neither it nor the dev module graph has seen, so this
  // costs nothing for other files. When the edited file is a helper, the graph
  // also advances every entry that transitively imports it; those entries are
  // named in the log so the author can see what reloads.
  const toRelative = (path: string): string =>
    relative(process.cwd(), path).replace(/\\/g, "/");
  const invalidateRuntimeModule = (path: string): void => {
    if (!scriptRegistry.invalidate(path)) return;
    const changed = toRelative(path);
    const dependents: string[] = [];
    for (const key of scriptRegistry.lastInvalidated()) {
      if (!key.startsWith("file:")) continue;
      let advancedPath: string;
      try {
        advancedPath = fileURLToPath(key);
      } catch {
        continue;
      }
      const rel = toRelative(advancedPath);
      if (rel !== changed) dependents.push(rel);
    }
    dependents.sort();
    logInfo(
      dependents.length
        ? `[bascik] module invalidated: ${changed} (reloads ${dependents.join(", ")})`
        : `[bascik] module invalidated: ${changed}`,
    );
  };
  /** A folder's realpath, as the module graph records its files (macOS
      puts /tmp under /private/tmp), or the path itself when it is missing. */
  const realpathOrSelf = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const chokidar = await loadChokidar();
  // A change made while the boot compile runs is recorded and handled by the
  // one rebuild after it: its `rebuild` event waits for that (see `rebuilt`).
  heldRebuilds = [];
  const watchers: FSWatcher[] = [];
  // Chokidar 6 reports scan and watch failures (an unreadable folder, EMFILE)
  // as `error` events, and an `error` event without a listener throws, which
  // would end the dev server. Every watcher logs them unless it brings its own.
  // A folder the watcher cannot read (Linux refuses to watch it) gets the
  // same one warning as the page scan, and does not fail boot. Once it is
  // watched again, the page watchers below rebuild from it.
  let onFolderWatchedAgain: (folder: string) => void = () => {};
  const unreadableFolders = createUnreadableWatchFolders({
    onWatchedAgain: (folder) => onFolderWatchedAgain(folder),
  });
  // Each watcher's first scan, done once it emits `ready`. Until then a file
  // written in a folder it has not reached yet is taken as already there and
  // never reported. `watchFiles` returns, and so the dev server says it is
  // ready, only once every watcher has finished its first scan.
  const scansDone: Promise<void>[] = [];
  const w = <T extends FSWatcher>(
    watcher: T,
    onError: (error: unknown) => void = onWatchError,
  ) => {
    watchers.push(watcher);
    scansDone.push(
      new Promise<void>((done) => watcher.on("ready", () => done())),
    );
    watcher.on("error", (error: unknown) => {
      if (!unreadableFolders.handle(watcher, error)) onError(error);
    });
    return watcher;
  };
  registerShutdownHandler(() => {
    unreadableFolders.close();
    return Promise.all(watchers.map((watcher) => watcher.close())).then(
      () => {},
    );
  });

  const watchOptions: NonNullable<Parameters<typeof chokidar.watch>[1]> = {
    atomic: UNLINK_HOLD_MS,
    alwaysStat: true,
    followSymlinks: false,
    persistent: !BascikConfig.isBuild,
  };
  let compileInitialSources: (() => Promise<void>) | undefined;
  // The boot compile runs last, once every watcher below is armed (see
  // `scansDone` above, and the end of this function).
  let bootCompile: () => Promise<void>;

  // When exec entries watch sources, one observer owns compilation and exec
  // selection. Independent observers would race and duplicate the same edit.
  if (BascikConfig.pipeline?.exec?.some((entry) => !!entry.watch)) {
    bootCompile = () =>
      watchSourceCycles(invalidateRuntimeModule, options.bootCompile);
  } else {
    let initialScanDone = false;
    // `rm -rf src` (a folder above the pages folder), and putting it back,
    // can reach these watchers as no event at all.
    registerShutdownHandler(
      pagesRootRemoval.poll(() => {
        copyStaticAssets()
          .then(() => eventEmitter.emit("asset-changed"))
          .catch(onWatchError);
        void rebuildAllPages();
      }),
    );
    // Chokidar's `ready` fires before the boot compile ends. A page added or
    // removed in between is missing from (or stale in) the boot compile's
    // page list, and an inline stylesheet edited in between may have been
    // read before the edit, so these are recorded and handled once, through
    // the coalesced rebuild, when the boot compile is done; a rebuild started
    // alongside the boot compile would race it.
    let pagesWatcherReady = false;
    let rebuildAfterBoot = false;
    const pagesRemovedDuringBoot = new Set<string>();
    const rebuildAllPagesOnceBooted = (): Promise<void> => {
      if (initialScanDone) return rebuildAllPages();
      rebuildAfterBoot = true;
      return Promise.resolve();
    };
    // A folder the watchers could not watch (Linux) is watched again once it
    // is readable, but the asset and components watchers ignore the files
    // already in it, and a page or stylesheet written to it before the new
    // watch started is reported by none of them: rescan, as for `addDir`.
    onFolderWatchedAgain = () => {
      if (pagesRootIsMissing()) return;
      if (!initialScanDone) {
        rebuildAfterBoot = true;
        return;
      }
      copyStaticAssets()
        .then(() => eventEmitter.emit("asset-changed"))
        .catch(onWatchError);
      void rebuildAllPages();
    };
    const handleUnlinkDir = (path: string): void => {
      // Both watchers see the pages folder itself go. Its pages and files
      // each get their own unlink, which clears their output; the folder
      // maps to the output root, which must not be deleted.
      if (resolve(path) === pagesRoot) {
        pagesRootIsMissing();
        return;
      }
      deleteDistDir(path)
        .then(async () => {
          // When a directory is removed and immediately recreated, a delayed
          // unlinkDir can land after the new directory and its files already
          // exist on disk. Rescan static assets so the recreated files are not
          // left missing in dist/.
          if (initialScanDone && existsSync(path)) {
            await copyStaticAssets();
            eventEmitter.emit("asset-changed");
          }
        })
        .catch(onWatchError);
    };

    // A script source in the pages directory that is never published (a
    // page's `<script src="name.ts">`, a build, routes, server or stream
    // script's `.ts` / `.mjs` src) reaches the pages that read it, as a
    // component's companion does: they are recompiled and reloaded.
    const isUnpublishedScriptSource = (path: string): boolean =>
      isPageScriptSource(path) && !isStaticAssetPath(path);
    const onPageScriptSource = async (path: string): Promise<void> => {
      invalidateRuntimeModule(path);
      if (BascikConfig.isBuild) return;
      clearBuildScriptCaches(path);
      await processPagesDependentOnFile(path);
    };

    // Single saves keep their selective handlers. Several related edits
    // share a page pass, so a component and its companions compile once.
    type Save = (path: string, waitMs: number) => Promise<void>;
    const saves = createEditQueue<{ run: Save; kind: EditKind }>(
      async (batch, waitMs) => {
        const paths = [...batch.keys()];
        const startedAt = performance.now();
        if (batch.size === 1) return batch.get(paths[0])!.run(paths[0], waitMs);
        try {
          for (const path of paths) {
            clearBuildScriptCaches(path);
            invalidateRuntimeModule(path);
          }
          if (getBootFailure()) await recoverFromBootFailure();
          else await processEditedPages(batch, rebuildAllPages);
          for (const [path, item] of batch)
            if (item.kind === "extra")
              eventEmitter.emit("watch-path-processed", { path });
        } catch (error) {
          onWatchError(error);
        } finally {
          rebuilt(paths, startedAt, waitMs);
        }
      },
    );
    registerShutdownHandler(async () => {
      saves.close();
      await saves.idle();
    });
    const observer = () => {
      const guard = createWriteGuard();
      registerShutdownHandler(guard.close);
      return {
        save:
          (run: Save, kind: EditKind | "asset" = "add") =>
          (path: string, stats?: Stats) => {
            // The initial listing belongs to boot. Events without a file
            // snapshot cannot be checked for a write in progress.
            if (!initialScanDone || !stats) return run(path, 0);
            return guard.write(path, stats, (since) => {
              if (kind === "asset") return run(path, Date.now() - since);
              return saves.enqueue(path, { run, kind }, since);
            });
          },
        remove: (path: string) => {
          guard.cancel(path);
          saves.cancel(path);
        },
      };
    };
    const assets = observer();
    const pages = observer();
    const components = observer();
    // A slow copy must not finish after a later copy or deletion. Keep
    // independent files parallel and forget each path as soon as it drains.
    const writing = new Map<string, Promise<void>>();
    const changeAsset = (path: string, waitMs: number, remove = false) => {
      const since = Date.now();
      const script = isUnpublishedScriptSource(path);
      const inline = isInlineStylesheet(path);
      const previous = writing.get(path);
      const apply = async () => {
        if (previous) await previous;
        waitMs += Date.now() - since;
        const startedAt = performance.now();
        try {
          if (script) await onPageScriptSource(path);
          else if (inline) await rebuildAllPagesOnceBooted();
          else {
            if (remove) await deleteDistFile(path);
            else await copyReplicatePath(path, BascikConfig.directory.out);
            await processPagesImportingStylesheet(path);
            if (!remove) eventEmitter.emit("asset-changed");
          }
        } catch (err) {
          onWatchError(err);
        } finally {
          rebuilt(path, startedAt, waitMs);
        }
      };
      if (script || inline) return apply();
      const operation = apply().finally(() => {
        if (writing.get(path) === operation) writing.delete(path);
      });
      writing.set(path, operation);
      return operation;
    };
    const updateAsset = assets.save(changeAsset, "asset");

    w(
      chokidar
        .watch([BascikConfig.directory.pages], {
          ...watchOptions,
          ignored: (path: string, stats?: Stats): boolean =>
            !!(
              stats?.isFile() &&
              !isInlineStylesheet(path) &&
              !isStaticAssetPath(path) &&
              !isPageScriptSource(path)
            ),
          ignoreInitial: true,
          persistent: !BascikConfig.isBuild,
        })
        .on("add", updateAsset)
        .on("change", updateAsset)
        .on("unlink", (path) => {
          assets.remove(path);
          return changeAsset(path, 0, true);
        })
        .on("unlinkDir", handleUnlinkDir)
        .on("addDir", () => {
          if (!initialScanDone || pagesRootIsMissing()) return;
          // An editor or test can replace a directory faster than Chokidar emits
          // unlinkDir, or create nested subdirectories before their file watches
          // attach. Always rescan static assets when a directory appears after boot.
          copyStaticAssets()
            .then(() => eventEmitter.emit("asset-changed"))
            .catch(onWatchError);
        }),
    );

    // Transpile pages as they change
    compileInitialSources = async (): Promise<void> => {
      await pagesRootRemoval.compileAtBoot(async () => {
        await Promise.all([copyStaticAssets(), processAllPages()]);
      });
      initialScanDone = true;
      if (!rebuildAfterBoot && pagesRemovedDuringBoot.size === 0) return;
      // The boot compile may have stored a removed page after its removal.
      for (const path of pagesRemovedDuringBoot) await removePage(path);
      const removed = [...pagesRemovedDuringBoot];
      pagesRemovedDuringBoot.clear();
      rebuildAfterBoot = false;
      await rebuildAllPages();
      removed.forEach(publishFileRemoved);
    };
    const onPageUnlink = (path: string): void => {
      pages.remove(path);
      clearBuildScriptCaches(path);
      const bootRunning = !initialScanDone;
      if (bootRunning) pagesRemovedDuringBoot.add(path);
      const startedAt = performance.now();
      void removePage(path)
        .then(async () => {
          if (bootRunning) return;
          await rebuildAllPages();
          publishFileRemoved(path);
        })
        .catch(onWatchError)
        .finally(() => rebuilt(path, startedAt));
    };
    registerShutdownHandler(watchForGonePages(onPageUnlink, onWatchError));
    await new Promise<void>((resolve, reject) => {
      // A failure before `ready` rejects boot; later ones are logged.
      let ready = false;
      w(
        chokidar
          .watch([BascikConfig.directory.pages], {
            ...watchOptions,
            // only watch html files
            ignored: (path: string, stats?: Stats): boolean =>
              !!(stats?.isFile() && !path.endsWith(".html")),
            persistent: !BascikConfig.isBuild,
          })
          .on(
            "add",
            pages.save(async (path, waitMs) => {
              // A page replaced by delete and create (an editor, a checkout)
              // arrives as unlink then add: its old content may be memoized.
              if (pagesWatcherReady) clearBuildScriptCaches(path);
              if (initialScanDone) {
                const startedAt = performance.now();
                await rebuildAllPages().finally(() =>
                  rebuilt(path, startedAt, waitMs),
                );
              }
              // Before `ready` an add is the initial scan, which the boot
              // compile already covers.
              else if (pagesWatcherReady) rebuildAfterBoot = true;
            }),
          )
          .on(
            "change",
            pages.save(async (path, waitMs) => {
              // A build script that reads BASCIK_PAGE_FILE folds the page's
              // content into its cache key through the build-script content
              // memo, so the edited page's memoized content must go first.
              clearBuildScriptCaches(path);
              const startedAt = performance.now();
              await pageProcessing(path)
                .catch(onWatchError)
                .finally(() => rebuilt(path, startedAt, waitMs));
            }, "page"),
          )
          .on("unlink", onPageUnlink)
          .on("unlinkDir", (path: string, _stats?: Stats) =>
            handleUnlinkDir(path),
          )
          .on("ready", () => {
            ready = true;
            pagesWatcherReady = true;
            resolve();
          }),
        (error) => {
          if (ready) onWatchError(error);
          else {
            ready = true;
            reject(error);
          }
        },
      );
    });

    // Transpile pages if components change. Every configured root is watched;
    // symlinks are followed here (and only here) so a linked shared directory
    // inside a root triggers rebuilds. Chokidar reports link paths, which is
    // what selectivelyProcessPages expects. The watcher is armed before the
    // boot compile, as the pages watcher is: a component written while the
    // boot compile runs may have been read before the write, so it is
    // recorded and handled by the one rebuild after the boot compile.
    w(
      chokidar
        .watch([...BascikConfig.directory.components], {
          ...watchOptions,
          followSymlinks: true,
          ignored: (path: string, stats?: Stats): boolean => {
            return !!(stats?.isFile() && !isComponentSourceFile(path));
          },
          ignoreInitial: true,
          persistent: !BascikConfig.isBuild,
        })
        // If you add a component, how will we know what pages to update unless we go and look
        .on(
          "add",
          components.save(async (path, waitMs) => {
            const startedAt = performance.now();
            invalidateRuntimeModule(path);
            try {
              clearBuildScriptCaches(path);
              await rebuildAllPagesOnceBooted();
            } catch (err) {
              onWatchError(err);
            } finally {
              rebuilt(path, startedAt, waitMs);
            }
          }),
        )
        // For changes and deletion of components we can be selective
        .on(
          "change",
          components.save(async (path, waitMs) => {
            const startedAt = performance.now();
            invalidateRuntimeModule(path);
            try {
              clearBuildScriptCaches(path);
              if (!initialScanDone) rebuildAfterBoot = true;
              else if (getBootFailure()) await recoverFromBootFailure();
              else await selectivelyProcessPages(path);
            } catch (err) {
              onWatchError(err);
            } finally {
              rebuilt(path, startedAt, waitMs);
            }
          }, "component"),
        )
        .on("unlink", async (path) => {
          components.remove(path);
          const startedAt = performance.now();
          invalidateRuntimeModule(path);
          try {
            clearBuildScriptCaches(path);
            if (!initialScanDone) rebuildAfterBoot = true;
            else if (getBootFailure()) await recoverFromBootFailure();
            else await selectivelyProcessPages(path);
          } catch (err) {
            onWatchError(err);
          } finally {
            rebuilt(path, startedAt);
          }
        }),
    );

    bootCompile = async (): Promise<void> => {
      try {
        if (compileInitialSources && options.bootCompile) {
          await options.bootCompile(compileInitialSources);
        } else if (compileInitialSources) {
          await compileInitialSources();
        }
      } catch (error) {
        // A component that does not compile used to end `bascik` with exit
        // code 1, before the components watcher above existed, so fixing the
        // file did nothing (audit 159 finding 43). The dev server stays up:
        // the error is printed once, page requests get the boot page with the
        // overlay, and the next component edit rebuilds every page. Any other
        // boot failure (a missing pages directory) still ends the process.
        if (!isComponentLoadFailure(error)) throw error;
        recordBootFailure(error);
        initialScanDone = true;
        // A component saved while the failing boot compile ran may be the fix.
        if (rebuildAfterBoot) {
          rebuildAfterBoot = false;
          await recoverFromBootFailure().catch(onWatchError);
        }
      }
    };

    // Compilation watches are independent of exec.watch and exec completion.
    const watchPaths = BascikConfig.pipeline?.watchPaths ?? [];
    if (!BascikConfig.isBuild && watchPaths.length) {
      // Chokidar (since 4) does not expand globs: watch each glob's folder, then keep
      // only the files a pattern matches.
      const extra = observer();
      const onWatchPathEvent = async (path: string, waitMs = 0) => {
        if (!execWatchCoversPath(watchPaths, path)) return;
        const startedAt = performance.now();
        try {
          // A helper here may be imported at request time (an API route, a
          // src= server script): those reload too, not only the pages.
          invalidateRuntimeModule(path);
          clearBuildScriptCaches(path);
          // During the boot compile no page is known to read the file yet:
          // the one rebuild after the boot compile covers it.
          if (!initialScanDone) {
            rebuildAfterBoot = true;
            return;
          }
          await selectivelyProcessPagesForWatchPath(path);
          eventEmitter.emit("watch-path-processed", { path });
        } catch (err) {
          onWatchError(err);
        } finally {
          rebuilt(path, startedAt, waitMs);
        }
      };
      const saveExtra = extra.save(onWatchPathEvent, "extra");
      const onSave = (path: string, stats?: Stats) => {
        if (execWatchCoversPath(watchPaths, path))
          return saveExtra(path, stats);
      };
      const watchPathRoots = [...new Set(watchPaths.map(sourceWatchRoot))];
      const outRoot = resolve(process.cwd(), BascikConfig.directory.out);
      w(
        chokidar
          .watch(watchPathRoots, {
            ...watchOptions,
            // Output writes are never source edits, and a root-level glob
            // must not walk node_modules or .git (watch-root.ts).
            ignored: createSourceWatchIgnore(watchPathRoots, [
              outRoot,
              privateDirFor(outRoot),
            ]),
            ignoreInitial: true,
            persistent: true,
          })
          .on("add", onSave)
          .on("change", onSave)
          .on("unlink", (path) => {
            if (execWatchCoversPath(watchPaths, path)) extra.remove(path);
            return onWatchPathEvent(path);
          }),
      );
    }
  }

  // Import-root watching only invalidates request-time modules. Build-time
  // helpers must be covered by directory.* or pipeline.watchPaths to compile.
  const importRoot = getImportRoot();
  if (!BascikConfig.isBuild && existsSync(importRoot)) {
    const pagesDir = resolve(process.cwd(), BascikConfig.directory.pages);
    const componentRoots = BascikConfig.directory.components.map((root) =>
      resolve(process.cwd(), root),
    );
    // Source watchers own these trees. Stylesheets need no runtime module
    // invalidation; their compilation watches are configured independently.
    const isOwnedByOtherWatcher = (path: string): boolean => {
      const resolvedPath = resolve(process.cwd(), path);
      return (
        isSameOrInside(resolvedPath, pagesDir) ||
        componentRoots.some((root) => isSameOrInside(resolvedPath, root)) ||
        isInlineStylesheet(path)
      );
    };
    w(
      chokidar
        .watch([importRoot], {
          ...watchOptions,
          ignored: (path: string): boolean => isOwnedByOtherWatcher(path),
          ignoreInitial: true,
          persistent: true,
        })
        .on("add", async (path) => {
          try {
            invalidateRuntimeModule(path);
          } catch (err) {
            onWatchError(err);
          }
        })
        .on("change", async (path) => {
          try {
            invalidateRuntimeModule(path);
          } catch (err) {
            onWatchError(err);
          }
        })
        .on("unlink", async (path) => {
          try {
            invalidateRuntimeModule(path);
          } catch (err) {
            onWatchError(err);
          }
        }),
    );
  }

  // Request-time helpers no other watcher covers: a module an API route or
  // a server script imports from anywhere the dev module graph tracks (the
  // project, the import root, a component root, a pipeline.watchPaths
  // folder), such as a root-level lib/. Each is watched by itself once the
  // graph first records it, so editing it reloads the routes that import it,
  // as with a helper under the import root. O(1) per newly imported file.
  if (!BascikConfig.isBuild) {
    const apiRoot = resolve(
      process.cwd(),
      BascikConfig.directory?.api ?? "src/api",
    );
    const helperOut = resolve(process.cwd(), BascikConfig.directory.out);
    // Folders another watcher owns, and generated output, which is never a
    // source to watch.
    const covered = [
      helperOut,
      privateDirFor(helperOut),
      resolve(process.cwd(), BascikConfig.directory.pages),
      ...BascikConfig.directory.components.map((root) =>
        resolve(process.cwd(), root),
      ),
      importRoot,
      apiRoot,
      ...(BascikConfig.pipeline?.watchPaths ?? []).map((pattern) =>
        resolve(process.cwd(), sourceWatchRoot(pattern)),
      ),
    ].map(realpathOrSelf);
    // Chokidar starts watching an added file a moment later (it stats it
    // first), and an edit in that moment would never be reported. So the
    // file's modified time is noted when the graph first sees it, and the
    // watcher's own "add" (it reports each file once it watches it) compares:
    // a different time means the file was edited in between.
    const seenAt = new Map<string, number>();
    const modifiedAt = (path: string): number | undefined => {
      try {
        return statSync(path).mtimeMs;
      } catch {
        return undefined;
      }
    };
    const helperWatcher = chokidar
      .watch([], { ...watchOptions, ignoreInitial: false, persistent: true })
      .on("add", (path) => {
        const before = seenAt.get(path);
        seenAt.delete(path);
        if (before === undefined || modifiedAt(path) === before) return;
        try {
          invalidateRuntimeModule(path);
        } catch (err) {
          onWatchError(err);
        }
      })
      .on("change", (path) => {
        try {
          invalidateRuntimeModule(path);
        } catch (err) {
          onWatchError(err);
        }
      })
      .on("unlink", (path) => {
        try {
          invalidateRuntimeModule(path);
        } catch (err) {
          onWatchError(err);
        }
      });
    w(helperWatcher);
    const watchHelper = (key: string): void => {
      if (!key.startsWith("file:")) return;
      const url = new URL(key);
      url.search = "";
      url.hash = "";
      const path = fileURLToPath(url);
      if (covered.some((root) => isSameOrInside(path, root))) return;
      const at = modifiedAt(path);
      if (at !== undefined) seenAt.set(path, at);
      helperWatcher.add(path);
    };
    for (const key of moduleGraph.keys()) watchHelper(key);
    const stop = moduleGraph.onNewKey(watchHelper);
    registerShutdownHandler(stop);
  }

  // Watch the API routes directory in dev mode, whether or not it exists
  // yet: chokidar reports a watched path that appears later, so a folder
  // created after `bascik` starts registers its routes on the first add
  // instead of 404ing until a restart.
  const apiDir = BascikConfig.directory?.api ?? "src/api";
  if (!BascikConfig.isBuild) {
    w(
      chokidar
        .watch([apiDir], {
          ...watchOptions,
          ignoreInitial: true,
          persistent: true,
        })
        .on("add", async (path) => {
          try {
            await apiRouteRegistry.invalidateFile(path);
            logInfo(
              `[bascik] api route add: ${relative(process.cwd(), path).replace(/\\/g, "/")}`,
            );
            eventEmitter.emit("api-route-changed", { path, type: "add" });
          } catch (err) {
            onWatchError(err);
          }
        })
        .on("change", async (path) => {
          try {
            await apiRouteRegistry.invalidateFile(path);
            logInfo(
              `[bascik] api route change: ${relative(process.cwd(), path).replace(/\\/g, "/")}`,
            );
            eventEmitter.emit("api-route-changed", { path, type: "change" });
          } catch (err) {
            onWatchError(err);
          }
        })
        .on("unlink", async (path) => {
          try {
            await apiRouteRegistry.invalidateFile(path);
            logInfo(
              `[bascik] api route unlink: ${relative(process.cwd(), path).replace(/\\/g, "/")}`,
            );
            eventEmitter.emit("api-route-changed", { path, type: "unlink" });
          } catch (err) {
            onWatchError(err);
          }
        }),
    );
  }

  // Watch the config file to print a restart hint when it is modified: every
  // root config name the loader discovers (shared with config.ts so the lists
  // cannot drift), plus an explicit `--config <path>` when one was passed.
  const explicitConfig = findConfigFile();
  const configCandidates: string[] = [
    ...CONFIG_FILE_NAMES,
    ...(explicitConfig.explicit && explicitConfig.path
      ? [explicitConfig.path]
      : []),
  ];
  if (!BascikConfig.isBuild && !process.env.VITEST) {
    w(
      chokidar
        .watch(configCandidates, {
          ...watchOptions,
          ignoreInitial: true,
        })
        .on("change", (cfgPath) => {
          console.log(
            `\n[bascik] Config file changed: ${cfgPath}. Restart the server to apply configuration changes.`,
          );
        }),
    );
  }

  // Every watcher has finished its first scan before the boot compile reads
  // a file. Also a precaution: on macOS, Node runs a process's folder watches
  // through one FSEvents stream and restarts it whenever a watch is added,
  // and a change made during a restart may be lost (not proven). Adding every
  // watch first, before the dev server says it is ready, keeps those
  // restarts out of the time in which anyone edits.
  try {
    await Promise.all(scansDone);
    await bootCompile();
  } finally {
    const held = heldRebuilds ?? [];
    heldRebuilds = null;
    for (const { path, startedAt, waitMs } of held)
      rebuilt(path, startedAt, waitMs);
  }
};

/**
 * `rebuild` events of changes made while `watchFiles` boots. Such a change is
 * only recorded (the dependency graph does not know its pages yet) and its
 * work is the one rebuild after the boot compile, so its event is sent when
 * boot ends, not when its handler returns. Null once boot is over.
 */
let heldRebuilds:
  { path: string | string[]; startedAt: number; waitMs: number }[] | null =
  null;

/**
 * Record a `rebuild` event (event-stream.ts): the work a change to `path`
 * started has ended, `startedAt` (performance.now()) ago, whether or not it
 * failed. A failure is its own `error` event.
 */
const rebuilt = (
  path: string | string[],
  startedAt: number,
  waitMs = 0,
): void => {
  if (!eventsRecorded()) return;
  if (heldRebuilds !== null) {
    heldRebuilds.push({ path, startedAt, waitMs });
    return;
  }
  emitEvent({
    kind: "rebuild",
    files: [path]
      .flat()
      .map((file) => relative(process.cwd(), file).replace(/\\/g, "/")),
    waitMs,
    ms: elapsedMs(startedAt),
  });
};
