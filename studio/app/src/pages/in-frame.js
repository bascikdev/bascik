// The studio loads this into each page it draws in a frame. It lets the
// canvas select what is clicked, shows the selection, and reports a drag
// that reorders an element among its siblings. It talks only to the studio
// that served it, and does nothing in a page opened on its own.
//
// Plain JavaScript on purpose: the project's pages load it from the studio's
// address as a file, and the pages folder publishes .js files as they are.
(() => {
  const studio = new URL(document.currentScript.src).origin;
  if (window.parent === window) return;
  /** Typing in one text (typing-in-frame.js, loaded just before this). */
  const typing = window.bascikStudioTyping;
  delete window.bascikStudioTyping;

  const MARK = "data-bascik-at";
  // Two colors far apart, drawn side by side: on any page color one of the
  // two is 3:1 or more, so the outline always shows (WCAG technique C40, a
  // two-color indicator). Bascik's lime and a deep green until the canvas
  // sends the studio's own (--pick and --pick-edge, a theme's colors), as
  // six-digit hex only, since they go into a style.
  let LIME = "#d3ff8d";
  let GREEN = "#1f4a00";
  const HEX = /^#[0-9a-f]{6}$/i;
  const USE_MARK = "data-bascik-used-at";
  /** How far a press moves before it is a drag, in pixels of the screen: a
   * hand is as steady at any zoom of the canvas (clientX is the page's). */
  const DRAG_START = 5;
  const isDrag = (from, to) =>
    Math.hypot(to.screenX - from.screenX, to.screenY - from.screenY) >=
    DRAG_START;

  let design = true;
  /** How large the canvas draws the page. */
  let scale = 1;
  /** The selected element's mark and which attribute carries it; `element` is
   * the one chosen, when several draw it. */
  let selected = null;
  /** Counts what was chosen on this page. The canvas repeats the number with
   * what it says is selected: said of an earlier choice, it is not used. */
  let turn = 0;
  let hovered = null;
  /** Set while a drag is past its start: { element, target, where }. */
  let drag = null;
  /** What an agent just changed here: the marks, shown until `until`. */
  let flagged = null;
  /** The blocks a comparison lists as changed in this page: outlined
   * while the list is on show. */
  let marked = [];
  /** A drag ends with a click the page must not get as a selection. */
  let ignoreClick = false;
  /** Which words can be typed over, by mark (src/words.ts, Words), in the files
   * this page was drawn from: null until the canvas has said. */
  let words = null;
  /** Words to type in, asked for before that was said: { target, how }. */
  let asked = null;
  /** The mark of the words last chosen that cannot be typed here ("" for words
   * a script made), else null. */
  let refused = null;
  /** The text typed in last, in what is chosen: its mark, and which of the
   * elements with that mark it is, since each card draws its title. The canvas
   * keeps it while the page is loaded again. */
  let lastText = null;
  /** Set while words are typed on the page: { element, text, sentence, editor,
   * before }. */
  let editing = null;
  /** The one text in which words can be highlighted now. */
  let opened = null;
  /** (On a Mac, Ctrl+A goes to the start of the line.) */
  const IS_MAC = /Mac|iP(hone|ad|od)/.test(navigator.platform);
  /** Words typed in one go, at most: a paragraph, never a page. */
  const MAX_TEXT = 10000;

  const send = (message) =>
    window.parent.postMessage({ studio: true, ...message }, studio);

  /** The keys are not the chosen block's until one is chosen again
   * (studio-canvas.ts, "What the keys are for"). `scripted`: words a script
   * made were clicked, so clicking them again changes nothing. */
  const keysOff = (scripted = false) => send({ type: "keys-off", scripted });

  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483646;";
  const boxes = [];
  const boxAt = (index) => {
    // A box is used for one thing at a time: what it was last is forgotten.
    if (index < boxes.length) delete boxes[index].dataset.bascikStudio;
    while (boxes.length <= index) {
      const box = document.createElement("div");
      box.style.cssText = "position:absolute;box-sizing:border-box;";
      layer.append(box);
      boxes.push(box);
    }
    return boxes[index];
  };

  /** The component a root belongs to: its template file's name, as in
   * `src/components/book-card/book-card.html:3:1`, read from the root's own
   * mark. */
  const componentName = (root) =>
    (root.getAttribute(MARK) ?? "")
      .replace(/:\d+:\d+$/, "")
      .split("/")
      .pop()
      .replace(/\.html$/, "") || "component";

  /** The version of the file a mark names, as this page was drawn from it:
   * the file's hash as the studio's server writes one (src/source.ts,
   * textHash), or "", which no file has, when the page does not list the
   * file. Everything the canvas is told about an element carries it, and
   * every change made from it (lib/menu.ts, Drawn, states the rule). */
  const versionOf = (at) =>
    hashes[at.replace(/:\d+:\d+$/, "")]?.slice(0, 10) ?? "";
  const hashes = JSON.parse(
    document
      .querySelector("[data-bascik-source-hashes]")
      ?.getAttribute("data-bascik-source-hashes") ?? "{}",
  );

  /** Where the selected element is on this page, or null when it is not. The
   * canvas says every place the element has had, each with its version, since
   * the person's own changes move it on before each page is drawn again: the
   * one in the version this page was drawn from is its place here. */
  const here = (places) =>
    (Array.isArray(places) ? places : []).find(
      (each) =>
        typeof each?.at === "string" && each.version === versionOf(each.at),
    )?.at ?? null;

  /** The marks on an element and its ancestors, innermost first. */
  function marksFrom(target) {
    const found = [];
    for (let el = target; el && el.nodeType === 1; el = el.parentElement) {
      for (const attribute of [MARK, USE_MARK]) {
        const at = el.getAttribute(attribute);
        // A component's root carries two marks: where its tag is written,
        // named in the path after the component, and its own template's.
        const isUse = attribute === USE_MARK;
        if (at) {
          found.push({
            element: el,
            at,
            attribute,
            tag: isUse ? componentName(el) : el.localName,
          });
        }
      }
    }
    return found;
  }

  /** One click selects what the page itself wrote: an element of the page's
   * own file, such as a component's tag, not what is inside the component. */
  const shallow = (marks) =>
    marks.find((mark) => mark.at.startsWith("src/pages/"));

  const elementsOf = (mark) =>
    mark
      ? [
          ...document.querySelectorAll(
            `[${mark.attribute}="${CSS.escape(mark.at)}"]`,
          ),
        ]
      : [];

  /** A mark the canvas names, with the attribute that carries it here. */
  const markAt = (at) => ({
    at,
    attribute: document.querySelector(`[${USE_MARK}="${CSS.escape(at)}"]`)
      ? USE_MARK
      : MARK,
  });

  /** The chosen words that can be typed over show a text cursor, the
      cue that a second click types into them. Only in this frame's live
      page: nothing is written to the file. */
  let textCursor = null;
  /** What that was last worked out for: this is drawn many times a second. */
  let cursorFor = [];
  function showTextCursor() {
    const now = [design, words, chosen()];
    if (now.every((each, at) => each === cursorFor[at])) return;
    cursorFor = now;
    const typable = design ? (wordsOfChosen()?.element ?? null) : null;
    if (typable === textCursor) return;
    textCursor?.removeAttribute(TYPABLE);
    typable?.setAttribute(TYPABLE, "");
    textCursor = typable;
  }

  // The tag on what an agent changed: one small label, made once.
  const tag = document.createElement("div");
  tag.textContent = "AI";
  tag.dataset.bascikStudio = "changed-by-ai";
  tag.style.cssText = "display:none;";
  layer.append(tag);

  function draw() {
    document.documentElement.toggleAttribute(CHOOSING, design);
    showTextCursor();
    let used = 0;
    // What an agent changed: each element outlined, the first one tagged.
    // No animation; it goes after a few seconds, as the frame's "changed"
    // does. Shown with Click to edit on or off: it is news, not a tool.
    if (flagged && Date.now() >= flagged.until) flagged = null;
    let tagged = false;
    for (const at of marked) {
      for (const attribute of [USE_MARK, MARK]) {
        const elements = document.querySelectorAll(
          `[${attribute}="${CSS.escape(at)}"]`,
        );
        for (const element of elements) {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          const box = boxAt(used++);
          box.style.cssText =
            `position:absolute;box-sizing:border-box;left:${rect.left - 3}px;top:${rect.top - 3}px;` +
            `width:${rect.width + 6}px;height:${rect.height + 6}px;` +
            `outline:2px solid ${GREEN};box-shadow:0 0 0 2px ${LIME};border-radius:4px;`;
          box.dataset.bascikStudio = "compared";
        }
        if (elements.length > 0) break;
      }
    }
    if (flagged) {
      for (const at of flagged.marks) {
        for (const attribute of [USE_MARK, MARK]) {
          const elements = document.querySelectorAll(
            `[${attribute}="${CSS.escape(at)}"]`,
          );
          for (const element of elements) {
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) continue;
            const box = boxAt(used++);
            box.style.cssText =
              `position:absolute;box-sizing:border-box;left:${rect.left - 3}px;top:${rect.top - 3}px;` +
              `width:${rect.width + 6}px;height:${rect.height + 6}px;` +
              `outline:2px dashed ${GREEN};box-shadow:0 0 0 2px ${LIME};border-radius:4px;`;
            if (!tagged) {
              tagged = true;
              // Above the element's corner; inside it when it is at the top.
              // Drawn in the page, so it shrinks with the canvas's zoom: made
              // larger by as much, up to 3 times, so "AI" still reads.
              const k = Math.min(3, Math.max(1, 1 / scale));
              const tall = 22 * k;
              const top =
                rect.top - 3 >= tall + 2 ? rect.top - 5 - tall : rect.top + 3;
              tag.style.cssText =
                `position:absolute;left:${Math.max(0, rect.left - 3)}px;top:${top}px;` +
                `padding:0 ${6 * k}px;font:600 ${13 * k}px/${tall}px system-ui,sans-serif;` +
                `color:${GREEN};background:${LIME};box-shadow:0 0 0 1px ${GREEN};border-radius:4px;`;
            }
          }
          if (elements.length > 0) break;
        }
      }
    }
    if (!tagged) tag.style.cssText = "display:none;";
    const outline = (element, style) => {
      const rect = element.getBoundingClientRect();
      const box = boxAt(used++);
      box.style.cssText =
        `position:absolute;box-sizing:border-box;left:${rect.left}px;top:${rect.top}px;` +
        `width:${rect.width}px;height:${rect.height}px;${style}`;
    };
    if (design) {
      if (hovered && !drag) {
        outline(
          hovered,
          `outline:1px solid ${GREEN};outline-offset:-1px;box-shadow:inset 0 0 0 2px ${LIME};`,
        );
      }
      // Being typed into: a dashed edge with no fill, so the words read
      // clearly and the state shows. It alone: a block's words may be drawn in
      // each of its uses, and typing is in one.
      if (editing)
        outline(
          editing.element,
          `outline:2px dashed ${GREEN};outline-offset:2px;`,
        );
      else
        for (const element of elementsOf(selected))
          outline(
            element,
            `outline:2px solid ${GREEN};outline-offset:-2px;box-shadow:inset 0 0 0 4px ${LIME};`,
          );
      if (drag?.target) {
        const rect = drag.target.getBoundingClientRect();
        const box = boxAt(used++);
        const edge = drag.where === "before" ? "start" : "end";
        const line = `background:${LIME};box-shadow:0 0 0 1px ${GREEN};`;
        box.style.cssText = drag.across
          ? `position:absolute;top:${rect.top}px;height:${rect.height}px;width:3px;${line}` +
            `left:${(edge === "start" ? rect.left : rect.right) - 1.5}px;`
          : `position:absolute;left:${rect.left}px;width:${rect.width}px;height:3px;${line}` +
            `top:${(edge === "start" ? rect.top : rect.bottom) - 1.5}px;`;
      }
    }
    for (let index = used; index < boxes.length; index++) {
      boxes[index].style.cssText = "display:none;";
    }
  }

  // The page scrolls and reflows under the outlines, so they are redrawn
  // each frame while there is one to draw.
  function loop() {
    // One more draw as a flag runs out, so its outline goes.
    if (flagged || marked.length > 0 || tag.style.display !== "none") draw();
    else if (design && (selected || hovered || drag)) draw();
    requestAnimationFrame(loop);
  }

  function pick(target, deep, ask) {
    const marks = marksFrom(target);
    const mark = deep ? marks[0] : shallow(marks);
    if (mark) pickMark(mark, target, ask);
  }
  /** What is chosen, where it was chosen when several elements draw it. */
  const chosen = () =>
    selected?.element?.isConnected
      ? selected.element
      : (elementsOf(selected)[0] ?? null);

  /** Select a mark; `target` is what its path is read from, if anything.
   * `ask`: the number the canvas asked for it under, maybe a while ago. */
  function pickMark({ at, attribute }, target, ask) {
    selected = {
      at,
      attribute,
      element: target?.closest(`[${attribute}="${CSS.escape(at)}"]`),
    };
    refused = null;
    lastText = null;
    draw();
    send({
      type: "select",
      turn: ++turn,
      ask,
      at,
      version: versionOf(at),
      path: pathOf(target),
      ...about(),
    });
  }

  /** An element's path for the inspector, outermost first. `holdsPage`: it
   * is the page's main content, or has it inside. */
  const pathOf = (target) =>
    marksFrom(target)
      .map(({ at, tag, element }) => ({
        at,
        tag,
        version: versionOf(at),
        holdsPage: element.matches("main, :has(main)"),
      }))
      .reverse();

  /* ---- The page stays while it is in use ----
   * A page loads again after every save of a file it is drawn from, whoever
   * saved it. The rule: not while words are typed on it, nor between a press
   * and its release (a click, a drag). What is being done then is finished on
   * the page it was begun on, and carries that page's version (lib/menu.ts,
   * Drawn); the page loads again right after. A load already under way when
   * typing or a press begins is stopped, and made after it too. Nor until the
   * words it sent are saved: it would come back with the ones of before.
   * Only the page's own loads can be held (the live reload's, the ones the
   * canvas asks for). One forced from outside ends the typing: the canvas is
   * told the words (pagehide, below).
   *
   * And no press is lost as the page goes. The browser drops a press made after
   * the page is gone and before the next one is drawn, and tells nobody. So the
   * page asks the canvas first ("going"), which takes the frame's presses from
   * then on, and loads once it is told "go". While it is still there it is
   * handed them (takePress), stays for each, and loads after it. In use by the
   * time it is told, it says "staying" and gets them itself again.
   */
  let loading = false;
  let held = false;
  let pressed = false;
  /** The wait for the click of a press that ended. */
  let ending;
  /** Words sent that the canvas has not said are saved, or why not. */
  let saving = 0;
  /** The event the press began with, and whether it has moved since. */
  let pressedAt = null;
  let moved = false;
  /** How long a finger rests before it opens the menu, as on a phone. */
  const LONG_PRESS_MS = 500;
  /** The last press opened the menu: what else the browser makes of it (a
   * click, a drag, its own `contextmenu`) is not used. Not every browser says
   * that a click is a finger's, so it lasts until the next press or key. */
  let longPressed = false;
  const inUse = () =>
    editing !== null || asked !== null || pressed || saving > 0;
  /** The canvas has spoken: it is there to be asked. (A page of the site can
   * also show another one in a frame of its own.) */
  let hasCanvas = false;
  /** Whether the canvas was asked to take the presses, and has: "", "asked" or
   * "go". */
  let going = "";

  window.navigation?.addEventListener("navigate", (event) => {
    if (event.destination.sameDocument || event.downloadRequest !== null)
      return;
    if (design && inUse() && event.cancelable) {
      event.preventDefault();
      held = true;
    } else if (
      design &&
      hasCanvas &&
      going !== "go" &&
      event.navigationType === "reload" &&
      event.cancelable
    ) {
      event.preventDefault();
      if (going === "") send({ type: "going" });
      going = "asked";
    } else loading = true;
  });

  /** The canvas has the presses: load, or stay when one began before that. */
  function go() {
    if (going !== "asked") return;
    if (inUse()) return remain();
    going = "go";
    location.reload();
  }
  /** Load later, when what is being done is finished (settle). */
  function remain() {
    held = true;
    going = "";
    send({ type: "staying" });
  }

  /** A press the canvas took, when this page was about to load: the click it
   * would have been here, or the right click (`menu`). */
  function takePress({ x, y, detail, menu }) {
    longPressed = false;
    if (loading) stay();
    else if (going !== "") remain();
    // A second click opens the word itself: no `dblclick` is needed.
    document.elementFromPoint(x, y)?.dispatchEvent(
      new MouseEvent(menu ? "contextmenu" : "click", {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        detail,
      }),
    );
    settle();
  }

  /** Typing or a press begins: a load under way waits for its end. */
  function stay() {
    if (!loading) return;
    loading = false;
    window.stop();
    remain();
  }

  /** Typing or a press ended: load the page again if that was held. */
  function settle() {
    if (!held || inUse()) return;
    held = false;
    location.reload();
  }

  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!design || event.button !== 0) return;
      clearTimeout(ending);
      pressed = true;
      pressedAt = event;
      moved = false;
      stay();
      giveUp();
      if (isTyping(event.target)) return;
      // A press elsewhere keeps the words typed, and may highlight others: all
      // of the text it is in, or just beside.
      stopEditing();
      const { target, clientX: x, clientY: y } = event;
      highlightIn(textAround(besideText(target, { x, y }))?.element ?? null);
    },
    true,
  );
  // A press that moved highlights words or drags: it is never a click, and
  // it leaves no block to the keys. (A finger's tap is told from a scroll by
  // the browser, which allows it more.)
  window.addEventListener(
    "pointermove",
    (event) => {
      if (!pressed || moved || event.pointerType === "touch") return;
      moved = isDrag(pressedAt, event);
      if (moved) keysOff();
    },
    true,
  );
  /** After the click the release makes, which is part of the press. */
  const release = () => {
    clearTimeout(ending);
    ending = setTimeout(() => {
      pressed = false;
      moved = false;
      settle();
    }, 0);
  };
  for (const type of ["pointerup", "pointercancel"])
    window.addEventListener(type, release, true);

  /* ---- Typing on the page ----
   * The rules:
   * - What can be typed over is the server's to say (src/words.ts), for all
   *   the files this page is drawn from. The canvas asks as the page is drawn;
   *   what is asked for before it is said waits, and the keys do nothing then.
   * - A second click on chosen words puts the caret there; Enter, or "Type on
   *   the page" in the menu, at their end. A double click opens the word, three
   *   clicks all of the text, and words dragged over open as they are.
   * - A text is typed in as a whole, with its links, bold and components: what
   *   goes and where new words come is typing-in-frame.js's to say.
   * - The browser does the highlighting. It may highlight only in the text
   *   under the press or up to 8 pixels beside it on the screen, or the one
   *   being typed in (`user-select`), so words highlighted are always words to
   *   type over, never a block. A right click on them is the browser's: its
   *   menu cuts, copies and pastes words.
   * - A drag that ends with nothing highlighted did nothing: what was chosen
   *   stays so, no block gets the keys, and nothing is said.
   * - Highlighted words of a component or of a card's prop alone are typed in
   *   their own place, not in the text round them. Words that cannot be typed
   *   over say so, however they were highlighted. So do words that a script of
   *   the page writes: it would write over what is typed.
   * - Enter types again in the text that was, not only in one chosen itself:
   *   in a card's title, with the card chosen.
   * - Enter, Escape and a click elsewhere all keep the words: a change made by
   *   mistake is one Undo away, words thrown away are gone. The page sends
   *   them, and the canvas saves them as a "words" change, which writes only
   *   what is new. After Enter and Escape no key acts on the block.
   * - The words are saved over the element this page was drawn with, or
   *   refused: then the canvas says why, with the words, and loads the page
   *   again. Nothing is sent when the words did not change.
   * - The page is not loaded again until typing ends (above).
   */
  const OPEN = "data-bascik-studio-open";
  const EMPTY = "data-bascik-studio-empty";
  const CHOOSING = "data-bascik-studio-choosing";
  const TYPABLE = "data-bascik-studio-typable";
  const LINES = "data-bascik-studio-lines";
  const style = document.createElement("style");
  // White space typed is kept as spaces: Safari writes `&nbsp;` otherwise.
  // An image or a link would be dragged, not highlighted. The dashed edge
  // (draw) says what is typed in, not the browser's ring too.
  style.textContent = `
    [${CHOOSING}] { -webkit-user-select: none; user-select: none; }
    [${TYPABLE}] { cursor: text !important; }
    [${OPEN}], [${OPEN}] * {
      -webkit-user-select: text !important;
      user-select: text !important;
      -webkit-user-drag: none !important;
    }
    [${OPEN}][contenteditable], [${OPEN}] [contenteditable] {
      outline: none !important;
    }
    [${OPEN}] [${typing.OVER}][contenteditable] {
      background: Highlight !important;
      outline: 3px solid Highlight !important;
    }
    [${OPEN}="typing"] { white-space-collapse: preserve !important; }
    [${OPEN}] [contenteditable="false"] { white-space-collapse: collapse; }
    [${LINES}] { white-space-collapse: preserve-breaks; }
    [${LINES}] [${USE_MARK}] { white-space-collapse: collapse; }
    [${EMPTY}]:not([contenteditable])::before {
      content: "No words here";
      font-style: italic;
      outline: 1px dashed;
      outline-offset: 2px;
    }`;
  document.head.append(style);

  /** Let the browser highlight in this element only, or in none. */
  function highlightIn(element) {
    getSelection().removeAllRanges();
    opened?.removeAttribute(OPEN);
    opened = element;
    opened?.setAttribute(OPEN, "");
  }

  const isMarked = (element, at) =>
    element.getAttribute(MARK) === at || element.getAttribute(USE_MARK) === at;

  /** The tag that uses the component this element is written in, as the server
   * describes it, with its mark; null when that is not known. */
  function tagAround(element) {
    const file = fileOf(element.getAttribute(MARK));
    const root = element.closest(
      `[${USE_MARK}][${MARK}^="${CSS.escape(`${file}:`)}"]`,
    );
    const at = root?.getAttribute(USE_MARK);
    // A component that is another one's root is marked with that one's tag.
    return words[at]?.name === componentName(element)
      ? { at, ...words[at] }
      : null;
  }

  /** What the server says of the words an element draws: the element, the
   * mark they are saved under, the prop they are, and the elements among them
   * with the text round each. */
  function saidOf(element) {
    const at = element.getAttribute(MARK);
    const own = words?.[at];
    if (own?.kind === "words") return { element, at, ...own };
    if (own?.kind !== "prop" && own?.kind !== "slot") return null;
    const tag = tagAround(element);
    if (own.kind === "slot") {
      // A named slot shows the words of the element that fills it.
      const at = own.name === undefined ? tag?.at : tag?.slots?.[own.name];
      const { children, runs } = words[at] ?? {};
      return children ? { element, at, children, runs } : null;
    }
    return tag && !tag.passes.includes(own.name)
      ? { element, at: tag.at, prop: own.name, children: [] }
      : null;
  }

  /** The marks of elements whose words a script of the page wrote over since
   * this one ran (a count in a menu, say), be it with the same words. */
  const scripted = new Set();
  new MutationObserver((changes) => {
    for (const { target, removedNodes, oldValue } of changes) {
      const isText = target.nodeType === Node.TEXT_NODE;
      const element = isText ? target.parentElement : target;
      const at = element?.getAttribute?.(MARK);
      if (!at) continue;
      const gone = isText
        ? oldValue
        : [...removedNodes]
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.data)
            .join("");
      if (gone.trim() === "") continue;
      // What is typed here is not a script's.
      let each = element;
      while (each && !sentences.has(each)) each = each.parentElement;
      if (!each) scripted.add(at);
    }
  }).observe(document, {
    childList: true,
    characterData: true,
    characterDataOldValue: true,
    subtree: true,
  });

  /** What the file says a text holds, for typing-in-frame.js. An element that
   * a script may look for stays where it is, as a card's prop does, and so does
   * one that is empty in the file and not on the page: a script filled it. */
  const KINDS = {
    words: "part",
    tag: "component",
    script: "component",
    prop: "fixed",
  };
  const isFilled = (at) =>
    words[at]?.kind === "empty" &&
    elementsOf({ at, attribute: MARK }).some(
      (each) => each.childElementCount > 0 || each.textContent.trim() !== "",
    );
  const isKept = (at) =>
    words[at]?.whole === true || scripted.has(at) || isFilled(at);
  const inFile = ({ runs, children }) => ({
    runs,
    pieces: children.map((at) => {
      const kind = isKept(at) ? "fixed" : (KINDS[words[at]?.kind] ?? "object");
      return { at, kind, ...(kind === "part" && { text: inFile(words[at]) }) };
    }),
  });
  const forTyping = (text) => [
    text.element,
    text.prop === undefined ? inFile(text) : null,
    isMarked,
  ];

  /** The texts typed in on this page, as they were read when it still drew
   * what the file says. */
  const sentences = new WeakMap();
  function openText(text) {
    if (!sentences.has(text.element)) {
      const sentence = typing.open(...forTyping(text));
      if (sentence) sentences.set(text.element, sentence);
    }
    return sentences.get(text.element) ?? null;
  }

  /** The words an element draws, when they can be typed over. */
  function wordsIn(element) {
    if (scripted.has(element.getAttribute(MARK))) return null;
    const text = saidOf(element);
    return text && (sentences.has(element) || typing.fits(...forTyping(text)))
      ? text
      : null;
  }

  /** A link, bold or the like in a sentence. A component's root is not: its
   * words are in the component's own file. */
  function isInSentence(element) {
    const at = element.getAttribute(MARK);
    return (
      !element.hasAttribute(USE_MARK) &&
      words?.[at]?.kind === "words" &&
      element.parentElement !== null &&
      saidOf(element.parentElement)?.children.includes(at) === true
    );
  }

  /** One that is typed in as a part of the text round it. */
  const isPart = (element) =>
    isInSentence(element) && !isKept(element.getAttribute(MARK));

  /** The words at a place on the page: of the whole sentence, when what is
   * there is a link or bold in one. */
  function wordsAt(target) {
    let element = target;
    while (isPart(element)) element = element.parentElement;
    return wordsIn(element);
  }

  /** The outermost text round a place: the sentence, for a component in it. */
  function textAround(target) {
    let found = null;
    for (let each = target; each; each = each.parentElement)
      found = wordsIn(each) ?? found;
    return found;
  }

  /** What is under a press, or the nearest text beside it, typed in or not, up
   * to 8 pixels of the screen away: a hand is as steady at any zoom. */
  const BESIDE_PX = 8;
  const BESIDE = [2, -2, 4, -4, 6, -6, BESIDE_PX, -BESIDE_PX];
  function besideText(target, { x, y }) {
    const isText = (each) =>
      each !== null && (hasText(each) || textAround(each) !== null);
    if (isText(target)) return target;
    return (
      BESIDE.map((by) => document.elementFromPoint(x + by / scale, y)).find(
        isText,
      ) ?? target
    );
  }

  /** In the words being typed, not in a piece kept among them. */
  function isTyping(target) {
    if (!editing?.element.contains(target)) return false;
    for (let each = target; each !== editing.element; each = each.parentNode)
      if (editing.sentence.kept.has(each)) return false;
    return true;
  }

  /** The words of what is chosen, when it is a text itself. */
  function wordsOfChosen() {
    const element = chosen();
    return element && wordsAt(element);
  }

  /** How many texts of what is chosen can be typed over: it is "one", it
   * holds "some", or there are "none". */
  function textsOfChosen() {
    const element = chosen();
    if (!element) return "none";
    if (!words) return hasText(element) ? "one" : "none";
    if (wordsAt(element)) return "one";
    return [...element.querySelectorAll(`[${MARK}]`)].some(wordsIn)
      ? "some"
      : "none";
  }

  /** What Enter types in: the text typed in last, or what is chosen. */
  function textToType() {
    const element = chosen();
    const last =
      lastText &&
      elementsOf({ at: lastText.at, attribute: MARK })[lastText.nth];
    return last &&
      (element?.contains(last) || last.getAttribute(MARK) === selected.at)
      ? last
      : element;
  }

  /** The element is a piece of a sentence: there are words round it, or it is
   * all there is. (Two links side by side are two buttons, say.) */
  const isPiece = (element) => {
    const around = element.parentElement;
    if (!around) return false;
    return (
      hasText(around) ||
      (isInSentence(element) && around.childElementCount === 1)
    );
  };

  /** The element has words of its own. */
  const hasText = (element) =>
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== "",
    );

  /** A text that is empty until a script of the page fills it: what it says is
   * read out as it changes, or a script (Bascik writes them into the page)
   * looks for its id. */
  const isForScript = (element) =>
    element.matches("[role=status], [role=alert], [role=log], [aria-live]") ||
    (element.id !== "" &&
      [...document.scripts].some(({ text }) =>
        ['"', "'", "`", "#"].some((before) =>
          new RegExp(`${before}${CSS.escape(element.id)}(?![\\w-])`).test(text),
        ),
      ));

  /** The texts whose words the person took out, by their id, which stays when
   * the file changes. The canvas keeps them for when the page is drawn again. */
  let emptied = new Set();
  const emptiedKey = (element) => {
    const at = element.getAttribute(MARK);
    return element.id === "" ? at : `${fileOf(at)}#${element.id}`;
  };

  /** An empty element, or a link or bold without its words, with no place on
   * the page. */
  const isNowhere = (element) =>
    ["empty", "words"].includes(words?.[element.getAttribute(MARK)]?.kind) &&
    element.getBoundingClientRect().width === 0;

  /** A text left with no words keeps a place on the page, and says so. One that
   * waits for a script does not, unless the person took its words out: then it
   * could not be found to type in again. */
  function markEmpty() {
    for (const element of document.querySelectorAll(`[${MARK}]`)) {
      const others = [...element.querySelectorAll(":not(br)")];
      const text =
        element.textContent.trim() === "" &&
        (emptied.has(emptiedKey(element))
          ? others.every(isNowhere)
          : others.length === 0 && !isForScript(element)) &&
        wordsIn(element);
      element.toggleAttribute(
        EMPTY,
        Boolean(text) &&
          (text.prop === undefined ||
            tagAround(element).props.includes(text.prop)),
      );
    }
  }

  /** A place on the page, [node, offset], or the end of a text next to it:
   * Safari and Firefox can highlight past the text a drag began in. */
  function cutTo(element, [node, offset]) {
    if (element.contains(node)) return [node, offset];
    const all = document.createRange();
    all.selectNodeContents(element);
    return [
      element,
      all.comparePoint(node, offset) < 0 ? 0 : element.childNodes.length,
    ];
  }

  /** The place in the text at a point of the page, or null. A drag can end
   * outside the page: at its edge there. */
  function placeAt(element, point) {
    const { clientWidth, clientHeight } = document.documentElement;
    const x = Math.min(Math.max(point.x, 0), clientWidth - 1);
    const y = Math.min(Math.max(point.y, 0), clientHeight - 1);
    const at = document.caretPositionFromPoint?.(x, y);
    if (at) return cutTo(element, [at.offsetNode, at.offset]);
    const range = document.caretRangeFromPoint?.(x, y);
    return range && cutTo(element, [range.startContainer, range.startOffset]);
  }

  /** The highlight, from where it began to where it ended, cut to a text. */
  function highlightCut(element) {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection();
    return [
      cutTo(element, [anchorNode, anchorOffset]),
      cutTo(element, [focusNode, focusOffset]),
    ];
  }

  /** Whether letters or spaces are highlighted: beside a picture there are. */
  function isHighlighted() {
    const selection = getSelection();
    return !selection.isCollapsed && selection.getRangeAt(0).toString() !== "";
  }

  const textOf = (pieces) =>
    pieces
      .map((piece) =>
        typeof piece === "string" ? piece : textOf(piece.pieces ?? []),
      )
      .join("");

  /** The words of each text typed in, as this page was drawn with them. */
  const firstWords = new WeakMap();

  /** What is highlighted, as words of one text: { text, sentence, range }. In a
   * component or a card's prop when it is only words of that. Null when those
   * cannot be typed over. */
  function highlightedText(text) {
    const selection = getSelection();
    for (;;) {
      const sentence = openText(text);
      const found = typing.cut(sentence, selection.getRangeAt(0));
      if (!found) return null;
      const { range, inside } = found;
      if (!inside) return { text, sentence, range };
      const { startContainer, startOffset, endContainer, endOffset } = range;
      const inner = wordsAt(startContainer.parentElement);
      if (!inner || inner.element.contains(text.element)) return null;
      text = inner;
      selection.setBaseAndExtent(
        startContainer,
        startOffset,
        endContainer,
        endOffset,
      );
    }
  }

  /**
   * Type over words of the page. What is highlighted stays so; else `how`
   * says where: `at` a point (a click), `word` for the word there, `from` and
   * `at` for all between two points, `all` of the text, or its end. `choose`:
   * the element to choose once they open. False when the words there cannot be
   * typed over.
   */
  function startEditing(text, how = {}) {
    if (editing) return true;
    const selection = getSelection();
    // The browser may have highlighted more than the text it was meant for.
    const around = textAround(text.element);
    const ends = selection.isCollapsed ? null : highlightCut(around.element);
    if (opened !== around.element) highlightIn(around.element);
    if (ends) selection.setBaseAndExtent(...ends[0], ...ends[1]);
    const isBack = typing.isBackward();
    openText(around);
    const at = how.at && placeAt(text.element, how.at);
    if (selection.isCollapsed && at && how.word) {
      selection.collapse(...at);
      selection.modify("move", "forward", "character");
      selection.modify("move", "backward", "word");
      selection.modify("extend", "forward", "word");
    } else if (selection.isCollapsed && how.from) {
      const [from, to] = [how.from, how.at].map((point) =>
        placeAt(around.element, point),
      );
      if (from && to) selection.setBaseAndExtent(...from, ...to);
      // A drag beside the text, not over it.
      if (selection.isCollapsed) {
        highlightIn(null);
        return true;
      }
    }
    let over = null;
    if (!selection.isCollapsed && !how.all) {
      over = highlightedText(around);
      if (!over) return false;
      ({ text } = over);
    }
    const sentence = openText(text);
    const { element } = text;
    highlightIn(element);
    if (!sentence.asWritten) element.setAttribute(OPEN, "typing");
    element.removeAttribute(LINES);
    if (how.choose) pick(how.choose, false);
    const now = typing.piecesOf(sentence);
    if (!firstWords.has(element)) firstWords.set(element, textOf(now));
    refused = null;
    stay();
    const editor = typing.edit(sentence, {
      changed: draw,
      openPiece: typeInPiece,
    });
    editing = { element, text, sentence, editor, before: JSON.stringify(now) };
    if (over) editor.show(over.range, isBack);
    else if (how.all) editor.all(at);
    else editor.caret(at ?? undefined);
    element.addEventListener("keydown", editKey);
    element.addEventListener("keyup", ownKey);
    element.addEventListener("input", ownKey);
    element.addEventListener("blur", stopEditing);
    // A block's own words are drawn wherever the page uses it.
    const uses = elementsOf(markAt(text.at)).length;
    const own = { at: element.getAttribute(MARK), attribute: MARK };
    lastText = { at: own.at, nth: elementsOf(own).indexOf(element) };
    send({
      type: "editing",
      at: text.at,
      version: versionOf(text.at),
      on: true,
      uses,
      lastText,
    });
    draw();
    return true;
  }

  /** A press highlighted only words of a component in the text being typed in:
   * as from anywhere else, they are typed in their own place or refused. */
  function typeInPiece() {
    const { element } = editing;
    const ends = highlightCut(element);
    stopEditing();
    // (A space at their end that was not drawn is gone.)
    const [from, to] = ends.map(([node, offset]) => [
      node,
      Math.min(offset, node.length ?? node.childNodes.length),
    ]);
    getSelection().setBaseAndExtent(...from, ...to);
    typeAt(element, {});
  }

  /** Typing is done, and the words are kept. */
  function stopEditing() {
    if (!editing) return;
    const { element, text, sentence, editor, before } = editing;
    const { at, prop } = text;
    const { asWritten } = sentence;
    editing = null;
    element.removeEventListener("keydown", editKey);
    element.removeEventListener("keyup", ownKey);
    element.removeEventListener("input", ownKey);
    element.removeEventListener("blur", stopEditing);
    editor.end();
    const pieces = typing.piecesOf(sentence);
    highlightIn(null);
    // The lines typed are drawn until the page is drawn again.
    const isLined = !asWritten && textOf(pieces).includes("\n");
    element.toggleAttribute(LINES, isLined);
    // A component taken out, or a link or bold left with no words, which goes
    // with them: when it was chosen, the text it was in is now.
    const part = selected?.element;
    if (
      part &&
      (!part.isConnected ||
        (part !== element &&
          element.contains(part) &&
          isPart(part) &&
          part.textContent.trim() === ""))
    ) {
      pickMark(marksFrom(element)[0], element);
      keysOff();
    }
    if (JSON.stringify(pieces) !== before) {
      const typed = textOf(pieces);
      if (typed.length > MAX_TEXT) {
        // Too long to save here: the canvas says why, and the page shows the
        // words of before.
        send({ type: "text-too-long", at });
        held = true;
      } else {
        saving++;
        // What the file may hold: the words typed over, or, when the person
        // has undone those, the ones of before.
        const was = [firstWords.get(element), textOf(JSON.parse(before))];
        const isEmptied = typed.trim() === "";
        if (isEmptied) emptied.add(emptiedKey(element));
        send({
          type: "text",
          at,
          text: typed,
          pieces,
          from: JSON.parse(before),
          prop,
          asWritten,
          was,
          emptied: isEmptied ? emptiedKey(element) : undefined,
        });
      }
    }
    send({ type: "editing", at, on: false });
    markEmpty();
    draw();
    settle();
  }

  /** Type over the words there. Where none can be typed the canvas says why;
   * before it is known, that they are being opened. */
  function typeAt(target, how) {
    if (!words) {
      asked = { target, how };
      send({ type: "words-wanted" });
      return;
    }
    if (how?.from) target = besideText(target, how.from);
    // A drag can begin on an icon among the words, or in a component's.
    const text = wordsAt(target) ?? (how?.from ? textAround(target) : null);
    // Words dragged over: their block may not be chosen yet.
    const choose = how?.from && !isChosen(target) ? target : null;
    if (text ? !startEditing(text, { ...how, choose }) : hasText(target))
      refuse(target);
  }
  function refuse(target) {
    highlightIn(null);
    refused = target.getAttribute(MARK) ?? "";
    keysOff(refused === "");
    send({ type: "words-refused", at: refused });
  }
  /** What was asked for before is not wanted any more. */
  function giveUp() {
    if (!asked) return;
    asked = null;
    send({ type: "words-wanted", on: false });
  }

  /** Keys typed into the words are the person's, not the page's: the
      page's own shortcuts (/, j, arrows) never see them. */
  function ownKey(event) {
    event.stopPropagation();
  }

  function editKey(event) {
    event.stopPropagation();
    // Enter and Escape also choose among an input method's suggestions. (Safari
    // says only by the code 229 that the key was for that.)
    if (event.isComposing || event.keyCode === 229) return;
    const { editor } = editing;
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      stopEditing();
      send({ type: "to-panel" });
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Escape") {
      event.preventDefault();
      stopEditing();
    }
    // A space presses a button, and opens what a <summary> names: here it is
    // a space.
    if (event.key === " " && event.target.closest("button, summary")) {
      event.preventDefault();
      editor.type(" ");
    }
    const key = event.key.toLowerCase();
    // The browser leaves out a picture that the text begins or ends with.
    if (key === "a" && (IS_MAC ? event.metaKey : event.ctrlKey)) {
      event.preventDefault();
      editor.all();
    }
    // The browser changed nothing, so it has nothing to undo.
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      (key === "z" || key === "y")
    ) {
      event.preventDefault();
      if (key === "z" && !event.shiftKey) editor.undo();
      else editor.redo();
    }
  }

  /** The siblings an element can be dropped beside: marked like it, from
   * the same file. */
  const fileOf = (at) =>
    at.slice(0, at.lastIndexOf(":", at.lastIndexOf(":") - 1));

  function siblingMark(element) {
    const file = fileOf(selected.at);
    return [USE_MARK, MARK]
      .map((attribute) => element.getAttribute(attribute))
      .find((at) => at && fileOf(at) === file);
  }

  function siblingsOf(element) {
    return [...element.parentElement.children].filter(
      (other) => other !== element && siblingMark(other),
    );
  }

  /**
   * Where the selected element sits among the siblings it can move past
   * (marked like it, from its file): across a row or down a column, and
   * whether it is first or last. The inspector and the context menu name
   * their move controls from it ("Move left" in a row, "Move up" in a
   * column). Null when it is drawn more than once or not at all.
   */
  function placeOf() {
    const drawn = elementsOf(selected);
    if (drawn.length !== 1 || !drawn[0].parentElement) return null;
    const [element] = drawn;
    const row = [...element.parentElement.children].filter(
      (each) => each === element || siblingMark(each),
    );
    const index = row.indexOf(element);
    const beside = row[index - 1] ?? row[index + 1];
    let axis = "column";
    if (beside) {
      const a = element.getBoundingClientRect();
      const b = beside.getBoundingClientRect();
      // Side by side: their vertical spans overlap by more than half the
      // shorter one, and they start at different x.
      const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlap > Math.min(a.height, b.height) / 2 && a.left !== b.left) {
        axis =
          getComputedStyle(element.parentElement).direction === "rtl"
            ? "row-rtl"
            : "row";
      }
    }
    return { axis, first: index === 0, last: index === row.length - 1 };
  }

  /** A component's own root mark, for a selected tag: where "Edit inside" goes. */
  const innerOf = () =>
    selected?.attribute === USE_MARK
      ? (elementsOf(selected)[0]?.getAttribute(MARK) ?? null)
      : null;

  /** What the canvas is told about the selection besides its mark. */
  const about = () => ({
    place: placeOf(),
    inner: innerOf(),
    texts: textsOfChosen(),
  });

  /** Tell the canvas the selected element's path as this page draws it now. */
  function tellPath() {
    const element = chosen();
    if (!element) return;
    send({
      type: "path",
      at: selected.at,
      version: versionOf(selected.at),
      path: pathOf(element),
      ...about(),
    });
  }

  function dragOver(event) {
    if (!selected) return;
    const { element } = drag;
    const siblings = siblingsOf(element);
    let best = null;
    let bestDistance = Infinity;
    for (const sibling of siblings) {
      const rect = sibling.getBoundingClientRect();
      const dx = Math.max(
        rect.left - event.clientX,
        0,
        event.clientX - rect.right,
      );
      const dy = Math.max(
        rect.top - event.clientY,
        0,
        event.clientY - rect.bottom,
      );
      const distance = Math.hypot(dx, dy);
      if (distance < bestDistance) {
        best = sibling;
        bestDistance = distance;
      }
    }
    drag.target = best;
    if (!best) return;
    const rect = best.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    // Siblings side by side are ordered across; otherwise down the page.
    drag.across =
      Math.abs(rect.top - own.top) < Math.min(rect.height, own.height) / 2 &&
      rect.left !== own.left;
    const before = drag.across
      ? event.clientX < rect.left + rect.width / 2
      : event.clientY < rect.top + rect.height / 2;
    drag.where = before ? "before" : "after";
  }

  /** Which click of a double click this press is. */
  let clicks = 1;
  window.addEventListener(
    "mousedown",
    (event) => (clicks = event.detail),
    true,
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      clicks = 1;
      if (!design || event.button !== 0) return;
      // In the words being typed, the pointer moves the caret.
      if (editing) return;
      // Only an element drawn once can be dragged: the template of a
      // component drawn several times has no one place on the page. A link or
      // bold in a sentence is not dragged: the words from it on are meant.
      const [only, ...others] = elementsOf(selected);
      const isMovable =
        others.length === 0 && only?.contains(event.target) && !isPiece(only);
      const move = (now) => {
        // The second press of a double click highlights by the word.
        if (!isMovable || longPressed || clicks > 1) return;
        if (!drag && !isDrag(event, now)) return;
        // Inside its outline nothing moves: words there may be highlighted.
        // Nor just beside it, where a drag over them may begin or end too.
        const { left, right, top, bottom } = only.getBoundingClientRect();
        const { clientX: x, clientY: y } = now;
        const by = BESIDE_PX / scale;
        if (
          x >= left - by &&
          x <= right + by &&
          y >= top - by &&
          y <= bottom + by
        ) {
          if (drag) drag.target = null;
          return;
        }
        highlightIn(null);
        drag ??= {
          element: only,
          target: null,
          where: "before",
          across: false,
        };
        dragOver(now);
      };
      // `drop` is false when the browser took the pointer away (a touch
      // scroll, for one): the drag is abandoned and nothing is moved.
      const finish = (drop, up) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", end, true);
        window.removeEventListener("pointercancel", cancel, true);
        if (!drag) {
          if (drop && moved) draggedOver(event, up);
          return;
        }
        const { target, where } = drag;
        drag = null;
        ignoreClick = true;
        setTimeout(() => (ignoreClick = false), 0);
        if (drop && target && selected) {
          send({
            type: "move",
            at: selected.at,
            version: versionOf(selected.at),
            target: siblingMark(target),
            where,
          });
        }
        draw();
      };
      const end = (up) => finish(true, up);
      const cancel = () => finish(false);
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", end, true);
      window.addEventListener("pointercancel", cancel, true);
    },
    true,
  );

  /** A drag from a press to its release: type over what is highlighted, or say
   * why not. Where the browser highlights nothing (begun beside a text, or on
   * words that cannot be typed) it is what lies between the two in the text
   * where it began. Nothing there: nothing happened. */
  function draggedOver({ target, clientX, clientY }, up) {
    const from = { x: clientX, y: clientY };
    const at = { x: up.clientX, y: up.clientY };
    const near = besideText(target, from);
    const around = textAround(near)?.element ?? near;
    if (isHighlighted() || wordsBetween(around, from, at))
      typeAt(target, { from, at });
    else highlightIn(null);
  }
  /** Whether there are words of this element between two points of the page. */
  function wordsBetween(element, ...points) {
    const [first, last] = points.map((point) => placeAt(element, point));
    if (!first || !last) return false;
    const range = document.createRange();
    range.setStart(...first);
    range.setEnd(...last);
    // (An end set before the start takes the start with it.)
    if (range.collapsed) range.setEnd(...first);
    return range.toString().trim() !== "";
  }

  /** What a click here would choose is chosen, or what is right here is. */
  function isChosen(target) {
    const marks = marksFrom(target);
    return (
      chosen()?.contains(target) &&
      [marks[0], shallow(marks)].some((mark) => mark?.at === selected.at)
    );
  }

  /** Select what was clicked. The keys are not the block's when the words
   * there are a script's: they were meant. */
  function choose(target) {
    pick(target, false);
    if (!hasText(target) || target.hasAttribute(MARK)) return;
    refused = "";
    keysOff(true);
  }

  // In design mode a click selects, and the page does not get it: a link is
  // not followed and a form is not sent.
  for (const type of ["click", "dblclick"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!design) return;
        event.preventDefault();
        event.stopPropagation();
        const { target, detail } = event;
        // A click in the words being typed places the caret or highlights a
        // word, which the browser has done. A double click's word is chosen,
        // as it is when its first click did not open them.
        const at = { x: event.clientX, y: event.clientY };
        if (isTyping(target)) {
          if (type === "click" && detail > 2)
            editing.editor.all(placeAt(editing.element, at));
          const [mark] = marksFrom(target);
          if (type === "click" && detail === 2 && mark?.at !== selected?.at) {
            pickMark(mark, target);
            keysOff();
          }
          return;
        }
        if (type === "dblclick" || ignoreClick || moved || longPressed) return;
        if (detail > 1) {
          // Meant for words, or for what is inside a component.
          pick(target, true);
          keysOff();
          typeAt(target, detail === 2 ? { at, word: true } : { at, all: true });
          return;
        }
        // A hand not quite still can highlight a letter: it is still a click.
        highlightIn(null);
        if (isChosen(target) && (hasText(target) || wordsAt(target))) {
          // Chosen again too: the panel shows its file as it is now.
          pickMark(selected, target);
          keysOff();
          typeAt(target, { at });
        } else choose(target);
      },
      true,
    );
  }
  // The browser's own drag of an image, a link or selected text would take
  // the pointer from a reorder.
  window.addEventListener(
    "dragstart",
    (event) => {
      if (design) event.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "submit",
    (event) => {
      if (design) event.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "mousemove",
    (event) => {
      // Released where the page could not hear it.
      if (pressed && event.buttons === 0) release();
      hovered = design
        ? (shallow(marksFrom(event.target))?.element ?? null)
        : null;
    },
    true,
  );
  document.addEventListener("mouseleave", () => {
    hovered = null;
    draw();
  });

  // Every zoom gesture over a frame zooms the canvas, never the browser's
  // page (which would push the studio's toolbar and panel out of the
  // window): Ctrl or Cmd with the wheel (a trackpad pinch in Chrome, Edge
  // and Firefox), Safari's pinch (gesture events), and Ctrl or Cmd with
  // + - 0. The canvas is told and zooms itself; with Select off too.
  window.addEventListener(
    "wheel",
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      send({
        type: "zoom",
        x: event.clientX,
        y: event.clientY,
        deltaY: event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY,
      });
    },
    { passive: false, capture: true },
  );
  let pinchFrom = 1;
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    window.addEventListener(
      type,
      (event) => {
        event.preventDefault();
        if (type === "gesturestart") pinchFrom = 1;
        if (type !== "gesturechange") return;
        send({
          type: "pinch",
          x: event.clientX,
          y: event.clientY,
          by: event.scale / pinchFrom,
        });
        pinchFrom = event.scale;
      },
      { passive: false, capture: true },
    );
  }
  /**
   * The menu bar's shortcuts (Undo, Redo, the copy, Delete) pressed in the
   * page with Select on, not while words are typed on it and not in one of
   * the page's own text fields: the studio runs them by its own rules
   * (lib/menu.ts, commandForKey), so they act on the selection as they do
   * outside the frame, or not at all (studio-canvas.ts, "What the keys are
   * for").
   */
  const TEXT_FIELD = "textarea, input:not([type=color], [type=checkbox])";
  const inField = ({ target }) =>
    target.matches?.(TEXT_FIELD) || target.isContentEditable;

  /** While words are being opened the keys wait with them: none is for a
   * block, and none is kept to be typed. Escape gives up; so does Tab, which
   * goes on, as the Ctrl and Cmd keys do. */
  function waitingKey({ key, ctrlKey, metaKey }) {
    if (!asked || ctrlKey || metaKey) return false;
    if (key === "Escape" || key === "Tab") giveUp();
    settle();
    return key !== "Tab";
  }

  /** The keys for what is chosen, but for the menu bar's: Enter types in its
   * words, a letter says so, Escape chooses nothing and Tab goes to its
   * settings in the panel, past the other pages on the canvas. What holds
   * several texts says how to choose one. Words that cannot be typed over say
   * so again, chosen or only dragged over. */
  function chosenKey(event) {
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
    if (!design || ctrlKey || metaKey || altKey || inField(event)) return false;
    const isTyped = key === "Enter" || (key.length === 1 && key !== " ");
    const deletes = key === "Delete" || key === "Backspace";
    if (refused !== null && (isTyped || (deletes && !selected))) {
      send({ type: "words-refused", at: refused, again: true });
      return true;
    }
    if (!selected && !(refused !== null && key === "Escape")) return false;
    if (key === "Tab" && !shiftKey) send({ type: "to-panel" });
    else if (key === "Escape") {
      refused = null;
      send({ type: "choose-none" });
    } else if (isTyped) {
      const text = textToType();
      const texts = words && text && wordsAt(text) ? "one" : textsOfChosen();
      if (texts === "none") return false;
      else if (texts === "one" && key === "Enter") typeAt(text);
      else {
        keysOff();
        send({ type: "press-enter", texts });
      }
    } else return false;
    return true;
  }

  function menuKey(event) {
    if (!design || inField(event)) return false;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const named = mod
      ? key === "z" || key === "y" || key === "d"
      : !event.shiftKey && (key === "Delete" || key === "Backspace");
    if (!named || event.altKey) return false;
    send({
      type: "menu-key",
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    });
    return true;
  }
  window.addEventListener(
    "keydown",
    (event) => {
      if (waitingKey(event) || chosenKey(event) || menuKey(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (!event.ctrlKey && !event.metaKey) return;
      // Words being typed are kept first, as a click elsewhere would.
      if (event.key.toLowerCase() === "s") stopEditing();
      // Ctrl or Cmd with S saves the studio's open file, as it does
      // outside a frame; the browser's "save page" never opens over a page.
      if (event.key.toLowerCase() === "s" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        send({ type: "save-key" });
        return;
      }
      if (!["=", "+", "-", "_", "0"].includes(event.key)) return;
      event.preventDefault();
      send({ type: "zoom-key", key: event.key });
    },
    true,
  );

  /** True when a key is pressed to write: the studio's rule (lib/keys.ts). */
  function writes({ key, ctrlKey, metaKey, target }) {
    if (ctrlKey || metaKey) return key.toLowerCase() === "a";
    if ([" ", "Home", "End"].includes(key))
      return !target.closest("button, summary");
    return key.length === 1;
  }

  // Typing anywhere on the page, its own fields too: the keys are text. A
  // letter pressed where nothing takes it raises no input, so keys count.
  for (const type of ["keydown", "input"])
    window.addEventListener(
      type,
      (event) => {
        if (editing || asked || !event.isTrusted) return;
        if (type === "input" || writes(event)) keysOff();
      },
      true,
    );

  /** Select what is under the pointer, as a click does, and ask the canvas for
   * its menu there. False when nothing there is the page's own. */
  function openMenu({ target, clientX: x, clientY: y }) {
    const mark = shallow(marksFrom(target));
    if (!mark) return false;
    choose(target);
    send({ type: "menu", at: mark.at, x, y });
    return true;
  }

  /** The wait for a finger that rests (below). */
  let resting;

  // With Select on, a right click opens the menu. On the words being typed it
  // is the browser's own.
  window.addEventListener(
    "contextmenu",
    (event) => {
      if (!design) return;
      clearTimeout(resting);
      if (editing?.element.contains(event.target)) return;
      if (longPressed || openMenu(event)) event.preventDefault();
    },
    true,
  );

  // So does a finger that rests. Browsers differ: Chrome on Android sends
  // `contextmenu` for it, Safari on an iPhone and Chrome on Linux never do. So
  // it is timed here, and a `contextmenu` for the same press is not a second.
  window.addEventListener(
    "pointerdown",
    (event) => {
      clearTimeout(resting);
      longPressed = false;
      // Two fingers zoom. In the words being typed, a finger highlights.
      if (!design || event.pointerType !== "touch" || !event.isPrimary) return;
      if (editing?.element.contains(event.target)) return;
      const rested = () => (longPressed = openMenu(event));
      resting = setTimeout(rested, LONG_PRESS_MS);
    },
    true,
  );
  window.addEventListener("keydown", () => (longPressed = false), true);
  // A finger that swipes what the page itself moves (a carousel, a map) is not
  // taken for a scroll, so no `pointercancel` says that it does not rest.
  window.addEventListener(
    "pointermove",
    (event) => {
      if (pressedAt && isDrag(pressedAt, event)) clearTimeout(resting);
    },
    true,
  );
  for (const type of ["pointerup", "pointercancel"])
    window.addEventListener(type, () => clearTimeout(resting), true);

  /** What a color preview set: [element, property, value and priority
   * the element's own style had for it before]. */
  let previewed = [];

  /**
   * Show a color being picked, before it is saved. The rules:
   * - It lives only in this page's DOM, as the property set on the elements
   *   themselves; the studio writes a color to a file only on commit, and
   *   then into the component's scoped CSS or the token, never a style
   *   attribute. A reload (every save ends in one) starts from the file.
   * - Which elements: those the edited rule styles. For an element inside a
   *   component, every element with the same source mark (each use of the
   *   component draws one); for a variant, the roots of that component that
   *   pick the variant; for a token, the root element, where the page's own
   *   :root declaration is overridden so every var() follows.
   * - Each message replaces the preview before it, and one without a value
   *   only clears: the page never keeps a value that was not saved.
   * - Only a short plain value on a property name is taken (a color, a
   *   length, a number, a token): letters, digits, spaces and .%#(),/+*-,
   *   never url( or image(. With no quote and no colon a value cannot name
   *   a resource, so a preview loads nothing and sets one declaration.
   */
  function preview(message) {
    for (const [element, property, value, priority] of previewed) {
      if (value === "") element.style.removeProperty(property);
      else element.style.setProperty(property, value, priority);
      if (element.getAttribute("style") === "")
        element.removeAttribute("style");
    }
    previewed = [];
    const { property, value, at, variant } = message;
    if (
      typeof property !== "string" ||
      !/^(--[\w-]+|[a-z][a-z-]*)$/.test(property) ||
      typeof value !== "string" ||
      // A color, or a short plain value being stepped (a length, a
      // number, a token): no quotes, no colons and no url(), so a preview
      // loads nothing and holds one declaration.
      !/^[-\w\s.%#(),/+*]{1,200}$/.test(value) ||
      /url\(|image\(/i.test(value)
    )
      return;
    let elements = [];
    if (property.startsWith("--")) elements = [document.documentElement];
    else if (typeof at !== "string") return;
    else if (typeof variant === "string") {
      // `at` is where the tag is written; its root's own mark is the
      // component's, shared by every use of it.
      const own = document
        .querySelector(`[${USE_MARK}="${CSS.escape(at)}"]`)
        ?.getAttribute(MARK);
      if (own) {
        elements = document.querySelectorAll(
          `[${MARK}="${CSS.escape(own)}"][data-variant="${CSS.escape(variant)}"]`,
        );
      }
    } else elements = elementsOf({ at, attribute: MARK });
    for (const element of elements) {
      previewed.push([
        element,
        property,
        element.style.getPropertyValue(property),
        element.style.getPropertyPriority(property),
      ]);
      element.style.setProperty(property, value);
    }
  }

  // The page is going away. Words half typed (its load could not be held)
  // are not finished, so they are not saved: the canvas shows them to copy.
  // Then it is told the page left, so no click reaches the next page before
  // this script runs in it.
  addEventListener("pagehide", () => {
    if (editing) {
      const pieces = typing.piecesOf(editing.sentence);
      const isNew = JSON.stringify(pieces) !== editing.before;
      send({ type: "typing-interrupted", text: isNew ? textOf(pieces) : "" });
    }
    send({ type: "leaving" });
  });

  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== studio ||
      !event.data?.studio
    )
      return;
    hasCanvas = true;
    const message = event.data;
    const at = here(message.places);
    if (message.type === "select") {
      // Said of what was chosen before the last choice here.
      if (message.turn < turn) return;
      // Drawn from a version the element was not selected in (someone else
      // changed the file): nothing is outlined, rather than another element.
      if (at !== (selected?.at ?? null)) {
        stopEditing();
        selected = at === null ? null : markAt(at);
        lastText = message.lastText ?? null;
        refused = null;
      }
      tellPath();
    } else if (message.type === "words") {
      // Null when the studio could not say.
      words = message.words;
      emptied = new Set(message.emptied);
      markEmpty();
      const was = asked;
      asked = null;
      if (words && was?.target.isConnected) typeAt(was.target, was.how);
      tellPath();
      settle();
    } else if (message.type === "changed") {
      // What an agent just changed, and for how long to show it (the
      // canvas counts the time, so a frame that reloads shows the rest).
      const marks = Array.isArray(message.marks)
        ? message.marks.filter((each) => typeof each === "string").slice(0, 24)
        : [];
      const ms = Number(message.ms);
      flagged =
        marks.length > 0 && ms > 0
          ? {
              marks,
              until: Date.now() + Math.min(ms, 10_000),
            }
          : null;
      draw();
    } else if (message.type === "scale") {
      if (message.scale > 0) scale = message.scale;
    } else if (message.type === "marked") {
      marked = Array.isArray(message.marks)
        ? message.marks.filter((each) => typeof each === "string").slice(0, 200)
        : [];
      draw();
    } else if (
      (message.type === "edit-text" || message.type === "enter") &&
      at === null
    ) {
      send({ type: "changed-since" });
    } else if (message.type === "edit-text") {
      typeAt(textToType());
    } else if (message.type === "pick" && typeof message.at === "string") {
      // An element named by a list (a review's findings, a comparison): the
      // canvas selects what this page shows there, at this page's version.
      const mark = markAt(message.at);
      pickMark(mark, elementsOf(mark)[0], message.ask);
    } else if (message.type === "enter") {
      // Into a component: select its own root, as a double click would.
      const tag = document.querySelector(`[${USE_MARK}="${CSS.escape(at)}"]`);
      if (tag) pick(tag, true, message.ask);
    } else if (message.type === "go") {
      go();
    } else if (message.type === "press") {
      if (design) takePress(message);
    } else if (message.type === "saved") {
      saving = Math.max(0, saving - 1);
      settle();
    } else if (message.type === "reload") {
      saving = 0;
      location.reload();
    } else if (message.type === "preview") {
      preview(message);
    } else if (message.type === "unhover") {
      hovered = null;
    } else if (message.type === "design") {
      design = message.on === true;
      if (!design) {
        stopEditing();
        giveUp();
        highlightIn(null);
      }
      hovered = null;
    } else if (message.type === "colors") {
      if (HEX.test(message.fill) && HEX.test(message.edge)) {
        LIME = message.fill;
        GREEN = message.edge;
      }
    }
    draw();
  });

  const start = () => {
    document.body.append(layer);
    requestAnimationFrame(loop);
    // The files it is drawn from, each with the version it was then.
    const files = Object.keys(hashes).map((file) => [
      file,
      versionOf(`${file}:1:1`),
    ]);
    send({ type: "ready", pathname: location.pathname, files });
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
