// src/lib/site.ts: the facts about this site, each written once. The header, the footer, every page's head tags, the
// home page's heading, the about page and the feed read them from here when the site is built, so a new name or email
// address is one edit.
export const SITE = {
  /** The site's name: the header, the footer, every page's title and the feed's title. */
  name: "Example Site",
  /** A few words about the site: the home page's heading, and after the name in its title. */
  tagline: "Fast pages, plain HTML",
  /** One or two sentences about the site: the home page's description, for search results and link previews. */
  description:
    "We build fast, accessible websites from plain HTML, CSS, and a little JavaScript.",
  /** Where visitors can write to you, on the about page. */
  email: "hello@example.com",
};
