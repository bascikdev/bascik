# Surfaces, Spacing & Motion

A site can have the right brand colors and still feel flat, cramped, or jumpy. Most of the difference between a page that looks considered and one that looks assembled is in a few quiet rules: which surface sits on which, how strong each kind of text is, how long a line runs, how much space separates things, and how a panel opens. This page gives those rules with the numbers this docs site uses, so you can keep your own palette and still get the polish. The tokens go in your global stylesheet, as [Theming](/how-to/theming) describes.

## Surfaces Step Toward the Reader

Give every surface a role and keep the roles in order. The canvas is the page itself. A raised surface (a card, a popover, a dropdown menu, a search box) sits on it and is one step closer to the reader. A sunken fill (a hover, a selected row, a tab track) is pressed into whatever it sits on. A code block may be either, as long as it steps clearly away from the canvas: on this site it is white in the light theme and darker than the canvas in the dark theme.

```css
:root {
  color-scheme: light dark;

  --color-canvas: light-dark(#f2f3f0, #18191b);
  --color-raised: light-dark(#ffffff, #242628);
  --color-hover: light-dark(rgb(24 25 27 / 0.06), rgb(255 255 255 / 0.06));
  --color-border: light-dark(rgb(0 0 0 / 0.1), rgb(255 255 255 / 0.07));
}
```

- **A raised surface is lighter than what it sits on, in both themes.** In the light theme that means white panels on a slightly tinted canvas, not gray panels on a white page. A gray panel reads as disabled or pressed in.
- **Keep hover separate from raised.** A hover fill drawn with the raised color disappears on a raised surface. A translucent fill, dark in the light theme and white in the dark theme, shifts whatever it lands on by the same step, so it shows on the canvas and on every raised surface.
- **Two or three steps, never a stack of near-equal grays.** Pair each step with a 1px border so the edge holds when the colors are close.
- **A tinted canvas makes the input stand out by being white,** together with every other raised surface, so the input is never the only white thing on the screen.
- **Set a notice or a quote apart with your own type, shapes, or rules,** not a colored stripe down one side. That stripe looks the same on every site.

## Three Text Strengths

Use three text colors and give each a job:

| Token           | Use                                                                  | Contrast (this site)      |
| --------------- | -------------------------------------------------------------------- | ------------------------- |
| `--color-text`  | Headings, labels, the current item in a list                         | 15.8:1 light, 15.6:1 dark |
| `--color-body`  | Running prose: paragraphs and list items                             | 10.7:1 light, 10.9:1 dark |
| `--color-muted` | Metadata and navigation: dates, captions, sidebar links, breadcrumbs | 6.8:1 light, 5.6:1 dark   |

Contrast is measured against the canvas. Prose in the muted color reads as secondary and tires the eye over a long page, and prose in the heading color leaves the headings nothing to stand on. One step down from the headings keeps both. Every pair stays above the 4.5:1 WCAG AA minimum for body text; measure yours with any contrast checker before you ship.

## A Reading Measure

Stop running text at about 75 characters a line. Code, live demos, and tables keep the full column, because they need the width and are not read line by line.

```css
:root {
  --measure: 42rem;
}

.prose > :is(p, ul, ol) {
  max-width: var(--measure);
}
```

Set the measure on the direct children of the prose container only, so a paragraph inside a card or a callout keeps its own width. On this site 42rem gives a median of 77 characters a line, down from 90 across the full 824px column (the long paragraphs of the Components page, at a 1440px window).

## Spacing on One Scale

Pick spacing from a short scale and use the same value for the same job everywhere. The middle column is a good default; the last column is what this site uses:

| Job                                        | Value                                                     | This site                                    |
| ------------------------------------------ | --------------------------------------------------------- | -------------------------------------------- |
| A row in a sidebar or menu                 | About 32px tall, 10px to 12px at the sides, rows touching | 32px: 5px above and below, 10px at the sides |
| Between items in a prose list              | 8px                                                       | 8px                                          |
| A section heading and the content after it | 8px to 12px                                               | 12px after an h2, 8px after an h3            |
| Before a new section heading               | 40px or more                                              | 48px, a rule, then 40px before an h2         |
| Inside a card                              | 24px                                                      | 24px                                         |
| Between cards in a grid                    | 20px to 24px                                              | 20px                                         |
| The page's side gutter                     | 24px to 32px on a desktop, 16px to 24px on a phone        | 32px, and 24px from 768px down               |

- **Space more between groups than inside them.** A heading sits closer to its own content than to the section above it.
- **Rails are fixed, the reading column flexes.** A left sidebar of about 230px to 300px and a right "On this page" column of about 200px to 290px keep their width; the middle column takes the rest up to its cap. Hide the right column first (below about 1200px), then fold the left one into a menu button (below about 768px).
- **On a very wide screen, cap the layout and center it.** Give the whole layout a maximum width (this site uses 1440px) and let the canvas and the header's background run to the screen edges, so nothing is stranded at the sides of a 4K or ultrawide monitor.
- **A sticky header needs a matching scroll margin.** Give headings `scroll-margin-top` equal to the header's height plus about 24px, so a jump to `#section` does not hide the heading under the header.

## Hover, Current, and Focus

Each state looks different, and none of them looks disabled:

- **Hover** fills the row's whole hit area with the hover color and raises the text to the heading color. A color change alone is easy to miss on a large target.
- **Current** (the page you are on) keeps a fill and adds weight (600). On this site the current row takes the brand accent in the logo's parallelogram shape.
- **Focus** shows a 2px outline with a 2px offset from `:focus-visible`. Inside a scrolling list, use an offset of -2px so the outline is not clipped by the list's edge.
- **Transitions on color and fill run 150ms.** Long enough to see, short enough that the pointer never waits for it.

## Open and Close Without a Jump

A panel that appears by switching `display` makes everything under it jump. Animate its row height instead, from `0fr` to `1fr` on a one-row grid, so the content below slides. The demo at the end of this section is a button that opens such a panel; its Source tab has the component's HTML, CSS, and TypeScript. The button's `aria-expanded` is the panel's only state: the script flips it, and the CSS opens the panel that follows an expanded button.

<!-- demo:open-close-usage -->

```html
<open-close-panel />
```

<!-- demo:open-close-html -->

```html
<section class="disclosure" data-testid="open-close-panel">
  <button
    id="toggle"
    class="toggle"
    type="button"
    aria-expanded="false"
    aria-controls="panel"
    data-testid="open-close-panel-toggle"
  >
    Show details
  </button>
  <div id="panel" class="panel" data-testid="open-close-panel-panel">
    <div class="clip">
      <p class="body">
        The row grows from 0fr to 1fr, so the text below slides down instead of
        jumping.
      </p>
    </div>
  </div>
  <p class="after">This line moves with the panel.</p>
</section>
<script src="open-close-panel.ts"></script>
```

<!-- demo:open-close-css -->

```css
.disclosure {
  width: min(100%, 26rem);
}

.toggle {
  padding: 8px 14px;
  border: 1px solid var(--color-border, rgb(128 128 128 / 0.4));
  border-radius: 6px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.panel {
  display: grid;
  grid-template-rows: 0fr;
  visibility: hidden;
  transition:
    grid-template-rows var(--duration-open, 0.25s) var(--ease, ease),
    visibility var(--duration-open, 0.25s);
}

.toggle[aria-expanded="true"] + .panel {
  grid-template-rows: 1fr;
  visibility: visible;
}

.clip {
  min-height: 0;
  overflow: hidden;
}

.body {
  margin: 8px 0 0;
  padding: 12px 16px;
  border: 1px solid var(--color-border, rgb(128 128 128 / 0.4));
  border-radius: 6px;
}

.after {
  margin: 12px 0 0;
}
```

<!-- demo:open-close-ts -->

```ts
const toggle = document.getElementById("toggle") as HTMLButtonElement;

toggle.addEventListener("click", () => {
  const open = toggle.getAttribute("aria-expanded") !== "true";
  toggle.setAttribute("aria-expanded", String(open));
  toggle.textContent = open ? "Hide details" : "Show details";
});
```

The curve and duration are global tokens, declared once in the site's stylesheet; the component reads them with a fallback:

```css
:root {
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --duration-open: 0.25s;
}
```

- **Padding and borders go on the inner element, never on the clipping one.** The clipping element must be able to reach 0 height; padding on it leaves a strip showing when closed.
- **`visibility` hides the closed panel from screen readers and the tab order.** Transitioned with the height, it stays visible until a close ends and turns visible as an open starts.
- **An overlay (a mobile menu or a dropdown) fades and moves 8px into place.** Transition `opacity`, `translate`, and `display` with `allow-discrete`, and give the first frame with `@starting-style`. Browsers without them show and hide it at once, which still works.
- **Keep to two durations:** 150ms for colors and fills, and `--duration-open` (250ms) with `--ease` for panels that open and close. This site leaves color and fill changes on the browser's default ease.
- **Respect reduced motion.** Under `@media (prefers-reduced-motion: reduce)`, set transition durations to a near-zero value so panels still open and close, without the movement.

## Check It

Measure these instead of judging by eye, in the light and dark themes:

- Every text color against every surface it sits on, at 4.5:1 or better.
- Characters per line in a long paragraph: about 65 to 80.
- A closed panel's height: 0, and not reachable with the Tab key.
- The page at 360px, 768px, 1024px, 1440px, 3840px, and a width past 5000px: no horizontal scroll, no stacked header, and the layout capped and centered on the widest screens.
