/**
 * What a reader may attach, which the server enforces. The page's chat-attach (src/pages/index.html)
 * says the same to the browser, and tests/file-limits.node.test.ts keeps
 * the two the same. Two small files a message.
 */
export const FILE_LIMITS = {
  maxFileBytes: 1024 * 1024,
  maxFiles: 2,
  maxTotalBytes: 2 * 1024 * 1024,
  types: [
    "image/png",
    "image/jpeg",
    "image/webp",
    "text/plain",
    "text/markdown",
    "application/pdf",
  ],
} as const;
