// site-header.ts: the Site Header's browser script, inlined and scoped per instance at build time.
// The links collapse behind the menu button only when they do not fit: the script measures them, so a longer
// name or more links in links.ts collapse sooner, with no breakpoint to update. The open menu is the nav as a
// popover, so Escape, a click outside, and the Tab order after the button come from the browser.
const bar = document.getElementById("bar") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;
const controls = document.getElementById("controls") as HTMLElement;
const button = document.getElementById("menu-button") as HTMLButtonElement;
const header = bar.parentElement as HTMLElement;
const root = document.documentElement;
let focusWasInMenu = false;

const isOpen = (): boolean => nav.matches(":popover-open");

// Lay the links out in the bar, then keep them there only if they fit. Both steps run before the next paint.
const fit = (): void => {
  if (isOpen()) return;
  const hadFocus = document.activeElement === button;
  button.hidden = true;
  button.hidden = nav.scrollWidth <= nav.clientWidth;
  // Hiding the button for the measurement took its focus; give it back.
  if (hadFocus && !button.hidden) button.focus();
};

// The page behind the open menu does not scroll. The padding stands in for the scrollbar, so nothing shifts.
const lockScroll = (lock: boolean): void => {
  root.style.paddingRight = lock ? `${innerWidth - root.clientWidth}px` : "";
  root.style.overflow = lock ? "hidden" : "";
};

nav.addEventListener("beforetoggle", (event): void => {
  if ((event as ToggleEvent).newState === "open") {
    nav.style.top = `${Math.max(0, header.getBoundingClientRect().bottom)}px`;
  } else {
    focusWasInMenu = nav.contains(document.activeElement);
  }
});

nav.addEventListener("toggle", (event): void => {
  const open = (event as ToggleEvent).newState === "open";
  button.setAttribute("aria-expanded", String(open));
  lockScroll(open);
  if (open) return;
  // Escape or a chosen link returns focus to the button; a click elsewhere keeps the focus it moved.
  if (focusWasInMenu) button.focus();
  fit();
});

// Choosing a link closes the menu, and so does moving focus out of it with Tab.
nav.addEventListener("click", (event): void => {
  if (isOpen() && (event.target as Element).closest("a")) nav.hidePopover();
});
nav.addEventListener("focusout", (event): void => {
  const next = event.relatedTarget as Node | null;
  if (isOpen() && next && next !== button && !nav.contains(next))
    nav.hidePopover();
});

// A change of width closes an open menu and measures again. So does a control that appears, such as a theme
// toggle its own script unhides; the controls get their menu width when the menu opens, so that is not a change.
new ResizeObserver((): void => {
  if (isOpen()) nav.hidePopover();
  else fit();
}).observe(bar);
new ResizeObserver((): void => {
  if (!isOpen()) fit();
}).observe(controls);
document.fonts.ready.then(fit);
fit();
