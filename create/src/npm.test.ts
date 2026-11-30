import { describe, expect, it, vi } from "vitest";
import { SKILLS_SOURCE_ENV } from "./agent-setup.ts";
import {
  DEFAULT_REGISTRY,
  caretAdmits,
  newestBascikVersion,
  npmInvocation,
  runNpm,
} from "./npm.ts";

describe("npmInvocation", () => {
  it("runs npm directly on macOS and Linux", () => {
    expect(npmInvocation(["install"], "darwin")).toEqual({
      command: "npm",
      args: ["install"],
    });
    expect(npmInvocation(["run", "dev"], "linux")).toEqual({
      command: "npm",
      args: ["run", "dev"],
    });
  });

  it("goes through cmd.exe on Windows, because npm is a .cmd file that Node cannot start directly", () => {
    expect(
      npmInvocation(["run", "dev"], "win32", {
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
      }),
    ).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: ["/d", "/s", "/c", "npm", "run", "dev"],
    });
  });

  it("falls back to cmd.exe on Windows when ComSpec is not set", () => {
    expect(npmInvocation(["install"], "win32", {}).command).toBe("cmd.exe");
  });

  it("never asks for npm.cmd by name, which is the call that fails", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(npmInvocation(["install"], platform, {}).command).not.toBe(
        "npm.cmd",
      );
    }
  });
});

describe("runNpm", () => {
  const spawned = (overrides: object) =>
    vi.fn(() => ({ status: 0, ...overrides }) as never);

  it("runs in the project folder with the terminal attached", () => {
    const spawn = spawned({});
    expect(
      runNpm(["install"], "/work/app", { platform: "linux", spawn }),
    ).toEqual({ ok: true });
    expect(spawn).toHaveBeenCalledWith("npm", ["install"], {
      cwd: "/work/app",
      stdio: "inherit",
    });
  });

  it("starts cmd.exe on Windows", () => {
    const spawn = spawned({});
    runNpm(["install"], "C:\\work\\app", {
      platform: "win32",
      env: { ComSpec: "cmd.exe" },
      spawn,
    });
    expect(spawn).toHaveBeenCalledWith(
      "cmd.exe",
      ["/d", "/s", "/c", "npm", "install"],
      {
        cwd: "C:\\work\\app",
        stdio: "inherit",
      },
    );
  });

  it("reports a failed exit without throwing", () => {
    expect(
      runNpm(["install"], "/x", {
        platform: "linux",
        spawn: spawned({ status: 1 }),
      }),
    ).toEqual({ ok: false });
  });

  it("reports a program that could not start, with the reason", () => {
    const result = runNpm(["install"], "/x", {
      platform: "linux",
      spawn: spawned({ status: null, error: new Error("spawn npm ENOENT") }),
    });
    expect(result).toEqual({ ok: false, error: "spawn npm ENOENT" });
  });
});

describe("caretAdmits", () => {
  it("admits releases of the same major at or above the range", () => {
    expect(caretAdmits("1.0.0", "^1.0.0")).toBe(true);
    expect(caretAdmits("1.1.1", "^1.0.0")).toBe(true);
    expect(caretAdmits("1.12.0", "^1.2.0")).toBe(true);
    expect(caretAdmits("1.2.3", "^1.2.3")).toBe(true);
  });

  it("misuse: refuses another major, an older release, a prerelease and anything that is not a version", () => {
    expect(caretAdmits("2.0.0", "^1.0.0")).toBe(false);
    expect(caretAdmits("0.9.0", "^1.0.0")).toBe(false);
    expect(caretAdmits("1.1.9", "^1.2.0")).toBe(false);
    expect(caretAdmits("1.2.2", "^1.2.3")).toBe(false);
    expect(caretAdmits("1.2.0-rc.1", "^1.0.0")).toBe(false);
    expect(caretAdmits("latest", "^1.0.0")).toBe(false);
    expect(caretAdmits("1.0.0", "1.x")).toBe(false);
    expect(caretAdmits("0.1.5", "^0.1.0")).toBe(false);
  });
});

describe("newestBascikVersion", () => {
  /** A fetch that answers `body` with `status`, recording what it was asked. */
  const answering = (body: unknown, status = 200) =>
    vi.fn(
      async (_url: URL | RequestInfo, _init?: RequestInit) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );

  it("returns the version the registry's latest tag names", async () => {
    const fetch = answering({ name: "@bascik/bascik", version: "1.2.0" });
    expect(await newestBascikVersion({ env: {}, fetch })).toBe("1.2.0");
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(String(url)).toBe(`${DEFAULT_REGISTRY}@bascik/bascik/latest`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks the registry npm is configured with, keeping its path", async () => {
    const fetch = answering({ version: "1.2.0" });
    await newestBascikVersion({
      env: { npm_config_registry: "https://npm.example.test/api/npm" },
      fetch,
    });
    expect(String(fetch.mock.calls[0]?.[0])).toBe(
      "https://npm.example.test/api/npm/@bascik/bascik/latest",
    );
  });

  it("misuse: a failed request, such as offline or a timeout, gives undefined instead of throwing", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await newestBascikVersion({ env: {}, fetch })).toBeUndefined();
  });

  it("misuse: a real request that takes too long is abandoned", async () => {
    const fetch = vi.fn(
      (_url: URL | RequestInfo, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
    );
    expect(
      await newestBascikVersion({ env: {}, fetch, timeoutMs: 10 }),
    ).toBeUndefined();
  });

  it("misuse: an error status or an answer without a version gives undefined", async () => {
    expect(
      await newestBascikVersion({
        env: {},
        fetch: answering({ error: "not found" }, 404),
      }),
    ).toBeUndefined();
    expect(
      await newestBascikVersion({ env: {}, fetch: answering({}) }),
    ).toBeUndefined();
    expect(
      await newestBascikVersion({
        env: {},
        fetch: vi.fn(async () => new Response("<html>")),
      }),
    ).toBeUndefined();
  });

  it("misuse: a version BASCIK_RANGE does not admit gives undefined, so the skills come from the default branch", async () => {
    for (const version of ["2.0.0", "1.2.0-rc.1", "1.1.0", "0.9.0"]) {
      expect(
        await newestBascikVersion({ env: {}, fetch: answering({ version }) }),
        version,
      ).toBeUndefined();
    }
  });

  it("asks nothing when BASCIK_SKILLS_SOURCE names another source", async () => {
    const fetch = answering({ version: "1.2.0" });
    expect(
      await newestBascikVersion({
        env: { [SKILLS_SOURCE_ENV]: "/checkout" },
        fetch,
      }),
    ).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });
});
