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
 * - Every file in the folder is served at `/api/theme/<path>`, so the
 *   stylesheet's `url("fonts/x.woff2")` works; only the types in TYPES,
 *   only inside the folder (its real path, so a link cannot lead out), and
 *   at most MAX_BYTES each.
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
}

export type Mode = "simple" | "advanced";

export interface Link {
  label: string;
  href: string;
}

export const MAX_LINKS = 6;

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
}

export const DEFAULT_BRAND: Brand = {
  name: "Bascik Studio",
  label: "Studio",
  logo: "/logo.svg",
  home: "",
  links: [],
  mode: "advanced",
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
  for (const link of links as unknown[]) {
    const { label: words, href } = (link ?? {}) as Record<string, unknown>;
    if (
      typeof words !== "string" ||
      words.trim() === "" ||
      words.length > 24 ||
      !isHref(href)
    ) {
      fail(
        folder,
        'each of theme.json\'s "links" is { "label": 1 to 24 characters, "href": a path from "/" or an http(s) address }.',
      );
    }
  }
  return {
    folder: real,
    name: (name as string).trim(),
    label: (label as string).trim(),
    hasLogo: existsSync(join(real, "logo.svg")),
    home: home as string,
    mode: mode as Mode,
    links: (links as Link[]).map(({ label: words, href }) => ({
      label: words.trim(),
      href,
    })),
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
