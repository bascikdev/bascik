interface Details {
  at: string;
  version: string;
  tag: string;
  file: string;
  line: number;
  text: string | null;
  props: Record<string, string>;
  defaults: Record<string, string>;
  kind: "page" | "component";
  shared: boolean;
  /** Null for an element of a page: styles live in components. */
  style: Record<string, string> | null;
  styleProblem: string | null;
  variant: Variant | null;
}

/** A component tag's variants, as the server reads them. */
interface Variant {
  component: string;
  file: string;
  version: string;
  shared: boolean;
  names: string[];
  current: string | null;
  style: Record<string, string> | null;
  problem: string | null;
}

interface Token {
  name: string;
  value: string;
  file: string;
  kind: string;
}

/** The site's design tokens, from `/api/tokens`. */
interface Tokens {
  tokens: Token[];
  stylesheets: string[];
  skipped: string[];
  /** The kinds of token each property offers first. */
  fits: Record<string, string[]>;
}

interface Pick {
  frame: string;
  at: string;
  version?: string;
  path: { at: string; tag: string }[];
}

/** The properties "Add a style" offers; a rule may set others, shown too. */
const STYLES = [
  "color",
  "background",
  "font-family",
  "font-size",
  "font-weight",
  "text-align",
  "padding",
  "margin",
  "gap",
  "border-radius",
  "width",
];

const byId = <T extends HTMLElement>(element: HTMLElement | null): T => {
  if (!element) throw new Error("studio-inspector: a part of it is missing.");
  return element as T;
};
const inspector = byId<HTMLElement>(document.getElementById("inspector"));
const empty = byId<HTMLElement>(document.getElementById("empty"));
const heading = byId<HTMLElement>(document.getElementById("heading"));
const where = byId<HTMLElement>(document.getElementById("where"));
const shared = byId<HTMLElement>(document.getElementById("shared"));
const path = byId<HTMLElement>(document.getElementById("path"));
const step = byId<HTMLTemplateElement>(document.getElementById("step"));
const textGroup = byId<HTMLElement>(document.getElementById("text-group"));
const text = byId<HTMLTextAreaElement>(document.getElementById("text"));
const propsGroup = byId<HTMLElement>(document.getElementById("props-group"));
const props = byId<HTMLElement>(document.getElementById("props"));
const styleWhere = byId<HTMLElement>(document.getElementById("style-where"));
const styles = byId<HTMLElement>(document.getElementById("styles"));
const tokensNote = byId<HTMLElement>(document.getElementById("tokens-note"));
const variantGroup = byId<HTMLElement>(
  document.getElementById("variant-group"),
);
const variant = byId<HTMLSelectElement>(document.getElementById("variant"));
const variantWhere = byId<HTMLElement>(
  document.getElementById("variant-where"),
);
const newVariant = byId<HTMLFormElement>(
  document.getElementById("new-variant"),
);
const newVariantName = byId<HTMLInputElement>(
  document.getElementById("new-variant-name"),
);
const newVariantCancel = byId<HTMLButtonElement>(
  document.getElementById("new-variant-cancel"),
);
const field = byId<HTMLTemplateElement>(document.getElementById("field"));
const prop = byId<HTMLTemplateElement>(document.getElementById("prop"));
const addStyle = byId<HTMLSelectElement>(document.getElementById("add-style"));
const earlier = byId<HTMLButtonElement>(document.getElementById("earlier"));
const later = byId<HTMLButtonElement>(document.getElementById("later"));
const duplicate = byId<HTMLButtonElement>(document.getElementById("duplicate"));
const remove = byId<HTMLButtonElement>(document.getElementById("remove"));
const insert = byId<HTMLFormElement>(document.getElementById("insert"));
const insertName = byId<HTMLSelectElement>(
  document.getElementById("insert-name"),
);
const extract = byId<HTMLFormElement>(document.getElementById("extract"));
const extractName = byId<HTMLInputElement>(
  document.getElementById("extract-name"),
);
const note = byId<HTMLElement>(document.getElementById("note"));

/** The element shown, as the server last described it. */
let shown: Details | null = null;
/** Counts selections, so an answer for an earlier one is dropped. */
let turn = 0;
/** The site's tokens, read with each selection; null when unread. */
let tokens: Tokens | null = null;
/** The variant list's choice that opens the form for a new one. */
const NEW_VARIANT = "+new";
const KIND_LABEL: Record<string, string> = {
  color: "Colors",
  length: "Lengths",
  font: "Fonts",
};

const clone = (template: HTMLTemplateElement): HTMLElement =>
  byId(
    (template.content.cloneNode(true) as DocumentFragment)
      .firstElementChild as HTMLElement | null,
  );
const part = <T extends HTMLElement>(element: HTMLElement, name: string): T =>
  byId<T>(element.querySelector<HTMLElement>(`[data-part="${name}"]`));

/** Send a change for the shown element, and tell the canvas its new mark. */
/**
 * What a save hook said about the last change (it was saved; its backup or
 * history may be missing), shown once the element is read again.
 */
let saveWarning = "";

async function change(body: object): Promise<void> {
  if (!shown) {
    note.textContent =
      "The selection is still being read. Try again in a moment.";
    return;
  }
  const from = shown.at;
  note.textContent = "";
  try {
    const response = await fetch("/api/element", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ at: from, version: shown.version, ...body }),
    });
    const data = (await response.json()) as {
      at?: string | null;
      version: string;
      error?: string;
      warnings?: string[];
    };
    if (!response.ok) {
      note.textContent =
        data.error ?? `The studio answered ${response.status}.`;
      return;
    }
    saveWarning = data.warnings?.join(" ") ?? "";
    note.textContent = saveWarning;
    document.dispatchEvent(
      new CustomEvent("studio:changed", {
        detail: { from, at: data.at ?? null, version: data.version },
      }),
    );
  } catch {
    note.textContent =
      "The studio's server is not answering. The change was not saved.";
  }
}

/** The token a value names, when it is exactly `var(--name)`. */
const tokenOf = (value: string): string | null =>
  /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1] ?? null;

/**
 * The site's tokens as choices for a style property: those whose kind fits
 * it first, then every other one under "Other", so none is hidden.
 */
function tokenChoices(select: HTMLSelectElement, property: string): void {
  const all = tokens?.tokens ?? [];
  const kinds = tokens?.fits[property] ?? [];
  const option = (token: Token) =>
    new Option(
      `${token.name}: ${token.value.length > 28 ? `${token.value.slice(0, 27)}…` : token.value}`,
      token.name,
    );
  const group = (label: string, list: Token[]) => {
    const element = document.createElement("optgroup");
    element.label = label;
    element.append(...list.map(option));
    return element;
  };
  const fit = all.filter((token) => kinds.includes(token.kind));
  const other = all.filter((token) => !kinds.includes(token.kind));
  select.replaceChildren(
    new Option("Token…", ""),
    ...(fit.length > 0
      ? [group(kinds.map((kind) => KIND_LABEL[kind] ?? kind).join(", "), fit)]
      : []),
    ...(other.length > 0 ? [group("Other", other)] : []),
  );
}

/** One prop: its label above its field, saved when the value is committed. */
function addProp(
  name: string,
  value: string,
  placeholder: string,
  save: (value: string) => void,
): void {
  const row = clone(prop);
  part(row, "name").textContent = name;
  const input = part<HTMLInputElement>(row, "value");
  input.value = value;
  input.placeholder = placeholder;
  input.dataset.testid = `studio-inspector-${name}`;
  input.addEventListener("change", () => save(input.value));
  props.append(row);
}

/** What saves a style property of the rule shown; set by addStyleFields. */
let saveStyle: (property: string, value: string) => void = () => {};

/**
 * One style row: the property, its value field with the token choice
 * attached, and a remove button. A row the rule does not set yet (just
 * added) writes nothing until a value is committed.
 */
function addStyleRow(property: string, value: string, focus = false): void {
  const row = clone(field);
  const input = part<HTMLInputElement>(row, "value");
  part(row, "name").textContent = property;
  // The row's name is drawn beside the field; the field carries it too.
  input.setAttribute("aria-label", property);
  input.value = value;
  input.dataset.testid = `studio-inspector-${property}`;
  input.addEventListener("change", () => saveStyle(property, input.value));
  const remove = part<HTMLButtonElement>(row, "remove");
  remove.setAttribute("aria-label", `Remove ${property}`);
  remove.title = `Remove ${property}`;
  remove.dataset.testid = `studio-inspector-${property}-remove`;
  remove.addEventListener("click", () => {
    // Set in the file: an empty value takes the declaration off. Only
    // added here: the row goes, and nothing is written.
    if (value !== "") saveStyle(property, "");
    else {
      row.remove();
      offerStyles();
    }
  });
  const select = part<HTMLSelectElement>(row, "token");
  if ((tokens?.tokens.length ?? 0) > 0) {
    tokenChoices(select, property);
    select.hidden = false;
    select.setAttribute("aria-label", `Token for ${property}`);
    select.title = `Token for ${property}`;
    select.dataset.testid = `studio-inspector-${property}-token`;
    const showToken = () => {
      const named = tokenOf(input.value);
      select.value =
        named && tokens!.tokens.some((token) => token.name === named)
          ? named
          : "";
    };
    showToken();
    input.addEventListener("input", showToken);
    select.addEventListener("change", () => {
      if (select.value === "") return;
      input.value = `var(${select.value})`;
      saveStyle(property, input.value);
    });
  }
  styles.append(row);
  if (focus) input.focus();
}

/** The properties shown as rows, in order. */
const shownStyles = (): string[] =>
  [...styles.children].map(
    (row) => part(row as HTMLElement, "name").textContent ?? "",
  );

/** "Add a style" offers the usual properties that have no row yet. */
function offerStyles(): void {
  const taken = shownStyles();
  addStyle.replaceChildren(
    new Option("Add a style…", ""),
    ...STYLES.filter((name) => !taken.includes(name)).map(
      (name) => new Option(name, name),
    ),
  );
  addStyle.hidden = addStyle.options.length === 1;
}
addStyle.addEventListener("change", () => {
  if (addStyle.value === "") return;
  addStyleRow(addStyle.value, "", true);
  offerStyles();
});

/** The style rows for one rule (only what it sets), each saved through `save`. */
function addStyleFields(
  rule: Record<string, string>,
  save: (property: string, value: string) => void,
): void {
  saveStyle = save;
  for (const [property, value] of Object.entries(rule)) {
    if (value !== "") addStyleRow(property, value);
  }
  offerStyles();
  // Say where the tokens come from when there are none, so an empty list
  // is not a mystery.
  if (tokens === null) {
    tokensNote.textContent =
      "The site's design tokens could not be read: the fields take raw values.";
  } else if (tokens.tokens.length === 0) {
    tokensNote.textContent = `No design tokens found. The studio looks for custom properties on :root and html in the stylesheets the pages and components link from src/pages: ${
      tokens.stylesheets.length > 0
        ? tokens.stylesheets.join(", ")
        : "none are linked"
    }.${tokens.skipped.length > 0 ? ` ${tokens.skipped.join(" ")}` : ""}`;
  } else {
    tokensNote.textContent = tokens.skipped.join(" ");
  }
  tokensNote.hidden = tokensNote.textContent === "";
}

/** The Variant control for a component's tag. */
function drawVariant(details: Details): void {
  const info = details.variant;
  variantGroup.hidden = info === null;
  newVariant.hidden = true;
  newVariantName.value = "";
  if (info === null) return;
  variant.disabled = info.problem !== null;
  const current = info.current ?? "";
  variant.replaceChildren(
    new Option("None", "", false, current === ""),
    ...info.names.map(
      (name) => new Option(name, name, false, name === current),
    ),
    // A variant the tag picks that the component does not define still
    // shows, as what is written.
    ...(current !== "" && !info.names.includes(current)
      ? [new Option(`${current} (not defined)`, current, false, true)]
      : []),
    new Option("New variant…", NEW_VARIANT),
  );
  variantWhere.textContent =
    info.problem ??
    `A look <${info.component}> defines, picked for this tag by data-variant. A variant styles the component's root element.${
      info.shared ? " Shared: other sites that use this folder get it too." : ""
    }`;
}

function draw(details: Details, pick: Pick): void {
  shown = details;
  heading.textContent = `<${details.tag}>`;
  // "line 12" never breaks, so a long path never leaves its number alone.
  const line = document.createElement("span");
  line.className = "line";
  line.textContent = `line ${details.line}`;
  where.replaceChildren(`${details.file}, `, line);
  shared.hidden = !details.shared;

  path.replaceChildren();
  for (const each of pick.path) {
    const item = clone(step);
    const button = part<HTMLButtonElement>(item, "step");
    button.textContent = each.tag;
    button.setAttribute("aria-current", String(each.at === details.at));
    button.addEventListener("click", () =>
      document.dispatchEvent(
        new CustomEvent("studio:repick", { detail: { at: each.at } }),
      ),
    );
    path.append(item);
  }
  // A long path scrolls: show its end, the selected element.
  path.scrollLeft = path.scrollWidth;

  textGroup.hidden = details.text === null;
  text.value = details.text ?? "";

  props.replaceChildren();
  // Every prop the component declares, then any other written on the tag.
  // An empty field is a prop not written: the component's default shows,
  // and is the field's placeholder.
  const names = [
    ...new Set([
      ...Object.keys(details.defaults),
      ...Object.keys(details.props),
    ]),
  ];
  propsGroup.hidden = names.length === 0;
  for (const name of names) {
    addProp(
      name,
      details.props[name] ?? "",
      details.defaults[name] ?? "",
      (value) =>
        void change({ op: "prop", name, value: value === "" ? null : value }),
    );
  }

  // Plain markup on a page can become a component; a component's tag, and
  // what is inside a component, already is one.
  const isTag = details.tag.includes("-");
  extract.hidden = details.kind !== "page" || isTag;

  drawVariant(details);
  styles.replaceChildren();
  addStyle.hidden = true;
  tokensNote.hidden = true;
  const picked = details.variant;
  // Say where a style change goes before it is made. A page's element has
  // none: the studio never writes a style attribute. A tag that picks a
  // variant edits that variant, in the component.
  if (picked?.current && picked.problem === null) {
    if (picked.style === null) {
      styleWhere.textContent = `<${picked.component}> does not define the variant "${picked.current}". Make it with New variant…, or pick another.`;
    } else {
      styleWhere.textContent = `Variant ${picked.current} of ${picked.component}: every instance that picks it changes.${
        picked.shared ? " Other sites that use this folder change too." : ""
      }`;
      addStyleFields(
        picked.style,
        (property, value) =>
          void change({
            op: "variant-style",
            property,
            value,
            componentVersion: picked.version,
          }),
      );
    }
  } else if (details.style === null) {
    styleWhere.textContent = isTag
      ? "Styles live in the component. Double-click to edit the component's styles, or pick a variant for this one."
      : "Styles live in components. Make a component of this markup below, then double-click into it to style it.";
  } else if (details.styleProblem !== null) {
    styleWhere.textContent = details.styleProblem;
  } else {
    styleWhere.textContent =
      "In the component's own styles: every place it is used changes.";
    addStyleFields(
      details.style,
      (property, value) => void change({ op: "style", property, value }),
    );
  }
  inspector.hidden = false;
  empty.hidden = true;
  void listComponents();
}

function hide(): void {
  shown = null;
  extract.hidden = true;
  insert.hidden = true;
  inspector.hidden = true;
  empty.hidden = false;
}

async function show(pick: Pick | null): Promise<void> {
  const mine = ++turn;
  // The same element read again (its frame redrew) stays the one a change
  // is made to until the new reading arrives; a change made with the old
  // file version is refused by the server, never lost here.
  if (shown?.at !== pick?.at) shown = null;
  if (pick === null) {
    hide();
    note.textContent = "";
    return;
  }
  try {
    const [response, read] = await Promise.all([
      fetch(
        `/api/element?${new URLSearchParams({ at: pick.at, ...(pick.version ? { version: pick.version } : {}) })}`,
      ),
      readTokens(),
    ]);
    const data = (await response.json()) as Details & { error?: string };
    if (mine !== turn) return;
    tokens = read;
    if (!response.ok) {
      // The file changed under the selection (an agent, an editor, or a
      // click in the moment before the frame redrew). Say so: a click that
      // selects nothing without a word looks broken.
      hide();
      note.textContent = data.error ?? "That could not be selected.";
      return;
    }
    note.textContent = saveWarning;
    saveWarning = "";
    draw(data, pick);
    document.dispatchEvent(
      new CustomEvent("studio:described", {
        detail: { frame: pick.frame, at: data.at, version: data.version },
      }),
    );
  } catch {
    if (mine === turn) {
      note.textContent = "The studio's server is not answering.";
    }
  }
}

document.addEventListener("studio:pick", (event) => {
  void show((event as CustomEvent<Pick | null>).detail);
});

/** The site's tokens, read each time something is selected, or null. */
async function readTokens(): Promise<Tokens | null> {
  try {
    const response = await fetch("/api/tokens");
    return response.ok ? ((await response.json()) as Tokens) : null;
  } catch {
    return null;
  }
}

variant.addEventListener("change", () => {
  if (variant.value === NEW_VARIANT) {
    newVariant.hidden = false;
    newVariantName.focus();
    return;
  }
  void change({ op: "variant", name: variant.value || null });
});
newVariant.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!shown?.variant) return;
  void change({
    op: "new-variant",
    name: newVariantName.value,
    componentVersion: shown.variant.version,
  });
});
newVariantCancel.addEventListener("click", () => {
  if (shown) drawVariant(shown);
  variant.focus();
});

/** The project's components, read each time something is selected. */
async function listComponents(): Promise<void> {
  try {
    const response = await fetch("/api/components");
    const all = (await response.json()) as { name: string }[];
    const chosen = insertName.value;
    insertName.replaceChildren(
      ...all.map(({ name }) => new Option(name, name, false, name === chosen)),
    );
    // Nothing selected any more: there is nothing to add after.
    insert.hidden = shown === null || all.length === 0;
  } catch {
    insert.hidden = true;
  }
}
insert.addEventListener("submit", (event) => {
  event.preventDefault();
  void change({ op: "insert", name: insertName.value });
});
extract.addEventListener("submit", (event) => {
  event.preventDefault();
  void change({ op: "extract", name: extractName.value }).then(
    () => (extractName.value = ""),
  );
});
text.addEventListener(
  "change",
  () => void change({ op: "text", text: text.value }),
);
earlier.addEventListener("click", () => void change({ op: "step", by: -1 }));
later.addEventListener("click", () => void change({ op: "step", by: 1 }));
duplicate.addEventListener("click", () => void change({ op: "duplicate" }));
remove.addEventListener("click", () => void change({ op: "remove" }));

/* ---- The review of a page: its findings, and what was checked ---- */

/** A finding as the review answers it (src/review/rules.ts). */
interface Finding {
  rule: string;
  message: string;
  fact: string;
  widths: string;
  widthList: number[];
  at: string | null;
  file: string | null;
  line: number | null;
  own: boolean;
  usedAt: string | null;
  element: string | null;
  scope: "this page" | "shared" | "outside the project";
  usedByPages: number | null;
  status: "new" | "already there" | null;
}

/** "Shared component, used by 3 pages · new": whose job, and since when. */
function findingLabels(finding: Finding): string {
  const pages =
    finding.usedByPages === null
      ? ""
      : `, used by ${finding.usedByPages} page${finding.usedByPages === 1 ? "" : "s"}`;
  const scope =
    finding.scope === "this page"
      ? "On this page"
      : finding.scope === "shared"
        ? `Shared${pages}`
        : `Outside the project${pages}`;
  return finding.status === null ? scope : `${scope} · ${finding.status}`;
}

/** A review as `/api/review` answers it (src/review/review.ts). */
interface ReviewResult {
  page: string;
  summary: string;
  findings: Finding[];
  more: { count: number; byRule: Record<string, number> };
  widths: { width: number; why: string[] }[];
  checked: { rule: string; definition: string }[];
  notChecked: string[];
  screenshots: {
    label: string;
    width: number;
    path: string;
    cut: string | null;
  }[];
}

type ReviewNews =
  | { page: string; state: "running" }
  | { page: string; state: "failed"; error: string }
  | { page: string; frame: string; state: "done"; review: ReviewResult };

const reviewSection = byId<HTMLElement>(document.getElementById("review"));
const reviewTitle = byId<HTMLElement>(document.getElementById("review-title"));
const reviewSummary = byId<HTMLElement>(
  document.getElementById("review-summary"),
);
const findings = byId<HTMLElement>(document.getElementById("findings"));
const reviewMore = byId<HTMLElement>(document.getElementById("review-more"));
const reviewLists = byId<HTMLElement>(document.getElementById("review-lists"));
const reviewChecked = byId<HTMLElement>(
  document.getElementById("review-checked"),
);
const reviewNotChecked = byId<HTMLElement>(
  document.getElementById("review-not-checked"),
);
const reviewWidths = byId<HTMLElement>(
  document.getElementById("review-widths"),
);
const reviewShots = byId<HTMLElement>(document.getElementById("review-shots"));
byId<HTMLButtonElement>(
  document.getElementById("review-hide"),
).addEventListener("click", () => (reviewSection.hidden = true));

const item = (text: string): HTMLLIElement => {
  const li = document.createElement("li");
  li.textContent = text;
  return li;
};
const span = (text: string): HTMLSpanElement => {
  const element = document.createElement("span");
  element.textContent = text;
  return element;
};

/**
 * One finding: its rule, its widths and source position, and what was
 * measured. With a source position it is a button that selects the element
 * in the frame; without one (the page as a whole) it is text.
 */
function drawFinding(finding: Finding, frame: string): HTMLLIElement {
  const li = document.createElement("li");
  const where = [
    `at ${finding.widths} px`,
    finding.file ? `${finding.file}:${finding.line}` : null,
    finding.usedAt ? `used at ${finding.usedAt.replace(/:\d+$/, "")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Class names written out at each assignment: Bascik scopes a class
  // name written as a literal there, not one passed in a variable.
  const rule = span(finding.message);
  rule.className = "finding-rule";
  const labels = span(findingLabels(finding));
  labels.className = "finding-labels";
  labels.dataset.testid = "studio-review-finding-labels";
  const widths = span(where);
  widths.className = "finding-where";
  const fact = span(
    finding.at && !finding.own
      ? `${finding.fact} (the position is its nearest ancestor's)`
      : finding.fact,
  );
  fact.className = "finding-fact";
  const parts = [rule, labels, widths, fact];
  const at = finding.at;
  if (at) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "finding";
    button.dataset.testid = "studio-review-finding";
    button.dataset.rule = finding.rule;
    button.title = "Select this element in the frame";
    button.append(...parts);
    button.addEventListener("click", () =>
      document.dispatchEvent(
        new CustomEvent("studio:select", { detail: { frame, at } }),
      ),
    );
    li.append(button);
  } else {
    const box = document.createElement("div");
    box.className = "finding";
    box.dataset.testid = "studio-review-finding";
    box.dataset.rule = finding.rule;
    box.append(...parts);
    li.append(box);
  }
  return li;
}

function drawReview(news: ReviewNews): void {
  reviewSection.hidden = false;
  reviewTitle.textContent = `Review of ${news.page}`;
  findings.replaceChildren();
  reviewMore.textContent = "";
  reviewLists.hidden = news.state !== "done";
  if (news.state === "running") {
    reviewSummary.textContent = `Reviewing ${news.page} at every width…`;
    return;
  }
  if (news.state === "failed") {
    reviewSummary.textContent = news.error;
    return;
  }
  const { review, frame } = news;
  reviewSummary.textContent = review.summary;
  findings.append(...review.findings.map((each) => drawFinding(each, frame)));
  if (review.more.count > 0) {
    reviewMore.textContent = `${review.more.count} more not listed: ${Object.entries(
      review.more.byRule,
    )
      .map(([rule, count]) => `${count} ${rule}`)
      .join(", ")}. Fix these and review again.`;
  }
  reviewChecked.replaceChildren(
    ...review.checked.map((each) => item(`${each.rule}: ${each.definition}`)),
  );
  reviewNotChecked.replaceChildren(...review.notChecked.map(item));
  reviewWidths.replaceChildren(
    ...review.widths.map((each) =>
      item(`${each.width}: ${each.why.join("; ")}`),
    ),
  );
  reviewShots.replaceChildren(
    ...review.screenshots.map((each) =>
      item(`${each.path}${each.cut ? ` (${each.cut})` : ""}`),
    ),
  );
}

document.addEventListener("studio:review", (event) =>
  drawReview((event as CustomEvent<ReviewNews>).detail),
);
