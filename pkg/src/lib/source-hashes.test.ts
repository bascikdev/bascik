import { createHash } from "node:crypto";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  sourceHashes: false,
  isBuild: false,
  isProdServer: false,
}));
vi.mock("./config.ts", () => ({ BascikConfig: config }));

import { newSourceHashes, recordSourceHash } from "./source-hashes.ts";

const bytes = Buffer.from("<article><h2>Shipping Small Changes</h2></article>");
const sha256 = createHash("sha256").update(bytes).digest("hex");

beforeEach(() => {
  config.sourceHashes = false;
  config.isBuild = false;
  config.isProdServer = false;
});

it("records nothing unless the setting is on", () => {
  const hashes = newSourceHashes();
  expect(hashes).toBeUndefined();
  recordSourceHash(hashes, "src/pages/index.html", bytes);
});

it("never records in a build or on the production server, whatever the setting", () => {
  config.sourceHashes = true;
  config.isBuild = true;
  expect(newSourceHashes()).toBeUndefined();
  config.isBuild = false;
  config.isProdServer = true;
  expect(newSourceHashes()).toBeUndefined();
});

it("names each file from the project folder with forward slashes, by the SHA-256 of its bytes", () => {
  config.sourceHashes = true;
  const hashes = newSourceHashes();
  // Absolute, relative, and a components folder outside the project.
  recordSourceHash(
    hashes,
    join(process.cwd(), "src", "pages", "index.html"),
    bytes,
  );
  recordSourceHash(hashes, join("src", "components", "book-card.html"), bytes);
  recordSourceHash(
    hashes,
    join(process.cwd(), "..", "shared", "site-header.html"),
    Buffer.alloc(0),
  );
  expect(hashes).toEqual({
    "src/pages/index.html": sha256,
    "src/components/book-card.html": sha256,
    "../shared/site-header.html":
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  });
});

it("keeps the newest bytes recorded for a file", () => {
  config.sourceHashes = true;
  const hashes = newSourceHashes();
  recordSourceHash(hashes, "src/pages/index.html", Buffer.from("old"));
  recordSourceHash(hashes, "src/pages/index.html", bytes);
  expect(hashes).toEqual({ "src/pages/index.html": sha256 });
});
