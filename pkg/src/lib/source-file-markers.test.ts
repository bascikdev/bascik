import { afterEach, describe, expect, it, vi } from "vitest";

describe("source-file markers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("draws the nonce on first use, never at import: a Worker may not generate random values in its global scope", async () => {
    vi.resetModules();
    const random = vi.spyOn(globalThis.crypto, "getRandomValues");
    const markers = await import("./source-file-markers.ts");
    expect(random).not.toHaveBeenCalled();
    const start = markers.sourceFileStart("src/pages/a.html");
    expect(random).toHaveBeenCalledTimes(1);
    // The same nonce from then on.
    expect(markers.sourceFileStart("src/pages/a.html")).toBe(start);
    expect(random).toHaveBeenCalledTimes(1);
    expect(start).toMatch(
      /^<!--bascik-source-file:[0-9a-f]{24}:src\/pages\/a\.html-->$/,
    );
  });

  it("draws a fresh random nonce in every process, so printed text cannot guess it", async () => {
    const nonces = new Set<string>();
    for (let process = 0; process < 3; process++) {
      vi.resetModules();
      const markers = await import("./source-file-markers.ts");
      nonces.add(markers.sourceFileMarkerNonce());
    }
    expect(nonces.size).toBe(3);
    for (const nonce of nonces) expect(nonce).toMatch(/^[0-9a-f]{24}$/);
  });

  it("reads only markers with the nonce", async () => {
    const { sourceFileEnd, sourceFileOpenAt, sourceFileStart } =
      await import("./source-file-markers.ts");
    const html =
      `${sourceFileStart("page.html")}<!--bascik-source-file:printed.html-->` +
      `${sourceFileStart("card.html")}x${sourceFileEnd("card.html")}y`;
    expect(sourceFileOpenAt(html, html.indexOf("x"), "none")).toBe("card.html");
    expect(sourceFileOpenAt(html, html.length, "none")).toBe("page.html");
  });
});
