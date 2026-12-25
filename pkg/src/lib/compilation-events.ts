import { AsyncLocalStorage } from "node:async_hooks";
import { eventEmitter } from "./events.ts";
import type { PublishCompilation } from "./source-cycle.ts";

export type CompilationPageErrorPolicy = "throw" | "publish";

type CompilationPublisherStore = {
  publish: PublishCompilation;
  writes: Promise<void>[];
  onPageErrors: CompilationPageErrorPolicy;
  active: boolean;
};

const publisher = new AsyncLocalStorage<CompilationPublisherStore>();

const readCompilationPublisher = (
  store: CompilationPublisherStore | undefined = publisher.getStore(),
): CompilationPublisherStore | undefined => (store?.active ? store : undefined);

export const withCompilationPublisher = <T>(
  publish: PublishCompilation,
  work: () => Promise<T>,
  options: { onPageErrors?: CompilationPageErrorPolicy } = {},
): Promise<T> => {
  const store: CompilationPublisherStore = {
    publish,
    writes: [],
    onPageErrors: options.onPageErrors ?? "throw",
    active: true,
  };
  return publisher.run(store, async () => {
    try {
      const result = await Promise.allSettled([work()]);
      const writes = await Promise.allSettled(store.writes);
      const errors = [...result, ...writes].filter(
        (result) => result.status === "rejected",
      );
      // One failure is rethrown as it is, so the CLI prints its own located
      // [bascik] message with no `Error:` prefix; several are joined by
      // message (audit 159 findings 38 and 49).
      if (errors.length === 1) throw errors[0].reason;
      if (errors.length)
        throw new AggregateError(
          errors.map((result) => result.reason),
          errors
            .map(({ reason }) =>
              reason instanceof Error ? reason.message : String(reason),
            )
            .join("\n"),
        );
      const completed = result[0];
      if (completed.status === "rejected") throw completed.reason;
      return completed.value;
    } finally {
      store.active = false;
    }
  });
};

/** Observe immediately; a lifecycle scope joins writes before starting post. */
export const trackCompilationWrite = (write: Promise<void>): void => {
  readCompilationPublisher()?.writes.push(write);
  void write.catch(() => undefined);
};
export const hasCompilationPublisher = (): boolean =>
  !!readCompilationPublisher();
export const getCompilationPageErrorPolicy = ():
  CompilationPageErrorPolicy | undefined =>
  readCompilationPublisher()?.onPageErrors;

/** Whether the job behind a held `transpiled` publication is still the newest for its page. */
const heldPublicationIsCurrent = new WeakMap<object, () => boolean>();

/**
 * Sends the reload for a stored page, or hands it to the compilation that
 * holds its publications until it ends (the dev boot, an exec source cycle).
 * `isCurrent` says whether the publishing job is still the newest for the
 * page: a held reload is sent only while it is (see
 * {@link isHeldPublicationCurrent}), so it never announces older content
 * after a newer save or delete was reported.
 */
export const publishTranspiled = (
  payload: { relativePagePath: string },
  isCurrent?: () => boolean,
): void => {
  const store = readCompilationPublisher();
  if (store) {
    if (isCurrent) heldPublicationIsCurrent.set(payload, isCurrent);
    store.publish("transpiled", payload);
  } else eventEmitter.emit("transpiled", payload);
};

/**
 * Says that a build of a page's source file has ended well, so that a tab
 * looks whether the error it shows still stands. Sent for every such build,
 * not only when an error was forgotten: a cycle that fails drops what it held,
 * and the next one says it again.
 */
export const publishFileBuilt = (): void => {
  const store = readCompilationPublisher();
  if (store) store.publish("file-built");
  else eventEmitter.emit("file-built");
};

/**
 * Says that a page's file was deleted and the pages were built again since:
 * the file's error ended with it, so a tab that shows it reloads.
 */
export const publishFileRemoved = (pagePath: string): void => {
  const store = readCompilationPublisher();
  if (store) store.publish("file-removed", pagePath);
  else eventEmitter.emit("file-removed", pagePath);
};

/**
 * Whether a publication held until its compilation ended is still to be
 * sent: false once a newer job has claimed the page a held reload announces,
 * whose own reload follows when it stores.
 */
export const isHeldPublicationCurrent = (payload: unknown): boolean =>
  typeof payload !== "object" ||
  payload === null ||
  (heldPublicationIsCurrent.get(payload)?.() ?? true);
