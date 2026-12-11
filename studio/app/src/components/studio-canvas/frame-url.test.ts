import { describe, expect, test } from "vitest";
import { frameUrl } from "./frame-url.ts";

describe("frameUrl", () => {
  test("gives each frame its own localhost name on the project's port", () => {
    const url = frameUrl(
      { id: "f3", route: "/about" },
      "http://localhost:4801",
    );
    expect(url.href).toBe("http://f3.localhost:4801/about");
    expect(url.origin).toBe("http://f3.localhost:4801");
  });

  test("two frames of one page have two origins", () => {
    const base = "http://localhost:4801";
    expect(frameUrl({ id: "f1", route: "/" }, base).origin).not.toBe(
      frameUrl({ id: "f2", route: "/" }, base).origin,
    );
  });

  test("keeps a nested route and its trailing slash", () => {
    expect(
      frameUrl({ id: "f12", route: "/drafts/home-1/" }, "http://localhost:4801")
        .href,
    ).toBe("http://f12.localhost:4801/drafts/home-1/");
  });

  test("uses a project address that is not localhost as it is", () => {
    expect(
      frameUrl({ id: "f1", route: "/" }, "http://127.0.0.1:4801").href,
    ).toBe("http://127.0.0.1:4801/");
  });
});
