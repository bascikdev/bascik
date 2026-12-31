# Site Header

A header for every page: a skip link, the site name, and the main navigation, in one row at every width. The navigation is plain HTML written at build time, and the link for the current page is marked with `aria-current`. When the links do not fit beside the site name, a small script moves them behind a menu button.

[Source on GitHub](https://github.com/bascikdev/bascik/tree/main/examples/components/site-header)

## Usage

`name` is the site name and defaults to "Example Site". Anything inside the tag goes after the links, for example a [Theme Toggle](/example-components/theme-toggle), and moves into the menu with them. Every page needs a `<main id="main">` for the skip link to land on.

<!-- demo:usage -->

```html
<site-header data-bascik-prop-name="Example Site" />
```

<!-- example:demo -->

The links point at the paths in `links.ts`, which are pages of your site, not of this one, so none is marked in this preview. Narrow the window to see the menu button take their place. Press Tab at the top of a page that uses it to see the skip link.

## links.ts

The navigation lives in a TypeScript file next to the component. Edit the list for your site.

<!-- example:file components/site-header/links.ts -->

## site-header.ts

The script that decides when the links collapse and runs the menu. A script this long sits in a companion file beside the template, which loads it with `<script src="site-header.ts">`; Bascik inlines and scopes it like an inline script.

<!-- example:file components/site-header/site-header.ts -->

## site-header.css

The styles, in a companion file that Bascik merges because it has the component's name.

<!-- example:file components/site-header/site-header.css -->

## How It Works

- The build script inside `<nav>` imports `./links.ts`. Relative imports in a component's script resolve from the component's folder, so the component and its data travel together.
- The nav's script is `data-bascik-build`, not [`data-bascik-build-once`](/scripts/build#data-bascik-build-once), because its output depends on the page. A `data-bascik-build` script in a component runs for each use with `BASCIK_PAGE_PATH` set to that page's path, so each page marks its own link: `aria-current="page"` on the page itself, and `aria-current="true"` on the section it belongs to (Blog on a blog post). See [Build Scripts with Page Context](/how-to/page-aware-scripts#component-build-scripts).
- Markup a build script prints is scoped like the component's template, so `.nav-list a` in the component's CSS matches the printed links. The current link takes `--color-accent`, so changing that token in your stylesheet changes the header.
- The bar is one flex row that never wraps. The site name keeps its width, and the `<nav>` takes the rest. The script lays the links out in the bar and checks whether they overflow the `<nav>`; if they do, it shows the menu button and the `<nav>` leaves the bar. It measures again with a `ResizeObserver` when the width changes, so the collapse point follows the links and the name, not a breakpoint you have to update.
- The menu is the `<nav>` itself, made a `popover` and opened by the button's `popovertarget`. The browser closes it on Escape and on a click outside, and puts its links right after the button in the Tab order. The script keeps `aria-expanded` in step, returns focus to the button, closes the menu when focus leaves it or a link is chosen, and stops the page behind it from scrolling.
- Whatever you put in the tag sits inside the `<nav>`, after the links, so it collapses with them and becomes the menu's last row. The open menu is a container query container, which the [Theme Toggle](/example-components/theme-toggle) uses to show its label there.
- Without JavaScript there is no menu button. The links stay in the bar, and any that do not fit scroll sideways inside the `<nav>`, so each is still one Tab away.
- The skip link targets `#main`. No element in the component has that ID, so Bascik leaves the reference unscoped and it finds the `<main>` on the page.
- `<div data-bascik-slot></div>` is replaced by whatever you put inside the tag, or by nothing.

## Adapt It

- To keep the site's name in one file, pass it from `src/lib/site.ts` in a build script, as the [starter site](https://github.com/bascikdev/bascik/tree/main/examples/starter-site)'s `page-header` does.
- To share one list between the header and other places, move `links.ts` to `src/lib/` and import it as `@/lib/links.ts`.
- Add or remove links in `links.ts`; the header collapses at the right width on its own.
- A control in the slot should be at most 44px tall in the bar, so the row keeps its height.
