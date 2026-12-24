// src/lib/messages.ts: where the messages from the contact form are kept. Two places, tried in this order:
//   1. a store the host gives the site: an object named MESSAGES in its environment bindings.
//   2. on your own server (`bascik --server`): the SQLite file .messages/messages.db in the project folder.
// With neither, nothing is kept and the visitor is told so.
//
// Read the messages kept on your own server, from the project folder: node src/lib/messages.ts

const FOLDER = ".messages";
const FILE = `${FOLDER}/messages.db`;
const MAX_FIELDS = 20;
const MAX_BYTES = 20_000;
/** On your own server: a flood of junk cannot fill the disk. */
const MAX_PER_DAY = 200;
const HOST_WAIT_MS = 5_000;

const LIMITS = ["too-long", "too-many-today", "no-room"] as const;
/** What became of a message. Only "kept" may be shown to a visitor as sent. */
export type Outcome =
  "kept" | (typeof LIMITS)[number] | "no-store" | "failed" | "unknown";

type Fields = Record<string, string>;
interface HostStore {
  /** Resolves with nothing or { ok: true } once kept. { limit }, returned or thrown, names the limit it reached. */
  add(fields: Fields, options: { replyTo: string }): Promise<unknown>;
}

/** Keep one message. Never throws, and never logs what the visitor wrote. */
export async function keepMessage(
  fields: Fields,
  replyTo: string,
  platform?: { name: string; env?: Record<string, unknown> },
): Promise<Outcome> {
  const text = Object.entries(fields).flat().join("");
  if (
    Object.keys(fields).length > MAX_FIELDS ||
    new TextEncoder().encode(text).length > MAX_BYTES
  )
    return "too-long";
  const host = platform?.env?.MESSAGES as HostStore | undefined;
  try {
    if (host) return await keepAtHost(host, fields, replyTo);
    if (platform?.name === "node") return keepInFile(fields);
    console.error(
      "[messages] a message was not kept: this host gives the site no store. See src/lib/messages.ts",
    );
    return "no-store";
  } catch (error) {
    const { name, code, errcode, limit } = Object(error);
    if (limit) return readAnswer({ limit });
    // 13 is SQLite's "database or disk is full".
    if (errcode === 13 || code === "ENOSPC") return "no-room";
    // Never the error's message: it can repeat the visitor's words.
    console.error("[messages] a message was not kept:", name, code, errcode);
    return "failed";
  }
}

async function keepAtHost(
  host: HostStore,
  fields: Fields,
  replyTo: string,
): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const noAnswer = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => {
      console.error("[messages] the host's store did not answer in time");
      resolve("unknown");
    }, HOST_WAIT_MS);
  });
  try {
    return await Promise.race([
      Promise.resolve(host.add(fields, { replyTo })).then(readAnswer),
      noAnswer,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Anything but nothing, { ok: true } or a known limit counts as not kept: "sent" is never a guess. */
function readAnswer(answer: unknown): Outcome {
  if (answer === undefined || answer === null) return "kept";
  const { ok, limit } = Object(answer);
  if (LIMITS.includes(limit)) return limit;
  if (ok === true && limit === undefined) return "kept";
  console.error("[messages] the host's store gave an answer that is not known");
  return "failed";
}

// process.getBuiltinModule, not import: a build for Cloudflare or Netlify then has nothing to resolve.
const openFile = (path: string) =>
  new (process.getBuiltinModule("node:sqlite").DatabaseSync)(path, {
    timeout: 1_000,
  });

function keepInFile(fields: Fields): Outcome {
  const { mkdirSync, writeFileSync } = process.getBuiltinModule("node:fs");
  // A test run (BASCIK_CHECKS=1) does the same work in memory and leaves nothing behind.
  const testing = process.env.BASCIK_CHECKS === "1";
  if (!testing) {
    mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
    writeFileSync(`${FOLDER}/.gitignore`, "*\n");
  }
  const db = openFile(testing ? ":memory:" : FILE);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, day TEXT, time TEXT, fields TEXT, UNIQUE (day, fields))",
    );
    const [day, time] = new Date().toISOString().split("T");
    const text = JSON.stringify(fields);
    // The same words on the same day are one message, however often the button is pressed.
    if (
      db
        .prepare("SELECT 1 FROM messages WHERE day = ? AND fields = ?")
        .get(day, text)
    )
      return "kept";
    const today = db
      .prepare("SELECT count(*) AS kept FROM messages WHERE day = ?")
      .get(day);
    if (Number(today?.kept) >= MAX_PER_DAY) return "too-many-today";
    db.prepare(
      "INSERT OR IGNORE INTO messages (day, time, fields) VALUES (?, ?, ?)",
    ).run(day, time, text);
    return "kept";
  } finally {
    db.close();
  }
}

function printMessages(): void {
  if (!process.getBuiltinModule("node:fs").existsSync(FILE))
    return console.log(`No messages: ${process.cwd()}/${FILE} does not exist.`);
  const db = openFile(FILE);
  // All of them before the first line is printed: an open read (a pager waiting for a key) would block new messages.
  const rows = db.prepare("SELECT * FROM messages ORDER BY id").all();
  db.close();
  for (const { id, day, time, fields } of rows) {
    console.log(`\n#${id}  ${day} ${String(time).slice(0, 5)} UTC`);
    for (const [name, value] of Object.entries(JSON.parse(String(fields))))
      // Control characters could drive the terminal: print them as "?".
      console.log(`${name}: ${value}`.replace(/[^\P{Cc}\n]/gu, "?"));
  }
}

// ".ts": in a Cloudflare or Netlify bundle this code can sit in the main module, and there it must not run.
if (import.meta.main && import.meta.url.endsWith(".ts")) printMessages();
