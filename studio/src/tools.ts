/**
 * What an agent can do in the studio, as tools, served over MCP
 * (`mcp.ts`). The agent is the person's own (Claude Code, VS Code Copilot, a
 * local model); its client asks the person before a call through its own
 * permission prompt, so the tools carry no approval rule of their own.
 */
import {
  comparePage,
  comparisonText,
  forgetDraft,
  noteDraft,
  promoteDraft,
} from "./compare.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewPage, type Review } from "./review/review.ts";
import { checked, CHECKER, runningUrl, type Checker } from "./after-change.ts";
import {
  addExample,
  defaultExamplesSource,
  listExamples,
  loadCatalog,
} from "./examples.ts";
import { declaredProps, textHash } from "./source.ts";
import {
  addFrame,
  frameBeside,
  frameRoute,
  loadCanvas,
  openPage,
  placeFrame,
  removeFrame,
  type Frame,
} from "./canvas.ts";
import {
  changeElement,
  componentVariants,
  createVariant,
  describeElement,
  readChange,
  SELECT_AGAIN,
  type ElementChange,
} from "./element.ts";
import { readTokens } from "./tokens.ts";
import { setTokens } from "./set-tokens.ts";
import { styleWarnings, withWarnings } from "./style-warnings.ts";
import { noteOpen, told } from "./changes.ts";
import { pageTree } from "./navigator.ts";
import { buildSite, listRoutes, PAGE_OF_ROUTES } from "./routes.ts";
import { deletePost, listPosts, newPost, readPost, savePost } from "./posts.ts";
import {
  listCollections,
  listEntries,
  newEntry,
  readEntry,
  saveEntry,
} from "./collections.ts";
import {
  describeSelection,
  loadSelection,
  saveSelection,
} from "./selection.ts";
import {
  copyPage,
  deletePage,
  listComponents,
  listFiles,
  listProjectFiles,
  forNewFile,
  fromProjectOrSrc,
  projectFile,
  readProjectFile,
  saveProjectFile,
  editComponent,
  editPage,
  editProjectFile,
  componentFile,
  pageExists,
  listPages,
  OPEN_AGAIN,
  whyNot,
  pageFile,
  readComponent,
  readPage,
  routeOf,
  saveComponent,
  savePage,
  type Edit,
  type Project,
} from "./project.ts";

/** One named value in a tool's input, as JSON Schema writes it. */
export type ToolInputProperty =
  | { type: "string"; description?: string; enum?: readonly string[] }
  | { type: "boolean"; description?: string }
  | { type: "integer"; description?: string };

/** A JSON Schema for a tool's input: an object of named values. */
export interface ToolInputSchema {
  type: "object";
  properties: Record<string, ToolInputProperty>;
  required?: readonly string[];
}

/** A tool's answer with more than text: images, base64, or a file's version. */
export interface ToolAnswer {
  text: string;
  /**
   * The version of the file read or written whole, for the tool that
   * replaces it. Sent as a text of its own, so it is never taken for a part
   * of the file.
   */
  version?: string;
  images: { data: string; mimeType: "image/png" | "image/jpeg" }[];
}

/**
 * Something an agent can call. `run` returns text for the agent to read,
 * usually JSON, or text with images; a thrown error is reported to it as a
 * failed call, with the error's message, so it can try something else.
 */
export interface Tool {
  name: string;
  description: string;
  inputSchema: ToolInputSchema;
  run(
    input: Record<string, unknown>,
  ): Promise<string | ToolAnswer> | string | ToolAnswer;
}

/**
 * What every connected agent is told when it connects (the MCP
 * `instructions`): the studio's working rules. 250 words at most, and the
 * essential ones in the first 512 characters (a client may show or keep
 * only the start; `tools.test.ts` checks both).
 */
export const STUDIO_INSTRUCTIONS = [
  "Bascik Studio: you build this project's pages with a person who may not be a developer.",
  "- Do all they ask, and only that, in one go; leave a plain gap for a fact you lack, then ask.",
  "- Tell them in plain words what changed, on which pages and in which file; open_page shows it.",
  "- Build with its components, their variants and tokens (var(--name)). Never write a style attribute.",
  "- Every change answers with review findings: fix every finding at its source.",
  "- First read list_components, list_tokens, list_pages.",
  "- A common part (form, header, menu, tabs): list_examples, then add_example and adapt it.",
  "- Styles go in a component's scoped <style>, one item's own color too; a look for one use is a variant.",
  "- A page is a list of component tags: keep the site's own header, footer and head components; a new section is a new component.",
  "- Design for 360px first; it must hold from 360 up to very wide screens: cap content, keep backgrounds full width.",
  "- For a look of the whole site, first set_tokens.",
  "- review_page the other pages a change names. Shared component: fix the component (every page using it improves) and say which pages change. Never hide a finding with a one-page variant. Only for a finding outside the project (shared with other sites): say what is wrong and ask first. Look at the screenshots; check notChecked yourself or say so.",
  "- Follow the person's installed design guidance or design skills.",
].join("\n");

const PAGE = {
  type: "string",
  description:
    "The page's path under src/pages, such as index.html or blog/first-post.html.",
} as const;

const POST_SLUG = {
  type: "string",
  description: "The file name in content/posts without .md, from list_posts.",
} as const;

const COLLECTION = {
  type: "string",
  description:
    "A folder directly in content/, from list_collections, such as team.",
} as const;

const ENTRY_SLUG = {
  type: "string",
  description: "The entry's file name without .md, from list_entries.",
} as const;

/**
 * What write_page and write_component both say of the words they are given:
 * an agent writes with either, and some clients show it only the tools'
 * descriptions (README, "Build with your agent").
 */
const TRUE_WORDS =
  "Words about the person, their life, work, business or customers say only what they told you: no made-up story, habit, opinion or praise, and nothing a shop has, does or offers that they did not name. Write it now all the same, with a plain gap such as [how you started] for what is missing, and ask for it in your reply. Say what visitors must or need not do (sign up, pay, bring, read first) only if they did. Every link leads somewhere real, or your reply names it.";

const ELEMENT_AT = {
  type: "string",
  description:
    "An element's source position, file:line:column, such as src/pages/index.html:12:5, from get_selection or a review finding.",
} as const;

/** The inspector's changes change_element makes: all but extract (extract_selection). */
const CHANGE_OPS = [
  "text",
  "prop",
  "setting",
  "style",
  "remove",
  "duplicate",
  "insert",
  "move",
  "step",
  "variant",
  "new-variant",
  "variant-style",
] as const;

/** What change_element says it did, by op. */
const CHANGE_DONE: Record<ElementChange["op"], string> = {
  text: "Set its text.",
  words: "Set its words.",
  prop: "Set the prop.",
  setting: "Set it.",
  style: "Set the style in the component's scoped style.",
  remove: "Removed it.",
  duplicate: "Put a copy after it.",
  insert: "Put the component's tag after it.",
  extract: "Made a component of it.",
  move: "Moved it.",
  step: "Moved it one place.",
  variant: "Set the variant it picks.",
  "new-variant": "Made the variant and picked it.",
  "variant-style": "Set the style of the variant it picks.",
};

const FRAME_ID = {
  type: "string",
  description: "A frame's id from list_frames, such as f2.",
} as const;

const schema = (
  properties: ToolInputSchema["properties"],
  required: string[] = Object.keys(properties),
): ToolInputSchema => ({ type: "object", properties, required });

/** The version a whole-file tool was sent, with or without the label it is
    given with (mcp.ts); an empty one is none, as an empty value is for every
    tool. */
const readVersion = (input: Record<string, unknown>): string | undefined =>
  (input.version as string | undefined)?.replace(/^version:/, "").trim() ||
  undefined;

/** A file's whole text, with the version a tool that replaces it needs. */
const whole = (text: string): ToolAnswer => ({
  text,
  version: textHash(text),
  images: [],
});

/** What was said of a file written whole, with the version it has now. */
const wrote = (source: string, text: string): ToolAnswer => ({
  ...whole(source),
  text,
});

/** The version a tool that writes a whole file takes. */
const READ_VERSION = {
  type: "string",
  description:
    "To replace what is there: the version given with its text when you read it, or by your last write. A project whose save hook formats files may have written it again since: when a write is refused as changed, read it again. Leave it out to create.",
} as const;

const json = (value: unknown): string => JSON.stringify(value, null, 2);

const describeFrame = (frame: Frame) => ({
  ...frame,
  route: frameRoute(frame),
});

/** The integers of an input that are there, by name. */
const numbers = <Key extends string>(
  input: Record<string, unknown>,
  keys: readonly Key[],
): Partial<Record<Key, number>> => {
  const found: Partial<Record<Key, number>> = {};
  for (const key of keys) {
    if (typeof input[key] === "number") found[key] = input[key];
  }
  return found;
};

/** What the tools read from outside the project; tests give their own. */
export interface StudioToolOptions {
  /** Where the catalog is read from (examples.ts, loadCatalog). */
  examples?: string;
  /** How a change is checked (after-change.ts). */
  checker?: Checker;
}

/**
 * The studio's tools. Every tool's answer ends with what the review finds
 * on a page the call changed, or why none was checked (after-change.ts); a
 * call that changes no page answers as written here.
 */
export function studioTools(
  project: Project,
  options: StudioToolOptions = {},
): Tool[] {
  const examples = options.examples ?? defaultExamplesSource();
  return toolsOf(project, examples).map((tool) => ({
    ...tool,
    run: async (input) => {
      const { value, note } = await checked(
        project,
        async () => {
          try {
            return await tool.run(input);
          } catch (error) {
            throw forAgent(error);
          }
        },
        options.checker ?? CHECKER,
      );
      if (note === null) return value;
      return typeof value === "string"
        ? `${value}\n\n${note}`
        : { ...value, text: `${value.text}\n\n${note}` };
    },
  }));
}

/** What a refusal tells the person at the canvas to do, and what an agent can
    do instead. */
const AGENT_WORDS: readonly [person: string, agent: string][] = [
  [
    SELECT_AGAIN,
    "Read it again (describe_element or read_component) and make the change to what it holds now. To change what the person has selected, ask them to select it again.",
  ],
  [
    OPEN_AGAIN,
    "Read it again, make your change to what it holds now, and send the new version.",
  ],
];

/** A refusal written for the person, as an agent can act on it. */
function forAgent(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const told = AGENT_WORDS.reduce(
    (message, [person, agent]) => message.replace(person, agent),
    error.message,
  );
  return told === error.message ? error : new Error(told);
}

/**
 * Where a page just written shows, to end the sentence that says it was
 * written: the page is there whatever becomes of its frame, so a frame that
 * could not be added never makes the call a failure.
 */
const shownIn = (frame: Promise<Frame>, where = ""): Promise<string> =>
  frame.then(
    ({ id }) => `, in frame ${id}${where}.`,
    (error) =>
      `. It could not be put on the canvas: ${whyNot(error)} Do not write the page again: open_page shows it.`,
  );

/** The person's selection follows the element a change was made to. The
    change is made by now: when the element cannot be found again (somebody
    changed the file since), its frame alone stays selected. */
async function followSelection(
  project: Project,
  frame: string,
  { at, version }: { at: string | null; version: string },
): Promise<void> {
  await saveSelection(project, { frame, at, version }).catch(() =>
    saveSelection(project, { frame, at: null }),
  );
}

function toolsOf(project: Project, examples: string | undefined): Tool[] {
  return [
    {
      name: "list_examples",
      description:
        "List Bascik's example components: parts already written and tested in a browser, to copy instead of writing one from scratch. Call it before you write a common part: a form, a site header with navigation, a footer, a dialog, a menu, tabs, a filtered list, a copy button, a theme switch. Returns each one's name and what it is. Copy one into the project with add_example.",
      inputSchema: schema(
        {
          filter: {
            type: "string",
            description:
              'Words the name or description must hold, such as "form" or "dialog". Left out, every example.',
          },
        },
        [],
      ),
      run: async (input) =>
        json(
          listExamples(
            await loadCatalog(examples),
            input.filter as string | undefined,
          ),
        ),
    },
    {
      name: "add_example",
      description:
        "Copy an example component from list_examples into the project's first component folder (usually src/components), with any example components it uses. Writes nothing and says why when the project already has a component of that name, or when the examples cannot be read. The answer gives the files written, the tag to put in a page with its props, and the example's own setup notes. Then adapt it to the site with edit_component (tokens first); do not rewrite it.",
      inputSchema: schema({
        name: {
          type: "string",
          description: "An example's name from list_examples.",
        },
      }),
      run: async (input) => {
        const added = await addExample(
          project,
          await loadCatalog(examples),
          input.name as string,
        );
        return told(project, added.files, added.text);
      },
    },
    {
      name: "list_frames",
      description:
        "List the frames on the canvas: each shows one page of the project at one size. Returns id, page, route, x, y, width and height.",
      inputSchema: schema({}),
      run: async () => json((await loadCanvas(project)).map(describeFrame)),
    },
    {
      name: "get_selection",
      description:
        'What the person has selected on the canvas: nothing, a frame, or one element with its file, line, text, props and source, whether it is in a page or a component (and in a shared component folder outside the project), and, inside a component, its rule in the component\'s scoped style. Call it when they say "this", "here" or "the selected one".',
      inputSchema: schema({}),
      run: async () => json(await describeSelection(project)),
    },
    {
      name: "extract_selection",
      description:
        "Make a component of the element the person has selected on a page: its markup moves to <name>/<name>.html in the first component folder the config names (usually src/components), each piece of text in it becomes a prop, and the page gets the component's tag in its place. Use it when a section is worth a name or will be used more than once. Afterwards read_component to add scoped styles.",
      inputSchema: schema({
        name: {
          type: "string",
          description:
            "The new component's tag name: lowercase words joined by hyphens, such as book-card.",
        },
      }),
      run: async (input) => {
        const selection = await loadSelection(project);
        if (!selection?.at) {
          throw new Error(
            "No element is selected. Ask the person to click one on the canvas.",
          );
        }
        const name = input.name as string;
        await changeElement(project, selection.at, selection.version ?? "", {
          op: "extract",
          name,
        });
        await saveSelection(project, { frame: selection.frame, at: null });
        return told(
          project,
          [markFile(selection.at)],
          `Made the component <${name}> from the selection.`,
        );
      },
    },
    {
      name: "duplicate_page",
      description:
        "Copy a page to a new page, to try another direction beside the original: its frame appears next to the others. Name drafts under drafts/, such as drafts/home-bold.html.",
      inputSchema: schema(
        {
          page: PAGE,
          as: {
            type: "string",
            description:
              "The new page's path. Left out, it is the next free drafts/<name>-<number>.html.",
          },
        },
        ["page"],
      ),
      run: async (input) => {
        const as = await copyPage(
          project,
          input.page as string,
          input.as as string | undefined,
        );
        await noteDraft(project, as, input.page as string);
        const shown = await shownIn(
          frameBeside(project, as, input.page as string),
          " beside the original",
        );
        return told(
          project,
          [pageFile(project, as)],
          `Copied ${input.page} to ${as}, served at ${routeOf(as)}${shown}`,
        );
      },
    },
    {
      name: "promote_page",
      description:
        "Make a draft the real page: replace a page's source with the draft's and delete the draft. Use it when the person has picked the direction they want. Only a draft is used this way (a page under drafts/, or one made with duplicate_page): any other page named as the draft is refused, since it would be deleted.",
      inputSchema: schema(
        {
          draft: { type: "string", description: "The draft page's path." },
          page: {
            type: "string",
            description:
              "The page it replaces. Left out, the page the draft was copied from.",
          },
        },
        ["draft"],
      ),
      run: async (input) => {
        const draft = input.draft as string;
        const page = await promoteDraft(
          project,
          draft,
          await listPages(project),
          input.page as string | undefined,
          true,
        );
        return told(
          project,
          [pageFile(project, page)],
          `${page} now has what ${draft} had, and ${draft} is deleted.`,
        );
      },
    },
    {
      name: "compare_page",
      description:
        "Say what a draft changes, block by block, against the page it was copied from (duplicate_page notes which), or against the page you name: each block added, removed, moved or changed, with what differs and its source position. Use it before promote_page, and tell the person the differences in plain words. Components are shared by both pages, so a change inside a component is not a difference.",
      inputSchema: schema(
        {
          draft: { type: "string", description: "The draft page's path." },
          page: {
            type: "string",
            description:
              "The page to compare it with. Left out, the page the draft was copied from.",
          },
        },
        ["draft"],
      ),
      run: async (input) =>
        comparisonText(
          await comparePage(
            project,
            input.draft as string,
            await listPages(project),
            input.page as string | undefined,
          ),
        ),
    },
    {
      name: "list_files",
      description:
        "List the project's text files. Without all: the files under src (paths from src): pages, components, global stylesheets (often pages/css/), and shared scripts (lib/); then the files in component folders outside src, such as ../components/site-header/links.ts. With all: true, every file read_file and write_file reach, by path from the project's folder: also bascik.config.ts, scripts/ (build tasks), content/ (articles), src/api/ (form handlers). Files starting with \".\" (.env), node_modules and dist are never listed. Read the global stylesheet before designing, for the site's colors, fonts and spacing tokens.",
      inputSchema: schema(
        {
          all: {
            type: "boolean",
            description:
              "true: every reachable file in the project, from its folder.",
          },
        },
        [],
      ),
      run: async (input) =>
        json(
          input.all === true
            ? await listProjectFiles(project)
            : await listFiles(project),
        ),
    },
    {
      name: "list_pages",
      description:
        "List the site's pages as the person's navigator shows them: Home first, then by web address, error pages last. Each row has page (its file under src/pages), route, name (the plain name the person sees, such as Home or Blog posts), kind (home, page, template, error, folder), depth, live (server or stream when it is made for each visitor), onCanvas and changed. A template (blog/[slug]/index.html) is one file that makes many pages: routes is how many the last build made (null when the site was never built; build_site builds it). Use list_routes for those pages. Paged: limit rows (default 100, at most 500) from offset; folder (such as /blog/) lists one folder. When you tell the person about pages, use the plain names.",
      inputSchema: schema(
        {
          folder: {
            type: "string",
            description: "A web address folder, such as /blog/.",
          },
          offset: { type: "integer", description: "Default 0." },
          limit: { type: "integer", description: "Default 100, at most 500." },
          find: {
            type: "string",
            description:
              "Words to find in a page's plain name, address or file, any case.",
          },
        },
        [],
      ),
      run: async (input) =>
        json(
          await pageTree(project, {
            folder: input.folder as string | undefined,
            find: input.find as string | undefined,
            ...numbers(input, ["offset", "limit"]),
          }),
        ),
    },
    {
      name: "list_routes",
      description:
        "List the pages a dynamic route template makes (blog/[slug]/index.html makes /blog/hello-world/ and the rest), from the site's last build, sorted by address, at most 50 from offset. Each has url and a plain name. built says which build the list is from and when; null means the site was never built: call build_site, then list again. Open one on the person's canvas with open_page { page: the template, route: its url }. Tell the person the page's name, not its address, unless they asked for addresses.",
      inputSchema: schema(
        {
          template: {
            type: "string",
            description:
              "The template's file under src/pages, as list_pages gives it.",
          },
          offset: { type: "integer", description: "Default 0." },
          limit: { type: "integer", description: "Default 50, at most 50." },
        },
        ["template"],
      ),
      run: async (input) =>
        json(
          await listRoutes(
            project,
            input.template as string,
            typeof input.offset === "number" ? input.offset : 0,
            typeof input.limit === "number" ? input.limit : PAGE_OF_ROUTES,
          ),
        ),
    },
    {
      name: "open_page",
      description:
        "Show a page on the person's canvas: its frame comes into view, added first when the canvas does not show it yet (the canvas shows only the pages someone opened). For a template, give route: one of the pages it makes, from list_routes. Afterwards tell the person which page you opened, by its plain name.",
      inputSchema: schema(
        {
          page: {
            type: "string",
            description:
              "The page's file under src/pages, such as about.html or blog/[slug]/index.html.",
          },
          route: {
            type: "string",
            description:
              "For a template only: the page's address, such as /blog/hello-world/.",
          },
        },
        ["page"],
      ),
      run: async (input) => {
        const { frame, opened } = await openPage(
          project,
          input.page as string,
          input.route as string | undefined,
        );
        await noteOpen(project, frame.id);
        return `${opened ? "Opened" : "Showed"} ${input.page} at ${frameRoute(frame)} in frame ${frame.id}.`;
      },
    },
    {
      name: "build_site",
      description:
        "Build the whole site the way publishing does (bascik --build), into the studio's own folder (.bascik/studio/build; the site's dist is not touched), so its dynamic pages (blog posts, tag pages) can be listed with list_routes and the person's navigator shows them. Takes seconds to a few minutes. Returns whether it worked, how long it took and, when it failed, the last lines it printed. A site with no web address yet is built here with http://localhost:8080 in its place; publishing can still stop until BASCIK_SITE_URL is set to the real address. Afterwards tell the person in plain words whether the site built, and if not, what failed.",
      inputSchema: schema({}),
      run: async () => {
        const result = await buildSite(project);
        return json({
          ...result,
          ...(result.ok ? {} : { note: "The build failed: read output." }),
        });
      },
    },
    {
      name: "explain_block",
      description:
        "Say what made a block on a page, in plain words for the person (plain) and in a developer's (advanced): words written on the page, a reusable block and how many pages use it, the layout every blog post uses, or a part filled in when the site builds, made fresh for each visitor, or arriving after the page appears (with each script's line). Also gives the file and line to open. Without at, the person's selection. Only what the source says is stated. Tell the person the plain line, then what they can ask you to change.",
      inputSchema: schema({ at: ELEMENT_AT }, []),
      run: async (input) => {
        let at = input.at as string | undefined;
        if (!at) {
          const selection = await loadSelection(project);
          if (!selection?.at) {
            throw new Error(
              "No element is selected and no at was given. Ask the person to click one on the canvas.",
            );
          }
          at = selection.at;
        }
        return json((await describeElement(project, at)).origin);
      },
    },
    {
      name: "list_posts",
      description:
        "List Markdown articles in content/posts, including drafts, newest first. Returns slug, title, date and draft or a problem. Use read_post for the body and version before editing.",
      inputSchema: schema({}),
      run: async () => json(await listPosts(project)),
    },
    {
      name: "read_post",
      description:
        "Read content/posts/<slug>.md: title, description, date, updated (date or null), tags, draft, Markdown body and version. Pass this version to write_post.",
      inputSchema: schema({ slug: POST_SLUG }),
      run: async (input) => json(await readPost(project, input.slug as string)),
    },
    {
      name: "write_post",
      description:
        "Replace the title, description, date, updated date, tags, draft flag and Markdown body of content/posts/<slug>.md. An article they ask you to change is changed here, a sample the site came with too; a sample they did not mention is never rewritten as theirs, only made a draft. Send all fields and the version from read_post. Refuses a changed file; read it again and reconcile edits. Returns slug and new version.",
      inputSchema: schema({
        slug: POST_SLUG,
        title: { type: "string", description: "1 to 200 characters." },
        description: { type: "string", description: "1 to 300 characters." },
        date: { type: "string", description: "YYYY-MM-DD." },
        updated: {
          type: "string",
          description: "YYYY-MM-DD or an empty string for no update date.",
        },
        tags: {
          type: "string",
          description:
            "Up to 20 comma-separated lowercase tags or an empty string for none.",
        },
        draft: { type: "boolean" },
        body: {
          type: "string",
          description: "Markdown without front matter, at most 512 KiB.",
        },
        version: { type: "string" },
      }),
      run: async (input) => {
        // MCP's input checker takes primitive values, not lists or null.
        const tags = input.tags as string;
        const result = await savePost(
          project,
          input.slug as string,
          {
            title: input.title as string,
            description: input.description as string,
            date: input.date as string,
            updated: input.updated === "" ? null : (input.updated as string),
            tags: tags === "" ? [] : tags.split(",").map((tag) => tag.trim()),
            draft: input.draft as boolean,
            body: input.body as string,
          },
          input.version as string,
        );
        return told(project, [`content/posts/${result.slug}.md`], json(result));
      },
    },
    {
      name: "new_post",
      description:
        "Only for an article the person asked for: when they asked for a blog, leave it without articles, no welcome post either, and offer to write one. Creates a draft Markdown article in content/posts from a title. Uses the title as description, today's UTC date and an empty body. Never overwrites a file. Returns slug and version for write_post.",
      inputSchema: schema({ title: { type: "string" } }),
      run: async (input) => {
        const result = await newPost(
          project,
          input.title as string,
          new Date().toISOString().slice(0, 10),
        );
        return told(project, [`content/posts/${result.slug}.md`], json(result));
      },
    },
    {
      name: "delete_post",
      description:
        "Delete the article content/posts/<slug>.md, only when the person asked for it. Send the version from read_post; a file changed since is refused: read it again. An article read_post cannot read has no version: repair its front matter with write_file first, then read and delete it. Links to it on other pages stay, so look for them and fix them. To only take an article off the published site, set draft with write_post instead. The studio's Edit, Undo takes back a delete the person makes in the Articles panel, not one made with this tool: call read_file on content/posts/<slug>.md first and keep the text, and write_file with that text to the same path brings the article back.",
      inputSchema: schema({ slug: POST_SLUG, version: { type: "string" } }),
      run: async (input) => {
        const { slug } = await deletePost(
          project,
          input.slug as string,
          input.version as string,
        );
        const file = `content/posts/${slug}.md`;
        return told(project, [file], `Deleted ${file}.`);
      },
    },
    {
      name: "list_collections",
      description:
        "List the site's collections: each folder of Markdown entries directly in content/ (team, events, products), with how many entries it has. content/posts is not listed: articles have their own tools (list_posts). Use list_entries for a collection's entries.",
      inputSchema: schema({}),
      run: async () => json(await listCollections(project)),
    },
    {
      name: "list_entries",
      description:
        "List a collection's entries (content/<collection>/*.md) by file name: slug, title (its title or name field, or null), draft, or a problem when the file cannot be read. Use read_entry for the fields, words and version before editing.",
      inputSchema: schema({ collection: COLLECTION }),
      run: async (input) =>
        json(await listEntries(project, input.collection as string)),
    },
    {
      name: "read_entry",
      description:
        "Read content/<collection>/<slug>.md: its fields (key, kind and value; a kind is text, number, switch, date or list, read from how the file writes it), its Markdown body and its version. Front matter the studio could not write back exactly as found (a nested map, multi-line text, a value with a comment after it, a key written twice) is not a field and is edited with edit_file. Pass this version to write_entry.",
      inputSchema: schema({ collection: COLLECTION, slug: ENTRY_SLUG }),
      run: async (input) =>
        json(
          await readEntry(
            project,
            input.collection as string,
            input.slug as string,
          ),
        ),
    },
    {
      name: "write_entry",
      description:
        "Change fields and, when given, the Markdown body of content/<collection>/<slug>.md, over the version from read_entry. Only the lines of the fields that change are rewritten. A field keeps its kind (a date stays YYYY-MM-DD, a number a number, a switch true or false, a list a list of one-line items) and a field the entry does not have is refused: add one with edit_file. Refuses a changed file; read it again and reapply.",
      inputSchema: schema(
        {
          collection: COLLECTION,
          slug: ENTRY_SLUG,
          fields: {
            type: "string",
            description:
              'A JSON object of the fields to change, by key, such as {"role":"Editor","order":2,"remote":true,"genres":["fiction"]}. "{}" changes none.',
          },
          body: {
            type: "string",
            description:
              "Markdown without front matter, at most 512 KiB. Leave out to keep the words.",
          },
          version: { type: "string" },
        },
        ["collection", "slug", "fields", "version"],
      ),
      run: async (input) => {
        // MCP's input checker takes primitive values: the fields come as JSON.
        let fields: unknown;
        try {
          fields = JSON.parse(input.fields as string);
        } catch {
          fields = null;
        }
        if (
          typeof fields !== "object" ||
          fields === null ||
          Array.isArray(fields)
        ) {
          throw new Error(
            'fields must be a JSON object, such as {"role":"Editor"}.',
          );
        }
        const result = await saveEntry(
          project,
          input.collection as string,
          input.slug as string,
          { fields: fields as Record<string, unknown>, body: input.body },
          input.version as string,
        );
        return told(
          project,
          [`content/${result.collection}/${result.slug}.md`],
          json(result),
        );
      },
    },
    {
      name: "new_entry",
      description:
        "Create an entry in a collection from a title. It gets the fields the collection's first entry has, each empty (a date is today in UTC; a draft switch starts on), with its title or name set. Never overwrites a file. Returns slug and version for write_entry.",
      inputSchema: schema({
        collection: COLLECTION,
        title: { type: "string" },
      }),
      run: async (input) => {
        const result = await newEntry(
          project,
          input.collection as string,
          input.title,
          new Date().toISOString().slice(0, 10),
        );
        return told(
          project,
          [`content/${result.collection}/${result.slug}.md`],
          json(result),
        );
      },
    },
    {
      name: "read_file",
      description:
        "Read any text file of the project by its path from the project's folder: a page (src/pages/index.html), a stylesheet, a shared script (src/lib/posts.ts), a form handler (src/api/contact.ts), a build task (scripts/feed.ts), the config (bascik.config.ts), an article (content/posts/hello.md), or a file in a component folder outside the project as list_files shows it (../components/site-header/links.ts). A path from src (pages/css/styles.css) is still read from src when its first part is not at the project's root. .env, other files starting with \".\", node_modules and dist are not reached. Reading changes nothing: tell the person what you found in plain words, not the file's code, unless they asked for it.",
      inputSchema: schema({
        path: {
          type: "string",
          description:
            "The path from the project's folder, such as src/pages/css/styles.css or bascik.config.ts.",
        },
      }),
      run: async (input) =>
        whole(
          await readProjectFile(
            project,
            fromProjectOrSrc(project, input.path as string),
          ),
        ),
    },
    {
      name: "edit_file",
      description:
        "Change part of an existing text file that is not a page or component template, such as a stylesheet, the config or a component's list of navigation links (../components/site-header/links.ts): replace one piece with another. A global stylesheet styles every page: for one page or one item, style a component instead, even when a rule here could pick it out (an item inside a shared component, ../, does get its rule here, with no question); else tell the person first that every page changes. A look they asked for on every page (all links, all buttons) needs no question: write it here, with !important where a component's own style would win, so it reaches the shared header, footer and forms and no other site. A color for all links makes a link drawn as a filled button unreadable: the header's skip link is one, and other pages may have more. So first read every page and component in the project's own src, their own <style> too, and every shared component its pages use, and note each link that has a background. Spare them all by an attribute other than class, which the build renames: a:not([href='#main'], [href='/order']), with the ones you found, and a data-testid added to one that has nothing of its own; or give them a background the color can be read on. Then review_page each page that has one. Paths as read_file takes them. `find` must match exactly one place. Use edit_page and edit_component for pages and components. Afterwards tell the person what changed, in plain words.",
      inputSchema: schema({
        path: {
          type: "string",
          description:
            "The path from the project's folder, such as src/pages/css/styles.css.",
        },
        find: { type: "string", description: "The text to replace." },
        replace: { type: "string", description: "What to put there." },
      }),
      run: async (input) => {
        const path = fromProjectOrSrc(project, input.path as string);
        const shown = await editProjectFile(project, path, editOf(input));
        return told(
          project,
          [projectFile(project, shown).file],
          `Changed ${shown}.`,
        );
      },
    },
    {
      name: "write_file",
      description:
        'Create a text file, or replace all of one you have read (send the version read_file gave), by its path from the project\'s folder: a build task (scripts/llms-txt.ts), a form handler (src/api/contact.ts), a dynamic route template (src/pages/blog/[slug]/index.html), a shared script, a stylesheet. Folders are made as needed. 1 MiB at most. .env, other files starting with ".", node_modules and dist are refused. For pages and components prefer write_page and write_component, which check more. Afterwards tell the person in plain words what the file does for their site.',
      inputSchema: schema(
        {
          path: {
            type: "string",
            description:
              "The path from the project's folder, such as scripts/feed.ts or src/api/contact.ts. The answer names the file written.",
          },
          source: { type: "string", description: "The whole file." },
          version: READ_VERSION,
        },
        ["path", "source"],
      ),
      run: async (input) => {
        const source = input.source as string;
        const version = readVersion(input);
        const shown = await saveProjectFile(
          project,
          await forNewFile(project, input.path as string),
          source,
          version,
        );
        const answer = await told(
          project,
          [projectFile(project, shown).file],
          `${version === undefined ? "Created" : "Replaced"} ${shown}.`,
        );
        return wrote(source, answer);
      },
    },
    {
      name: "render_page",
      description:
        "Ask the project's dev server for a page as it is built now, to check that what you wrote compiles and reads as intended: the status, and the built HTML (components expanded), cut short when long. A status other than 200, or an error in the HTML, means the page did not build. Needs the studio's canvas to be running.",
      inputSchema: schema({ page: PAGE }),
      run: async (input) => {
        const page = input.page as string;
        if (!pageExists(project, page)) {
          throw new Error(`There is no page ${page}.`);
        }
        const url = await projectUrl(project);
        let response: Response;
        try {
          response = await fetch(url + routeOf(page), {
            signal: AbortSignal.timeout(10_000),
          });
        } catch {
          throw new Error(
            "The project's dev server did not answer. Start the canvas with bascik-studio, then try again.",
          );
        }
        const html = (await response.text())
          // Source positions are not part of the page an agent designs.
          .replace(/ data-bascik-(?:at|used-at)="[^"]*"/g, "");
        return renderedReply(response.status, html);
      },
    },
    {
      name: "review_page",
      description:
        'Check a page for layout and accessibility defects at every width that matters, in a real browser, and get screenshots. It loads the page from the project\'s dev server at 360px, every breakpoint its CSS declares (B - 1, B, B + 1), the midpoints between them, 1920, and the very wide screens 2560, 3840 and 5120, and reports each finding with its rule, the widths, the element\'s file:line (and where its component is used), its scope (where the fix goes: "this page", "shared" with how many pages use the component, or "outside the project") and its status against the page\'s previous review ("new" or "already there"; review a page before you change it so later reviews can tell). Rules: sideways scrolling, elements past the window, clipped or overflowing text, overlapping siblings, wrapped rows of buttons, a phone header showing every link on more than one row, on very wide screens lines of text over 150 characters and text or controls against the window\'s edge (cap the content in a centered column; backgrounds stay full width), buttons with the browser\'s default look, contrast below AA, fields without a name, images without alt, targets under 24px. Returns JSON (findings, widths and why, checked and notChecked) and screenshots at 390, 768 and 1440 (images: small JPEGs by default, full PNGs, or none; full PNGs are always saved, with their paths). Fix every finding at its source, new or already there: the person sees the page. "shared": fix the component properly, which improves every page using it, and tell the person what you fixed and which pages change. "outside the project" (a file outside the project\'s folder and its component folders, shared with other sites): say what is wrong and ask before changing it. Never silence a finding with a one-page variant. Needs the studio\'s canvas to be running.',
      inputSchema: schema(
        {
          page: PAGE,
          images: {
            type: "string",
            enum: ["none", "small", "full"],
            description:
              'Screenshots in the reply: "small" (default: downscaled JPEGs, the whole reply kept under 60,000 characters), "full" (the PNGs, about 150,000 characters), or "none" (paths only).',
          },
        },
        ["page"],
      ),
      run: async (input) => {
        const mode = input.images ?? "small";
        if (mode !== "none" && mode !== "small" && mode !== "full") {
          throw new Error(
            `images must be "none", "small" or "full", not ${JSON.stringify(mode)}.`,
          );
        }
        const review = await reviewPage(
          project,
          input.page as string,
          await projectUrl(project),
        );
        return reviewReply(review, mode, async (path) =>
          (await readFile(join(project.root, path))).toString("base64"),
        );
      },
    },
    {
      name: "list_components",
      description:
        'List the project\'s components from every component folder its config names, each with its path, the props it takes and their defaults (empty when there is no plain text to show), and the variants it defines (or why it cannot take one). A path starting with ../ is a folder shared with other sites: a change there reaches them too, so a look for every page of this site goes in its own stylesheet instead (edit_file). A component named book-card is written in a page as <book-card data-bascik-prop-title="..." />, and one use picks a variant with data-variant="featured".',
      inputSchema: schema({}),
      run: async () =>
        json(
          await Promise.all(
            (await listComponents(project)).map(async (component) => ({
              ...component,
              // Its props, each with what shows when it is not written.
              props: declaredProps(
                await readComponent(project, component.name),
              ),
              ...(await componentVariants(project, component.name)),
            })),
          ),
        ),
    },
    {
      name: "create_variant",
      description:
        'Add a named variant to a component, for "this one should look different": an empty rule <root>[data-variant="<name>"] at the end of its scoped <style>, where <root> is its root element\'s first class (for a root <article class="card">, the rule is .card[data-variant="featured"]). The answer gives the exact rule. A variant styles the root element; style a part inside it with a longer selector such as .card[data-variant="featured"] .title. Then fill the rule with edit_component (prefer the site\'s tokens from list_tokens), and pick it for one tag with set_variant (the person\'s selection) or data-variant="<name>" on that tag with edit_page. Never a style attribute or a class on the tag: an inherited class stays global, so the component\'s own rule would not match it.',
      inputSchema: schema({
        component: { type: "string", description: "The tag name." },
        name: {
          type: "string",
          description:
            "The variant's name: lowercase letters and digits, words joined by hyphens, such as featured.",
        },
      }),
      run: async (input) => {
        const component = input.component as string;
        const name = input.name as string;
        const { variants } = await componentVariants(project, component);
        if (variants.includes(name)) {
          throw new Error(
            `<${component}> already has the variant "${name}". Change its look with edit_component, and pick it for one tag with set_variant or data-variant="${name}" on that tag.`,
          );
        }
        const { selector } = await createVariant(project, component, name);
        return told(
          project,
          [await componentFile(project, component)],
          `<${component}> has the variant "${name}": an empty rule for ${selector} is at the end of its <style>. Fill that rule with edit_component (find "${selector} {" and add the declarations after it), then pick it for one tag with set_variant or data-variant="${name}" on that tag.`,
        );
      },
    },
    {
      name: "set_variant",
      description:
        "Pick one of a component's variants for the component tag the person has selected on the canvas: writes data-variant on that tag only. An empty name takes the variant off. Taking off the last use leaves the variant's rule in the component.",
      inputSchema: schema({
        name: {
          type: "string",
          description: "A variant from list_components, or empty for none.",
        },
      }),
      run: async (input) => {
        const selection = await loadSelection(project);
        if (!selection?.at) {
          throw new Error(
            "No element is selected. Ask the person to click one on the canvas.",
          );
        }
        const name = (input.name as string) || null;
        const done = await changeElement(
          project,
          selection.at,
          selection.version ?? "",
          { op: "variant", name },
        );
        await followSelection(project, selection.frame, done);
        return told(
          project,
          [markFile(selection.at)],
          name
            ? `The selected tag picks the variant "${name}".`
            : "The selected tag picks no variant.",
        );
      },
    },
    {
      name: "describe_element",
      description:
        "Read one element as the studio's inspector shows it: its tag, file, line, text, props (and the defaults its component declares), its settings (what this kind of element is set to do: a link's address, an image's picture and description, a field's name), whether it is in a page or a component, its rule in the component's scoped style, its variants, and its source. `version` is the version of its file: change_element must name it, so a change is never made to a file that changed since it was read.",
      inputSchema: schema({ at: ELEMENT_AT }),
      run: async (input) =>
        json(await describeElement(project, input.at as string)),
    },
    {
      name: "change_element",
      description:
        'Change one element the way the studio\'s inspector does, by its source position and its file\'s version from describe_element or get_selection. Ops: "text" sets the element\'s text (an element that holds only text). "prop" sets a component prop on a component\'s tag (name, value; an empty value means the prop is not written, so the component shows its default). "setting" sets what this kind of element is set to do, from the settings describe_element lists for it (name, value): a link\'s href and target, an image\'s src and alt, a field\'s type, name, placeholder and required, a form\'s action and method, a video\'s src, poster and controls. A switch takes "on" or "off"; an empty value takes the setting off, except alt, where empty marks the picture as decoration. Refused, with the reason, for a setting the component fills from a prop, a javascript: address, or a value a choice does not list. "style" sets a CSS property in the component\'s scoped style, shared by every use of the component (property, value; an empty value removes the declaration); elements of a page take no style. "step" moves it one place among its siblings: by -1 before the previous one, by 1 after the next one (the person sees Move up/down or left/right). "move" puts it before or after another element of the same file (target, where). "duplicate" puts a copy after it. "remove" takes it out. "insert" adds a component\'s tag after it (name). "variant" picks one of its component\'s variants for this tag (name; empty for none). "new-variant" adds an empty variant to its component and picks it (name, componentVersion). "variant-style" sets a CSS property of the variant this tag picks, in the component (property, value, componentVersion; an empty value removes it). componentVersion is variant.version from describe_element. The answer gives the element\'s new at and version, for the next change.',
      inputSchema: schema(
        {
          at: ELEMENT_AT,
          version: {
            type: "string",
            description:
              "The version of the element's file, from describe_element or get_selection.",
          },
          op: {
            type: "string",
            enum: CHANGE_OPS,
            description: "Which change to make.",
          },
          text: { type: "string", description: 'For "text": the new text.' },
          name: {
            type: "string",
            description:
              'For "prop": the prop\'s name, such as title. For "setting": the setting\'s name, such as href. For "insert": the component\'s tag name. For "variant" and "new-variant": the variant\'s name ("variant": empty for none).',
          },
          value: {
            type: "string",
            description:
              'For "prop", "setting", "style" and "variant-style": the new value. Empty means none: the prop is not written, the declaration is removed, the setting is taken off.',
          },
          property: {
            type: "string",
            description:
              'For "style" and "variant-style": a CSS property, such as padding.',
          },
          target: {
            type: "string",
            description:
              'For "move": the source position of the element to put it beside, in the same file.',
          },
          where: {
            type: "string",
            enum: ["before", "after"],
            description: 'For "move": before or after the target.',
          },
          by: {
            type: "integer",
            description:
              'For "step": -1 for before the previous sibling, 1 for after the next one.',
          },
          componentVersion: {
            type: "string",
            description:
              'For "variant-style", and optional for "new-variant": variant.version from describe_element.',
          },
        },
        ["at", "version", "op"],
      ),
      run: async (input) => {
        const at = input.at as string;
        // "extract" is extract_selection's, and "words" the page's, which
        // knows what is drawn: neither is offered here.
        if (input.op === "extract" || input.op === "words") {
          throw new Error("That is not a change the studio makes.");
        }
        // The same checks as the inspector's changes (readChange). An empty
        // value is how a tool says null: no prop, no declaration, no variant.
        const body: Record<string, unknown> = { ...input };
        if (
          ["prop", "style", "variant-style"].includes(input.op as string) &&
          body.value === ""
        ) {
          body.value = null;
        }
        if (input.op === "variant" && body.name === "") body.name = null;
        const change = readChange(body);
        // A variant change writes the component's file too.
        const files = [markFile(at)];
        if (change.op === "new-variant" || change.op === "variant-style") {
          const component = (
            await describeElement(project, at, input.version as string)
          ).variant;
          if (component?.file) files.push(component.file);
        }
        const done = await changeElement(
          project,
          at,
          input.version as string,
          change,
        );
        // The person's inspector follows the element it shows.
        const selection = await loadSelection(project);
        if (selection?.at === at) {
          await followSelection(project, selection.frame, done);
        }
        return told(
          project,
          files,
          `${CHANGE_DONE[change.op]} The element is now at:\n${json(done)}`,
        );
      },
    },
    {
      name: "list_tokens",
      description:
        "List the site's design tokens: the custom properties its global stylesheets (those its pages and components link from src/pages) declare on :root or html, each with its value, file and kind (color, length, font or other). Write var(--name) in a component's styles rather than a raw value when a token fits. For a new look (a brand, a mood), change the tokens first with set_tokens, so the shared header, footer, links and buttons follow.",
      inputSchema: schema({}),
      run: async () => json(await readTokens(project)),
    },
    {
      name: "set_tokens",
      description:
        "Set the site's design tokens: custom properties on :root in its global stylesheet (list_tokens shows each with its value and file). When the person asks for a look for the whole site (a brand, a mood, its colors, fonts), set the tokens first, the accent, link, surface, text and font ones, then build with var(--name): the shared header, footer, links, buttons and focus rings follow, so the whole site matches. Write CSS declarations, such as --color-accent: light-dark(#b5541c, #f0a070); --font-sans: Georgia, serif;. A token the site writes as light-dark(light, dark) takes both values again. A token the site does not have is added; a color for one item is no token, it goes in that item's component. The answer gives each token's old and new value and the pages the stylesheet styles. Given a design made in another tool (a Figma file or selection read with that tool's own connector, an export, a screenshot): set its colors, fonts, spacing and corner sizes here first, under the site's own token names, then rebuild the design with the site's components and compare review_page's screenshots with it; never paste that tool's generated code (React, Tailwind classes, inline styles).",
      inputSchema: schema(
        {
          tokens: {
            type: "string",
            description: "Declarations: --name: value; for each token.",
          },
          stylesheet: {
            type: "string",
            description:
              "The stylesheet, as list_tokens names it (src/pages/css/styles.css). Leave it out for the one that declares the tokens, else the first.",
          },
        },
        ["tokens"],
      ),
      run: async (input) => {
        const done = await setTokens(
          project,
          input.tokens as string,
          input.stylesheet as string | undefined,
        );
        const lines = done.changes.map((each) =>
          each.before === null
            ? `${each.name}: added, ${each.after}`
            : each.before === each.after
              ? `${each.name}: already ${each.after}`
              : `${each.name}: ${each.before} -> ${each.after}`,
        );
        const pages =
          done.pages.length === 0
            ? "No page links it yet."
            : `It styles ${done.pages.length} page${done.pages.length === 1 ? "" : "s"}: ${done.pages.join(", ")}.`;
        return told(
          project,
          [done.path],
          `Set in ${done.file}:\n${lines.join("\n")}\n${pages}`,
        );
      },
    },
    {
      name: "read_page",
      description: "Read a page's HTML source.",
      inputSchema: schema({ page: PAGE }),
      run: async (input) =>
        whole(await readPage(project, input.page as string)),
    },
    {
      name: "write_page",
      description:
        "Create a page, or replace all of one you have read (send the version read_page gave), with the HTML given. Make only the pages the person asked for, and offer others. A new page gets a frame on the canvas. " +
        TRUE_WORDS +
        " A page is a whole document that reads as a list of component tags: keep the site's own head, header and footer components (read another page first), and put a new section in its own component. Use no pictures from other sites. Write no style attributes: styles go in a component's scoped <style>. For a look the person asked for (a brand, a mood), set the site's tokens with set_tokens first, so the shared header and footer match the page. Then review_page, and fix every finding at its source, a shared component of this project included (say which pages change).",
      inputSchema: schema(
        {
          page: PAGE,
          html: { type: "string", description: "The whole page." },
          version: READ_VERSION,
        },
        ["page", "html"],
      ),
      run: async (input) => {
        const page = input.page as string;
        const html = input.html as string;
        const version = readVersion(input);
        await savePage(project, page, html, version);
        // The page the agent wrote is shown: its frame, or a new one.
        const shown = await shownIn(
          openPage(project, page).then(({ frame }) => frame),
        );
        const answer = await told(
          project,
          [pageFile(project, page)],
          `${version === undefined ? "Created" : "Replaced"} ${page}, served at ${routeOf(page)}${shown} Call render_page to check that it builds.`,
        );
        return wrote(html, answer);
      },
    },
    {
      name: "edit_page",
      description:
        "Change part of a page: replace one piece of its source with another. `find` must match exactly one place in the page. Write no style attributes: to restyle, edit the component, and to make one use look different, give it a variant (create_variant, set_variant).",
      inputSchema: schema({
        page: PAGE,
        find: { type: "string", description: "The text to replace." },
        replace: { type: "string", description: "What to put there." },
      }),
      run: async (input) => {
        const page = input.page as string;
        await editPage(project, page, editOf(input));
        return told(project, [pageFile(project, page)], `Changed ${page}.`);
      },
    },
    {
      name: "delete_page",
      description: "Delete a page's file. Its frames leave the canvas.",
      inputSchema: schema({ page: PAGE }),
      run: async (input) => {
        await deletePage(project, input.page as string);
        await forgetDraft(project, input.page as string);
        return `Deleted ${input.page}.`;
      },
    },
    {
      name: "read_component",
      description: "Read a component's HTML template.",
      inputSchema: schema({
        name: { type: "string", description: "The tag name." },
      }),
      run: async (input) =>
        whole(await readComponent(project, input.name as string)),
    },
    {
      name: "write_component",
      description:
        "Create a component, or replace the whole template of one you have read (send the version read_component gave), in whichever component folder has it; a new one goes in the first folder the config names. One component is one section or part, not a page. Order: <style>, then the markup with one semantic root element, then an optional <script>. " +
        TRUE_WORDS +
        " Use no pictures from other sites. Its CSS is scoped to it; write no style attributes. Tokens first: var(--name) from list_tokens for every color and length the site has a token for; for a new look, change the tokens with set_tokens; a color only this part has stays here. A look for only some uses is a variant (create_variant), not a copy of the component. Children passed to the tag go where an element with data-bascik-slot is (the element itself is replaced, so style its parent); a native <slot> is not one. The answer lists warnings (a literal value the site has a token for, its own palette, page-sized markup): fix them.",
      inputSchema: schema(
        {
          name: {
            type: "string",
            description: "The tag name: lowercase words joined by hyphens.",
          },
          html: { type: "string", description: "The whole template." },
          version: READ_VERSION,
        },
        ["name", "html"],
      ),
      run: async (input) => {
        const html = input.html as string;
        const name = input.name as string;
        const version = readVersion(input);
        await saveComponent(project, name, html, version);
        const answer = await told(
          project,
          [await componentFile(project, name)],
          withWarnings(
            `Wrote the component <${name}>.`,
            styleWarnings(html, (await readTokens(project)).tokens),
          ),
        );
        return wrote(html, answer);
      },
    },
    {
      name: "edit_component",
      description:
        "Change part of a component's template: replace one piece of its source with another. `find` must match exactly one place. Tokens first: var(--name) for every color and length the site has a token for. The answer lists warnings about the whole template after the change, as write_component's does.",
      inputSchema: schema({
        name: { type: "string", description: "The tag name." },
        find: { type: "string", description: "The text to replace." },
        replace: { type: "string", description: "What to put there." },
      }),
      run: async (input) => {
        const name = input.name as string;
        const html = await editComponent(project, name, editOf(input));
        return told(
          project,
          [await componentFile(project, name)],
          withWarnings(
            `Changed the component <${name}>.`,
            styleWarnings(html, (await readTokens(project)).tokens),
          ),
        );
      },
    },
    {
      name: "add_frame",
      description:
        "Add another frame for a page that exists, to see it at another size (375 wide for a phone, 768 for a tablet, 1440 for a desktop). For a template, route names which of its pages (list_routes). To show the person a page, use open_page.",
      inputSchema: schema(
        {
          page: PAGE,
          route: {
            type: "string",
            description:
              "For a template only: one of its pages, such as /blog/hello-world/.",
          },
          width: { type: "integer", description: "Default 1280." },
          height: { type: "integer", description: "Default 800." },
        },
        ["page"],
      ),
      run: async (input) =>
        json(
          describeFrame(
            await addFrame(
              project,
              input.page as string,
              numbers(input, ["width", "height"]),
              input.route as string | undefined,
            ),
          ),
        ),
    },
    {
      name: "place_frame",
      description:
        "Move or resize a frame on the canvas. Values left out stay as they are.",
      inputSchema: schema(
        {
          id: FRAME_ID,
          x: { type: "integer" },
          y: { type: "integer" },
          width: { type: "integer" },
          height: { type: "integer" },
        },
        ["id"],
      ),
      run: async (input) =>
        json(
          describeFrame(
            await placeFrame(
              project,
              input.id as string,
              numbers(input, ["x", "y", "width", "height"]),
            ),
          ),
        ),
    },
    {
      name: "remove_frame",
      description:
        "Take a frame off the canvas. The page stays (open_page shows it again); the canvas's last frame stays, so it is never blank.",
      inputSchema: schema({ id: FRAME_ID }),
      run: async (input) => {
        await removeFrame(project, input.id as string);
        return `Removed ${input.id}.`;
      },
    },
  ];
}

/**
 * The most characters a review_page reply has with images "small": the
 * JSON text plus every image's base64. Common MCP clients cut a tool's
 * reply at about 25,000 tokens (one) or about 150,000 characters (another);
 * a reply with three full PNGs measured about 146,000 characters. 60,000
 * characters is 15,000 tokens at 4 characters a token, under both.
 */
export const REPLY_BUDGET = 60_000;

/**
 * A review as a tool's answer. The findings' text is never cut to make
 * room: images go first. "small" sends each screenshot's small JPEG while
 * the whole reply stays under REPLY_BUDGET, in the order phone, middle,
 * desktop, and lists the rest as left out with why; "full" sends the PNGs
 * whatever their size; "none" sends no image. Every screenshot's path is in
 * the text either way.
 */
export async function reviewReply(
  review: Review,
  mode: "none" | "small" | "full",
  read: (path: string) => Promise<string>,
): Promise<ToolAnswer> {
  const images: ToolAnswer["images"] = [];
  const sent: string[] = [];
  const leftOut: { path: string; why: string }[] = [];
  // Room kept for the images note added to the text below.
  const NOTE_ROOM = 1_000;
  let used = json(review).length + NOTE_ROOM;
  for (const shot of review.screenshots) {
    if (mode === "none") {
      leftOut.push({ path: shot.path, why: 'images "none"' });
    } else if (mode === "full") {
      images.push({ data: await read(shot.path), mimeType: "image/png" });
      sent.push(shot.path);
    } else if (!shot.small) {
      leftOut.push({
        path: shot.path,
        why: "no small copy fit under its byte cap",
      });
    } else {
      const data = await read(shot.small.path);
      if (used + data.length > REPLY_BUDGET) {
        leftOut.push({
          path: shot.path,
          why: `the reply would pass ${REPLY_BUDGET} characters`,
        });
      } else {
        used += data.length;
        images.push({ data, mimeType: "image/jpeg" });
        sent.push(shot.small.path);
      }
    }
  }
  return {
    text: json({
      ...review,
      images: {
        mode,
        sent,
        leftOut,
        ...(mode === "small" ? { budget: REPLY_BUDGET } : {}),
      },
    }),
    images,
  };
}

/** The file of a source mark ("src/pages/index.html:12:5"), from the project's folder. */
const markFile = (at: string): string => at.replace(/:\d+:\d+$/, "");

/**
 * The longest render_page reply, in characters of its JSON. Copilot CLI
 * saves a tool reply of more than about 20 KB to a file and tells the model
 * to read it from there (fix1 trials: "Output too large to read at once
 * (20.3 KB)" on render_page, whose page was cut at 20,000 characters before
 * JSON escaping), and an agent confined to the studio's tools cannot read
 * that file. 16,000 stays under it with room for multi-byte text.
 */
export const MAX_RENDERED_REPLY = 16_000;

/**
 * render_page's answer: the status and the built HTML, the HTML cut so the
 * whole JSON is at most MAX_RENDERED_REPLY characters (JSON escaping makes
 * it longer than the HTML), with how long it was.
 */
export function renderedReply(status: number, html: string): string {
  let keep = html.length;
  for (;;) {
    const reply = json({
      status,
      html:
        keep < html.length
          ? `${html.slice(0, keep)}\n… (cut: ${html.length} characters in all)`
          : html,
    });
    if (reply.length <= MAX_RENDERED_REPLY || keep === 0) return reply;
    keep = Math.max(0, keep - (reply.length - MAX_RENDERED_REPLY) - 64);
  }
}

/** Where the project's dev server is, as the running canvas wrote it down. */
async function projectUrl(project: Project): Promise<string> {
  const url = await runningUrl(project);
  if (url) return url;
  throw new Error(
    "The studio's canvas is not running for this project. Start it with bascik-studio, then try again.",
  );
}

/** The piece an edit tool replaces, from its input. */
const editOf = (input: Record<string, unknown>): Edit => ({
  find: input.find as string,
  replace: input.replace as string,
});
