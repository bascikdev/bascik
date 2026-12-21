# @bascik/studio

A design canvas for a Bascik project, on your own computer. Every frame on the canvas is one of the project's real pages, shown live from its dev server, so there is nothing to export: what you and your agent make on the canvas is the project's source.

The studio has no chat. The agent is yours (Claude Code, VS Code Copilot, a local model): it works on the canvas through the studio's MCP server, and you keep it in a window beside the studio.

## Why it exists

Design canvases that work in real HTML and CSS already exist. What they hand you is plain HTML, CSS and JavaScript: one page at a time, styles written on elements, the same card pasted six times. That is the code Bascik exists to replace, because it does not hold up as a site grows: nothing is shared, a class name in one section breaks another, and a change to the card is six changes.

So a canvas is only as useful as the code it leaves behind. The studio works on a Bascik project and writes Bascik: pages that read as a list of component tags, components with their own scoped CSS, text as props. What you move on the canvas is a component's tag in a page; what you restyle is the component, once, for every place it is used.

> **Experimental.** Not published yet. It runs from this repository.

## Start it

```sh
bascik-studio path/to/project
```

That opens the canvas at `http://localhost:4800`. It starts two dev servers on `127.0.0.1`, at ports only it uses, the project's own and the studio's, and answers at two addresses of its own: the studio on port 4800 and the frames (the project's pages) on 4801. It checks every request there and passes it on (`src/gateway.ts`), and stops everything when you stop the command. `--port` and `--project-port` change the two ports; a port that is in use stops the start with a message. To run it on a server, see [Host it yourself](#host-it-yourself).

In this repository:

```sh
yarn pkg:build
node studio/src/cli.ts studio/e2e/fixture
```

## The canvas

- **Frames.** Each page under `src/pages` has a frame. Drag its title to move it and the corner of a selected frame to resize it; the arrow keys move the frame whose title has the keyboard (Shift for larger steps).
- **Each frame on its own address.** A frame loads its page under a name of its own, `http://f3.localhost:4801/about` for frame `f3` (the frame origin, `--frame-origin`, `{n}` for the frame's number). Every page holds a live-reload connection open, and a browser allows 6 HTTP/1.1 connections to one host and port, so with every frame on `localhost` a frame added after 6 others stayed blank. Every `*.localhost` name is this computer (browsers resolve it themselves; checked in Chromium and WebKit through Playwright; Firefox has done so since version 84, not checked here). A frame's page cannot use the studio's API: it is another origin, so the browser blocks its JSON request and the studio's write guard answers 403 to a change whose page is not the studio's own. That holds in every mode: the studio refuses to start with a frame origin that could be its own or one allowed to write. The canvas holds at most 100 frames (a browser keeps about 256 connections in all); **View as tablet** or **View as phone**, and `add_frame`, past that answer `The canvas holds at most 100 frames, and it has 100. Remove a frame first.` A page always gets its frame.
- **What an agent changed.** When an agent changes a page or a component through a tool, the frames of the pages it changed say "changed" in their titles for 4 seconds, outlined, with no animation, and the changed frame fills the canvas: the view fits its width, as "fit" does in a narrow window. Which one: the frame the view was already fitted to, if it changed, else the home page's (`index.html`), else the first. A new page's frame is brought in the same way. The view does not move when one of the changed frames is already at least half in view at 50% or more (you can read it), and never while you drag a frame, its corner or the background, or while you have a frame or element selected in a frame that did not change. Which pages a change names: a page file is that page; a component's template, or a file beside it such as `links.ts`, is every page that uses the component, directly or through other components. A change to a global stylesheet or a shared script names no page and shows nothing. A change made before the canvas was opened is not shown.
- **The menu bar.** The header has a menu bar as a desktop app does: **Edit** (Undo and Redo, Make a copy, Delete, Move up and down, Type on the page, Click to edit), **View** (the sizes, zoom, the side panel, and Advanced mode when the host has no account menu for it), **Insert** (New page, a block below the selection) and **Site** (Check all widths, Try changes on a copy, and a tool for each kind of content the site keeps, such as Articles). Each item shows its shortcut (⌘Z, ⇧⌘Z, ⌘+, ⌘−, ⌘0; Ctrl off a Mac), and an item that cannot be used now says why. It is used from the keyboard as the WAI-ARIA menu bar pattern says. On a phone, or in a window too narrow for it, the menus become sections of the menu button's sheet; the bar never wraps.
- **Undo.** Edit, Undo (⌘Z) takes back the last change made in the studio (text typed, a block moved, a page added, an article saved), and Redo (⇧⌘Z) makes it again; up to 100 steps, kept until the studio stops (`src/undo.ts`). Where frames sit on the canvas is not a step. A change your agent makes is never overwritten: undo writes a file back only while it still holds what the step wrote, and otherwise leaves it and says which file changed.
- **New page.** Insert, New page asks for a name in plain words and makes the page from the site's layout (the selected page, else `index.html`): everything outside its `<main>` kept, the main holding a heading with the name, and the title set to it (`src/new-page.ts`). The file name comes from the name (`Opening hours` is `opening-hours.html`); a name in use is refused.
- **Sizes.** View as desktop, tablet or phone shows every page at that width (1280, 768 or 375), adding the frames missing; View all sizes shows them side by side. The choice is kept in the browser.
- **Pan and zoom.** Drag the background or scroll to pan; pinch or Ctrl+scroll to zoom. View, Fit to screen fits every frame in a window 1024px wide or more, one frame's width in a narrower one (below); Zoom to the selected page fits that one. The zoom shows at the right of the header; a click on it sets 100%. The canvas never scrolls by itself: it clips.
- **View source.** Right-click an element and choose **View source** (or the button in the panel) to open its file beside the canvas, at the element's line. Nothing is written until you save, with **Save** or Ctrl+S (Cmd+S on a Mac); if the file changed since you opened it, the save is refused and your text stays, so nobody's change is overwritten. The frame shows the saved change through the project's live reload.
- **Right-click** an element for what can be done to it: edit it in the panel, go into its component or open the component's source, view source, move, duplicate or delete. The arrow keys walk the menu.
- **Zoom stays on the canvas.** Pinch, Ctrl+scroll or Ctrl and `+`/`-`/`0` zoom the canvas wherever the pointer is in the studio, over a frame too; the browser's own page zoom never takes them.
- **Its own look.** Surfaces are told apart by fill, not hairlines between near-equal grays (`app/src/pages/style.css`, checked by `e2e/contrast.spec.ts` in both schemes): in light the canvas is a tinted pasteboard (`#dcddd9`) 1.31:1 darker than the near-white panel and header (`#fbfbfa`; the rule is 1.25:1 or more); an enabled button is white with a 3:1 edge (hovered `#eeefeb`, pressed `#e2e3df`), and only a disabled one is gray and faint (`#ededeb`, edge `#d3d4d1`, text `#8a8f98`). Dark keeps the docs' surfaces (the panel 1.07:1 above the canvas) with buttons a step above the panel (`#26292c`). One primary action (lime, dark text) per view: Copy beside the Claude Code command while nothing is selected; Make component (or Make, for a new variant) when an element is selected; "View as phone" in a narrow window with the inspector closed.
- **A narrow window.** The studio is made to sit beside your agent, from 360px wide up, and there the canvas gets the room (`app/src/components/studio-canvas/narrow.ts`):
  - **The inspector is a panel you show and hide** with the panel button at the end of the header (or View, Show panel) (its state is `aria-expanded`). From 1024px wide it is a 22rem column beside the canvas (at most 34.4% of the width), open until you close it, and that choice is remembered in the browser. Under 1024px it is a sheet under the canvas, 40% of the window's height, and it is closed while nothing is selected: selecting an element, or running a review, opens it, and clearing the selection closes what the selection opened. Why 1024: a 1280 frame needs 672px of canvas to be seen whole at 50% (640 + 16 on each side), and the column takes 352, so beside a column a desktop frame is readable only from 1024 up; under it, a sheet keeps the window's whole width for the frame (at 720 wide a 1280 frame shows at 54% instead of 26% beside a column).
  - **Fit shows one frame, readable.** Under 1024px, fit fits one frame's width, never under 50%: the selected frame, else the one an agent changed last, else the home page's, else the first. At 50% a page's 16px text is drawn 8px (16 device pixels on a 2x display), the smallest its words still read at. A frame wider than the canvas at 50% shows its left edge 16px in, and the rest is reached by panning; the frame switcher jumps between frames.
  - **"View as phone" is offered** at the bottom of the canvas for the page being shown when it has no frame narrower than 768: a phone frame (375 wide) reads at full size in a narrow window. It is View, View as phone: every page gets its phone frame, and only those show.

## Select and edit

With **Select** on (the default), a click in a frame selects the element under it instead of using the page, and the panel beside the canvas shows it:

- **One click** selects what the page itself wrote: a heading, a link, or a component's tag such as `<book-card />`. **A double click** selects inside the component, in the component's own file. The path at the top of the panel steps back out.
- **Text** edits an element that holds only text, shown as its words (a formatter's line breaks are kept in the file). Text with a comment or a character written by name (`&copy;`) is edited in the source, so it is not damaged.
- **Type on the page.** Click an element that holds only text, then click it again (or choose **Edit text in place** from its right-click menu, **Type on the page** in Simple words), and type straight into the frame; a text cursor shows which words can be typed over. Enter, clicking away, selecting something else or turning **Select** off saves it to the file the same way the **Text** field does; Escape puts the words back. If the file refuses the words (it changed meanwhile, or the server is down), the frame loads the page again so it shows what the file holds, and the note says why; words over 10,000 characters are not saved, and the note says so. Only text the page writes once can be typed over: words a component's template draws for every use are edited in the component.
- **Props** edits the `data-bascik-prop-*` values written on a component's tag.
- **Settings** fits what is selected: a link shows where it goes and whether it opens in a new tab, an image its picture and its description, a form field its kind, name, example text and whether it must be filled in, a button what it does when pressed, a form where its answers go, a video its file, poster and controls. An element with none (a heading, a box, a component's tag) shows no Settings. Each is one attribute of the element, from a table by tag (`src/settings.ts`); any other attribute is edited in the source. The rules, each said when a change is refused: a setting the component fills from a prop (`data-bascik-attr-href="link"`) is shown with the prop's name and not changed here, since its value comes from where the component is used; an address is never `javascript:` or `vbscript:`, and only a picture or media file takes `data:`; a choice takes one of its listed values; an empty field takes the attribute off, except an image's description, where empty is `alt=""` (decoration). An agent does the same with `change_element`, op `setting`.
- **Style** writes where Bascik keeps styles: in components. For an element inside a component, it changes the component's own scoped `<style>` rule (under the element's class, or its tag when it is the only one), so every place the component is used changes. It shows a row for each property the rule sets; **Add a style** adds a row for another, and a row's × (or an emptied field) takes the property off. Its list fits what is selected (`app/src/lib/kinds.ts`): the settings its kind uses most come first under the kind's name (text: color, size, weight, line spacing; a picture: width, height, corners; a button: background, text color, padding, corners; a box: padding, gap, background), then every other one under More, so nothing is hidden. An element of a page takes no style, and the studio never writes a `style` attribute: for plain markup the panel points to **Make a component**, and for a component's tag it says to double-click into the component to edit its styles.
- **Variant**, for a component's tag: "this one should look different" becomes a named variant the component defines and the page picks. See [Variants](#variants).
- **Tokens first.** Each style field offers the site's design tokens before a raw value. See [Design tokens](#design-tokens).
- **Colors are picked.** A style row whose value is a color has a swatch of it; the swatch opens the browser's color picker, and the canvas shows the color while you choose. See [The color picker](#the-color-picker).
- **Props** also lists every prop the component's template declares, with its default as the placeholder. An empty field is a prop not written, so the default shows.
- **Make a component** turns plain markup on a page into a component: the markup moves to `<name>/<name>.html` in the first component folder the config names (`src/components` unless it names another), each piece of text in it becomes a prop (named after its element's class, or `title`, `text`, `link` and so on), and the page keeps the component's tag with those texts as its props. Classes keep working, because a class the component's own CSS does not define stays global in Bascik. Markup that holds a `<script>`, `<style>` or `<slot>` is left for the source or the agent.
- **Add a component after this** puts one of the project's components, from any of its component folders, after the selection.
- **Shared components.** Every folder the project's config names in `directory.components` is edited like `src/components`, including one outside the project, such as `../components`. When the selected element is in a folder outside the project, the panel says so: other sites that use that folder change too.
- **Position**: **Move up** and **Move down** (or **Move left** and **Move right** in a row, mirrored for right-to-left text) move the element past the sibling beside it, each saying where it goes on screen and, when it cannot, why; **Align** sets the text's alignment in the component's style; **Duplicate** and **Delete** do what they say.
- **Components**: with a component's tag selected, **Edit inside** selects the component's own markup and **Open its source** opens its file; its slots are listed. A selected element can also be dragged to a new place among them.
- Turn **Select** off to use the page as a visitor would: follow links, type in forms.

Every change is written to your file, at that element, and nothing else in the file moves. When the inspector reads an element, it records the file's version. Every change, including a drag or an agent's extraction, must give that version back. If the file has changed since it was read, or no start tag begins at its position, the change is refused and asks you to select the element again.

What is selected is also what your agent means by "this": the `get_selection` tool gives it the element's file, line, text, props and source, and inside a component its scoped style.

Where the frames sit is kept in `studio.json` at the project's root. Commit it with the pages it arranges. The canvas holds the pages someone opened (a new project opens on Home alone), and a frame whose page is gone is left out. A frame you moved or resized is marked `"moved": true`, and the studio never moves it.

A `studio.json` from before version 3 is upgraded once, when the studio loads it, and never loses a frame:

- if every frame is still exactly where the old studio placed it, the same frames are laid out again with Home first and error pages last;
- if any frame is not, nothing changes; either way the file is written back as version 3.

## Articles

When the project keeps articles as Markdown in `content/posts` (the starter's blog does), the Site menu lists **Articles**; a site that keeps none does not show it. It opens a list in the side panel, newest first, with each draft marked, and a field to start a new one from its title: the file name comes from the title, and it starts as a draft dated today.

An open article shows its title, summary, date, updated date, tags and draft setting as fields, and its words in a plain text box. The formatting bar (heading, bold, italic, link, list, numbered list, quote) writes plain Markdown around the selection, and a line mark comes off again when every selected line has it, so the file stays one anyone can read and edit by hand. Front matter the panel does not show is kept, line for line, after the fields it does show; the file's line endings and the blank lines before the words are kept too.

Nothing is written until **Save** or Ctrl/Cmd+S, and only over the version the article was opened at: if the file changed meanwhile, the save is refused and your words stay in the panel. Leaving an article with changes not saved asks once. **Preview** shows the article's page as last saved, when exactly one page in `src/pages` has a `[slug]` in its path; with none, or more than one, the studio does not guess and offers no preview.

Your agent does the same with `list_posts`, `read_post`, `write_post` and `new_post`.

## Variants

A variant is a look a component defines once and a page picks for one use of it. The page writes `data-variant` on the tag, and the component's scoped `<style>` has a rule for it under its root element:

```html
<!-- src/pages/index.html -->
<book-card
  data-bascik-prop-title="Practical Type Systems"
  data-variant="featured"
/>
```

```html
<!-- src/components/book-card/book-card.html -->
<style>
  .card {
    padding: var(--space-3);
  }
  .card[data-variant="featured"] {
    border-color: var(--color-accent);
  }
</style>
<article class="card">…</article>
```

This is Bascik's own mechanism, nothing the studio adds. [Attribute Inheritance](https://bascik.dev/attribute-inheritance) forwards every attribute but `data-bascik-*` from the tag to the component's root, and [Compatibility](https://bascik.dev/compatibility) names a scoped class with an attribute selector (`.card[data-tone="sale"]`) as the way to style such a value: the class is scoped and the attribute selector is kept as written, so the build emits `.bascik__book-card__card[data-variant="featured"]` and it matches that one card. A class on the tag would not work: an inherited class stays global, while the component's own `.featured` is renamed to its scoped name, so the two never meet.

Select a component's tag with one click and the panel's **Variant** list shows the variants the component defines, **None**, and **New variant…**:

- **Picking** a variant writes only `data-variant` on that tag in the page. None takes the attribute off.
- **New variant…** asks for a name, adds an empty rule for it at the end of the component's style block, and picks it on this tag. The component is written first, so a failed page write leaves an unused variant, never a tag that picks one that is not there.
- While a tag picks a variant, the **Style** fields edit that variant's rule in the component, never the page, and say so: "Variant featured of book-card: every instance that picks it changes."

The rules, each with the message the studio shows:

- A variant is a top-level rule of the component's first `<style>` block written exactly as `<root rule>[data-variant="<name>"]`, with double quotes. The root rule is the root's first class, or its tag when no other element of the template has it. A rule with a longer selector, single quotes, or inside `@media` is not listed as a variant (it still works in the browser; edit it in the source).
- A variant styles the component's **root element only**. Parts inside it are styled in the source, for example `.card[data-variant="featured"] .title`.
- A name is lowercase letters and digits, words joined by hyphens (`featured`, `on-sale`): otherwise `"Featured" is not a variant name. …`. A name the component already defines: `<book-card> already has the variant "featured". Pick it from the list.`. A name that is also a class the component uses (`.featured` for its title) is allowed and touches nothing: a variant's name is a `data-variant` value, never a class.
- Picking a name the component does not define: `<book-card> has no variant "loud". Make it with New variant first.`. A tag whose `data-variant` names a variant the component does not define shows it as `loud (not defined)`.
- A component with no style block gets one, at the top of its file, for its first variant.
- A component that keeps its CSS in a companion `.css` file: `<book-card> keeps its CSS in …/book-card.css, and the studio edits a component's <style> block only. Write the variant there in the source.`
- A root that sets `data-variant` itself: the root's own value wins over the tag's, so `The root of <book-card> sets data-variant itself, … Take it off the root first.`. A root that is another component's tag, a template with no root element, and a root with neither a class nor a unique tag are said the same way.
- A project with `scoping.inheritAttributes: false`: `This project turns attribute inheritance off …, so data-variant on a tag never reaches the component's root. Variants need it on.`
- A **shared** component (in a folder outside the project) takes variants like any other, and the panel says other sites that use the folder get the variant too. They show it only where they pick it; an edit to its rule reaches every site that does.
- Taking a variant off its **last use does not delete its rule**: it stays in the component for the next use. Delete it in the source.
- A change to a variant gives back the component file's version the panel read; when the component changed since, it is refused with `<file> changed since this was drawn. Select the element again.`, as every other change is.

## The color picker

A style row whose value is a color shows a swatch of that color at the start of its field. The swatch is the browser's own color input (`<input type="color">`), so the picker is the one your browser and system already have. The rules (`app/src/components/studio-inspector/color.ts`, `studio-inspector.ts` and `app/src/pages/in-frame.js` state each where it is enforced):

- **Which rows.** A property that takes one color (`color`, `fill`, `stroke`, and every property whose name ends in `-color`, such as `background-color`, `border-color` and `outline-color`), and any other property whose value is a color or a color token (`background: #fff`, `background: var(--color-surface)`). A row just added for a color property, or for `background`, has an empty swatch (a stroke through it) that opens the picker on black.
- **Live preview.** While you drag in the picker, every frame shows the color at once. Nothing is written and nothing reloads: the page in each frame sets the property on the elements the rule styles, in its own DOM only. Those are every element with the selected element's source position (each use of the component draws one); for a variant's rule, the roots of that component that pick the variant.
- **Commit.** When the picker commits, the value is saved exactly as a typed value is: into the rule in the component's scoped `<style>`, with the file's version checked, and the frames reload from the file. The studio still never writes a `style` attribute.
- **Nothing unsaved stays on the canvas.** The preview is taken off when the picker is dismissed without a new color (the swatch loses the keyboard, or the color is the one it had), when another element is selected, and when the save is refused (the file changed since it was drawn, an invalid value): the refusal shows in the panel as every other does.
- **Tokens first.** When the row's value is exactly `var(--name)` for a site token, the swatch shows the token's color and a pick edits **the token**, not the rule. The row says so before you pick: `A pick changes the token --color-accent in src/pages/css/styles.css: every use of it changes.` The preview sets the custom property on each frame's root element, so everything that uses the token follows; the commit goes through `set_tokens`' own path (`POST /api/tokens` with the token's name, its new value, and the value the swatch was drawn from). A token whose value in the stylesheet is no longer the one drawn is refused: `--color-accent changed since it was drawn: it is #b5541c in src/pages/css/styles.css. Select the element again.`
- **Light and dark.** A value written `light-dark(a, b)`, a token's or a rule's own, has two swatches under the field, labeled Light and Dark. A pick writes its side and keeps the other as it is written. The preview shows the picked color alone, so it shows in whichever scheme the frame is in.
- **Only colors the picker can hold.** The browser's picker holds an opaque sRGB color (`#rrggbb`). A swatch is drawn for a hex color, `rgb()`, `hsl()` and a named color, with no transparency. Anything else (a gradient, `color-mix()`, `oklch()` and the other color spaces, a token whose value is another `var()`, `currentcolor`, alpha under 1) gets an empty dashed square in the swatch's place whose title says why (`No color picker for color: it has transparency, which the picker would drop. Type the value.`): a swatch never shows a color the value is not, and a pick never drops alpha without a word. A pick writes `#rrggbb` in place of the value's own notation.
- **Typed values** work as before; the swatch is drawn again from what was saved.
- **Keyboard and screen readers.** Each swatch is a labeled input named `Pick a color for <property>` (with `(light)` or `(dark)` for a side), 24px square, in the tab order before its field, with the studio's focus ring. After a pick is saved, its swatch has the keyboard again.

What the preview cannot know: it sets the property on the elements themselves, so an element where another rule would win over the edited one (a variant on that use, a `:hover` or `@media` rule) shows the previewed color until the save, and the page as the file styles it after. The browser decides how its picker is dismissed; a pick it never commits and never takes the keyboard from stays previewed until the selection changes.

## Design tokens

The style fields offer the site's tokens first: the custom properties its global stylesheets declare on `:root` or `html`. Choosing one writes `var(--name)`; typing a raw value still works, and a value that is exactly `var(--name)` shows as that token.

- **Which stylesheets are global.** Those a page or a component of the project links with `<link rel="stylesheet" href="…">` that lead to a `.css` file in `src/pages`, which Bascik serves at the site's root (`/css/styles.css` is `src/pages/css/styles.css`). That is how the starter site links its tokens, from its `site-head` component. A link to another site, a relative link in a component (whose page is not known), and a link that leads out of `src/pages` are not followed and are listed as skipped. Up to 20 stylesheets and 500 tokens are read; the last declaration of a name wins.
- **What is read.** Declarations of top-level rules whose selector is only `:root` or `html` (or a list of the two). A block inside an at-rule (`@media`, `@supports`, `@layer`) or a conditional rule such as `:root[data-theme="dark"]` holds only sometimes, so it is not offered; the at-rule blocks are counted and said.
- **Which tokens fit a field.** A token's kind is decided by its value first, then its name: a color value (`#hex`, `rgb()`, `oklch()`, `light-dark()`, and the like) is a color; a length (`1rem`, `0`, `calc()`, `clamp()`, …) is a length; then a name with `font` is a font token, a name with color/bg/fg/accent/text/surface/border is a color, a name with space/size/radius/gap/width is a length. Color tokens fit `color` and `background`; length tokens fit `padding`, `margin`, `gap`, `border-radius`, `width` and `font-size`; font tokens fit `font-family` and `font-weight`. Every other token is listed under **Other**, so none is hidden.
- **No tokens.** The fields work as before, with one line saying no tokens were found and which stylesheets the studio looked in.

`GET /api/tokens` answers with each token's name, value, file and kind, the stylesheets read, what was skipped, and which kinds fit each property. Agents get the same from `list_tokens`. `POST /api/tokens` with `{ name, value, was }` sets one token as `set_tokens` does, and is refused when the token's value is no longer `was`: [the color picker](#the-color-picker) saves a token with it.

**Setting a look: `set_tokens`.** When a person asks for a brand or a mood (a warm bakery, a quiet pottery studio), the agent sets the site's tokens first, the accent, link, surface, text and font ones, and then builds with `var(--name)`, so the shared header, footer, links, buttons and focus rings follow: a bakery page under the starter's blue links and gray buttons is the mistake this prevents. `set_tokens` takes CSS declarations (`--color-accent: light-dark(#b5541c, #f0a070); --font-sans: Georgia, serif;`) and writes them on `:root` in one global stylesheet (`src/set-tokens.ts`, `css.ts` `setRootCustomProperties`):

- **Which stylesheet:** the one named (`stylesheet`, as `list_tokens` names it), else the one that declares the first of the tokens the site has, else the first global stylesheet. A token declared in another stylesheet is refused, naming it. A site with no global stylesheet is told to link one from its head component.
- **Where:** a token the stylesheet declares on a top-level `:root` or `html` rule is changed where it is written (its last declaration, the one that wins), and nothing else in the file moves; a new one goes at the end of the first `:root` rule (a last declaration missing its semicolon gets one), or in a new `:root` rule at the start when there is none. Conditional rules (`:root[data-theme="dark"]`, `@media`) are not touched.
- **Light and dark:** a token written `light-dark(light, dark)` takes both values again; one value alone is refused with what to write (`--color-accent is light-dark(#2457d6, #8ab0ff), a light and a dark value. Give both: --color-accent: light-dark(<light>, <dark>);`).
- **Checks:** only declarations (`--name: value;`), each name once; the file is written only when it still holds what was read (`… changed since it was read. Call set_tokens again.`), through a temporary file, and the save hook hears of it.
- **The answer:** each token's old and new value (or "added"), and the pages the stylesheet styles (those that link it, themselves or through a component such as `site-head`); the canvas marks those pages changed. `edit_file` on a global stylesheet marks the same pages.

## Build with your agent

The studio has no chat of its own. Your agent drives it over MCP: `bascik-studio mcp path/to/project` is an MCP server over standard input and output. Under "Connect your agent", the panel beside the canvas shows the exact command for the project that is open, with a Copy button; it is open until you select something or hide it, and one line after that. For Claude Code:

```sh
claude mcp add bascik-studio -- bascik-studio mcp path/to/project
```

In this repository, where `bascik-studio` is not installed, use `node studio/src/cli.ts mcp path/to/project` in its place. A studio started with `--mcp-http` also serves the same tools over HTTP at `/mcp` on its own address, and the help shows that address too ([MCP over HTTP](#mcp-over-http)). Keep the canvas open beside the agent while it works: a page it writes appears as a frame within a second and a half.

The tools are `list_examples`, `add_example` ([The catalog](#the-catalog)), `get_selection`, `extract_selection`, `compare_page`, `list_files`, `read_file`, `edit_file`, `render_page`, `list_frames`, `list_components` (with each component's variants), `create_variant` (its answer names the exact rule to fill, such as `.card[data-variant="featured"]`), `set_variant` (on the selected tag), `list_tokens`, `set_tokens`, `review_page`, `read_page`, `write_page`, `edit_page`, `duplicate_page`, `promote_page`, `delete_page`, `read_component`, `write_component`, `edit_component`, `add_frame`, `place_frame` and `remove_frame`. What your agent may run without asking is up to its own permission settings: the studio adds no prompt of its own.

**Directions side by side.** Ask for a few versions of a page and the agent copies it with `duplicate_page` (to `drafts/index-1.html`, or a name it gives) and changes each copy; every copy has its own frame, so they sit next to the original. The **Duplicate** button does the same for the selected page. When you have picked one, say so: `promote_page` replaces the page with the draft and deletes the draft. Pages under `src/pages/drafts` are real pages: delete the ones you do not keep before you deploy.

**What a draft changes, before you use it.** With a draft's page selected, **Site, Compare draft with its page** ("See what a copy changes" in Simple words) lists what it changes against the page it was copied from, block by block (`src/compare.ts`): each block added, removed, moved or changed, with what differs (the props or attributes by name, else its text), and the page's title and description. A change in the list selects its block, in the draft's frame, or in the page's when the block is only there. **Use this version** makes the draft the real page and deletes the draft (Edit, Undo takes it back); an agent does the two with `compare_page` and `promote_page`. The rules: a block is an element directly in `<body>` or `<main>`; blocks are matched in order, and the same block gone from one place and new in another has moved; two sources that also differ anywhere else (a script, a style, another line of the `<head>`) get one more line that says so, whatever else changed, so the list never passes over a difference and "the same" is only said when they are the same but for white space; components are shared by both pages, so a change inside one is not a difference, and the list says so; the list is read again after every change, a person's or an agent's, so it is never older than the pages. Which page a draft is a draft of is noted when the copy is made (`.bascik/studio/drafts.json`); without a note it is the one page the draft's name is numbered from (`drafts/about-2.html` is `about.html`), and when no page or several have that name, or a numbered page (`about-2.html`) is there too, the studio says it does not know, and `compare_page` and `promote_page` take the page by name. Pages with more than 1,500 blocks are not compared.

When an agent connects, the studio's MCP server sends it the working rules (the protocol's `instructions`): read the components and tokens first, build with components, variants and tokens (`var(--name)` wherever a token fits) and never a `style` attribute, design from 360px up to very wide screens (cap the content, keep backgrounds full width), for a common part (a form, a header, navigation, a dialog, tabs) copy a tested example with `list_examples` and `add_example` and adapt it, set the site's tokens with `set_tokens` first for a look the person asks for, read the findings each change answers with ([Checked after every change](#checked-after-every-change)) and `review_page` the other pages it names, fix every finding at its source before saying it is done (a shared component of the project included: fix the component and say which pages change; never a one-page variant), ask first only about a finding outside the project, look at its screenshots, keep the site's own header, footer and head components and use no pictures from other sites, and follow the person's own design guidance or skills when they have them.

Copilot CLI passes a server's `instructions` to the model only for servers it allow-lists; run it with `--allow-all-mcp-server-instructions`, or the rules above reach the model only through the tools' own descriptions. So the rules the trials showed Copilot missing are repeated, short, in the descriptions of the tools it uses most: `write_page` (keep the site's head, header and footer components, no pictures from other sites, tokens first for a look, fix every finding at its source), `write_component` (one component is a section, not a page; tokens first, `set_tokens` for a new look), `list_tokens` (`set_tokens` for a new look) and `review_page` (fix every finding at its source; ask only outside the project).

**Warnings from `write_component` and `edit_component`.** The component is written, and the answer lists what to fix, each with its line (`src/style-warnings.ts` states the rules):

- `token-value`: a literal color (`#hex`, `rgb()`, `hsl()`, `oklch()`, `oklab()`) or length (px, rem, em) in a declaration of the component's `<style>` equal to a site token's value, or to one arm of its `light-dark()`: `line 3: #b4512c is the site's token --color-accent. Write var(--color-accent).`
- `many-colors`: more than 6 literal colors in the component while the site has color tokens (the shipped example components have at most 3; the trials' page-sized components had 24 to 65).
- `page-sized`: the markup has a `<main>`, or both a `<header>` and a `<footer>`, or more than 3 `<section>` elements: split it into components the page lists.

Custom property declarations and `var()` fallbacks are not counted. The trials' idiom checks use the same patterns.

An agent can read any text file under `src` (the global stylesheet and shared scripts, so what it makes matches the site), change one that is not a page or component, read and change components in every component folder, read and change the text files beside them (a shared header's `links.ts`), and ask the project's dev server for a page as built (`render_page`) to check its own work. `render_page`'s reply is at most 16,000 characters of JSON, the HTML cut to fit with its full length said: Copilot CLI moves a tool reply over about 20 KB into a file and tells the model to read it there, which an agent confined to the studio's tools cannot do (seen in the trials at 20.3 KB). `read_file` and `edit_file` take a path from `src` (`pages/css/styles.css`), or, for a component folder outside `src`, the path from the project's folder as `list_files` and `list_components` show it (`../components/site-header/links.ts`). A file is reached only when its real path, links followed, is inside `src` or inside that component folder; the same 1 MiB cap and text-file extensions hold. A path outside says which folders are allowed: `"../secret.ts" is not a text file the studio can reach. It reaches text files in src (give the path from src, such as pages/css/styles.css) and ../components/ (give the path as list_components shows it, such as ../components/site-header/links.ts).`, and a link out of the folder: `"…" leads outside its folder through a link.` `edit_file` reads the file and replaces exactly one match of `find`, as for pages; it has no version check beyond that match. The tools tell it to write no `style` attributes. Frame ids never change once given.

## The catalog

People no longer drag a form onto a page: they ask their agent for one. So that the agent does not write a contact form, a site header or a set of tabs from scratch each time, the studio hands it Bascik's example components (the repository's [`examples/components`](../examples/README.md)), each tested with the real compiler and in a browser before it is published.

- **`list_examples`** answers with each example component's name and the first sentence of its description, 10 today, in under 2,000 characters. `filter` keeps those whose name or description holds every word given (`form`, `dialog backdrop`), in any case. Sites (`starter-site`) are not listed: `add_example` copies components only.
- **`add_example`** copies one, by name, into the project's first component folder (`src/components` unless the config names another), with the files beside it (`links.ts`) and any example components it uses. Its answer lists the files written, the tag to put in a page with its props, and the example's own setup notes (its `@bascik` comment: what a page needs for it, such as `<main id="main">` for the header's skip link or an `/api/contact` route for the form). The canvas is told, as for any change.

The data and the rule for which files an example brings are those of the `bascik` skill's `add-example.mjs` (`loadBundle` and `selectFiles` are imported from it), so the studio and the script cannot drift apart. Where a file lands is checked by `src/project.ts`, like every other write.

**Where the examples come from** (`src/examples.ts`): the `examples/` folder of the repository the studio runs from, read from disk on every call, with no network. That is every way the studio runs today, a checkout and the container image. Where that folder is absent, the published bundle, `https://bascik.dev/assets/examples.json` (`BASCIK_DOCS_URL` moves the origin), fetched on every call with the script's 20 second limit; nothing is kept between calls, so the list is never stale and a failure is never remembered.

**Every refusal leaves the project as it was and says why:**

| When                                                                                                              | The answer                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No example has that name                                                                                          | `There is no example component "carousel". The catalog has: contact-form, copy-button, …`                                                                                                                                                                                     |
| The project already has a component of that name, in any component folder, the same file or not                   | `The project already has a component <contact-form> at src/components/contact-form/contact-form.html. Nothing was written. Use that one (list_components shows its props, read_component its source), or change it with edit_component.`                                      |
| An example it uses is already a component of the project                                                          | Not a refusal: the project's own is kept, and the answer says `Kept the project's own <theme-init>, which it uses: check that it still fits.`                                                                                                                                 |
| A file it would write is already there                                                                            | `src/components/site-header/links.ts is already there, and the studio does not write over it. Nothing was written.`                                                                                                                                                           |
| The examples cannot be reached (no network, an error status, a missing file)                                      | `The examples could not be read from <where>: <what happened>. Nothing was written. Try again when it can be reached; until then, build the part from the project's own components (list_components).`                                                                        |
| What was read is not a bundle (a sign-in page, another version, an example without files)                         | The same message for text that is not JSON or a bundle of another version; `The examples from <where> are not in a form the studio reads: <what is wrong>. Nothing was written. …` for a bundle whose entries are malformed. The whole bundle is refused, never read in part. |
| A file it would write would define a tag the project already has, or the example names a site among those it uses | `book-card/book-list.html in the examples would define <book-list>, which the project already has at …. Nothing was written.`                                                                                                                                                 |
| A write fails part way (a full disk, a folder that cannot be written)                                             | The files this call wrote are removed, and the answer says `The example contact-form could not be written (<what happened>). The files already written were removed: nothing was added.`, or names the files it could not remove.                                             |
| A path in the bundle would leave the component's folder                                                           | `"book-card/../../pages/index.html" is not a component's file the studio can write.`                                                                                                                                                                                          |

Sizes: 10 components and one site, 36 files, today. Every loop is over the examples, or over the files of the examples asked for.

## Checked after every change

An agent that has to remember to review a page forgets. So every tool that writes a page, a component or a file beside one ends its answer with what the review finds on a page the change reached, and the agent reads of a defect in the same reply that made it:

```text
Changed the component <contact-form>.

Checked contact.html after this change: 2 findings at 9 widths. 2 on this page; against the review of 2026-12-12T17:18:56.357Z: 2 new, 0 already there, 0 gone.
- [new] page-overflow, widths 360–390: the page is 556px wide in a 360px window at 360px (no source position; this page)
- [new] past-viewport, widths 360–390: <form> “Name Email Message Send” is 548px wide and ends 196px past the right edge of a 360px window at 360px (src/components/contact-form/contact-form.html:64:1; this page)
Fix each at its source before saying it is done. review_page gives each rule's meaning and the screenshots.
```

The rules (`src/after-change.ts`):

- **One page per change.** Of the pages the first file written reaches (a page file is that page; a component's file is every page that uses it; a stylesheet is every page that links it), the home page when it is one of them, else the first by name. The rest are named: `Also changed and not checked: about.html, blog/index.html. Run review_page on them.` One review, whatever the change, keeps the cost flat.
- **It is the same review as `review_page`**, at the same widths and rules, compared with the page's last review (so a finding the change made says `[new]`), without the screenshots. It lists at most 10 findings and counts the rest. The page's earlier screenshots are removed: they show the page before the change.
- **A build made after the change.** Bascik's dev server stamps each compiled page with a version. The studio reads the page's version just before it writes each file, and reviews only once the served page has another. A version it could not read (the dev server did not answer) is not taken for "no build yet": the page is then not checked. A change of several files (a new component and the page that uses it) may be built once per file, and the dev server does not say which files a build holds, so the review then also waits until the version has stayed the same for 200 ms. What this cannot tell apart: a build of the same page that another change (a save in your editor, another agent's call) started just before this one and that finishes after it counts as this change's build. Bascik's dev server does not say which sources a build holds; until it does, that window stays, and `review_page` after the last change is the check without it.
- **A check never fails or undoes a change.** What stops it is one line that starts `Not checked:`, with what to do: the canvas is not running; the page's build could not be read before the change; the page had not finished rebuilding 3 seconds after the change (`so the build may have failed: render_page shows its error`); no Chromium could start; the page went to another address.
- **A change that reaches no page** (a new component nothing uses yet, a shared script) is not checked, and its answer is as it was. Neither is `delete_page`: the page is gone. A tool that writes nothing pays nothing.
- **One review of a page at a time** in a studio process: a second waits for the first, since each replaces the page's review record. The canvas and an agent's MCP server over standard input are two processes; a check pressed on the canvas in the same second as an agent's change to that page can lose its comparison with the last review or fail, and is run again.

**What it costs**, measured on an Apple M5 Max laptop on 12 Dec 2026, the median of 6 `edit_page` calls after a first, from the call to its answer (the same edit with no canvas running, so with no check, took 0.5 ms):

| Page                                                  | Source                      | Widths | With the check | Of which waiting for the rebuild | Of which the review |
| ----------------------------------------------------- | --------------------------- | ------ | -------------- | -------------------------------- | ------------------- |
| Starter site, `about.html`                            | 1.1 KB, 3 shared components | 6      | 0.69 s         | 0.26 s                           | 0.42 s              |
| Starter site, `index.html`                            | 1.1 KB, 3 shared components | 6      | 0.73 s         | 0.31 s                           | 0.42 s              |
| The same about page with 300 paragraphs and 300 links | 34 KB                       | 6      | 1.12 s         | 0.26 s                           | 0.86 s              |

The table was measured before the very wide widths (2560, 3840, 5120) joined the matrix, at 6 widths; the starter's pages are now measured at 9. Measured again on 12 Dec 2026 with them (median of 9 `edit_page` calls after a first, the same script against the code before and after): `about.html` 0.67 s before and 0.77 s after, `index.html` 0.75 s and 0.87 s, 15% to 16% more; `review_page` with its screenshots 0.63 s and 0.81 to 0.84 s. On the 300-paragraph page, measured while the machine was busy with other work (so only the ratio is to be read), the check took 1.90 to 2.07 s before and 2.48 to 2.82 s after, 30% to 37% more: each very wide width costs that page about 0.2 s.

With screenshots, as `review_page` takes them, the same reviews took 0.63 s and 1.84 s, which is why the check takes none. A page whose CSS declares more breakpoints is measured at more widths (up to 40), and its review grows with them. A build that fails costs the whole 3 seconds before the answer says so.

## Review

AI agents are poor at layout: they build for one width and call it done. **Review** checks a page in a real browser at every width that matters and lists what is wrong, with where it is in the source, so the agent (or you) can fix it. Select a frame and choose **Site, Check all widths**, or let your agent call `review_page`. `POST /api/review` with `{ "page": "index.html" }` does the same.

The findings show above the inspector: a summary line ("3 findings at 12 widths; contrast not checked on 4 elements. 1 on this page, 2 in shared components; against the review of 2026-12-11T10:00:00.000Z: 0 new, 3 already there, 1 gone."), then one row per finding with its rule, where it comes from and whether it is new ("Shared, used by 4 pages · already there"), the widths, the file and line, where its component is used, and what was measured. A finding with a source position selects its element in the frame when clicked. Under "What was checked, at which widths" are the rules, what was not checked, every width with why, and the screenshots.

**The widths.** 360 (the narrowest width the studio designs for); 390, 768 and 1440 (the screenshots); 1920; the very wide screens 2560, 3840 and 5120 (a 1440p, a 4K, and a 5K or ultrawide monitor, or a page zoomed far out: a page with no cap on its content falls apart there and nowhere narrower); for every breakpoint B the page's CSS declares from 360 to 5120, B - 1, B and B + 1; and the midpoint between neighboring breakpoints from 360 to 1920 (360 and 1920 count at the ends). Past 1920 no midpoint is added: the three fixed wide widths are the samples there, so a page with no breakpoints is measured at 9 widths, three more than before them. Breakpoints are read in the browser from every stylesheet the page loads (its linked stylesheets and its components' `<style>` blocks): `min-width`, `max-width` and range queries (`width < 720px`) in px, em or rem (an em is 16px, the browser's initial size), a fraction floored (`max-width: 719.98px` is 719, so 719 and 720 are both checked). `@container` queries, heights and other features are not breakpoints. At most 40 widths: past that, 360, the screenshots, 1920 and the three very wide widths stay first (8 widths), then every B, then every B - 1 and B + 1, then midpoints, and the widths left out are listed as not checked (the cap is unchanged, so a page with more than 32 breakpoint widths keeps three fewer of them than before). Each width is paired with a height: 812 under 768 wide, 1024 under 1024, 900 under 2560, else 1440 (a 1440p or ultrawide monitor). A breakpoint under 360 or over 5120 is listed as not checked.

**What is checked**, one rule each (the rule's definition is in the review's `checked` list, word for word as `src/review/rules.ts` states it):

- `page-overflow`: the document is wider than the window.
- `past-viewport`: a visible element ends more than 1px past the window's right edge or starts before its left edge; the outermost one only. Let through: clipped or scrolled inside a box that is within the window (a carousel; html and body do not count), and an element entirely off-screen that is positioned or transformed (a skip link, a closed menu).
- `text-clipped`: text of an element's own cut off by overflow hidden or clip, by more than 1px. An ellipsis (`text-overflow: ellipsis`) or a line clamp is intended; overflow auto or scroll is not clipping.
- `text-overflow`: text wider than its box with overflow visible.
- `overlap`: two sibling elements in the flow, both holding content, crossing by more than 1px both ways. Let through: negative margins, relative offsets and transforms (pulled on purpose); inline boxes.
- `wrapped-row`: a flex row with `flex-wrap` whose children sit on more than one line, when every child is a control, or the last line holds one control alone while another line holds two or more. Let through: every child as wide as the row (stacked on purpose). Grid is not checked.
- `nav-no-collapse`: at a width under 480, a `header`, or a `nav` not inside one, with more than 3 links that are all shown (none behind a menu) while its shown links, buttons and summaries sit on more than one line. Not counted: a visually hidden link, or one positioned entirely above or beside the page (a skip link). The starter's header on 11 Dec 2026 (brand, 4 links and a theme button, the button wrapping to a second row at 390) is a finding; a header whose links hide behind a menu button under 480 is not (`e2e/review-rules.spec.ts`).
- `long-line`: at a width of 2560 or more, a block of text whose widest line holds more than 150 characters: "On a very wide screen a line of text is far longer than a readable line: cap the width of the content (a centered column with a max-width, or a max-width in ch on the text), and let only backgrounds run the full width." A block is the text whose nearest ancestor that is not `display: inline` is the same element; a line's characters are its width over the block's average character width (the summed width of its text boxes over its characters), so they are counted as drawn. Why 150: the rule finds a line the window sized, not one a designer chose. WCAG 2.2 (1.4.8) asks for 80 and books are set at 45 to 75, but a cap written for reading, `max-width: 65ch` to `80ch`, draws 85 to 115 characters (a `ch` is the width of "0": 1.3 average characters of Arial, 1.44 of system-ui and Georgia; the starter site's column holds 103); 150 is twice 75, no chosen measure reaches it, and text with no cap in a 2560px window is past 300 at 16px. Not judged: text that does not wrap (`white-space: nowrap` or `pre`), three or more uncapped columns side by side, whether a capped line is short enough (80), and widths under 2560.
- `edge-content`: at a width of 2560 or more, a control, or an element's own text (the boxes of its words, not its block's box, so a full-width band with centered or capped words passes), that starts or ends within 5% of the window's width from its left or right edge (128px at 2560; a column capped for reading and centered leaves 19% or more): "On a very wide screen, text or controls sit against the window's edge: put the page's content in a centered column with a max-width, and let only band backgrounds run edge to edge." One finding for the page, at the first such element in the document, with a count of the others. Not judged, as they may run along the window on purpose: anything inside a `header`, `nav`, `footer` or `aside` (or the roles banner, navigation, contentinfo, complementary), inside an element positioned fixed or sticky, or inside a box other than html and body that clips or scrolls sideways and holds more than fits (a carousel, a ticker; a wrapper with `overflow: hidden` that nothing overflows is not one); text inside a control; anything reaching past the window (`past-viewport`); images and decorations. A page with no cap is found at 2560, 3840 and 5120 and not at 1920 or under, and the same page capped and centered, with full-width band backgrounds, an edge-to-edge header, footer and ticker and a pinned button, is clean at every width (`e2e/review-rules/wide-uncapped.html`, `wide-capped.html`); no finding on the starter site's pages.
- `default-control`: a visible `<button>` whose background, border (each side's width, style and color), radius and font (family, size, weight) all equal an unstyled button's in an empty document of the same color scheme: "A button has the browser's default look." No finding on the starter's home page or the e2e fixture pages (`e2e/review-rules.spec.ts`).
- `select-arrow`: a visible dropdown `<select>` (not `multiple`, `size` 1 or less) whose padding, border or background differs from an unstyled select's in an empty document of the same color scheme, while its computed `appearance` is neither `none` nor `base-select`: the page styled the box and left the browser's arrow, which ignores padding and sits against the right border. The finding says what to do: set `appearance: none`, keep room on the right, and draw a chevron set in by the control's padding (the `select-field` example component; the `bascik-components` skill's select rule). Not judged: a select with `appearance: none` (whether it draws a chevron, and where, is listed as not checked), and one with only its font changed (`e2e/review-rules/styled-select.html`).
- `theme-switch`: a visible button (or element with role `button` or `switch`) inside a `header` and not inside a menu (an open `popover`, a `dialog`, `details`, role `menu`; a popover laid out in the bar while closed is the bar), named as a theme switch (its `aria-label`, `title` or text contains "dark theme", "light theme", "dark mode", "light mode", "theme" or "color scheme"), that shows text of its own at any width, or that sits in the bar at a width under 480 while the same header shows a menu control. A theme switch is an icon in the bar and a row in the menu on a phone. Not judged: one outside a header or named another way, and whether the opened menu holds a theme row.
- `contrast`: text against the colors painted under it (the browser's hit test, translucent colors composited, a page with no background is white) below 4.5:1, or 3:1 for large text (24px, or 18.66px bold). When the background is an image, a gradient or media, under opacity, a filter or a blend mode, covered, outside the window, or the text color is transparent, the element is counted as **not checked**, never passed.
- `input-name`: a field with no aria-labelledby text, aria-label, label text, title or placeholder.
- `image-alt`: an `img` with no `alt` (`alt=""` is decorative and passes).
- `target-size`: a control under 24 × 24 CSS px, unless WCAG 2.2's exceptions hold (a 24px circle on it touches no other target; inline in text; a native checkbox or radio).

Findings are grouped across widths (one per rule and element, with a width range over the matrix), ordered by the list above, then by how many widths; at most 50, the rest counted by rule.

**Where the fix goes** (`scope`, `src/review/scope.ts`): `"this page"` when the element is in the page's own file, or in a component that only this page uses (directly or through other components), or the finding has no element (the page scrolls sideways); `"shared"` when it is in a component that other pages use too, in a component folder the project's config names, inside the project's folder or not (`../components` is the project's own too; `usedByPages` says how many pages use it in all); `"outside the project"` when its file is outside the project's folder and outside every component folder the config names (shared with other sites). A file inside the project that is neither is `"shared"` with `usedByPages` null.

**The rule for agents** (the instructions and `review_page`'s description, since 11 Dec 2026): fix every finding at its source before saying the page is done, new or already there: a defect the review can prove on a page the person will look at is never left because it was there before. A `"shared"` finding is fixed in the component, properly (every page using it improves), and the agent then reviews one other page that uses the component (a trial agent's header fix passed on its own page and overflowed three others), and the agent tells the person what it fixed and which pages change; never a one-page variant to hide it. Only an `"outside the project"` finding is described and asked about before any change. The labels stay so the agent knows where the fix belongs.

**What is new** (`status`, `src/review/baseline.ts`): each review is saved as `.bascik/studio/review/<page>/review.json`, and the next review of the page compares with it. A finding is the same as an earlier one when its rule, the element's own file, the element's description (`<a> “Shop”`), whether the mark is its own, and the file of the page that uses its component all agree; line numbers do not decide, so an edit above an element does not make its finding new. Between identical elements the nearest line is matched, each once. A matched finding keeps its earlier status, so what an agent introduced stays `"new"` until fixed; a finding of the first review of a page has status null (nothing to compare with) and counts as `"already there"` from the next review on. Changing an element's text makes its finding new. The review says what it compared with (`baseline`: the earlier review's time, how many findings it had, how many are gone). For an agent to tell what it introduced, it reviews a page before changing it; the instructions say so.

**What is not checked**, and says so in every review: heights other than the paired one, states after an interaction (open menus, hover, focus, form errors), keyboard order and focus visibility, the dark color scheme (pages load with `prefers-color-scheme: light`), grid wrapping, positioned overlap, on very wide screens everything but long lines and content against the window's edge (whether a picture or drawing grows out of scale with the text, how far apart a band's columns sit, whether a decoration hangs from the content or from the window's edge, whether a repeating ribbon or pattern reaches the far edge, and anything inside a header, nav, footer or aside; no screenshot is taken there), placeholder contrast, aspect ratios and motion, whether a select with `appearance: none` draws a chevron of its own, and palette coherence (whether the shared header, footer, links and buttons match the page's own colors: no measure of it was found free of false positives on the starter and the trial pages, so a person judges it, and the trials' reports put the header and first screens side by side for that). "No findings" means no findings for the listed rules at the listed widths.

**Screenshots** at 390, 768 and 1440 (none on the very wide screens: three is what fits the reply), full page (cut at 4000px tall, and said), are saved to `.bascik/studio/review/<page>/<width>.png` and returned with their paths. Over MCP, `review_page`'s `images` input chooses what comes back inline:

- `"small"` (default): a small JPEG of each screenshot, saved beside it as `<width>.small.jpg`: the top 2000 CSS px of the page, drawn by Chromium at 400px wide and captured as JPEG at quality 60; while it is over 12,000 bytes the quality steps down (40, 25), then the width (300, 200). The images are sent, phone first, while the whole reply (text plus base64) stays under 60,000 characters; one that would pass it is left out and named, with why, in the reply's `images.leftOut`. The findings' text is never cut to make room. Why 60,000: one MCP client cuts a tool's reply at about 25,000 tokens by default and another at about 150,000 characters; three full PNGs measured about 146,000 characters; 60,000 characters is 15,000 tokens at 4 characters a token. Measured: the e2e fixture's broken page replies with 38,653 characters (text 16,293, with the 16 rules' definitions; images 11,148 + 7,640 + 3,572).
- `"full"`: the three PNGs, whatever their size (about 150,000 characters).
- `"none"`: no image; the paths only.

**Chromium.** The studio depends on `playwright-core` (no browser download; the same version as the repository's `@playwright/test`, kept equal by a test). A review uses, in order: the executable in `CHROMIUM_PATH`, the Chromium Playwright installs (`npx playwright-core@<version> install chromium`; `npx playwright install chromium` in this repository and in CI installs the same build), or Google Chrome. When none starts, the review answers `Review needs a Chromium, and none could start. Install one with: npx playwright-core@<version> install chromium …` and changes nothing. A review needs the canvas running (it loads the page from the project's dev server); without it, it says to start `bascik-studio`. The review's tab never opens the dev server's live-reload connection, so a file saved during a review does not reload the page under it (the page's own `EventSource`s still work); a page that goes to another address by itself while it is measured answers `<url> went to another address while it was reviewed, so nothing was measured. Review it again; …`.

## What it will and will not do

- It writes only `src/pages`, the component folders the project's config names (`directory.components`, read from the config when the studio starts, `dev` export first, as the dev server reads it), existing text files under `src` and in those component folders, and `studio.json`. An element is edited only when its file's real path is inside the pages folder or one of those component folders; any other file, or a link that leads out of them, is refused with "That is not an element of this project". A page or component name with `..`, a leading `/`, or a folder that links outside its folder is refused before the disk is touched. Two component files with the same name are refused, as Bascik refuses them.
- A request that changes something must come from the studio's own page (its `Origin` is the address it was sent to, the public URL, or an `--allow-origin`), and be sent to one of the studio's own addresses. Another site open in the same browser, a frame's page, and a site that points its own name at this computer get a 403. A program on this computer (no `Origin` header, such as `curl` or the MCP server) may change things in local mode only; see [Host it yourself](#host-it-yourself) for the rule elsewhere.
- The project's dev server compiles your real sources. A generated `.bascik/studio/config.mjs` enables Bascik's `sourcePositions` and adds the studio's `/in-frame.js` through `devScripts`. Elements carry `data-bascik-at="<file>:<line>:<column>"`; a component root also carries `data-bascik-used-at` for its usage tag. `x-frame-options` stays off so pages may be framed. Nothing from Studio is written into `src`, and your own config is untouched. `.bascik/studio/` holds only the generated config, the selection, server and last-change (`changed.json`) files, and each page's last review (`review/<page>/`: `review.json` and the screenshots); add `.bascik/` to `.gitignore`. Positions and dev scripts are absent from production builds.
- A frame identifies itself by its window, not a page name supplied by its script. The script reports its URL path when ready. After following a link to another route, that frame cannot select or move elements: the canvas shows a note asking you to reload it. Query strings and fragments do not change the route, and a trailing slash is accepted.
- When the studio's server stops answering, the canvas says so and keeps what is on screen; a change that could not be saved says it was not saved. A `studio.json` that cannot be read is reported, never reset.
- The canvas reads the studio's state again 1.5 seconds after its last timed read answered or failed, never on a fixed beat, and only while its tab is visible; one read is out at a time, and a read due while another is out waits for it, so a slow server is never sent a second read before it answered the first. Each read has 10 seconds to answer, then it is cut off and counts as failed; a failure is logged once in the browser's console (until a read succeeds again), the canvas says the server is not answering, and the next read still comes on time. A change you make reads the canvas again after any read that is out, never beside it.

- The studio trusts the project's own scripts as you do when you run its dev server. A script in a page can tell the canvas what is selected, and can ask for the selected element to be moved among its siblings while Select is on; it cannot make any other change.

## Header and themes

The studio's header carries its brand and, from a host, the host's links. With no theme it is Bascik Studio's logo, leading nowhere, and no links.

`--theme <folder>` (`BASCIK_STUDIO_THEME`) dresses the studio in a host's brand. The folder holds:

- `theme.json`: `{ "name": "…" }` (1 to 40 characters, the window's title and the logo's text alternative), an optional `label` (at most 24, shown beside the logo), an optional `home` (where the logo leads), an optional `mode` (`"simple"` or `"advanced"`, the words it starts in; see below) and optional `links` (at most 6, each `{ "label": 1 to 24 characters, "href": … }`), for an account page or a sign-out. An `href` is a path from `/` or an `http(s)` address, nothing else, so a theme's link can never run script.
- `theme.css`: loaded after the studio's own stylesheet, so it sets the studio's tokens (`app/src/pages/style.css` lists every one with its rule): colors in light and dark, `--sans`, `--display` and `--mono`, and the shape tokens `--line` (a control's edge), `--r-control` (a button's corners, `999px` for pills), `--r` and `--r-sm`, `--lift` (a frame's shadow, in `em`), `--float`, `--frame-line`, `--dot`, and `--pick` and `--pick-edge` (the selection outline inside a page, six-digit hex, two colors far apart). Its `url()`s are relative to the folder.
- `logo.svg` (optional), and any fonts or images the stylesheet names (`.css`, `.json`, `.svg`, `.woff2`, `.woff`, `.png`, at most 2 MiB each), served at `/api/theme/<path>` from inside the folder only.
- `icon.svg` (optional): the browser tab's icon, square (a browser fits an icon into a square, so a wide logo shows as a thin strip). Without it the tab shows the theme's `logo.svg`, else the studio's own square icon; the page always names one (`/api/theme/icon.svg`), so the browser never asks for a missing `favicon.ico`.

Two optional parts of `theme.json` let a host with accounts fit the studio into its product:

- `account`: `{ "label": "Account", "links": [ … ], "last": { "label": "Sign out", "href": … } }`. The header ends with one person icon button, named `label` (1 to 24 characters), that opens a menu: the `links` (at most 6, as above), the Simple/Advanced switch as one row showing its state, and `last`. The switch then leaves the bar.
- `assistant`: `{ "title": …, "status": …, "connect": …, "examples": [ … ] }`. It replaces the panel's instructions for connecting an agent with the host's own: the `title` (1 to 40 characters), whether the person's AI assistant is connected, and "Try asking" with the `examples` (4 to 6 requests, each at most 120 characters), each with a Copy button. `status` is an address on the host that answers `{ "connected": [{ "name": "…", "since": "…" }] }` for the signed-in person; the studio reads it with the person's cookies (so a host on another origin allows the studio's origin with credentials) when it starts and each time its tab comes back into view. A list with names shows "Connected: <names>" and a Manage link to `connect`; an empty list shows a "Connect your AI assistant" button to `connect`; any other answer (a refusal, the host down, another shape) says the studio could not check, never that nothing is connected. The header shows the same state as a small link before the person icon: "AI connected" with a dot, "Connect AI", or "AI assistant".

A folder that breaks a rule stops the studio at start, with the reason. The header's links fold behind a menu button when they do not fit beside the brand; with an `account`, a window under 640px, or a bar that does not fit, shows the brand and the menu button only, and the menu holds the status, the links and the account menu's rows.

## Simple and Advanced words

The studio speaks two ways, switched in the header (and in its menu on a phone; in a theme's account menu when it has one):

- **Advanced**, the default: a developer's terms. Components, props, variants, slots, the source and its file and line.
- **Simple**, for people who are not developers: plain words, each idea taught once where it first appears. A component is a reusable block ("change it once and every page that uses it changes"), props are its content, a variant is a look, a frame is a view ("Home · Phone"), an element is named for what it is ("Main heading", "Image"), and style properties by what they change ("Inside spacing", "Rounded corners"). The source, file paths and slots are not shown.

A theme starts the studio in Simple with `"mode": "simple"` in `theme.json`. The person's own choice wins over it and is kept in their browser. Both ways do the same things, with the same MCP tools (`src/parity.ts`; `e2e/parity.spec.ts` checks every control in both).

## Host it yourself

The studio can run on a server, behind your own reverse proxy and sign-in, with nothing held back from the local one. Each option below is a flag and an environment variable (the flag wins); with none of them, the studio is the local one above.

| Flag                       | Environment                                     | Default                                | What it does                                                                                                                 |
| -------------------------- | ----------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--host <name>`            | `BASCIK_STUDIO_HOST`                            | `localhost` (127.0.0.1 and ::1)        | The interface the studio's two ports listen on. `0.0.0.0` in a container.                                                    |
| `--port <n>`               |                                                 | `4800`                                 | The studio's port.                                                                                                           |
| `--project-port <n>`       |                                                 | `4801`                                 | The frames' port: the project's pages.                                                                                       |
| `--public-url <url>`       | `BASCIK_STUDIO_PUBLIC_URL`                      | `http://localhost:<port>`              | The studio's origin as browsers reach it, `https://studio.example.com`.                                                      |
| `--frame-origin <pattern>` | `BASCIK_STUDIO_FRAME_ORIGIN`                    | `http://f{n}.localhost:<project-port>` | The frames' origin; `{n}` is the frame's number.                                                                             |
| `--trust-proxy`            | `BASCIK_STUDIO_TRUST_PROXY=1`                   | off                                    | Read the first `X-Forwarded-Host` as the address a request was sent to.                                                      |
| `--allow-origin <origin>`  | `BASCIK_STUDIO_ALLOW_ORIGINS` (comma-separated) | none                                   | Another origin whose pages may change things, for a studio page served from one origin and its API from another. Repeatable. |
| `--auth <module>`          | `BASCIK_STUDIO_AUTH`                            | none: the local rule                   | A function that lets each request in, or not.                                                                                |
| `--save-hook <module>`     | `BASCIK_STUDIO_SAVE_HOOK`                       | none                                   | A function called after every write. Also on `bascik-studio mcp`.                                                            |
| `--mcp-http`               | `BASCIK_STUDIO_MCP_HTTP=1`                      | off                                    | Serve MCP over HTTP at `/mcp` on the studio's port.                                                                          |

**What happens to each request** (`src/gateway.ts`), on either port, in order:

1. **The address.** The studio's port answers its public URL's host, and this computer's own names (`localhost`, `127.0.0.1`, `[::1]`) on its port; the frames' port answers the frame origins, and `localhost` and `f<N>.localhost` on its port. Anything else is a 403 that names the option to set. A site that points its own name at the server (DNS rebinding) is not the studio. The address is the `Host` header; with `--trust-proxy`, the first `X-Forwarded-Host` when the proxy sends one. `X-Forwarded-Proto` and `X-Forwarded-For` are not read (the scheme is the configured origin's), and no `X-Forwarded-*` header is passed on. Use `--trust-proxy` only when every request reaches the studio through your proxy, which sets that header.
2. **The auth hook**, when there is one, for every request: the canvas, its API, its frames and `/mcp`.
3. **The write guard**, for a change (any method but GET, HEAD and OPTIONS) on the studio's port, including `/mcp`. A browser's change passes when its `Origin` is the address it was sent to, the public URL, or an `--allow-origin`; with no `Origin`, when `Sec-Fetch-Site` is `same-origin`. A program's change (neither header) passes in **local mode** (listening on loopback only, at local names, as the studio always has) or when an auth hook let it in; otherwise it is a 403 that says to use `--auth`.
4. The request goes on to the studio's or the project's dev server, which listen on 127.0.0.1 at ports only the studio uses. The studio's API refuses a change that did not come through (a token made at each start).

**Frames are isolated in every mode.** A frame's page runs the project's own scripts, so it must never reach the studio's API. The frame origin must differ from the studio's: the studio refuses to start when the pattern could produce its public URL or an `--allow-origin`, and the write guard refuses a change whose `Origin` is a frame's. Tested in `src/hosting.test.ts` (the start check and the guard, origin × mode × auth hook) and in `e2e/frames.spec.ts` and `e2e/hosted.spec.ts` (a frame's page calling the API is refused, locally and through a proxy).

**Frames without wildcard DNS.** Another port of the same host is another origin, so `--frame-origin https://studio.example.com:8443` isolates the frames with no new name. One name for all frames, without `{n}` (`https://frames.example.com`), is isolated too; it shares the browser's 6 HTTP/1.1 connections per host among every frame's live-reload stream, so serve it over HTTP/2 (most proxies do) or keep under 6 frames. With `{n}`, each frame has its own name and needs a wildcard DNS name and certificate (`*.frames.example.com`). Put the frames under the studio's own domain so a sign-in cookie on that domain reaches both.

### The auth hook

`--auth ./auth.ts` names a module (TypeScript or JavaScript) whose default export is one function. The studio calls it with a standard `Request` (its URL at the address it was sent to, its method and headers; the body is not given) for every request, and waits up to 5 seconds:

- `{ ok: true }` or `{ ok: true, user: "ada" }` lets it in. `user` reaches the save hook.
- `{ ok: false, status, message }` (status 400 to 599) answers with that status and message: JSON `{ "error": message }` under `/api/` and at `/mcp`, text elsewhere.
- Anything else, a throw, a rejection, or no answer in 5 seconds is a 500 that says so (`The auth hook failed (…), so the request was refused.`). It never lets a request in.

With no hook, the local rule holds: the studio's own page, or a program in local mode.

A shared token from an environment variable (`hosting/auth-token.ts`, tested by `e2e/hosted.spec.ts`). A browser sends no `Authorization` header with a page or a frame, so it also takes the token as a cookie; set it on your domain (`studio_token=…; Domain=example.com; Secure; HttpOnly`) at your sign-in, or once in the browser:

```ts
const token = process.env.STUDIO_TOKEN;

export default function auth(request: Request) {
  if (!token)
    return { ok: false, status: 500, message: "STUDIO_TOKEN is not set." };
  const cookies = (request.headers.get("cookie") ?? "").split(/;\s*/);
  const bearer = request.headers.get("authorization") === `Bearer ${token}`;
  if (bearer || cookies.includes(`studio_token=${token}`))
    return { ok: true, user: "token" };
  return {
    ok: false,
    status: 401,
    message: "Send Authorization: Bearer <token>, or the studio_token cookie.",
  };
}
```

### The save hook

`--save-hook ./on-save.ts` names a module whose default export is called after every successful write of a project file (a page, a component, a file beside one, `studio.json`, a deleted page), once per file, in order, with `{ file, before, after, tool, user }`: `file` from the project's folder with `/` (`src/pages/index.html`, `../components/site-header/site-header.html`), `before` null for a new file, `after` null for a deleted one, `tool` the MCP tool (`edit_page`) or the API route (`POST /api/element`), `user` from the auth hook. Files under `.bascik/` are not called. It works for your own history, backup or git commits; `hosting/save-log.ts` appends each call to a file.

A hook that throws, rejects or takes longer than 10 seconds **never undoes the write**: the file is the person's work, a failed backup is no reason to lose it, and undoing one file of a two-file change would leave the project half changed. The failure is added to the tool's answer (`Warning: The save hook failed for src/pages/index.html (…). The file was written; the hook's own record of it may be missing.`), to the API's answer as `warnings` (the canvas shows it), and to the studio's standard error.

### MCP over HTTP

`--mcp-http` serves the same tools and instructions as `bascik-studio mcp` at `/mcp` on the studio's own address, so one address, one auth hook and one guard cover everything (a second port would need its own of each). It follows the Streamable HTTP transport of the MCP specification 2025-06-18 and answers 2025-03-26 clients too:

- **Supported:** POST of one JSON-RPC message, answered as `application/json`, or as a single SSE `message` event for a client that accepts only `text/event-stream`; a notification is answered 202; `MCP-Protocol-Version` is checked (400 for one it does not speak); tool answers with images (`review_page`).
- **Not supported**, each answered with a message: sessions (no `Mcp-Session-Id` is issued; every tool reads the project from disk, so nothing is kept between requests), GET and DELETE on `/mcp` (405; the studio sends nothing by itself), resumability (`Last-Event-ID`; every answer is whole), and batches (400; 2025-06-18 removed them). A body over 4 MiB is a 413.

For Claude Code: `claude mcp add --transport http bascik-studio https://studio.example.com/mcp --header "Authorization: Bearer $STUDIO_TOKEN"`. Outside local mode, an agent's requests carry no `Origin`, so they need an auth hook to change anything.

### In a container

`studio/Dockerfile` builds the studio from this repository (it needs the workspace's Bascik):

```sh
docker build -f studio/Dockerfile -t bascik-studio .
docker run --rm -p 4800:4800 -p 4801:4801 \
  -v "$PWD/my-site:/project" bascik-studio /project
```

- **What must persist:** the project folder, and only it (pages, components, `studio.json`, and `.bascik/studio/`, which holds the last review of each page). Mount it. A component folder the project's config names outside it (`../components`) must be mounted beside it, at the same relative place.
- **The project's packages.** The image links its own `node_modules` at `/node_modules`, so a project mounted without `node_modules` finds Bascik for its config. A project with its own `node_modules` uses those; install them in Linux, not on a Mac (native packages such as esbuild differ).
- **Chromium for `review_page`** is in the image (`playwright-core install chromium` and its system libraries, `install-deps`), at `PLAYWRIGHT_BROWSERS_PATH=/ms-playwright`. It runs as the image's `node` user without Chromium's sandbox (Playwright's default), so give the container no more than the project. Large pages need more shared memory than Docker's 64 MB default: `--shm-size=512m`.
- **Listening.** The image sets `BASCIK_STUDIO_HOST=0.0.0.0`, which is not local mode: the browser on your computer at `http://localhost:4800` works, and a program's change (an agent over `--mcp-http`) needs `--auth`. Behind a proxy, add `--public-url`, `--frame-origin` and `--trust-proxy`.
- **Resources**, measured on 11 Dec 2026 (Docker 29.5.2 in colima, arm64, `docker images` and `docker stats`, this repository's starter site mounted): the image is 2.54 GB (Node 26 slim, the workspace's dependencies, Chromium and its libraries). The running studio used 195 MiB idle with its two dev servers and 258 MiB after one `review_page` of the home page at six widths (Chromium stays open for the next one).

## Limits to know

- Studio discovers frames from `src/pages`, not a custom pages directory.
- A change to the config's component folders is read when the studio starts: restart it after changing them.
- Bascik positions carry no rendered file version. If a file changes before the inspector first reads it and a different start tag now occupies the same position, positions alone cannot detect that stale frame. Wait for live reload before selecting after an external edit. Version checks protect changes after the inspector has read the file, not this earlier interval.
- Pages with a parameter in their path (`blog/[slug]/index.html`) have no frame yet.
- A link's `href` or an image's `src` does not become a prop when a component is made; only text does.
- Variants are listed and written only in a component's `<style>` block, never in a companion `.css` file, and only on its root element.
- Tokens come only from stylesheets linked by a page or component the studio lists; a stylesheet only a dynamic route links (`blog/[slug]/index.html`), or one injected with `assets.inlineStyles`, is not read.

## Not here yet

Moving an element into another parent, undo in the studio (your editor's and git's still work), component frames, a screenshot of one frame for agents (Review saves and returns screenshots of a page), paste from Figma or a web page, comments and multiplayer.

## License

Bascik Studio is licensed under the [Elastic License 2.0](LICENSE). You may use it, change it and host it for yourself freely. You may not provide it to others as a hosted or managed service. That makes it source-available, not open source.

Bascik itself (`@bascik/bascik` and the other packages in this repository) stays under the MIT license.

Copyright (c) 2026 Collin Thomas
