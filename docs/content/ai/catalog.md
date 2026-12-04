# Catalog

The catalog is the set of components a model may write. It is a folder of ordinary Bascik components, and there is no second schema: the component file is the definition.

## A component is its own description

A catalog component is a component like any other. Three things in the file are what a model is told:

```html
<!-- @bascik
A boxed note for a warning, a limit, or a caveat the reader must not miss: a short title, and the note as content. Use it sparingly.
-->
<aside class="note" data-testid="note-box">
  <strong class="title" data-bascik-prop-title></strong>
  <span data-bascik-slot></span>
</aside>
```

- The **file name** is the tag: `note-box.html` is `<note-box>`.
- The **`@bascik` comment** says what the component is for and when to use it. It is the same comment the editor shows on hover, so write it for both readers.
- The **props and the slot** come from the markup: every `data-bascik-prop-*` and `data-bascik-attr-*` is a prop, and a `data-bascik-slot` means the tag may hold content.

`readCatalog()` reads a folder of these, and `catalogPrompt()` turns the result into the part of the system prompt that teaches them:

```text
<note-box title="…">content</note-box>
  A boxed note for a warning, a limit, or a caveat the reader must not miss: a short title, and the note as content. Use it sparingly.
```

Adding a component to the folder adds it to the model's vocabulary. Keep the folder to components a model may write: a component your own code writes, such as an approval form, belongs in another folder. The one exception is `tool-note`, the status line a tool's `note` is drawn with: tool notes go through the same renderer, so it has to be in the catalog, and its comment tells the model not to write it.

`data-table` holds a passed-through `<table>`, so `catalogPrompt()` teaches it only when `elements` includes `table`.

```ts
import { catalogPrompt, readCatalog } from "@bascik/ai";

const catalog = await readCatalog("src/components/catalog");
const system = `You are a reading assistant.\n\n${catalogPrompt(catalog)}`;
```

`readCatalog` also takes several folders, for a catalog a package brought and your own beside it. A later folder's component replaces an earlier one of the same name.

## One catalog, several audiences

Some components are for some readers only: an admin's view, a page only a signed-in reader may embed. Narrow the catalog for one audience with `only` (keep just these) or `except` (leave these out), and give the prompt and the renderer the same object, so the model is taught exactly what will render:

```ts
const audience = reader.isStaff ? {} : { except: ["frame-view"] };
const system = catalogPrompt(catalog, audience);
yield * renderStream(reply, catalog, audience);
```

A component the filter leaves out is shown as text, as a tag that is not in the catalog is. `filterCatalog(catalog, { only, except })` gives the narrowed catalog itself. With the server kit, set them as `render.only` and `render.except` in `createChat`: they apply to the prompt, to live replies and to history. Keep `tool-note` in when your tools have notes, which are drawn through the same rules.

## The renderer is the trust boundary

What a model writes is untrusted text. `renderStream()` and `renderText()` pass a tag on only when its name is in the catalog, keep only the props that component declares, and escape everything else, including every other `<`.

| The model writes                            | The reader gets                                              |
| :------------------------------------------ | :----------------------------------------------------------- |
| `<note-box title="Careful">Text</note-box>` | The `note-box` component                                     |
| `<note-box onclick="x" title="Careful">`    | The component; `onclick` is dropped because it is not a prop |
| `<script>alert(1)</script>`                 | The text `<script>alert(1)</script>`                         |
| `<admin-panel>`                             | The text `<admin-panel>`                                     |

Bascik's request-time renderer then applies its own rules to the tags that survive: a prop is text, a prop bound to a URL is checked, and event handler attributes are never bound. See [Returning component tags](/scripts#security).

The renderer also solves a streaming mismatch. A model's slices end anywhere, in the middle of a word or a tag, and a stream script must yield whole elements. The renderer streams prose as it arrives, holds a component back until its closing tag arrives, and gives the same HTML however the stream is sliced. A component with no slot is complete at its opening tag, so a model that writes `<bar-row label="a" value="1" max="2">` with no closing tag loses none of what follows. A closing tag closes the component it names and every component still open inside it.

## Props the app resolves

Some props are never the model's to write: where a form posts, the address of a frame, a signed link. A component marks them as the app's in two ways. A prop bound to a form's `action` or a button's `formaction` is the app's, and so is every prop its file lists in an `@app-props` comment:

```html
<!-- @app-props src -->
<figure data-testid="embed-card">
  <figcaption data-bascik-prop-title></figcaption>
  <a data-bascik-attr-href="src" data-bascik-attr-data-name="name">Open</a>
</figure>
```

`catalogPrompt()` leaves app props out, so the model is shown `<embed-card name="…" title="…" />`, and the renderer drops any value the model writes for one. The app gives the values with the renderer's `resolve` option: one function per component, called for every tag of it that survives the rules above, with the props the model wrote (as written, before escaping). It returns the app props' values, which are escaped and set like any other prop, or null to drop the tag and everything inside it:

```ts
const render = {
  resolve: {
    "embed-card": ({ name }) =>
      name === "atlas" ? { src: signedUrl("/frames/atlas") } : null,
  },
};
yield * renderStream(reply, catalog, render);
```

A function that throws counts as null, so a bug fails closed. A returned key that is not one of the component's app props is ignored. With the server kit the same option is `render.resolve` in `createChat`, which applies to live replies and to history alike. `render.sendTo` is a resolver the package writes for you: it gives every catalog form with a `send-to` app prop the chat's send route.

## Pages the app embeds

`frame-view` shows a page in a frame, and the model only names it. The app registers each page it may show in the renderer's `frames` option (`render.frames` in `createChat`), with its address and how the frame is set up:

```ts
const render = {
  frames: {
    shelf: {
      src: "/shelf/index.html",
      description: "The reader's shelf, as a page.",
    },
    book: {
      // Made from the props the model wrote.
      src: ({ title }) => `/books/view?title=${encodeURIComponent(title)}`,
      allow: "autoplay",
      height: 480,
    },
  },
};
```

| Field         | What it does                                                                                                                                                                                                                                                                                                                                                                                                 |
| :------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src`         | The address: a string, or a function of the props the model wrote that returns one. Null or empty renders nothing.                                                                                                                                                                                                                                                                                           |
| `allow`       | The frame's permissions policy, such as `autoplay`. Default none.                                                                                                                                                                                                                                                                                                                                            |
| `sandbox`     | The frame's sandbox tokens. Default `allow-scripts`: the page runs its script with an opaque origin, so it cannot reach the chat page, its cookies or its storage. `""` is the strictest. Add `allow-same-origin` only for a page on another origin that needs its own, such as one you talk to over a frame channel; a same-origin page with both tokens can lift its own sandbox and script the chat page. |
| `height`      | The frame's height in CSS pixels, 80 to 4000. Default 360.                                                                                                                                                                                                                                                                                                                                                   |
| `eager`       | Load the frame at once instead of when the reader asks. Default false.                                                                                                                                                                                                                                                                                                                                       |
| `description` | What the model is told the page shows.                                                                                                                                                                                                                                                                                                                                                                       |

`catalogPrompt()` takes the same object as its `frames` option, and lists each name with its description under `frame-view`. Without it, `frame-view` is left out of the prompt, since every name renders nothing: with no `render.frames`, a `frame-view` the model writes anyway is dropped, and a `render.resolve` for `frame-view` alone does not register a page. `createChat` passes `render.frames` to the prompt for you.

The address, permissions, sandbox and height are [props the app resolves](#props-the-app-resolves): `frame-view` lists them in its `@app-props` comment, so a value the model writes for one is dropped. A `render.resolve` for `frame-view` runs after the registration, and may add values or return null to drop the tag. To let the model pass more to `src`, add a prop to your copy of `frame-view.html`, such as `data-bascik-attr-data-show="show"`.

The page loads when the reader presses "Show it here", in a frame with `referrerpolicy="no-referrer"`, and the browser module checks once more that the address is `http`, `https` or a path on your site. Without scripts the card is a link that opens the page in a new tab.

### Talking to a framed page

A framed page that the chat page talks to, such as a map that says where the reader is or a tour the page can pause, needs both sides to check every message: any window can post to any other. `components/page/frame-channel.ts` is that check, for each side:

```ts
import { createFrameChannel } from "@/components/page/frame-channel.ts";

// In the chat page, for a frame whose page is at https://maps.example.
const channel = createFrameChannel(frame, "https://maps.example", {
  accept: ["ready", "location"],
  onMessage: (message) => console.log(message.type),
});
channel.send({ type: "control", action: "pause" });
```

```ts
import { createParentChannel } from "@/components/page/frame-channel.ts";

// In the framed page, for the chat page at https://chat.example.
const channel = createParentChannel("https://chat.example", {
  accept: ["control"],
  onMessage: (message) => {
    if (message.action === "pause") tour.pause();
  },
});
channel.send({ type: "ready" });
```

A message is taken only when it comes from the other side's window (`event.source`), from exactly the origin named (`event.origin`), and is a plain object `{ type, ... }` whose `type` is in `accept`, at most `maxLength` characters as JSON (64 KiB by default). The handler gets a copy. `send` posts with that exact origin as the target, never `"*"`, so a frame that was navigated elsewhere receives nothing, and it returns false when there is no window to post to. The origin must be one origin: `"*"`, `"null"` and anything with a path throw. A frame sandboxed without `allow-same-origin`, as `frame-view` frames are by default, has the opaque origin `"null"`, which names no one, so a frame you talk to keeps its own origin: register it with `sandbox: "allow-scripts allow-same-origin"`, and only when it is on another origin than the chat page. `close()` stops listening. `acceptFrameMessage` and `exactOrigin` are the checks on their own, for a page with a listener of its own.

## Prose

Outside tags, a model writes plain text with a small set of marks: `**bold**`, `` `code` ``, lines that start with `# ` for headings, `- ` for bullets, and fenced code blocks. Line breaks are kept. Anything else is shown as written.

The text inside a component takes `**bold**` and `` `code` `` only, and its line breaks become spaces.

To let a model write a table or a list as HTML, name the elements. They are passed through with every attribute dropped:

```ts
const options = { elements: ["table", "thead", "tbody", "tr", "th", "td"] };
yield * renderStream(reply, catalog, options);
// And tell the model: catalogPrompt(catalog, options)
```

## Diagrams

A branching diagram is something a component cannot lay out, and a model already writes Mermaid. With the `mermaid` fence renderer, a fenced block marked `mermaid` is drawn on the server as an inline SVG:

```ts
import { catalogPrompt, renderStream } from "@bascik/ai";
import { MERMAID_PROMPT, mermaidFence } from "@bascik/ai/mermaid";

const fences = { mermaid: mermaidFence() };
yield * renderStream(reply, catalog, { fences });
// And tell the model: catalogPrompt(catalog, { fencePrompts: { mermaid: MERMAID_PROMPT } })
```

It needs the `beautiful-mermaid` package installed. It draws flowcharts, sequence, state, class, and entity diagrams, and XY charts; anything else is shown as the code it is. No script runs in the browser and nothing is fetched. The SVG has no colors of its own: it reads `--bg` and `--fg` from the page, so one render serves light and dark themes.

`fences` takes any language, and so does `fencePrompts`, which holds the sentence that tells the model about each one. A fence renderer is a function from the fence's text to HTML, or `null` to show the code.

## Open-ended pages

Some answers are not a set of components: a simulation, a custom chart, a small game, a calculator. With the `sandbox` fence renderer, a model may also write a whole small page, with its own HTML, style, and script, in a fenced block marked `html-app`. The page runs in a sandboxed frame inside the reply. It is opt-in: an app that does not add the renderer keeps the catalog as the only thing a model can write.

```ts
import {
  SANDBOX_LANGUAGE,
  SANDBOX_PROMPT,
  sandboxFence,
} from "@bascik/ai/sandbox";

const fences = { [SANDBOX_LANGUAGE]: sandboxFence() };
yield * renderStream(reply, catalog, { fences });
// And tell the model: catalogPrompt(catalog, { fencePrompts: { [SANDBOX_LANGUAGE]: SANDBOX_PROMPT } })
```

With the server kit, pass the same two to `createChat` as `render.fences` and `fencePrompts`.

The page is untrusted, and the frame keeps it apart from the chat:

- `sandbox="allow-scripts"`, without `allow-same-origin`, gives the page an opaque origin. It cannot read the chat page, its cookies, or its storage, and it cannot send a form, open a window, show a dialog, or navigate the top page.
- A Content-Security-Policy inside the frame starts from `default-src 'none'`. The page cannot fetch, load images or fonts from the web, or open a connection. To allow a script library, name its origin: `sandboxFence({ scripts: ["https://cdn.jsdelivr.net"] })`, and pass the same option to `sandboxPrompt` so the model is told.
- The page can ask the chat for two things, through `window.bascik`: to size the frame to its content, and `bascik.suggest("text")` to offer the reader a reply. The [client runtime](/ai/client-runtime) does both, and hears only the frame's own page. The frame's first script, which runs before any of the page's, sends a token the server made for that frame, once, together with a private message channel. After that, the runtime listens only on that channel, which a page the frame navigates to never has, and checks every second that the frame still answers on it. A frame that leaves its page, stops answering, or never sent its token is removed. A reply the page offers is a button under the frame that shows the whole reply: one line, without invisible characters, at most 200 characters. Only the reader's click on it puts the text in the message box, and the reader still presses Send.

Know its limits before you turn it on:

- **A page can send data out by navigating its frame.** No sandbox flag and no policy directive stops a frame from requesting another address, so a page can put text into a URL and request it. The client runtime removes a frame as soon as it leaves its page, but by then the request has left. An address that answers 204 No Content loads nothing, so a page can request such addresses again and again, and is never stopped. A model that reads untrusted text (a web page, a file, a search result) can be told to write such a page with parts of the conversation in it. Turn open-ended pages on only where that is acceptable, or where the model reads nothing untrusted.
- A page Content-Security-Policy applies to the frame too, so a page policy without `'unsafe-inline'` for scripts stops the frame's scripts.
- A script origin you allow receives every address the page asks it for.
- An open-ended page runs again each time its conversation is opened, because history is drawn by the same renderer.
- Without the client runtime nothing listens to the page: the frame keeps its first height (`height`, 360 pixels by default), offers no replies, and is never stopped when it navigates. With scripts off in the browser, the frame shows the page without running its scripts.

## Interaction is forms

A component that talks back is a `<form method="post">`. `ask-button` is a one-click suggestion, `choice-form` is a single-choice question, and `input-form` collects several values. Each posts to a route of yours that stores the message and redirects to the page, which streams the next reply. None needs a client script, and each is a form any browser, screen reader, or browsing agent already understands.

What a form sends is written for the model, and it is not always what the reader should see as their own turn. A form can say what the thread shows in its place with a `show` field: a label, or nothing. `swipe-deck` does this: the model gets a line for each card, and the thread shows one line. See [What the thread shows for a form](/ai/server-kit#what-the-thread-shows-for-a-form).

## Actions the page handles

Some things a component asks for are the page's to do, not a server's: open a panel, play a recording, scroll to a part of a map. A catalog component asks with an element marked `data-bascik-action`, and carries what the page needs as `data-*` attributes bound from its props. It needs no script of its own:

```html
<!-- @bascik
A book with a button that opens it in the reader's shelf panel: title, and book is its id.
-->
<article data-testid="shelf-book">
  <h3 data-bascik-prop-title></h3>
  <button
    type="button"
    data-bascik-action="open-book"
    data-bascik-attr-data-book="book"
    data-testid="shelf-book-open"
  >
    Open
  </button>
</article>
```

The page loads one module from the package, `components/page/actions.ts` (copied with the rest by `bascik add`), and handles the event it sends:

```ts
import { listenForActions } from "@/components/page/actions.ts";

listenForActions();
document.addEventListener("bascik:action", (event) => {
  const { name, props, component } = (event as CustomEvent).detail;
  if (name === "open-book") openShelf(props.book);
});
```

A click on the element, or inside it, is one `bascik:action` event on `document`. Its `name` is the action, `props` holds the element's `data-*` attributes (not `data-testid` or Bascik's own `data-bascik-*`), and `component` is the component it is in, read from its root's `data-testid`. Calling `preventDefault()` on the event also stops the click's own default, for an action on a link. A disabled button sends nothing.

The renderer only lets through actions the app handles. List them in the renderer's `actions` option (`render.actions` in `createChat`): a component whose markup names an action not in the list is dropped, and `catalogPrompt()` given the same list leaves it out of the prompt (`createChat` does this for you). With no list, no component that names an action is shown. A component may also let the model pick the action, with a prop bound to it (`data-bascik-attr-data-bascik-action="does"`): a tag whose value is not a listed action is dropped. The prompt lists the actions as the prop's values, and leaves the component out when there is no list. Treat the props as untrusted, as you would a form's fields: they are what the model wrote.

## Share a catalog

A catalog is a folder of components, so it is shared the way components are. To publish one, make it a [component package](/how-to/publishing-components): a `bascik.components` field that points at the folder. A reader copies it in with [`bascik add`](/how-to/sharing-components) and passes the folder it landed in to `readCatalog`:

```sh
npx bascik add @acme/support-catalog
```

```ts
const catalog = await readCatalog([
  "src/components/catalog", // from @bascik/ai
  "src/components/support", // from @acme/support-catalog
]);
```

The copy-in model matters more here than for other components. A catalog component's `@bascik` comment is part of your prompt, so being able to edit it, in your own project, is how you tune what a model does with it.
