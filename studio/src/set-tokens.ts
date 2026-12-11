/**
 * set_tokens: change or add the site's design tokens, the custom properties
 * on `:root` in its global stylesheet, so a new look (a brand, a mood)
 * reaches everything built with `var(--name)`, the shared header, footer,
 * links, buttons and focus rings included.
 *
 * The rules:
 * - The tokens are written as CSS declarations, `--name: value;` each.
 * - All of one call go to one stylesheet: the one named, else the one that
 *   declares the first of them that the site has, else the first global
 *   stylesheet (list_tokens lists them, in link order). A token the site
 *   declares in another stylesheet is refused, with which one.
 * - A token written `light-dark(light, dark)` takes both values again
 *   (css.ts, `setRootCustomProperties`).
 * - The stylesheet is written only when it still holds what was read.
 * - The answer says each token's old and new value and the pages the
 *   stylesheet styles, and the canvas marks those pages changed.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  setRootCustomProperties,
  tokenDeclarations,
  type TokenChange,
} from "./css.ts";
import { writeIfUnchanged, type Project } from "./project.ts";
import { pagesLinking, readTokens } from "./tokens.ts";

export interface TokensSet {
  /** The stylesheet, from the project's folder. */
  file: string;
  path: string;
  changes: TokenChange[];
  pages: string[];
}

export async function setTokens(
  project: Project,
  declarations: string,
  stylesheet?: string,
): Promise<TokensSet> {
  const wanted = tokenDeclarations(declarations);
  const site = await readTokens(project);
  if (site.stylesheets.length === 0) {
    throw new Error(
      "The site has no global stylesheet: no page or component links a .css file in src/pages. Link one from the site's head component first.",
    );
  }
  const declaredIn = new Map(site.tokens.map((each) => [each.name, each.file]));
  let file: string;
  if (stylesheet !== undefined) {
    if (!site.stylesheets.includes(stylesheet)) {
      throw new Error(
        `${stylesheet} is not one of the site's global stylesheets: ${site.stylesheets.join(", ")}.`,
      );
    }
    file = stylesheet;
  } else {
    file =
      wanted.map((each) => declaredIn.get(each.name)).find(Boolean) ??
      site.stylesheets[0]!;
  }
  for (const each of wanted) {
    const other = declaredIn.get(each.name);
    if (other !== undefined && other !== file) {
      throw new Error(
        `${each.name} is declared in ${other}, not ${file}. Set it in its own call with stylesheet: "${other}".`,
      );
    }
  }
  const path = join(project.root, file);
  const before = await readFile(path, "utf8");
  const { css, changes } = setRootCustomProperties(before, wanted);
  await writeIfUnchanged(
    path,
    before,
    css,
    `${file} changed since it was read. Call set_tokens again.`,
  );
  return { file, path, changes, pages: await pagesLinking(project, path) };
}
