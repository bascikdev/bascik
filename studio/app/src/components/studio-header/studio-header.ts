// The studio's header: the brand and the host's links from the theme
// (src/theme.ts checked them: each href is a path or an http(s) address).
// The links collapse behind the menu button only when they do not fit:
// measured, so a longer label or more links collapse sooner. The open menu
// is the nav as a popover, so Escape, a click outside and the Tab order come
// from the browser. With the theme unreadable the header keeps Bascik
// Studio's own brand and shows no links: the canvas still works.
interface Brand {
  name: string;
  label: string;
  logo: string;
  home: string;
  links: { label: string; href: string }[];
}

const bar = document.getElementById("bar") as HTMLElement;
const brand = document.getElementById("brand") as HTMLAnchorElement;
const logo = document.getElementById("logo") as HTMLImageElement;
const label = document.getElementById("label") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;
const list = document.getElementById("list") as HTMLElement;
const button = document.getElementById("menu-button") as HTMLButtonElement;
let focusWasInMenu = false;

const isOpen = (): boolean => nav.matches(":popover-open");

/** Links in the bar, then the menu button only if they do not all show. */
const fit = (): void => {
  if (isOpen()) return;
  const hadFocus = document.activeElement === button;
  button.hidden = true;
  label.hidden = label.textContent === "";
  if (list.children.length === 0) return;
  if (nav.scrollWidth > nav.clientWidth) {
    button.hidden = false;
  }
  if (hadFocus && !button.hidden) button.focus();
};

nav.addEventListener("beforetoggle", (event): void => {
  if ((event as ToggleEvent).newState === "open") {
    const at = button.getBoundingClientRect();
    nav.style.top = `${at.bottom + 4}px`;
    nav.style.right = `${document.documentElement.clientWidth - at.right}px`;
  } else {
    focusWasInMenu = nav.contains(document.activeElement);
  }
});
nav.addEventListener("toggle", (event): void => {
  const open = (event as ToggleEvent).newState === "open";
  button.setAttribute("aria-expanded", String(open));
  if (open) {
    nav.querySelector<HTMLAnchorElement>("a")?.focus();
    return;
  }
  nav.style.top = nav.style.right = "";
  if (focusWasInMenu) button.focus();
  fit();
});
nav.addEventListener("focusout", (event): void => {
  const next = event.relatedTarget as Node | null;
  if (isOpen() && next && next !== button && !nav.contains(next)) {
    nav.hidePopover();
  }
});

function draw(theme: Brand): void {
  logo.src = theme.logo;
  logo.alt = theme.name;
  label.textContent = theme.label;
  document.title = theme.name;
  if (theme.home) brand.href = theme.home;
  else brand.removeAttribute("href");
  brand.setAttribute(
    "aria-label",
    theme.home ? `${theme.name}, home` : theme.name,
  );
  list.replaceChildren(
    ...theme.links.map(({ label: words, href }, i) => {
      const item = document.createElement("li");
      item.className = "item";
      const link = document.createElement("a");
      link.className = "link";
      link.href = href;
      link.textContent = words;
      link.dataset.testid = `studio-header-link-${i}`;
      item.append(link);
      return item;
    }),
  );
  fit();
}

new ResizeObserver((): void => {
  if (isOpen()) nav.hidePopover();
  else fit();
}).observe(bar);

fetch("/api/theme/theme.json")
  .then((response) => (response.ok ? response.json() : null))
  .then((theme: Brand | null) => {
    if (theme) draw(theme);
  })
  .catch(() => {
    // The studio's server is not answering: the default brand stays, and
    // the canvas says the server is down on its own.
  });
