/**
 * The catalog: Bascik's example components (the repository's `examples/`
 * folder), each tested with the real compiler and in a browser before it is
 * published. An agent asked for a common part (a form, navigation, a dialog,
 * tabs) copies one from here and adapts it, instead of writing it from
 * scratch.
 *
 * The data and the selection are the ones `add-example.mjs` (the `bascik`
 * skill's script) uses: the same bundle (`examples.json`), the same loader
 * and the same rule for which files an example brings with it. Only where a
 * file lands differs: the studio writes through `project.ts`, which checks
 * every path.
 *
 * Where the examples come from, in order:
 *
 * 1. The `examples/` folder of the repository the studio runs from, read
 *    from disk on every call, with no network. That is every way the studio
 *    runs today: a checkout, and the image the Dockerfile builds (it copies
 *    the repository).
 * 2. When that folder is not there, the published bundle,
 *    `<BASCIK_DOCS_URL or https://bascik.dev>/assets/examples.json`, fetched
 *    on every call (nothing is kept between calls, so a catalog is never
 *    stale and a failure is never remembered).
 *
 * When the source cannot be reached, answers with an error, or holds
 * something that is not a bundle, the tool fails with a message that names
 * the source and what was wrong, and nothing is written: no older copy and
 * no partial catalog stands in for it.
 *
 * Sizes: 10 components and one site today, 36 files in all. Every
 * loop here is O(examples) or O(files of the examples asked for).
 */
import { existsSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { createExamplesBundle } from "../../docs/scripts/examples-bundle.ts";
import {
  loadBundle,
  selectFiles,
} from "../../skills/bascik/scripts/add-example.mjs";
import {
  addComponentFile,
  listComponents,
  removeAddedFiles,
  newComponentFile,
  MAX_SOURCE_BYTES,
  type Project,
} from "./project.ts";
import { declaredProps } from "./source.ts";

interface ExampleFile {
  path: string;
  content: string;
  uses: string[];
}

interface Example {
  name: string;
  kind: "component" | "site";
  description: string;
  files: ExampleFile[];
}

/** The examples bundle, as far as the studio reads it. */
export interface Catalog {
  examples: Example[];
}

/** One line of list_examples. */
export interface ListedExample {
  name: string;
  /** The first sentence of the example's own description. */
  description: string;
}

/** The repository's `examples/` folder, when the studio runs from one. */
const REPOSITORY_EXAMPLES = join(import.meta.dirname, "..", "..", "examples");

/**
 * The source the studio reads: the repository's `examples/` folder when it
 * is there, or undefined for the published bundle.
 */
export const defaultExamplesSource = (
  folder = REPOSITORY_EXAMPLES,
): string | undefined =>
  existsSync(join(folder, "components")) ? folder : undefined;

const isFolder = (source: string): boolean => {
  try {
    return statSync(source).isDirectory();
  } catch {
    return false;
  }
};

/** What is wrong with a bundle's shape, or null. O(files). */
function malformed(bundle: unknown): string | null {
  const examples = (bundle as { examples?: unknown } | null)?.examples;
  if (!Array.isArray(examples)) return "it has no list of examples";
  for (const example of examples as Partial<Example>[]) {
    const name = typeof example?.name === "string" ? example.name : null;
    if (name === null) return "an example has no name";
    if (example.kind !== "component" && example.kind !== "site") {
      return `${name} is neither a component nor a site`;
    }
    if (typeof example.description !== "string") {
      return `${name} has no description`;
    }
    if (!Array.isArray(example.files)) return `${name} has no list of files`;
    for (const file of example.files as Partial<ExampleFile>[]) {
      if (
        typeof file?.path !== "string" ||
        typeof file.content !== "string" ||
        !Array.isArray(file.uses) ||
        !file.uses.every((used) => typeof used === "string")
      ) {
        return `a file of ${name} lacks its path, content or uses`;
      }
    }
  }
  return null;
}

/**
 * Read the catalog from `source`: an `examples/` folder, an `examples.json`
 * file, a URL of one, or undefined for the published bundle. Throws an
 * Error that says where it read and what was wrong.
 */
export async function loadCatalog(
  source: string | undefined,
): Promise<Catalog> {
  const shown =
    source ?? "the published examples (bascik.dev, or BASCIK_DOCS_URL)";
  let bundle: unknown;
  try {
    bundle =
      source !== undefined && isFolder(source)
        ? await createExamplesBundle(source)
        : await loadBundle(source);
  } catch (error) {
    throw new Error(
      `The examples could not be read from ${shown}: ${(error as Error).message.replace(/\.$/, "")}. Nothing was written. Try again when it can be reached; until then, build the part from the project's own components (list_components).`,
    );
  }
  const wrong = malformed(bundle);
  if (wrong) {
    throw new Error(
      `The examples from ${shown} are not in a form the studio reads: ${wrong}. Nothing was written. Build the part from the project's own components (list_components).`,
    );
  }
  return bundle as Catalog;
}

const firstSentence = (text: string): string =>
  /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;

/**
 * The example components, each with the first sentence of its description.
 * `filter` keeps those whose name or whole description holds every word of
 * it, in any case. O(examples).
 */
export function listExamples(catalog: Catalog, filter = ""): ListedExample[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.examples
    .filter((example) => example.kind === "component")
    .filter((example) => {
      const text = `${example.name} ${example.description}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .map(({ name, description }) => ({
      name,
      description: firstSentence(description),
    }));
}

/** The text of a component's `@bascik` comment: what it is and how to set it up. */
const NOTES = /<!--\s*@bascik\b([\s\S]*?)-->/;
const notesOf = (html: string): string =>
  (NOTES.exec(html)?.[1] ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

export interface AddedExample {
  /** Files written, from the project's folder, absolute. */
  files: string[];
  /** What to tell the agent. */
  text: string;
}

/**
 * Copy the example component `name`, and the example components it uses,
 * into the project's first component folder.
 *
 * The rules, each checked before anything is written:
 * - No example of that name: refused, with the names there are.
 * - The project already has a component of that name, in any of its
 *   component folders: refused. The project's own component is never
 *   replaced, the same or not.
 * - An example it uses is already a component of the project: that one is
 *   kept as the project has it, and the answer says so.
 * - A file it would write is already there (a leftover beside no template),
 *   or would define a tag the project already has: refused.
 * - It names a site among the examples it uses: refused.
 * And one after writing has begun: a write that fails (a full disk, a
 * folder that cannot be written, a file somebody made at the same moment)
 * takes back the files this call wrote, and
 * the error says the project is as it was, or names what could not be
 * removed.
 */
export async function addExample(
  project: Project,
  catalog: Catalog,
  name: string,
): Promise<AddedExample> {
  const components = catalog.examples.filter(
    (example) => example.kind === "component",
  );
  const example = components.find((each) => each.name === name);
  if (!example) {
    throw new Error(
      `There is no example component "${name}". The catalog has: ${components.map((each) => each.name).join(", ")}.`,
    );
  }
  const existing = new Map(
    (await listComponents(project)).map((each) => [each.name, each.path]),
  );
  if (existing.has(name)) {
    throw new Error(
      `The project already has a component <${name}> at ${existing.get(name)}. Nothing was written. Use that one (list_components shows its props, read_component its source), or change it with edit_component.`,
    );
  }
  // The example's own files, then those of the example components it uses.
  const selected = selectFiles(catalog, [name]) as {
    example: Example;
    file: ExampleFile;
  }[];
  const kept = new Set<string>();
  const plan: { component: string; path: string; content: string }[] = [];
  for (const { example: owner, file } of selected) {
    if (owner.kind !== "component") {
      throw new Error(
        `The example ${name} names ${owner.name}, which is not a component, among those it uses. Nothing was written.`,
      );
    }
    if (existing.has(owner.name)) {
      kept.add(owner.name);
      continue;
    }
    // Every .html file in a component folder defines a tag.
    const tag = file.path.endsWith(".html")
      ? file.path.slice(file.path.lastIndexOf("/") + 1, -".html".length)
      : null;
    if (tag !== null && existing.has(tag)) {
      throw new Error(
        `${owner.name}/${file.path} in the examples would define <${tag}>, which the project already has at ${existing.get(tag)}. Nothing was written.`,
      );
    }
    if (Buffer.byteLength(file.content) > MAX_SOURCE_BYTES) {
      throw new Error(
        `${owner.name}/${file.path} in the examples is larger than 1 MiB. Nothing was written.`,
      );
    }
    plan.push({
      component: owner.name,
      path: file.path,
      content: file.content,
    });
  }
  // Every destination is checked before the first file is written.
  for (const each of plan) newComponentFile(project, each.component, each.path);
  const added: { file: string; source: string }[] = [];
  try {
    for (const each of plan) {
      const file = await addComponentFile(
        project,
        each.component,
        each.path,
        each.content,
      );
      added.push({ file, source: each.content });
    }
  } catch (error) {
    // A disk that fills, a folder that cannot be written: take back what
    // this call wrote, so the project is as it was and a retry is not
    // refused as "already there".
    const left = await removeAddedFiles(added);
    throw new Error(
      `The example ${name} could not be written (${(error as Error).message}). ${
        left.length === 0
          ? "The files already written were removed: nothing was added."
          : `These files were written and are still there, since they could not be removed or somebody changed them; see what they hold before trying again: ${left.map((file) => shown(project, file)).join(", ")}.`
      }`,
    );
  }

  const files = added.map(({ file }) => file);
  const html =
    example.files.find((file) => file.path === `${name}.html`)?.content ?? "";
  // A prop whose default is empty stays out of the tag to copy: an empty one
  // is a value too, and `disabled=""` turns a field off.
  const declared = Object.entries(declaredProps(html));
  const props = declared
    .filter(([, value]) => value !== "")
    .map(
      ([prop, value]) =>
        `data-bascik-prop-${prop}="${value.replaceAll('"', "&quot;")}"`,
    );
  const leftOut = declared
    .filter(([, value]) => value === "")
    .map(([prop]) => `data-bascik-prop-${prop}`);
  const others = [...new Set(plan.map((each) => each.component))].filter(
    (each) => each !== name,
  );
  const lines = [
    `Added the component <${name}> from Bascik's tested examples.`,
    `Wrote: ${files.map((file) => shown(project, file)).join(", ")}.`,
    ...(others.length > 0
      ? [
          `Also added, because it uses them: ${others.map((each) => `<${each}>`).join(", ")}.`,
        ]
      : []),
    ...(kept.size > 0
      ? [
          `Kept the project's own ${[...kept].map((each) => `<${each}>`).join(", ")}, which it uses: check that it still fits.`,
        ]
      : []),
    `Use it in a page as <${name}${props.map((prop) => ` ${prop}`).join("")} /> (edit_page or write_page); what goes inside the tag fills its slot, if it has one.`,
    ...(leftOut.length > 0
      ? [
          `It also takes ${leftOut.join(", ")}. Write one only with a value; its notes say what each is for.`,
        ]
      : []),
    `Its own notes:\n${notesOf(html)}`,
    "Adapt it with edit_component rather than rewriting it: tokens first (list_tokens).",
  ];
  return { files, text: lines.join("\n") };
}

/** A file as the tools show it: from the project's folder, with `/`. */
const shown = (project: Project, file: string): string =>
  relative(project.root, file).split(sep).join("/");
