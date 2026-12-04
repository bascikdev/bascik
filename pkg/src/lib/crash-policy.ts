/**
 * @module crash-policy
 *
 * What a running server does with an unhandled promise rejection
 * (`onUnhandledRejection`). Kept apart from `crash-net.ts`, and importing
 * nothing, so `server.ts` can set it without pulling the crash net's output
 * handling into the production server's module graph.
 */

/** What a running server does with an unhandled rejection. */
export type UnhandledRejectionPolicy =
  "exit" | "log" | ((reason: unknown) => void | Promise<void>);

let rejectionPolicy: UnhandledRejectionPolicy = "exit";

/** Called by `startServer` with `onUnhandledRejection` from the config. */
export const setUnhandledRejectionPolicy = (
  policy: UnhandledRejectionPolicy | undefined,
): void => {
  rejectionPolicy = policy ?? "exit";
};

/** The policy the crash net applies to the next unhandled rejection. */
export const getUnhandledRejectionPolicy = (): UnhandledRejectionPolicy =>
  rejectionPolicy;
