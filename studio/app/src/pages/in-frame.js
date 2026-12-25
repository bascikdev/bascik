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
  /** The selected element's mark and which attribute carries it. */
  let selected = null;
  let hovered = null;
  /** Set while a drag is past its start: { element, target, where }. */
  let drag = null;
  /** What an agent just changed here: the marks, shown until `until`,
   * and the canvas's zoom then, so the tag is drawn at a readable size. */
  let flagged = null;
  /** The blocks a comparison lists as changed in this page: outlined
   * while the list is on show. */
  let marked = [];
  /** A drag ends with a click the page must not get as a selection. */
  let ignoreClick = false;
  /** The mark of the selected element when its text can be typed over in
   * place (the canvas says so, from the server's rule: an element that
   * holds only text the studio can write back), else null. */
  let editableAt = null;
  /** Set while text is typed in place: { element, at, before }. */
  let editing = null;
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

  /** The element whose text can be typed over shows a text cursor, the
      cue that a second click types into it. Only in this frame's live
      page: nothing is written to the file. */
  let textCursor = null;
  function showTextCursor() {
    const typable = design ? editableElement() : null;
    if (typable === textCursor) return;
    textCursor?.style.removeProperty("cursor");
    typable?.style.setProperty("cursor", "text");
    textCursor = typable;
  }

  // The tag on what an agent changed: one small label, made once.
  const tag = document.createElement("div");
  tag.textContent = "AI";
  tag.dataset.bascikStudio = "changed-by-ai";
  tag.style.cssText = "display:none;";
  layer.append(tag);

  function draw() {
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
              const k = flagged.grow;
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
      for (const element of elementsOf(selected)) {
        // Being typed into: a dashed edge with no fill, so the words read
        // clearly and the state shows.
        outline(
          element,
          editing?.element === element
            ? `outline:2px dashed ${GREEN};outline-offset:2px;`
            : `outline:2px solid ${GREEN};outline-offset:-2px;box-shadow:inset 0 0 0 4px ${LIME};`,
        );
      }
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

  /** Select a mark; `target` is what its path is read from, if anything.
   * `ask`: the number the canvas asked for it under, maybe a while ago. */
  function pickMark({ at, attribute }, target, ask) {
    selected = { at, attribute };
    draw();
    send({
      type: "select",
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
   * typing or a press begins is stopped, and made after it too.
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
  /** The event the press began with, and whether it has moved since. */
  let pressedAt = null;
  let moved = false;
  /** How long a finger rests before it opens the menu, as on a phone. */
  const LONG_PRESS_MS = 500;
  /** The last press opened the menu: what else the browser makes of it (a
   * click, a drag, its own `contextmenu`) is not used. Not every browser says
   * that a click is a finger's, so it lasts until the next press or key. */
  let longPressed = false;
  const inUse = () => editing !== null || pressed;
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
    const target = document.elementFromPoint(x, y);
    const clicks = detail === 2 ? ["click", "dblclick"] : ["click"];
    for (const type of menu ? ["contextmenu"] : clicks)
      target?.dispatchEvent(
        new MouseEvent(type, {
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
      pressed = true;
      pressedAt = event;
      moved = false;
      stay();
      // A press on an image, or on a button whose words cannot be highlighted,
      // leaves an old highlight in place: it is not this press's.
      if (!event.shiftKey && !editing?.element.contains(event.target))
        getSelection().removeAllRanges();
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
  const release = () =>
    setTimeout(() => {
      pressed = false;
      moved = false;
      settle();
    }, 0);
  for (const type of ["pointerup", "pointercancel"])
    window.addEventListener(type, release, true);

  /* ---- Typing on the page ----
   * The rules:
   * - Only the selected element, only when the canvas said its text is
   *   editable, and only when it is drawn once on this page (the text of a
   *   component's template, drawn at each use, is changed in the inspector,
   *   where the panel says every use changes).
   * - A click on it once it is selected (or "Edit text" in its menu) puts
   *   the caret where the click was. The browser types plain text only
   *   (contenteditable="plaintext-only"): no markup, no pasted styles.
   * - Enter or a click elsewhere keeps the words: the page sends them and
   *   the canvas saves them to the file as a "text" change, which writes
   *   only the words, escaped. Escape puts back the words from before
   *   and selects the element, as a click on it does.
   * - The words are saved over the element this page was drawn with, or
   *   refused: then the canvas says why, with the words, and loads the page
   *   again.
   * - After Enter and after Escape, no key acts on the element.
   * - Nothing typed is sent when the words did not change.
   * - The page is not loaded again until typing ends (above).
   */
  const editableElement = () =>
    selected && editableAt === selected.at ? wordsElement() : null;

  /** The one element that draws the selected element's words, else null. A
   * component that draws more than the words in its tag (a card, with its
   * title) is not one: all it draws would be saved as those words. */
  function wordsElement() {
    const [only, ...others] = elementsOf(selected);
    if (!only || others.length > 0) return null;
    return selected.attribute === USE_MARK && only.children.length > 0
      ? null
      : only;
  }

  function startEditing(element, x, y) {
    if (editing) return;
    editing = { element, at: selected.at, before: element.textContent };
    stay();
    element.setAttribute("contenteditable", "plaintext-only");
    element.focus({ preventScroll: true });
    const range = x === undefined ? null : document.caretRangeFromPoint?.(x, y);
    const selection = getSelection();
    selection.removeAllRanges();
    if (range && element.contains(range.startContainer)) {
      selection.addRange(range);
    } else {
      const end = document.createRange();
      end.selectNodeContents(element);
      end.collapse(false);
      selection.addRange(end);
    }
    element.addEventListener("keydown", editKey);
    element.addEventListener("keyup", ownKey);
    element.addEventListener("input", ownKey);
    element.addEventListener("blur", keepEdit);
    send({
      type: "editing",
      at: editing.at,
      version: versionOf(editing.at),
      on: true,
    });
  }

  function stopEditing(keep) {
    if (!editing) return;
    const { element, at, before } = editing;
    editing = null;
    element.removeEventListener("keydown", editKey);
    element.removeEventListener("keyup", ownKey);
    element.removeEventListener("input", ownKey);
    element.removeEventListener("blur", keepEdit);
    element.removeAttribute("contenteditable");
    const words = element.textContent ?? "";
    if (!keep) {
      element.textContent = before;
    } else if (words.length > MAX_TEXT) {
      // Too long to save here: the old words come back, and the canvas
      // says why.
      element.textContent = before;
      send({ type: "text-too-long", at });
    } else if (words !== before) {
      send({ type: "text", at, text: words });
    }
    send({ type: "editing", at, on: false });
    if (!keep) {
      pickMark(selected, element);
      keysOff();
    }
    draw();
    settle();
  }
  const keepEdit = () => stopEditing(true);

  /** Keys typed into the words are the person's, not the page's: the
      page's own shortcuts (/, j, arrows) never see them. */
  function ownKey(event) {
    event.stopPropagation();
  }

  function editKey(event) {
    event.stopPropagation();
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      stopEditing(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      stopEditing(false);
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
    words: wordsElement() !== null,
  });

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

  window.addEventListener(
    "pointerdown",
    (event) => {
      if (!design || event.button !== 0 || !selected) return;
      // In the words being typed, the pointer moves the caret.
      if (editing?.element.contains(event.target)) return;
      // Only an element drawn once can be dragged: the template of a
      // component drawn several times has no one place on the page.
      const [only, ...others] = elementsOf(selected);
      if (!only || others.length > 0 || !only.contains(event.target)) return;
      const move = (now) => {
        if (longPressed || (!drag && !isDrag(event, now))) return;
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
      const finish = (drop) => {
        window.removeEventListener("pointermove", move, true);
        window.removeEventListener("pointerup", end, true);
        window.removeEventListener("pointercancel", cancel, true);
        if (!drag) return;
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
      const end = () => finish(true);
      const cancel = () => finish(false);
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", end, true);
      window.addEventListener("pointercancel", cancel, true);
    },
    true,
  );

  /** Words are highlighted on the page. */
  const highlighted = () => !getSelection().isCollapsed;

  /** The element has words of its own, and no place in a file. */
  const isLooseText = (element) =>
    !element.hasAttribute(MARK) &&
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.data.trim() !== "",
    );

  /** Select what was clicked. A double click is meant for words, and so is a
   * click that leaves words highlighted or is on words a script made: the
   * block around them is shown, and the keys are not its. */
  function choose(target, deep) {
    pick(target, deep);
    const scripted = isLooseText(target);
    if (deep || highlighted() || scripted) keysOff(scripted);
  }

  // In design mode a click selects, and the page does not get it: a link is
  // not followed and a form is not sent.
  for (const type of ["click", "dblclick"]) {
    window.addEventListener(
      type,
      (event) => {
        if (!design) return;
        // A click in the words being typed places the caret or selects a
        // word; the page's own handlers still do not get it.
        if (editing?.element.contains(event.target)) {
          event.stopPropagation();
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (ignoreClick || moved || longPressed) return;
        // A hand not quite still can highlight a letter: it is still a click.
        if (event.detail === 1 && !event.shiftKey)
          getSelection().removeAllRanges();
        // A second click on selected text that can be typed over types.
        const typable = type === "click" ? editableElement() : null;
        if (typable && typable.contains(event.target)) {
          startEditing(typable, event.clientX, event.clientY);
          return;
        }
        choose(event.target, type === "dblclick");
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
   * for"). Delete with words highlighted deletes nothing: they are only words.
   */
  const TEXT_FIELD = "textarea, input:not([type=color], [type=checkbox])";
  function menuKey(event) {
    if (!design || editing) return false;
    if (event.target.matches?.(TEXT_FIELD) || event.target.isContentEditable)
      return false;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const named = mod
      ? key === "z" || key === "y" || key === "d"
      : !event.shiftKey && (key === "Delete" || key === "Backspace");
    if (!named || event.altKey) return false;
    if (!mod && highlighted()) {
      send({ type: "words-kept" });
      return true;
    }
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
      if (menuKey(event)) {
        event.preventDefault();
        return;
      }
      if (!event.ctrlKey && !event.metaKey) return;
      // Words being typed are kept first, as a click elsewhere would.
      if (event.key.toLowerCase() === "s") stopEditing(true);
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
        if (event.isTrusted && (type === "input" || writes(event))) keysOff();
      },
      true,
    );

  /** Select what is under the pointer, as a click does, and ask the canvas for
   * its menu there. False when nothing there is the page's own. */
  function openMenu({ target, clientX: x, clientY: y }) {
    const mark = shallow(marksFrom(target));
    if (!mark) return false;
    choose(target, false);
    send({ type: "menu", at: mark.at, x, y });
    return true;
  }

  /** The wait for a finger that rests (below). */
  let resting;

  // With Select on, a right click opens the menu.
  window.addEventListener(
    "contextmenu",
    (event) => {
      if (!design) return;
      clearTimeout(resting);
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
      const words = editing.element.textContent ?? "";
      send({
        type: "typing-interrupted",
        text: words === editing.before ? "" : words,
      });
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
      if (editing && editing.at !== at) stopEditing(true);
      // Another element: whether its text is typable is told anew.
      if (at !== editableAt) editableAt = null;
      // Drawn from a version the element was not selected in (someone else
      // changed the file): nothing is outlined, rather than another element.
      selected = at === null ? null : markAt(at);
      // Tell the canvas the element's path as this page draws it now.
      const [element] = elementsOf(selected);
      if (element) {
        send({
          type: "path",
          at: selected.at,
          version: versionOf(selected.at),
          path: pathOf(element),
          ...about(),
        });
      }
    } else if (message.type === "changed") {
      // What an agent just changed, and for how long to show it (the
      // canvas counts the time, so a frame that reloads shows the rest).
      const marks = Array.isArray(message.marks)
        ? message.marks.filter((each) => typeof each === "string").slice(0, 24)
        : [];
      const ms = Number(message.ms);
      const scale = Number(message.scale);
      flagged =
        marks.length > 0 && ms > 0
          ? {
              marks,
              until: Date.now() + Math.min(ms, 10_000),
              grow: scale > 0 ? Math.min(3, Math.max(1, 1 / scale)) : 1,
            }
          : null;
      draw();
    } else if (message.type === "marked") {
      marked = Array.isArray(message.marks)
        ? message.marks.filter((each) => typeof each === "string").slice(0, 200)
        : [];
      draw();
    } else if (message.type === "editable") {
      editableAt = at;
    } else if (
      (message.type === "edit-text" || message.type === "enter") &&
      at === null
    ) {
      send({ type: "changed-since" });
    } else if (message.type === "edit-text") {
      // Asked for on the page as it was before, which drew the words once.
      const typable = editableElement();
      if (typable) startEditing(typable);
      else send({ type: "changed-since" });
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
    } else if (message.type === "reload") {
      location.reload();
    } else if (message.type === "preview") {
      preview(message);
    } else if (message.type === "unhover") {
      hovered = null;
    } else if (message.type === "design") {
      design = message.on === true;
      if (!design) stopEditing(true);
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
    send({ type: "ready", pathname: location.pathname });
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
