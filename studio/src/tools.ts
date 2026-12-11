/**
 * What an agent can do in the studio, as tools, served over MCP
 * (`mcp.ts`). The agent is the person's own (Claude Code, VS Code Copilot, a
 * local model); its client asks the person before a call through its own
 * permission prompt, so the tools carry no approval rule of their own.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { reviewPage } from "./review/review.ts";
import { declaredProps } from "./source.ts";
import {
  addFrame,
  loadCanvas,
  placeBeside,
  placeFrame,
  removeFrame,
  type Frame,
} from "./canvas.ts";
import { changeElement, componentVariants, createVariant } from "./element.ts";
import { readTokens } from "./tokens.ts";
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
  pageExists,
  readComponent,
  readPage,
  readSourceFile,
  routeOf,
  serverFile,
  writeComponent,
  writePage,
  writeSourceFile,
  type Project,
} from "./project.ts";

/** One named value in a tool's input, as JSON Schema writes it. */
export type ToolInputProperty =
  | { type: "string"; description?: string }
  | { type: "integer"; description?: string };

/** A JSON Schema for a tool's input: an object of named values. */
export interface ToolInputSchema {
  type: "object";
  properties: Record<string, ToolInputProperty>;
  required?: readonly string[];
}

/** A tool's answer with images: text, then PNG images, base64. */
export interface ToolAnswer {
  text: string;
  images: { data: string; mimeType: "image/png" }[];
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
 * `instructions`): the studio's working rules. Under 200 words.
 */
export const STUDIO_INSTRUCTIONS = [
  "Bascik Studio: you build this Bascik project's pages on the person's canvas.",
  "- Before designing, read what the project has: list_components and list_tokens (and the global stylesheet with read_file).",
  "- Build with the project's components, their variants and its tokens. Never write a style attribute: styles go in a component's scoped <style>, and a look for one use is a variant.",
  "- A page is a list of component tags: keep the site's own header, footer and head components, and add a component for a new section. No pictures from other sites.",
  "- Design for 360px wide first, then let the layout grow; it must hold at every width, not only at breakpoints.",
  "- After you change a page, run review_page on it and fix every finding, then run it again, before you tell the person the page is done. Look at the screenshots it returns. Its notChecked list is what it did not check: check those yourself or say so.",
  "- If the person has design guidance or design skills installed, follow them. They can add some with: npx skills add collin-thomas/design-intel -a universal -a claude-code --copy -y",
  "- Say what you changed and which file; the canvas shows it live.",
].join("\n");

const PAGE = {
  type: "string",
  description:
    "The page's path under src/pages, such as index.html or blog/first-post.html.",
} as const;

const FRAME_ID = {
  type: "string",
  description: "A frame's id from list_frames, such as f2.",
} as const;

const schema = (
  properties: ToolInputSchema["properties"],
  required: string[] = Object.keys(properties),
): ToolInputSchema => ({ type: "object", properties, required });

const json = (value: unknown): string => JSON.stringify(value, null, 2);

const describeFrame = (frame: Frame) => ({
  ...frame,
  route: routeOf(frame.page),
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

export function studioTools(project: Project): Tool[] {
  return [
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
        return `Made the component <${name}> from the selection.`;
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
        const frame = await placeBeside(project, as, input.page as string);
        return `Copied ${input.page} to ${as}, served at ${routeOf(as)}, in frame ${frame.id} beside the original.`;
      },
    },
    {
      name: "promote_page",
      description:
        "Make a draft the real page: replace a page's source with the draft's and delete the draft. Use it when the person has picked the direction they want.",
      inputSchema: schema({
        draft: { type: "string", description: "The draft page's path." },
        page: { type: "string", description: "The page it replaces." },
      }),
      run: async (input) => {
        const draft = input.draft as string;
        const page = input.page as string;
        if (draft === page)
          throw new Error("The draft and the page are the same.");
        await writePage(project, page, await readPage(project, draft));
        await deletePage(project, draft);
        return `${page} now has what ${draft} had, and ${draft} is deleted.`;
      },
    },
    {
      name: "list_files",
      description:
        "List the text files under the project's src folder: pages, components, global stylesheets (often pages/css/), and shared scripts (lib/). Read the global stylesheet before designing, for the site's colors, fonts and spacing tokens.",
      inputSchema: schema({}),
      run: async () => json(await listFiles(project)),
    },
    {
      name: "read_file",
      description:
        "Read a text file under src by its path from src, such as pages/css/styles.css or lib/links.ts.",
      inputSchema: schema({
        path: { type: "string", description: "The path from src." },
      }),
      run: (input) => readSourceFile(project, input.path as string),
    },
    {
      name: "edit_file",
      description:
        "Change part of an existing text file under src that is not a page or component, such as a stylesheet or the list of navigation links: replace one piece with another. `find` must match exactly one place. Use edit_page and edit_component for pages and components.",
      inputSchema: schema({
        path: { type: "string", description: "The path from src." },
        find: { type: "string", description: "The text to replace." },
        replace: { type: "string", description: "What to put there." },
      }),
      run: async (input) => {
        const path = input.path as string;
        await writeSourceFile(
          project,
          path,
          replaceOnce(
            await readSourceFile(project, path),
            input.find as string,
            input.replace as string,
            `src/${path}`,
          ),
        );
        return `Changed src/${path}.`;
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
        return json({
          status: response.status,
          html:
            html.length > MAX_RENDERED
              ? `${html.slice(0, MAX_RENDERED)}\n… (cut: ${html.length} characters in all)`
              : html,
        });
      },
    },
    {
      name: "review_page",
      description:
        "Check a page for layout and accessibility defects at every width that matters, in a real browser, and get screenshots. It loads the page from the project's dev server at 360px, every breakpoint its CSS declares (B - 1, B, B + 1), the midpoints between them, and 1920, and reports each finding with its rule, the widths, and the element's file:line (and where its component is used): sideways scrolling, elements past the window, clipped or overflowing text, overlapping siblings, wrapped rows of buttons, contrast below AA, fields without a name, images without alt, targets under 24px. Returns JSON (findings, the widths and why each, checked and notChecked) and screenshots at 390, 768 and 1440. Run it after every change to a page and fix every finding before saying the page is done. Needs the studio's canvas to be running.",
      inputSchema: schema({ page: PAGE }),
      run: async (input) => {
        const review = await reviewPage(
          project,
          input.page as string,
          await projectUrl(project),
        );
        return {
          text: json(review),
          images: await Promise.all(
            review.screenshots.map(async (shot) => ({
              data: (await readFile(join(project.root, shot.path))).toString(
                "base64",
              ),
              mimeType: "image/png" as const,
            })),
          ),
        };
      },
    },
    {
      name: "list_components",
      description:
        'List the project\'s components from every component folder its config names, each with its path, the props it takes and their default text, and the variants it defines (or why it cannot take one). A path starting with ../ is a folder shared with other sites: a change there reaches them too. A component named book-card is written in a page as <book-card data-bascik-prop-title="..." />, and one use picks a variant with data-variant="featured".',
      inputSchema: schema({}),
      run: async () =>
        json(
          await Promise.all(
            (await listComponents(project)).map(async (component) => ({
              ...component,
              // Its props, with the text each shows when not written.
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
        const selector = await createVariant(project, component, name);
        return `<${component}> has the variant "${name}": an empty rule for ${selector} is at the end of its <style>. Fill that rule with edit_component (find "${selector} {" and add the declarations after it), then pick it for one tag with set_variant or data-variant="${name}" on that tag.`;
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
        await saveSelection(project, {
          frame: selection.frame,
          at: done.at,
          version: done.version,
        });
        return name
          ? `The selected tag picks the variant "${name}".`
          : "The selected tag picks no variant.";
      },
    },
    {
      name: "list_tokens",
      description:
        "List the site's design tokens: the custom properties its global stylesheets (those its pages and components link from src/pages) declare on :root or html, each with its value, file and kind (color, length, font or other). Write var(--name) in a component's styles rather than a raw value when a token fits.",
      inputSchema: schema({}),
      run: async () => json(await readTokens(project)),
    },
    {
      name: "read_page",
      description: "Read a page's HTML source.",
      inputSchema: schema({ page: PAGE }),
      run: (input) => readPage(project, input.page as string),
    },
    {
      name: "write_page",
      description:
        "Create a page, or replace all of an existing page, with the HTML given. A new page gets a frame on the canvas. A page is a whole document that reads as a list of component tags: keep the site's own head, header and footer components (read another page first), and put a new section in its own component. Use no pictures from other sites. Write no style attributes: styles go in a component's scoped <style>.",
      inputSchema: schema({
        page: PAGE,
        html: { type: "string", description: "The whole page." },
      }),
      run: async (input) => {
        const page = input.page as string;
        const existed = pageExists(project, page);
        await writePage(project, page, input.html as string);
        const frame = (await loadCanvas(project)).find(
          (each) => each.page === page,
        );
        return `${existed ? "Replaced" : "Created"} ${page}, served at ${routeOf(page)}, in frame ${frame?.id}. Call render_page to check that it builds.`;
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
        await writePage(
          project,
          page,
          replaceOnce(
            await readPage(project, page),
            input.find as string,
            input.replace as string,
            page,
          ),
        );
        return `Changed ${page}.`;
      },
    },
    {
      name: "delete_page",
      description: "Delete a page's file. Its frames leave the canvas.",
      inputSchema: schema({ page: PAGE }),
      run: async (input) => {
        await deletePage(project, input.page as string);
        return `Deleted ${input.page}.`;
      },
    },
    {
      name: "read_component",
      description: "Read a component's HTML template.",
      inputSchema: schema({
        name: { type: "string", description: "The tag name." },
      }),
      run: (input) => readComponent(project, input.name as string),
    },
    {
      name: "write_component",
      description:
        "Create a component, or replace an existing one's template, in whichever component folder has it; a new one goes in the first folder the config names. Order: <style>, then the markup with one semantic root element, then an optional <script>. Its CSS is scoped to it; write no style attributes. A look for only some uses is a variant (create_variant), not a copy of the component. Children passed to the tag go where an element with data-bascik-slot is (the element itself is replaced, so style its parent); a native <slot> is not one.",
      inputSchema: schema({
        name: {
          type: "string",
          description: "The tag name: lowercase words joined by hyphens.",
        },
        html: { type: "string", description: "The whole template." },
      }),
      run: async (input) => {
        await writeComponent(
          project,
          input.name as string,
          input.html as string,
        );
        return `Wrote the component <${input.name}>.`;
      },
    },
    {
      name: "edit_component",
      description:
        "Change part of a component's template: replace one piece of its source with another. `find` must match exactly one place.",
      inputSchema: schema({
        name: { type: "string", description: "The tag name." },
        find: { type: "string", description: "The text to replace." },
        replace: { type: "string", description: "What to put there." },
      }),
      run: async (input) => {
        const name = input.name as string;
        await writeComponent(
          project,
          name,
          replaceOnce(
            await readComponent(project, name),
            input.find as string,
            input.replace as string,
            `<${name}>`,
          ),
        );
        return `Changed the component <${name}>.`;
      },
    },
    {
      name: "add_frame",
      description:
        "Add another frame for a page that exists, to see it at another size (375 wide for a phone, 768 for a tablet, 1440 for a desktop).",
      inputSchema: schema(
        {
          page: PAGE,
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
        "Take a frame off the canvas. The page stays, and a page's only frame cannot be removed.",
      inputSchema: schema({ id: FRAME_ID }),
      run: async (input) => {
        await removeFrame(project, input.id as string);
        return `Removed ${input.id}.`;
      },
    },
  ];
}

/** The most of a built page that is given to a model. */
const MAX_RENDERED = 20_000;

/** Where the project's dev server is, as the running canvas wrote it down. */
async function projectUrl(project: Project): Promise<string> {
  try {
    const { projectUrl: url } = JSON.parse(
      await readFile(serverFile(project), "utf8"),
    ) as { projectUrl?: unknown };
    if (typeof url === "string" && /^http:\/\/localhost:\d+$/.test(url)) {
      return url;
    }
  } catch {
    // No file, or not the studio's: the same answer.
  }
  throw new Error(
    "The studio's canvas is not running for this project. Start it with bascik-studio, then try again.",
  );
}

/** `source` with the one place `find` is at replaced. `where` names it in errors. */
function replaceOnce(
  source: string,
  find: string,
  replace: string,
  where: string,
): string {
  const at = find === "" ? -1 : source.indexOf(find);
  if (at === -1) throw new Error(`${where} does not contain that text.`);
  if (source.indexOf(find, at + 1) !== -1) {
    throw new Error(
      `That text is in ${where} more than once. Include more of what is around it.`,
    );
  }
  return source.slice(0, at) + replace + source.slice(at + find.length);
}
