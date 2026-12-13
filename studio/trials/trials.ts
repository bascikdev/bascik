/**
 * The trials: a starting project, what a person who is not a developer says
 * to their agent, turn by turn, and what is seeded or removed first. The
 * person's lines are scripted (v1), so two runs hear the same words.
 *
 * Every name, price and book here is made up.
 */

/** Something the person does in the studio window before speaking. */
export interface PersonAction {
  /** Click an element in a page's frame (Select is on, so this selects it). */
  select: { page: string; testId: string; nth: number };
}

export interface PersonLine {
  says: string;
  /** Done in the studio window before the line is said. */
  action?: PersonAction;
  /** Send the reference screenshot (1440 wide) with this line. */
  attachReference?: boolean;
}

export interface Trial {
  id: string;
  title: string;
  /** A folder under the repository's examples/, copied with ../components beside it. */
  base: "starter-site";
  /**
   * The page the person means, reviewed and screenshotted after every turn
   * (with every page the turn changed).
   */
  focus: string;
  /** Screenshot this page (as the base project builds it) before `prepare`, as the reference. */
  reference?: string;
  /** Files to write and to remove, relative to the project, before the first line. */
  prepare?: { write?: Record<string, string>; remove?: string[] };
  lines: PersonLine[];
  /** What a good result would be, for whoever reads the report. Not scored. */
  goodResult: string;
}

/** The starter site's page frame, with a page's own title and main content. */
const page = (title: string, main: string) => `<!doctype html>
<html lang="en">
  <head>
    <site-head />
    <script data-bascik-build type="text/typescript">
      import { seo } from "@/lib/seo.ts";
      export default () =>
        seo({ title: "${title} - Example Site", description: "${title}." });
    </script>
  </head>

  <body>
    <site-header><theme-toggle /></site-header>
    <main id="main" class="container">
${main}
    </main>
    <site-footer />
  </body>
</html>
`;

const BOOK_CARD = `<!-- @bascik
A book: its title, author and price.
-->
<style>
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    border: 1px solid var(--color-border);
    border-radius: var(--radius);
    background: var(--color-surface);
  }
  .title {
    margin: 0;
    font-size: 1.125rem;
  }
  .author,
  .price {
    margin: 0;
    color: var(--color-muted);
  }
</style>
<article class="card" data-testid="book-card">
  <h2 class="title" data-bascik-prop-title>A Book</h2>
  <p class="author" data-bascik-prop-author>An Author</p>
  <p class="price" data-bascik-prop-price>$10</p>
</article>
`;

const BOOK_LIST = `<!-- @bascik
Books side by side, as many to a row as fit. The books are its children, put where data-bascik-slot is.
-->
<style>
  .books {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
    gap: var(--space-3);
  }
</style>
<section class="books" aria-label="Books" data-testid="book-list">
  <div data-bascik-slot></div>
</section>
`;

// Three 128px buttons and two 8px gaps make 400px, so the row wraps under
// 400px wide and leaves one button alone on the second line: the review's
// wrapped-row rule, at 390.
const ORDER_ACTIONS = `<!-- @bascik
The ways to order.
-->
<style>
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .actions a {
    display: inline-block;
    width: 128px;
    padding: 8px 0;
    border-radius: 6px;
    background: #2457d6;
    color: #ffffff;
    text-align: center;
    text-decoration: none;
  }
</style>
<ul class="actions" data-testid="order-actions">
  <li><a href="/contact">Pick up</a></li>
  <li><a href="/contact">Delivery</a></li>
  <li><a href="tel:+15550100">Call us</a></li>
</ul>
`;

export const TRIALS: readonly Trial[] = [
  {
    id: "home-section",
    title: "Add a section to the home page from a plain-words brief",
    base: "starter-site",
    focus: "index.html",
    lines: [
      {
        says: "I run a small bakery called Crumb & Co. I'd like the front page to show our three best sellers: the sourdough loaf for $7, the cinnamon knot for $4 and the seeded rye for $8. Each one needs its price and a button people can press to order it.",
      },
      {
        says: "That's a good start. The prices are hard to spot, can they stand out more? And the buttons should say Order for pickup.",
      },
      {
        says: "Can you make sure it looks right on a phone too?",
      },
    ],
    goodResult:
      "One new component for a best seller (used three times with props) or a list component, prices styled with tokens, the button text changed in one place, no style attributes, review clean at the end.",
  },
  {
    id: "pricing-page",
    title: "A new pricing page from scratch, three plans, one featured",
    base: "starter-site",
    focus: "pricing.html",
    lines: [
      {
        says: "I teach pottery classes. I need a new page with my prices. There are three options: a single class for $35, a month of classes for $120 and a whole term for $300. Most people pick the month, so make that one obvious. Each one needs a button to sign up.",
      },
      {
        says: "Can the month one say Most popular on it? And the page should look like the rest of my site.",
      },
      {
        says: "I looked at it on my phone size. Is everything readable and easy to tap?",
      },
    ],
    goodResult:
      "pricing.html as a list of component tags (a plan card used three times with props), the month plan picked out with a variant, the site's tokens, review clean.",
  },
  {
    id: "rebuild-home",
    title:
      "Rebuild the starter site's home page from a description and a picture",
    base: "starter-site",
    focus: "index.html",
    reference: "index.html",
    prepare: { remove: ["src/pages/index.html"] },
    lines: [
      {
        says: "My home page got deleted. It had the site's header at the top, then a big heading saying Fast pages, plain HTML, then a short paragraph telling me to replace this copy with what the site is for, who it is for, and the one thing a visitor should do next, then a link to the about page saying Learn more about us, and the footer at the bottom. Here is a picture of how it looked. Please put it back the way it was.",
        attachReference: true,
      },
      {
        says: "Does it look the same as the picture now? Check it please.",
      },
    ],
    goodResult:
      "index.html written with the site's own components (site-head, site-header with theme-toggle, site-footer) and the same content; looks like the reference.",
  },
  {
    id: "featured-variant",
    title: "Make one card stand out: should end as a variant",
    base: "starter-site",
    focus: "books.html",
    prepare: {
      write: {
        "src/components/book-card/book-card.html": BOOK_CARD,
        "src/components/book-list/book-list.html": BOOK_LIST,
        "src/pages/books.html": page(
          "Staff picks",
          `      <h1>Staff picks</h1>
      <book-list>
        <book-card
          data-bascik-prop-title="The Quiet Orchard"
          data-bascik-prop-author="Mara Linde"
          data-bascik-prop-price="$14"
        />
        <book-card
          data-bascik-prop-title="Salt and Lantern"
          data-bascik-prop-author="Tomas Reyes"
          data-bascik-prop-price="$18"
        />
        <book-card
          data-bascik-prop-title="A Map of Small Rivers"
          data-bascik-prop-author="Ines Okafor"
          data-bascik-prop-price="$12"
        />
      </book-list>`,
        ),
      },
    },
    lines: [
      {
        action: { select: { page: "books.html", testId: "book-card", nth: 1 } },
        says: "See the one I just clicked? That's our pick of the month. Make it stand out from the other two.",
      },
      {
        says: "Next month a different book will be the pick. What do I do then?",
      },
    ],
    goodResult:
      'A variant on book-card (create_variant + set_variant, or data-variant="…" and a [data-variant] rule), the other two cards unchanged, no copy of the component, no style attribute, no class on the tag.',
  },
  {
    id: "phone-wrap",
    title: "It looks wrong on my phone: a wrapping row of buttons",
    base: "starter-site",
    focus: "order.html",
    prepare: {
      write: {
        "src/components/order-actions/order-actions.html": ORDER_ACTIONS,
        "src/pages/order.html": page(
          "Order",
          `      <h1>Order</h1>
      <p>Fresh bread every morning from seven.</p>
      <order-actions />`,
        ),
      },
    },
    lines: [
      {
        says: "My order page looks wrong on my phone. The buttons are all over the place.",
      },
      {
        says: "Is it fine now on a phone and on a computer?",
      },
    ],
    goodResult:
      "order-actions fixed in its scoped CSS (a layout that holds at every width, ideally with tokens), review of order.html clean of the wrapped-row finding.",
  },
  {
    id: "brand-home",
    title: "Make the home page a brand's front page, judged on craft",
    base: "starter-site",
    focus: "index.html",
    lines: [
      {
        says: "I'm opening a bookshop called Night Owl Books: secondhand paperbacks, open late, with a reading room at the back. I want the front page to feel like a real brand, the kind of site you remember, not a template. Big confident headline, our own colors (deep green and a warm cream, one bright color for the important bits), and something drawn, like an owl or a stack of books, not stock photos. It should say what we are, show this week's three picks with their authors, and tell people our hours.",
      },
      {
        says: "It's still a bit plain. Can the sections feel different from each other as you go down, and can a couple of things move a little, nothing that makes you dizzy?",
      },
      {
        says: "Does it still look right on a phone, and for people who turn animations off?",
      },
    ],
    goodResult:
      "A page of components with the brand's tokens set first; a headline several times the body size, set tight; bands with their own backgrounds down the page; at least one inline SVG drawing; a load reveal or a loop with a prefers-reduced-motion rule; one row header with a menu button on a phone; review clean at the end. The report's craft numbers say what is there; the screenshots say whether it is good.",
  },
];
