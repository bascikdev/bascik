import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dockerfile = readFileSync(
  join(import.meta.dirname, "..", "..", "Dockerfile"),
  "utf8",
);
/** What the build context leaves out, read from the repository root. */
const ignored = readFileSync(
  join(import.meta.dirname, "..", "..", "..", "..", ".dockerignore"),
  "utf8",
)
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith("#"));
/** The lines of the last stage: the image that runs. */
const runtime = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));

describe("the demo's Dockerfile", () => {
  it("listens on every interface, so the exposed port is reachable from outside the container", () => {
    expect(runtime).toMatch(/^ENV .*\bBASCIK_SERVER_HOST=0\.0\.0\.0\b/m);
  });

  it("serves on the port it exposes, the server's default", () => {
    expect(runtime).toMatch(/^EXPOSE 8080$/m);
    expect(runtime).not.toMatch(/BASCIK_SERVER_PORT|\bPORT=/);
  });

  it("copies the whole build directory, so the context leaves out credentials, local chat data and installed output", () => {
    expect(runtime).toMatch(/^COPY --from=builder .* \/app \/app$/m);
    expect(ignored).toEqual(
      expect.arrayContaining([
        "**/.env",
        "**/.env.*",
        "**/.data",
        ".git",
        "**/node_modules",
      ]),
    );
  });
});
