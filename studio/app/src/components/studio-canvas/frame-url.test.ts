import { describe, expect, test } from "vitest";
import { frameUrl } from "./frame-url.ts";

describe("frameUrl", () => {
  test("gives each frame its own localhost name on the frames' port", () => {
    const url = frameUrl(
      { id: "f3", route: "/about" },
      "http://f{n}.localhost:4801",
    );
    expect(url.href).toBe("http://f3.localhost:4801/about");
    expect(url.origin).toBe("http://f3.localhost:4801");
  });

  test("two frames of one page have two origins", () => {
    const pattern = "http://f{n}.localhost:4801";
    expect(frameUrl({ id: "f1", route: "/" }, pattern).origin).not.toBe(
      frameUrl({ id: "f2", route: "/" }, pattern).origin,
    );
  });

  test("keeps a nested route and its trailing slash", () => {
    expect(
      frameUrl(
        { id: "f12", route: "/drafts/home-1/" },
        "http://f{n}.localhost:4801",
      ).href,
    ).toBe("http://f12.localhost:4801/drafts/home-1/");
  });

  test("a public pattern, and one without {n} for one shared frame origin", () => {
    expect(
      frameUrl({ id: "f7", route: "/" }, "https://f{n}.frames.example.com")
        .href,
    ).toBe("https://f7.frames.example.com/");
    expect(
      frameUrl({ id: "f7", route: "/a" }, "https://frames.example.com:8443")
        .href,
    ).toBe("https://frames.example.com:8443/a");
  });
});
