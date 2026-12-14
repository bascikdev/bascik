// Plain names for what a person sees, for the studio's simple words
// (words.ts). Each rule is a table or a plain transform, so a name never
// depends on guessing: an HTML tag not in the table is named by its tag.

const TAGS: Record<string, string> = {
  h1: "Main heading",
  h2: "Heading",
  h3: "Subheading",
  h4: "Subheading",
  h5: "Subheading",
  h6: "Subheading",
  p: "Paragraph",
  a: "Link",
  img: "Image",
  picture: "Image",
  figure: "Figure",
  figcaption: "Caption",
  ul: "List",
  ol: "Numbered list",
  li: "List item",
  button: "Button",
  form: "Form",
  input: "Form field",
  textarea: "Text box",
  select: "Dropdown",
  label: "Field label",
  nav: "Menu",
  header: "Header",
  footer: "Footer",
  main: "Main content",
  section: "Section",
  article: "Article",
  aside: "Side note",
  blockquote: "Quote",
  table: "Table",
  span: "Text",
  strong: "Bold text",
  em: "Italic text",
  div: "Box",
  video: "Video",
  hr: "Divider",
};

/** "site-header" → "Site header": a word list, the first capitalized. */
export const humanize = (name: string): string => {
  const words = name
    .replace(/\.html$/, "")
    .split(/[-_\s/]+/)
    .filter(Boolean);
  const text = words.join(" ").toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** What a selected element is called: a block by its name, else its kind. */
export const elementName = (tag: string, isBlock: boolean): string =>
  isBlock ? humanize(tag) : (TAGS[tag.toLowerCase()] ?? `<${tag}>`);

/** A page by its name: index.html is Home, blog/index.html is Blog. */
export const pageName = (page: string): string => {
  const path = page.replace(/\.html$/, "").replace(/(^|\/)index$/, "");
  if (path === "") return "Home";
  if (path === "404") return "Page not found";
  if (path === "500") return "Server error";
  return humanize(path);
};

/**
 * What a frame shows, by name: its page's, or for a frame of a dynamic
 * route template (blog/[slug]/index.html) the page it shows: its heading
 * from the last build when the studio sent one (`name`), else its
 * address's last part ("/blog/hello-world/" is "Hello world"). Advanced:
 * the file, and for a template's frame its address.
 */
export const frameName = (frame: {
  page: string;
  route?: string;
  name?: string;
}): { plain: string; advanced: string } =>
  frame.page.includes("[") && frame.route && !frame.route.includes("[")
    ? {
        plain:
          frame.name ??
          humanize(
            decodeURIComponent(
              frame.route.split("/").filter(Boolean).at(-1) ?? frame.route,
            ),
          ),
        advanced: frame.route,
      }
    : { plain: pageName(frame.page), advanced: frame.page };

/** A view's width as a device, when it is one of the usual ones. */
export const deviceName = (width: number): string =>
  width <= 480
    ? "Phone"
    : width <= 900
      ? "Tablet"
      : width >= 1024
        ? "Desktop"
        : `${width} wide`;

const STYLES: Record<string, string> = {
  color: "Text color",
  background: "Background",
  "background-color": "Background",
  "font-family": "Font",
  "font-size": "Text size",
  "font-weight": "Boldness",
  "font-style": "Italic",
  "line-height": "Line spacing",
  "letter-spacing": "Letter spacing",
  "text-align": "Text alignment",
  "text-transform": "Capitals",
  "text-decoration": "Underline",
  padding: "Inside spacing",
  margin: "Outside spacing",
  gap: "Space between items",
  "border-radius": "Rounded corners",
  border: "Border",
  "border-color": "Border color",
  "border-width": "Border thickness",
  "box-shadow": "Shadow",
  width: "Width",
  height: "Height",
  "max-width": "Widest",
  "min-height": "Shortest",
  opacity: "See-through",
  display: "Layout",
};

/** A style property's plain name, or the property itself when not known. */
export const styleName = (property: string): string =>
  STYLES[property] ?? property;
