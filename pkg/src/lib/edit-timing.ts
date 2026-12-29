// Keep a replacement a change, including editors that move the old file away.
export const UNLINK_HOLD_MS = 100;
// A truncate can precede the data by several writes. A new event ends this wait.
export const EMPTY_MS = 320;
// A moving file gets one more look after chokidar's 50 ms trailing change.
export const MOVING_MS = 60;
// A component, its stylesheet and its script fit in the shortest gather.
// Double the quiet time for larger groups, capped below two 60 Hz frames.
export const SMALL_BATCH = 3;
export const QUIET_MS = 6;
export const MAX_QUIET_MS = 24;
export const MAX_GATHER_MS = 150;
// A short-lived failure can be mended by the trailing save and its build.
export const ERROR_GRACE_MS = 150;
