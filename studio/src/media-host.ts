/**
 * The media hook (`--media <file>`): a host's own module that keeps the
 * photos and videos when the Studio runs on a server. With one, the Studio
 * handles no bytes: a browser sends a file straight to the address `link`
 * gives. The module's default export is an object with six functions, one
 * for each question the Studio asks (MediaHost).
 *
 * The rules:
 * - Limits and their words are the host's. The Studio shows `say` as it is.
 * - A function that throws, takes too long or answers in another shape means
 *   the host's store cannot be used now, and the person reads that. It is
 *   never taken for a yes. The reason goes to the Studio's standard error as
 *   a fixed code and the time it took, without a name or an address.
 */
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MediaRefusal, type MediaKind, type MediaRecord } from "./media.ts";

/** Who asks: what the auth hook returned, if there is one. */
interface Asker {
  user?: string;
}

export interface RoomQuestion extends Asker {
  kind: MediaKind;
  bytes: number;
  /** A video's length. */
  seconds?: number;
}
/** `say` is what the person reads when there is no room. */
export type RoomAnswer = { ok: true } | { ok: false; say: string };

export interface LinkQuestion extends Asker {
  name: string;
  /** What it shows, `""` for decoration; left out, the person is asked. */
  description?: string;
  use: "content" | "background";
}
/** `address` is where to send the file, or the page to open; `say` is what
    to tell the person with it. */
export interface LinkAnswer {
  address: string;
  say: string;
}

export interface StatusQuestion extends Asker {
  name: string;
}
export type StatusAnswer =
  | { state: "none" | "waiting for the person" | "getting ready" }
  /** Several photos given at once each have a name of their own. */
  | { state: "ready"; items: { name: string; record: MediaRecord }[] }
  | { state: "failed"; say: string };

export interface FetchQuestion extends LinkQuestion {
  /** The photo's address on the web. The host checks it, and where it leads. */
  address: string;
}

export interface RemoveQuestion extends Asker {
  name: string;
}
export type RemoveAnswer =
  { ok: true; say: string } | { ok: false; say: string };

export interface WhereQuestion extends Asker {
  /** A file of a record, by its name. */
  file: string;
}
/** The address the page review reads the file from, or null: no such file. */
export type WhereAnswer = { address: string | null };

type Answer<T> = T | Promise<T>;
export interface MediaHost {
  /** Is there room for this file? */
  room(question: RoomQuestion): Answer<RoomAnswer>;
  /** Where does the person send it? */
  link(question: LinkQuestion): Answer<LinkAnswer>;
  /** How do things stand with this name? */
  status(question: StatusQuestion): Answer<StatusAnswer>;
  /** Fetch a photo from an address. */
  fetch(question: FetchQuestion): Answer<StatusAnswer>;
  /** Delete one. */
  remove(question: RemoveQuestion): Answer<RemoveAnswer>;
  /** Where does the page review read a file from? */
  where(question: WhereQuestion): Answer<WhereAnswer>;
}

type Question = keyof MediaHost;

/** How long each may take. `fetch` includes the 20 seconds the other site
    has. */
export const HOST_MS: Record<Question, number> = {
  room: 10_000,
  link: 10_000,
  status: 10_000,
  fetch: 30_000,
  remove: 10_000,
  where: 10_000,
};

const isText = (value: unknown): value is string =>
  typeof value === "string" && value !== "";
const isAddress = (value: unknown): boolean =>
  isText(value) && /^https?:\/\//.test(value) && URL.canParse(value);
type Fields = Record<string, unknown>;
const okOrSay = (answer: Fields) =>
  answer.ok === true || (answer.ok === false && isText(answer.say));
const isStatus = (answer: Fields) =>
  /^(none|waiting for the person|getting ready)$/.test(String(answer.state)) ||
  (answer.state === "failed" && isText(answer.say)) ||
  (answer.state === "ready" &&
    Array.isArray(answer.items) &&
    answer.items.length > 0 &&
    answer.items.every(
      (item: Fields | null) =>
        isText(item?.name) &&
        typeof item.record === "object" &&
        item.record !== null,
    ));

/** Whether an answer has the shape its question asks for. */
const FITS: Record<Question, (answer: Fields) => boolean> = {
  room: okOrSay,
  link: (answer) => isAddress(answer.address) && isText(answer.say),
  status: isStatus,
  fetch: isStatus,
  remove: (answer) => okOrSay(answer) && isText(answer.say),
  where: (answer) => answer.address === null || isAddress(answer.address),
};
const QUESTIONS = Object.keys(FITS) as Question[];

type Asked<Q extends Question> = Parameters<MediaHost[Q]>[0];
type Answered<Q extends Question> = Awaited<ReturnType<MediaHost[Q]>>;

/** Ask the host one question. Its answer, or the refusal "store-down". */
export async function askHost<Q extends Question>(
  host: MediaHost,
  question: Q,
  asked: Asked<Q>,
  timeoutMs = HOST_MS[question],
): Promise<Answered<Q>> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  let code = "threw";
  try {
    const answer = await Promise.race([
      // In a `then`, so a module that throws at once is caught like the rest.
      Promise.resolve().then(() =>
        (host[question] as (asked: Asked<Q>) => unknown)(asked),
      ),
      new Promise<never>((_, failed) => {
        timer = setTimeout(() => {
          code = "late";
          failed(new Error());
        }, timeoutMs);
      }),
    ]);
    code = "shape";
    if (
      typeof answer === "object" &&
      answer !== null &&
      FITS[question](answer as Fields)
    ) {
      return answer as Answered<Q>;
    }
  } catch {
    // Said below: the host's own words may hold a name or an address.
  } finally {
    clearTimeout(timer);
  }
  const ms = Math.round(performance.now() - started);
  console.error(`media-host ${question} ${code} ${ms}ms`);
  throw new MediaRefusal("store-down");
}

/**
 * Load the media module. As with the save hook, every error says which
 * module and what to change, and stops the Studio as it starts.
 */
export async function loadMediaHost(path: string): Promise<MediaHost> {
  const file = isAbsolute(path) ? path : resolve(path);
  let module: { default?: unknown };
  try {
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    throw new Error(
      `--media ${path}: the module could not be loaded (${(error as Error).message}).`,
    );
  }
  const host = module.default as Fields | null | undefined;
  const missing = QUESTIONS.filter(
    (each) => typeof host?.[each] !== "function",
  );
  if (missing.length > 0) {
    throw new Error(
      `--media ${path}: the module must export a default object with the functions ${QUESTIONS.join(", ")}. Missing: ${missing.join(", ")}.`,
    );
  }
  return host as unknown as MediaHost;
}
