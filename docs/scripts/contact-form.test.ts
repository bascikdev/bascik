// The contact form's route (examples/starter-site/src/api/contact.ts) and its store (src/lib/messages.ts), called
// directly. The rule under test: a visitor reads "sent" only when the message is kept, and nothing they wrote is
// logged. The form in a browser is in e2e/contact-form.spec.ts; the real server, the copied files and the reading
// command are in contact-form.integration.test.ts; the hosted runtimes are in each adapter's
// contact-form.integration.test.ts.
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Context = { platform?: { name: string; env?: Record<string, unknown> } };
// Loaded by URL: examples/ is outside the docs' TypeScript root.
const { GET, POST } = (await import(
  new URL("../../examples/starter-site/src/api/contact.ts", import.meta.url)
    .href
)) as {
  GET: (request: Request) => Response;
  POST: (request: Request, context?: Context) => Promise<Response>;
};

const OWN_SERVER: Context = { platform: { name: "node" } };
const host = (add: (...args: never[]) => unknown): Context => ({
  platform: { name: "cloudflare", env: { MESSAGES: { add } } },
});

const message = {
  name: "Mara Quill",
  email: "mara@example.com",
  message: "Is Persuasion in stock?",
};
const SENT = "Thanks. Your message was sent.";

const request = (
  fields: Record<string, string> | string,
  headers: Record<string, string> = {},
) =>
  new Request("http://books.test/api/contact", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body:
      typeof fields === "string"
        ? fields
        : new URLSearchParams(fields).toString(),
  });
/** Post as the form's script does, and read what the visitor is told. */
const send = async (
  fields: Record<string, string> | string,
  context: Context = OWN_SERVER,
  headers: Record<string, string> = {},
): Promise<[status: number, told: string]> => {
  const response = await POST(
    request(fields, { accept: "application/json", ...headers }),
    context,
  );
  return [response.status, (await response.json()).message];
};
/** What the SQLite file holds. */
const kept = (): Array<Record<string, string>> => {
  if (!existsSync(".messages/messages.db")) return [];
  const db = new DatabaseSync(".messages/messages.db");
  const rows = db.prepare("SELECT fields FROM messages ORDER BY id").all();
  db.close();
  return rows.map((row) => JSON.parse(String(row.fields)));
};

const home = process.cwd();
let folder: string;
let logged: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  // The store writes into the working directory: the project folder of a real site.
  folder = realpathSync(mkdtempSync(join(tmpdir(), "bascik-contact-")));
  process.chdir(folder);
  vi.stubEnv("BASCIK_CHECKS", "");
  logged = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
});

afterEach(() => {
  const log = JSON.stringify(logged.flatMap((spy) => spy.mock.calls));
  process.chdir(home);
  chmodSync(folder, 0o700);
  rmSync(folder, { recursive: true, force: true });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  // After every case: nothing a visitor typed reaches a log.
  expect(log).not.toMatch(/Mara|mara@|Persuasion/);
});

describe("a message that is kept", () => {
  it("is in the file with every named field, and only then is the visitor told it was sent", async () => {
    expect(
      await send({ ...message, "favorite-genre": "Poetry", website: "" }),
    ).toEqual([201, SENT]);
    expect(kept()).toEqual([{ ...message, "favorite-genre": "Poetry" }]);
  });

  it("keeps the file out of git and readable by its owner only", async () => {
    await send(message);
    expect(readFileSync(".messages/.gitignore", "utf8")).toBe("*\n");
    if (process.platform !== "win32")
      expect(statSync(".messages").mode & 0o777).toBe(0o700);
  });

  it("reads a browser's own post like the script's: line breaks, spaces around, and a name used twice", async () => {
    await send(
      `name=+Mara+Quill+&email=mara%40example.com&message=One%0D%0ATwo%0D%0A&book=Emma&book=Persuasion`,
    );
    expect(kept()).toEqual([
      {
        name: "Mara Quill",
        email: "mara@example.com",
        message: "One\nTwo",
        book: "Emma, Persuasion",
      },
    ]);
  });

  it("without JavaScript goes to a fixed page of this route, whatever the request says", async () => {
    const response = await POST(
      request(message, {
        referer: "https://evil.example/next",
        origin: "http://books.test",
      }),
      OWN_SERVER,
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("?sent");
    const page = GET(new Request("http://books.test/api/contact?sent"));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(SENT);
  });

  it("sent twice on one day is one message, said to be sent both times", async () => {
    expect(await send(message)).toEqual([201, SENT]);
    expect(await send(message)).toEqual([201, SENT]);
    expect(await send({ ...message, message: "And Emma?" })).toEqual([
      201,
      SENT,
    ]);
    expect(kept()).toHaveLength(2);
  });

  it("on another day is a new message", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T23:59Z") });
    await send(message);
    vi.setSystemTime(new Date("2026-03-02T00:01Z"));
    await send(message);
    expect(kept()).toHaveLength(2);
  });

  it("in a test run (BASCIK_CHECKS=1) gets the same answers and leaves nothing behind, here or at the host", async () => {
    vi.stubEnv("BASCIK_CHECKS", "1");
    const add = vi.fn();
    for (const context of [OWN_SERVER, host(add)]) {
      expect(await send(message, context)).toEqual([201, SENT]);
      expect((await send({ ...message, email: "mara" }, context))[0]).toBe(422);
    }
    expect((await send(message, {}))[0]).toBe(503);
    expect(existsSync(".messages")).toBe(false);
    expect(add).not.toHaveBeenCalled();
  });

  it("waits while another program has the file", async () => {
    await send(message);
    // Another process: this one cannot free the file while it waits.
    const other = spawn(process.execPath, [
      "--input-type=module",
      "--eval",
      `import { DatabaseSync } from "node:sqlite";
       const db = new DatabaseSync(".messages/messages.db");
       db.exec("BEGIN IMMEDIATE");
       console.log("held");
       setTimeout(() => db.exec("COMMIT"), 300);`,
    ]);
    const ended = once(other, "exit");
    await once(other.stdout, "data");
    expect((await send({ ...message, message: "And Emma?" }))[0]).toBe(201);
    await ended;
    expect(kept()).toHaveLength(2);
  });

  it("is kept once when a second server process keeps the same message at the same moment", async () => {
    await send({ ...message, message: "And Emma?" });
    const { prepare } = DatabaseSync.prototype;
    let raced = false;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      // The other process gets in after this one has looked for a repeat, and before it writes.
      if (sql.startsWith("INSERT") && !raced) {
        raced = true;
        const other = new DatabaseSync(".messages/messages.db");
        const day = new Date().toISOString().split("T")[0];
        prepare
          .call(other, "INSERT INTO messages (day, fields) VALUES (?, ?)")
          .run(day, JSON.stringify(message));
        other.close();
      }
      return prepare.call(this, sql);
    });
    expect(await send(message)).toEqual([201, SENT]);
    expect(raced).toBe(true);
    expect(kept()).toHaveLength(2);
  });

  it("closes the file each time, kept or not", async () => {
    const { exec } = DatabaseSync.prototype;
    const opened: DatabaseSync[] = [];
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      opened.push(this);
      exec.call(this, sql);
    });
    expect((await send(message))[0]).toBe(201);
    writeFileSync(".messages/messages.db", "this is not a database");
    expect((await send(message))[0]).toBe(503);
    expect(opened.map((db) => db.isOpen)).toEqual([false, false]);
  });
});

describe("a message that is not kept", () => {
  it.each([
    ["name", ""],
    ["email", "   "],
    ["message", "\r\n "],
  ])("misuse: no %s", async (name, value) => {
    const [status, told] = await send({ ...message, [name]: value });
    expect(status).toBe(422);
    expect(told).toBe(
      "Your message was not sent. Please fill in your name, email and message, then send it again.",
    );
    expect(kept()).toEqual([]);
  });

  it.each(["", "not a form", '{"name":"Mara"}'])(
    "misuse: a body that is not a form post: %j",
    async (body) => {
      expect((await send(body))[0]).toBe(422);
    },
  );

  it.each(["mara", "mara@example", "@example.com", "mara quill@example.com"])(
    "misuse: %j is not an email address",
    async (email) => {
      expect(await send({ ...message, email })).toEqual([
        422,
        "Your message was not sent. Please write your email like name@example.com, then send it again.",
      ]);
      expect(kept()).toEqual([]);
    },
  );

  const TOO_LONG =
    "Your message was not sent. It is too long. Please shorten it, then send it again.";

  it("takes 20 named texts and no more", async () => {
    const extra = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`f${i}`, ""]),
      );
    expect((await send({ ...message, ...extra(17) }))[0]).toBe(201);
    expect(await send({ ...message, ...extra(18) })).toEqual([413, TOO_LONG]);
  });

  it("takes 20,000 bytes and no more, counting names and letters of several bytes", async () => {
    // "é" is two bytes.
    const bytes = (size: number) => {
      const room =
        size -
        new TextEncoder().encode(
          `name${message.name}email${message.email}message`,
        ).length;
      return "é".repeat(Math.floor(room / 2)) + "x".repeat(room % 2);
    };
    expect((await send({ ...message, message: bytes(20_000) }))[0]).toBe(201);
    expect(await send({ ...message, message: bytes(20_001) })).toEqual([
      413,
      TOO_LONG,
    ]);
  });

  it("misuse: a post of very many names is refused before it is read, at any store", async () => {
    const add = vi.fn();
    const started = performance.now();
    expect(
      await send(
        `name=a&email=a@b.co&message=hi${"&a".repeat(400_000)}`,
        host(add),
      ),
    ).toEqual([413, TOO_LONG]);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(add).not.toHaveBeenCalled();
  });

  it("keeps 200 messages a day and no more, and still says sent for a repeat of a kept one", async () => {
    await send(message);
    const db = new DatabaseSync(".messages/messages.db");
    const day = new Date().toISOString().split("T")[0];
    const add = db.prepare("INSERT INTO messages (day, fields) VALUES (?, ?)");
    for (let i = 0; i < 198; i++) add.run(day, `{"n":"${i}"}`);
    db.close();
    expect((await send({ ...message, message: "The 200th" }))[0]).toBe(201);
    expect(await send({ ...message, message: "The 201st" })).toEqual([
      429,
      "Your message was not sent. We cannot take more messages today. Please send it tomorrow, or reach us another way.",
    ]);
    expect((await send(message))[0]).toBe(201);
    expect(kept()).toHaveLength(200);
  });

  const NOT_READY =
    "Your message was not sent. This form is not ready to take messages yet. Please reach us another way.";

  it.each([
    ["a host with no store", { platform: { name: "netlify" } }],
    [
      "a host whose bindings have no MESSAGES",
      { platform: { name: "cloudflare", env: {} } },
    ],
    ["a host that says nothing about itself", {}],
  ])("misuse: %s", async (_, context) => {
    expect(await send(message, context)).toEqual([503, NOT_READY]);
    expect(existsSync(".messages")).toBe(false);
  });

  const FAILED =
    "Your message was not sent. Something went wrong on our side. Please send it again in a few minutes.";
  const NO_ROOM =
    "Your message was not sent. We have no room for more messages. Please reach us another way.";

  it("misuse: a damaged file, then the same message once the file is well again", async () => {
    mkdirSync(".messages");
    writeFileSync(".messages/messages.db", "this is not a database");
    expect(await send(message)).toEqual([503, FAILED]);
    // The exact words: an error's own message can repeat the visitor's.
    expect(logged.flatMap((spy) => spy.mock.calls)).toEqual([
      ["[messages] a message was not kept:", "ERR_SQLITE_ERROR", 26],
    ]);
    rmSync(".messages/messages.db");
    expect(await send(message)).toEqual([201, SENT]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "misuse: a project folder the server may not write to",
    async () => {
      chmodSync(folder, 0o500);
      expect(await send(message)).toEqual([503, FAILED]);
    },
  );

  it.each([
    ["the database is full", { errcode: 13, code: "ERR_SQLITE_ERROR" }],
    ["the disk is full", { code: "ENOSPC" }],
  ])("misuse: %s", async (_, properties) => {
    vi.spyOn(process, "getBuiltinModule").mockImplementation(() => {
      throw Object.assign(new Error("Persuasion"), properties);
    });
    expect(await send(message)).toEqual([503, NO_ROOM]);
  });

  describe("at a store the host gives the site", () => {
    it("hands over the fields and the address to answer", async () => {
      const add = vi.fn(async () => {});
      expect(await send({ ...message, website: "" }, host(add))).toEqual([
        201,
        SENT,
      ]);
      expect(add).toHaveBeenCalledExactlyOnceWith(message, {
        replyTo: message.email,
      });
      expect(existsSync(".messages")).toBe(false);
    });

    it("comes first on a person's own server too", async () => {
      const add = vi.fn(async () => ({ ok: true }));
      const context = {
        platform: { name: "node", env: { MESSAGES: { add } } },
      };
      expect((await send(message, context))[0]).toBe(201);
      expect(kept()).toEqual([]);
    });

    it.each([
      [{ limit: "too-long" }, 413, TOO_LONG],
      [
        { limit: "too-many-today" },
        429,
        "Your message was not sent. We cannot take more messages today. Please send it tomorrow, or reach us another way.",
      ],
      [{ limit: "no-room" }, 503, NO_ROOM],
    ])("says which limit was reached: %j", async (answer, status, told) => {
      expect(
        await send(
          message,
          host(async () => answer),
        ),
      ).toEqual([status, told]);
      const reject = async () => {
        throw Object.assign(new Error("Mara"), answer);
      };
      expect(await send(message, host(reject))).toEqual([status, told]);
    });

    it.each([
      { accepted: false },
      { ok: false },
      { ok: true, limit: "another" },
      { limit: "another" },
      "kept",
      false,
      0,
    ])(
      "misuse: the unknown answer %j is never taken for kept",
      async (answer) => {
        expect(
          await send(
            message,
            host(async () => answer),
          ),
        ).toEqual([503, FAILED]);
      },
    );

    it.each([
      [new Error("could not keep: Mara Quill, Is Persuasion in stock?")],
      ["Mara Quill"],
      // A store that throws the message itself: "name" is the visitor's, not an error's.
      [message],
      [undefined],
      [null],
    ])("misuse: a store that fails with %o", async (reason) => {
      const add = () => Promise.reject(reason);
      expect(await send(message, host(add))).toEqual([503, FAILED]);
      const fail = () => {
        throw reason;
      };
      expect(await send(message, host(fail))).toEqual([503, FAILED]);
    });

    it("misuse: a MESSAGES binding that is not a store", async () => {
      const context = {
        platform: { name: "cloudflare", env: { MESSAGES: "text" } },
      };
      expect(await send(message, context)).toEqual([503, FAILED]);
    });

    it("stops waiting once the store has answered, so nothing later says it did not", async () => {
      vi.useFakeTimers();
      expect(
        (
          await send(
            message,
            host(async () => {}),
          )
        )[0],
      ).toBe(201);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("says it cannot tell when the store has not answered after 5 seconds", async () => {
      vi.useFakeTimers();
      const answer = send(
        message,
        host(() => new Promise(() => {})),
      );
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await answer).toEqual([
        503,
        "We could not tell whether your message was sent. Please send it again in a few minutes.",
      ]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("without JavaScript, a page with every word", () => {
  type Element = DefaultTreeAdapterTypes.Element;
  const elements = (node: DefaultTreeAdapterTypes.ParentNode): Element[] =>
    node.childNodes.flatMap((child) =>
      "tagName" in child ? [child, ...elements(child)] : [],
    );
  /** The page's fields by name, as the browser's parser reads them. */
  const fieldsOf = (page: string) =>
    Object.fromEntries(
      elements(parse(page))
        .filter(({ tagName }) => tagName === "input" || tagName === "textarea")
        .map((element) => {
          const attribute = (name: string) =>
            element.attrs.find((attr) => attr.name === name)?.value;
          const [text] = element.childNodes;
          return [
            attribute("name"),
            element.tagName === "input"
              ? attribute("value")
              : text && "value" in text
                ? text.value
                : "",
          ];
        }),
    );

  it("holds the reason and the fields as they were typed, markup and all, and not the trap", async () => {
    const typed = {
      name: `<b>"Mara" & 'Quill'</b>`,
      email: "mara",
      message: "One\nTwo </textarea><script>alert(1)</script> $& ${1}",
      "favorite-genre": "Poetry",
    };
    const response = await POST(request({ ...typed, website: "" }), OWN_SERVER);
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    const page = await response.text();
    expect(page).toContain("Please write your email like name@example.com");
    expect(page).toContain("Send again");
    expect(fieldsOf(page)).toEqual(typed);
    expect(elements(parse(page)).map((e) => e.tagName)).not.toContain("script");
  });

  it("holds them when the store fails, when the message is too long, and when a field is empty", async () => {
    const long = { ...message, message: "long ".repeat(50_000).trim() };
    for (const [fields, status] of [
      [message, 503],
      [long, 413],
      [{ ...message, name: "" }, 422],
    ] as const) {
      const response = await POST(request(fields), {
        platform: { name: "netlify" },
      });
      expect(response.status).toBe(status);
      expect(fieldsOf(await response.text())).toEqual(fields);
    }
  });

  it("says nothing was sent to somebody who opens the route's own address", async () => {
    const page = GET(new Request("http://books.test/api/contact"));
    expect(page.status).toBe(404);
    const text = await page.text();
    // A page about one message is nothing for a search engine to list.
    expect(text).toContain('<meta name="robots" content="noindex" />');
    expect(text).toContain("No message was sent from this page.");
    expect(text).not.toContain(SENT);
  });
});

describe("junk", () => {
  it.each(["application/json", "text/html"])(
    "a filled trap is answered exactly like a kept message (%s) and not kept",
    async (accept) => {
      const add = vi.fn();
      const whole = async (fields: Record<string, string>) => {
        const response = await POST(request(fields, { accept }), host(add));
        return [response.status, [...response.headers], await response.text()];
      };
      const junk = await whole({ ...message, website: "https://spam.example" });
      expect(add).not.toHaveBeenCalled();
      expect(junk).toEqual(await whole(message));
      expect(add).toHaveBeenCalledOnce();
    },
  );

  it.each<Record<string, string>>([
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "cross-site", origin: "http://books.test" },
    { origin: "https://evil.example" },
    { origin: "https://books.test.evil.example" },
    { origin: "null" },
  ])(
    "misuse: a post from another site's page is refused: %j",
    async (headers) => {
      expect(await send(message, OWN_SERVER, headers)).toEqual([
        403,
        "Your message was not sent. It came from a page on another website. Please use the form on this website.",
      ]);
      // A person can meet this too, behind a proxy that changes Host: without JavaScript their words are in the page.
      const page = await POST(request(message, headers), OWN_SERVER);
      expect(page.status).toBe(403);
      expect(await page.text()).toContain("Is Persuasion in stock?</textarea>");
      // Junk from another site is refused too, not answered as if it worked.
      expect(
        (await send({ ...message, website: "x" }, OWN_SERVER, headers))[0],
      ).toBe(403);
      expect(kept()).toEqual([]);
    },
  );

  it.each<Record<string, string>>([
    { "sec-fetch-site": "same-origin" },
    { "sec-fetch-site": "none" },
    { origin: "http://books.test" },
    // The site's own page over https, behind a proxy that speaks http to the server.
    { origin: "https://books.test" },
    {},
  ])("takes a post from the site itself: %j", async (headers) => {
    expect((await send(message, OWN_SERVER, headers))[0]).toBe(201);
  });
});
