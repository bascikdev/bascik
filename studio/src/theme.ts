/**
 * A theme for the studio's own interface (`--theme <folder>`): its name,
 * its logo, and a stylesheet that sets the studio's tokens (colors, fonts,
 * radii), so a host can dress the studio in its own brand. The rules:
 * - The folder holds `theme.json` (`{ "name": "…" }`, 1 to 40 characters;
 *   an optional `label` of at most 24 shown beside the logo) and
 *   `theme.css`; `logo.svg` is optional. `home` (optional) is where the
 *   logo leads, and `links` (optional, at most MAX_LINKS) are the host's
 *   own links in the studio's header, such as an account page or sign-out:
 *   each `{ "label": 1 to 24 characters, "href": a path from "/" or an
 *   http(s) address }`, so a link can never run script. `mode` (optional)
 *   is the words the studio starts in: "simple" (plain words, for people
 *   who are not developers) or "advanced" (the developer's terms: props,
 *   variants, source), the default. The person can switch; their choice
 *   is kept in their browser. A folder without them, or with a
 *   name that breaks the rule, stops the studio at start with the reason,
 *   never a half-themed studio.
 * - `account` (optional) puts the host's account menu in the header: one
 *   person icon button named `label` (1 to 24 characters), opening a menu
 *   of the host's `links` (at most MAX_LINKS, each a link as above), the
 *   Simple/Advanced switch as one row, and `last` (a link, such as sign
 *   out) at the end. With it, the switch is not in the bar.
 * - `action` (optional) is the one thing the host most wants a person to
 *   find, such as publishing the site: a link as above, drawn as a button
 *   with its words, before the assistant's status and the person icon. On a phone it is the first row of
 *   the menu. A link, not a command: what it does is the host's.
 * - `assistant` (optional) is how the host connects the person's own AI
 *   assistant, in place of the studio's own instructions: a `title` (1 to
 *   40 characters), `status` (an address on the host that answers JSON
 *   `{ "connected": [{ "name": "…", "since": "…" }] }` for the signed-in
 *   person; the studio reads it with the person's cookies), `connect` (the
 *   host's page that connects or manages one) and `examples` (4 to 6
 *   requests to try, each 1 to MAX_EXAMPLE characters). The header shows
 *   the same state as a small status link.
 * - Every file in the folder is served at `/api/theme/<path>`, so the
 *   stylesheet's `url("fonts/x.woff2")` works; only the types in TYPES,
 *   only inside the folder (its real path, so a link cannot lead out), and
 *   at most MAX_BYTES each.
 * - The page's icon (`<link rel="icon">`) is `/api/theme/icon.svg`, which
 *   always answers: the theme's `icon.svg` (optional; square, as a browser
 *   draws an icon in a square), else its `logo.svg`, else the studio's own
 *   square icon (STUDIO_ICON), so a browser never asks for a missing
 *   `favicon.ico`, with or without a theme.
 * - With no theme the studio is Bascik Studio: its own logo and look.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";

export interface Theme {
  /** The folder's real path. */
  folder: string;
  name: string;
  /** Words shown beside the logo, or "" for the logo alone. */
  label: string;
  hasLogo: boolean;
  /** Where the logo leads, or "" for nowhere. */
  home: string;
  links: Link[];
  mode: Mode;
  action: Link | null;
  account: Account | null;
  assistant: Assistant | null;
}

/** The host's account menu (theme.json `account`). */
export interface Account {
  label: string;
  links: Link[];
  last: Link | null;
}

/** How the host connects the person's AI assistant (theme.json `assistant`). */
export interface Assistant {
  title: string;
  status: string;
  connect: string;
  examples: string[];
}

export type Mode = "simple" | "advanced";

export interface Link {
  label: string;
  href: string;
}

export const MAX_LINKS = 6;
/** The longest request to try, so each reads on one or two lines. */
export const MAX_EXAMPLE = 120;

/** A path on this host ("/account") or an http(s) address; nothing else. */
export const isHref = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 2048 &&
  (/^\/(?!\/)/.test(value) || /^https?:\/\/[^\s]+$/.test(value));

/** What the interface needs to draw the brand: `/api/theme/theme.json`. */
export interface Brand {
  name: string;
  label: string;
  logo: string;
  home: string;
  links: Link[];
  mode: Mode;
  action: Link | null;
  account: Account | null;
  assistant: Assistant | null;
}

/** The studio's own square icon, for the browser tab. */
export const STUDIO_ICON = "/icon.svg";

export const DEFAULT_BRAND: Brand = {
  name: "Bascik Studio",
  label: "Studio",
  logo: "/logo.svg",
  home: "",
  links: [],
  mode: "advanced",
  action: null,
  account: null,
  assistant: null,
};

export const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
};

export const MAX_BYTES = 2 * 1024 * 1024;

const fail = (folder: string, why: string): never => {
  throw new Error(`The theme in ${folder} cannot be used: ${why}`);
};

const LINK_RULE =
  '{ "label": 1 to 24 characters, "href": a path from "/" or an http(s) address }';

/** A link, trimmed, or null when it breaks LINK_RULE. */
function linkOf(value: unknown): Link | null {
  const { label, href } = (value ?? {}) as Record<string, unknown>;
  if (
    typeof label !== "string" ||
    label.trim() === "" ||
    label.length > 24 ||
    !isHref(href)
  ) {
    return null;
  }
  return { label: label.trim(), href };
}

const isText = (value: unknown, most: number): value is string =>
  typeof value === "string" && value.trim() !== "" && value.length <= most;

function accountOf(folder: string, value: unknown): Account | null {
  if (value === undefined) return null;
  const { label, links = [], last } = (value ?? {}) as Record<string, unknown>;
  if (!isText(label, 24)) {
    fail(
      folder,
      'theme.json\'s "account" needs a "label" of 1 to 24 characters.',
    );
  }
  if (!Array.isArray(links) || links.length > MAX_LINKS) {
    fail(
      folder,
      `theme.json's "account.links" is a list of at most ${MAX_LINKS}.`,
    );
  }
  const checked = (links as unknown[]).map(linkOf);
  if (checked.includes(null)) {
    fail(folder, `each of theme.json's "account.links" is ${LINK_RULE}.`);
  }
  const end = last === undefined ? null : linkOf(last);
  if (last !== undefined && end === null) {
    fail(folder, `theme.json's "account.last" is ${LINK_RULE}.`);
  }
  return {
    label: (label as string).trim(),
    links: checked as Link[],
    last: end,
  };
}

function assistantOf(folder: string, value: unknown): Assistant | null {
  if (value === undefined) return null;
  const { title, status, connect, examples } = (value ?? {}) as Record<
    string,
    unknown
  >;
  if (!isText(title, 40)) {
    fail(
      folder,
      'theme.json\'s "assistant" needs a "title" of 1 to 40 characters.',
    );
  }
  if (!isHref(status) || !isHref(connect)) {
    fail(
      folder,
      'theme.json\'s "assistant.status" and "assistant.connect" are each a path from "/" or an http(s) address.',
    );
  }
  if (
    !Array.isArray(examples) ||
    examples.length < 4 ||
    examples.length > 6 ||
    !examples.every((example) => isText(example, MAX_EXAMPLE))
  ) {
    fail(
      folder,
      `theme.json's "assistant.examples" is a list of 4 to 6 requests, each 1 to ${MAX_EXAMPLE} characters.`,
    );
  }
  return {
    title: (title as string).trim(),
    status: status as string,
    connect: connect as string,
    examples: (examples as string[]).map((example) => example.trim()),
  };
}

/** Read and check a theme folder. Throws with the reason when it breaks a rule. */
export function readTheme(folder: string): Theme {
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    fail(folder, "it is not a folder.");
  }
  const real = realpathSync(folder);
  for (const file of ["theme.json", "theme.css"]) {
    if (!existsSync(join(real, file))) fail(folder, `it has no ${file}.`);
  }
  let info: unknown;
  try {
    info = JSON.parse(readFileSync(join(real, "theme.json"), "utf8"));
  } catch {
    fail(folder, "theme.json is not JSON.");
  }
  const {
    name,
    label = "",
    home = "",
    links = [],
    mode = "advanced",
    action,
    account,
    assistant,
  } = (info ?? {}) as Record<string, unknown>;
  if (mode !== "simple" && mode !== "advanced") {
    fail(folder, 'theme.json\'s "mode" is "simple" or "advanced".');
  }
  if (typeof name !== "string" || name.trim() === "" || name.length > 40) {
    fail(folder, 'theme.json needs a "name" of 1 to 40 characters.');
  }
  if (typeof label !== "string" || label.length > 24) {
    fail(folder, 'theme.json\'s "label" is text of at most 24 characters.');
  }
  if (home !== "" && !isHref(home)) {
    fail(
      folder,
      'theme.json\'s "home" is a path from "/" or an http(s) address.',
    );
  }
  if (!Array.isArray(links) || links.length > MAX_LINKS) {
    fail(folder, `theme.json's "links" is a list of at most ${MAX_LINKS}.`);
  }
  const checked = (links as unknown[]).map(linkOf);
  if (checked.includes(null)) {
    fail(folder, `each of theme.json's "links" is ${LINK_RULE}.`);
  }
  const button = action === undefined ? null : linkOf(action);
  if (action !== undefined && button === null) {
    fail(folder, `theme.json's "action" is ${LINK_RULE}.`);
  }
  return {
    folder: real,
    name: (name as string).trim(),
    label: (label as string).trim(),
    hasLogo: existsSync(join(real, "logo.svg")),
    home: home as string,
    mode: mode as Mode,
    links: checked as Link[],
    action: button,
    account: accountOf(folder, account),
    assistant: assistantOf(folder, assistant),
  };
}

/** The brand the interface draws, with or without a theme. */
export const brandOf = (theme: Theme | null): Brand =>
  theme === null
    ? DEFAULT_BRAND
    : {
        name: theme.name,
        label: theme.label,
        logo: theme.hasLogo ? "/api/theme/logo.svg" : DEFAULT_BRAND.logo,
        home: theme.home,
        links: theme.links,
        mode: theme.mode,
        action: theme.action,
        account: theme.account,
        assistant: theme.assistant,
      };

/**
 * A file of the theme by its path under the folder, as served: its bytes
 * and type, or null when there is no such file, its type is not served, it
 * is too large, or it is outside the folder.
 */
export function themeFile(
  theme: Theme,
  path: string,
): { bytes: Buffer; type: string } | null {
  const type = TYPES[extname(path).toLowerCase()];
  if (!type || path.includes("\0")) return null;
  const full = resolve(theme.folder, path);
  if (!full.startsWith(theme.folder + sep) || !existsSync(full)) return null;
  const real = realpathSync(full);
  if (!real.startsWith(theme.folder + sep)) return null;
  const stat = statSync(real);
  if (!stat.isFile() || stat.size > MAX_BYTES) return null;
  return { bytes: readFileSync(real), type };
}
