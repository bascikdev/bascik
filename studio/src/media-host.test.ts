import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { MediaRefusal, SAYS, type MediaRecord } from "./media.ts";
import {
  askHost,
  HOST_MS,
  loadMediaHost,
  type MediaHost,
} from "./media-host.ts";

const RECORD: MediaRecord = {
  kind: "photo",
  description: "A paper lantern",
  files: [{ file: "shop-640-aaaaaaaa.webp", bytes: 60_000 }],
  original: { type: "jpg", bytes: 6_100_000, file: null },
};

/** A pretend host: room for 100 bytes, and one photo. */
const pretend = (): MediaHost => ({
  room: ({ bytes }) =>
    bytes <= 100
      ? { ok: true }
      : { ok: false, say: "You have 100 bytes left." },
  link: ({ name }) => ({
    address: `https://media.example/add#${name}`,
    say: "Add your photo here.",
  }),
  status: ({ name }) =>
    name === "shop"
      ? { state: "ready", items: [{ name, record: RECORD }] }
      : { state: "none" },
  fetch: async () => ({ state: "getting ready" }),
  remove: () => ({
    ok: true,
    say: "Deleted. You can put it back until 23 January.",
  }),
  where: ({ file }) => ({
    address:
      file === RECORD.files[0]!.file ? `http://media.example/${file}` : null,
  }),
});

test("a pretend host answers all six questions, in its own words", async () => {
  const host = pretend();
  expect(await askHost(host, "room", { kind: "photo", bytes: 99 })).toEqual({
    ok: true,
  });
  expect(await askHost(host, "room", { kind: "photo", bytes: 101 })).toEqual({
    ok: false,
    say: "You have 100 bytes left.",
  });
  expect(
    (await askHost(host, "link", { name: "shop", use: "content" })).address,
  ).toBe("https://media.example/add#shop");
  expect(await askHost(host, "status", { name: "shop" })).toEqual({
    state: "ready",
    items: [{ name: "shop", record: RECORD }],
  });
  expect(await askHost(host, "status", { name: "x" })).toEqual({
    state: "none",
  });
  expect(
    await askHost(host, "fetch", {
      name: "shop",
      use: "content",
      address: "https://example.com/a.jpg",
    }),
  ).toEqual({ state: "getting ready" });
  expect((await askHost(host, "remove", { name: "shop" })).ok).toBe(true);
  expect(await askHost(host, "where", { file: "other.webp" })).toEqual({
    address: null,
  });
});

test("a host that throws, hangs or answers nonsense is never a yes; the log has no names", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  onTestFinished(() => log.mockRestore());
  const answers: [keyof MediaHost, () => unknown][] = [
    [
      "room",
      () => {
        throw new Error("secret-name.jpg");
      },
    ],
    ["room", () => Promise.reject(new Error("secret-name.jpg"))],
    ["room", () => new Promise(() => undefined)],
    ["room", () => undefined],
    ["room", () => true],
    ["room", () => ({ ok: false })],
    ["link", () => ({ address: "javascript:x", say: "a" })],
    ["link", () => ({ address: "https://media.example" })],
    ["status", () => ({ state: "done" })],
    ["status", () => ({ state: "failed" })],
    ["status", () => ({ state: "ready", items: [] })],
    ["fetch", () => ({ state: "ready", items: [null] })],
    [
      "status",
      () => ({ state: "ready", items: [{ name: "shop", record: {} }] }),
    ],
    [
      "fetch",
      () => ({
        state: "ready",
        items: [{ name: "shop", record: { ...RECORD, files: [{}] } }],
      }),
    ],
    ["remove", () => ({ ok: true })],
    ["where", () => ({})],
  ];
  for (const [question, answer] of answers) {
    const host = { ...pretend(), [question]: answer } as MediaHost;
    const refused = await askHost(host, question, {} as never, 20).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(MediaRefusal);
    expect((refused as MediaRefusal).message).toBe(SAYS["store-down"]);
  }
  expect(log.mock.calls).toHaveLength(answers.length);
  for (const [line] of log.mock.calls) {
    expect(line).toMatch(/^media-host [a-z]+ (threw|late|shape) \d+ms$/);
  }
  expect(HOST_MS.fetch).toBeGreaterThan(20_000);
});

test("the module is loaded, or the error says what to change", async () => {
  const folder = mkdtempSync(join(tmpdir(), "bascik-media-host-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const six = ["room", "link", "status", "fetch", "remove", "where"];
  const write = (name: string, functions: string[]) => {
    const file = join(folder, name);
    writeFileSync(
      file,
      `export default { ${functions.map((each) => `${each}() { return { ok: true }; }`).join(", ")} };`,
    );
    return file;
  };
  const host = await loadMediaHost(write("whole.mjs", six));
  expect(await askHost(host, "room", { kind: "photo", bytes: 1 })).toEqual({
    ok: true,
  });
  await expect(
    loadMediaHost(write("part.mjs", six.slice(0, 4))),
  ).rejects.toThrow("Missing: remove, where.");
  writeFileSync(join(folder, "none.mjs"), "export const a = 1;");
  await expect(loadMediaHost(join(folder, "none.mjs"))).rejects.toThrow(
    "must export a default object",
  );
  await expect(loadMediaHost(join(folder, "gone.mjs"))).rejects.toThrow(
    "the module could not be loaded",
  );
});
