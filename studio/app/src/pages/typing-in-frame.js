// Typing in one text of a page, for in-frame.js: the studio loads this file
// into each page it draws in a frame, before that one, which takes what is
// here and says what the file holds. Nothing here knows the canvas.
//
// The text on the page is the only copy of the words there is. The browser
// highlights them, moves the caret and shows the letters of an input method.
// It changes none: every change goes through `write`, which cuts letters out of
// text nodes, takes out pieces highlighted whole and puts typed letters in one
// place. The rules:
//
// - A text is typed in as a whole: its words, its links and bold (its parts),
//   and the pieces kept whole among them (components, pictures, line breaks),
//   and only when the page draws what its file says. Anything may stand where a
//   component does; when two of them cannot be told apart, it is not typed in.
// - What is highlighted when the mouse or a key is let go is what the next key
//   takes, and nothing else goes: a picture or an icon is painted as the words
//   are. A piece goes whole or not at all. One covered
//   in part, or one that shows a card's own prop, divides the highlight: the
//   side with the most letters stays, without the space beside the cut.
// - With nothing highlighted, only what the key names goes: a letter, a word, a
//   line, a line break too. Right beside a component or a picture the key
//   highlights it, and the next one takes it out; beside a card's prop it takes
//   nothing. A piece that nobody sees (an empty element that a script fills
//   later) is in no key's way, and stays.
// - A piece that is "fixed" stays where it is: what shows a card's own prop, and
//   an element that a script of the page may look for.
// - New words go where the old ones were: in a link or bold that held all of
//   them, else in the text round it. A caret at the end of a link types after
//   it, one at the end of bold in it, and one in a piece beside it.
// - A tag is never taken out here: the server drops a link or bold that is left
//   without words (src/words.ts).
// - What an input method wrote is taken out and put in again as typed words.
// - Undo while typing takes back a step. Letters typed less than a second apart
//   are one step.
//
// Plain JavaScript on purpose, as in-frame.js is.
(() => {
  if (window.parent === window) return;

  const isText = (node) => node.nodeType === Node.TEXT_NODE;
  const isElement = (node) => node.nodeType === Node.ELEMENT_NODE;
  const isSpace = ({ letter }) => letter !== undefined && /\s/.test(letter);
  const lettersOf = (text) => text.replace(/\s/g, "");

  /* ---- The page beside its file ----
   * `file` is what the file says a text holds: { runs, pieces }, the text
   * before, between and after its pieces, each { at, kind, text }: a "part"
   * with a text of its own, a "component", one that is "fixed" since it shows a
   * card's prop, or a picture or line break ("object"). Null for a prop, which
   * is only text. `isMarked(element, at)` says which element a mark names.
   */

  const partsOf = ({ pieces }) =>
    pieces.flatMap(({ at, text }) => (text ? [at, ...partsOf(text)] : []));

  /** What a text draws, in order: letters, spaces too, where its parts start
   * and end, and the elements among them. */
  function cellsOf(element, isPart) {
    const cells = [];
    const look = (parent) => {
      for (const node of parent.childNodes) {
        if (isText(node)) {
          for (let offset = 0; offset < node.length; offset++)
            cells.push({ node, offset, letter: node.data[offset] });
        } else if (isElement(node) && isPart(node)) {
          cells.push({ node, side: "start" });
          look(node);
          cells.push({ node, side: "end" });
        } else if (isElement(node)) cells.push({ node, side: "whole" });
      }
    };
    look(element);
    return cells;
  }

  /** Where each chunk stands in what is drawn, the first place there is for
   * it, with anything between two of them. Null when they are not all there. */
  function firstPlaces(drawn, chunks, isSame) {
    const starts = [];
    let from = 0;
    for (const [index, chunk] of chunks.entries()) {
      const last = drawn.length - chunk.length;
      let at = index === chunks.length - 1 ? last : from;
      if (at < from || at > last || (index === 0 && at > 0)) return null;
      while (!chunk.every((want, i) => isSame(drawn[at + i], want))) {
        if (index === 0 || at === last) return null;
        at++;
      }
      starts.push(at);
      from = at + chunk.length;
    }
    return starts;
  }

  /** Which of a text's nodes, or what of them, is each piece kept whole:
   * { cells, found: [{ piece, from, to }] }, in order, by the cells. Null when
   * the page does not draw what the file says. Spaces are not compared: a
   * browser draws fewer than a file has. */
  function match(element, file, isMarked) {
    const parts = file ? partsOf(file) : [];
    const cells = cellsOf(element, (node) =>
      parts.some((at) => isMarked(node, at)),
    );
    if (!file)
      return cells.every(({ letter }) => letter !== undefined)
        ? { cells, found: [] }
        : null;
    const drawn = [];
    cells.forEach((cell, index) => {
      if (!isSpace(cell)) drawn.push({ ...cell, index });
    });
    const elements = drawn.filter(({ side }) => side === "whole");
    /** What the file is sure of, cut where a component is. */
    const chunks = [[]];
    const components = [];
    const read = ({ runs, pieces }) => {
      for (const [index, run] of runs.entries()) {
        for (const letter of lettersOf(run).split(""))
          chunks.at(-1).push({ letter });
        const piece = pieces[index];
        if (!piece) return;
        const { at, kind, text } = piece;
        if (text) {
          chunks.at(-1).push({ at, side: "start" });
          read(text);
          chunks.at(-1).push({ at, side: "end" });
        } else if (kind !== "component") {
          chunks.at(-1).push({ at, side: "whole", piece });
        } else {
          const before = chunks.length - 1;
          chunks.push([]);
          // An element of its own says where it is.
          if (elements.some(({ node }) => isMarked(node, at))) {
            chunks.at(-1).push({ at, side: "whole" });
            chunks.push([]);
          }
          const after = chunks.length - 1;
          const spaces = [run, runs[index + 1]];
          components.push({ piece, before, after, spaces });
        }
      }
    };
    read(file);
    const isSame = (cell, { letter, at, side }) =>
      side === undefined
        ? cell.letter === letter
        : cell.side === side && isMarked(cell.node, at);
    const starts = firstPlaces(drawn, chunks, isSame);
    if (!starts) return null;
    // From the end too: another place for one leaves it open which component
    // drew what.
    const back = firstPlaces(
      drawn.toReversed(),
      chunks.toReversed().map((chunk) => chunk.toReversed()),
      isSame,
    ).reverse();
    const ends = starts.map((start, index) => start + chunks[index].length);
    if (ends.some((end, index) => end !== drawn.length - back[index]))
      return null;

    const found = [];
    chunks.forEach((chunk, index) =>
      chunk.forEach(({ piece }, i) => {
        const at = drawn[starts[index] + i]?.index;
        if (piece) found.push({ piece, from: at, to: at + 1 });
      }),
    );
    let last = 0;
    for (const { piece, before, after, spaces } of components) {
      let from = Math.max(last, (drawn[ends[before] - 1]?.index ?? -1) + 1);
      let to = drawn[starts[after]]?.index ?? cells.length;
      // The spaces the file has beside it are the text's, not its own.
      const isOwn = (index) => from < to && isSpace(cells[index]);
      for (let left = /\s*$/.exec(spaces[0])[0].length; left > 0; left--)
        if (isOwn(from)) from++;
      for (let left = /^\s*/.exec(spaces[1])[0].length; left > 0; left--)
        if (isOwn(to - 1)) to--;
      if (cells.slice(from, to).some(({ side }) => side && side !== "whole"))
        return null;
      found.push({ piece, from, to });
      last = to;
    }
    return { cells, found: found.sort((a, b) => a.from - b.from) };
  }

  /** Whether the page draws what the file says. Changes nothing. */
  const fits = (element, file, isMarked) =>
    match(element, file, isMarked) !== null;

  /** The nodes of a piece, cut out of the texts it shares with the words
   * beside it; an empty text where it draws nothing. */
  function cutOut(element, cells, { from, to }) {
    const nodes = [];
    for (let end = to; end > from;) {
      const { node, offset } = cells[end - 1];
      let first = end - 1;
      while (first > from && cells[first - 1].node === node) first--;
      if (isText(node)) {
        if (offset + 1 < node.length) node.splitText(offset + 1);
        const start = cells[first].offset;
        nodes.unshift(start > 0 ? node.splitText(start) : node);
      } else nodes.unshift(node);
      end = first;
    }
    if (nodes.length > 0) return nodes;
    const empty = new Text("");
    const next = cells[from];
    if (!next) element.append(empty);
    else if (next.side === "end") next.node.append(empty);
    else if (next.offset > 0) next.node.splitText(next.offset).before(empty);
    else next.node.before(empty);
    return [empty];
  }

  /** Whether nobody sees a node: in one with a space alone, the space beside it
   * is drawn. */
  const takesNoRoom = (node) =>
    isText(node)
      ? node.data === ""
      : node.localName !== "br" && node.getBoundingClientRect().width === 0;
  /** Asked each time: a script can fill a piece while the person types. A space
   * alone in one is drawn only while its text is typed in. */
  const isUnseen = ({ nodes, wasUnseen }) =>
    nodes.every(takesNoRoom) ||
    (wasUnseen && nodes.every(({ textContent }) => /^\s+$/.test(textContent)));

  const isDrawnAsWritten = (element) =>
    /^(preserve|break)/.test(getComputedStyle(element).whiteSpaceCollapse);

  /**
   * A text to type in: { element, asWritten, kept, undrawn }, `kept` being the
   * piece of each node that is kept whole, `undrawn` the texts that had a space
   * before or after them beside a piece that draws nothing: a browser does not
   * draw it, and it stays in the file. One before a text has with it the text
   * whose space is drawn in its place (null at the start of a line): once that
   * space is taken out, neither is there. Null when the page does not draw what
   * the file says. What is highlighted stays so.
   */
  function open(element, file, isMarked) {
    const read = match(element, file, isMarked);
    if (!read) return null;
    const { cells, found } = read;
    const kept = new Map();
    // From the end, so the places before stay as they were read.
    for (const { piece, ...where } of found.reverse()) {
      const nodes = cutOut(element, cells, where);
      const one = {
        at: piece.at,
        isFixed: piece.kind === "fixed",
        wasUnseen: nodes.every(takesNoRoom),
        nodes,
      };
      for (const node of nodes) kept.set(node, one);
    }
    const asWritten = isDrawnAsWritten(element);
    const parts = file ? partsOf(file) : [];
    const isPart = (node) => parts.some((at) => isMarked(node, at));
    const undrawn = { before: new Map(), after: new Set() };
    const sentence = { element, asWritten, kept, isPart, undrawn };
    if (!asWritten) {
      const selection = getSelection();
      const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
      const places = [
        [anchorNode, anchorOffset],
        [focusNode, focusOffset],
      ];
      tidy(sentence, places);
      if (anchorNode) selection.setBaseAndExtent(...places[0], ...places[1]);
    }
    return sentence;
  }

  /**
   * The file's own line breaks and indents are not drawn, but would be once
   * the text is typed in: each becomes the one space a browser draws for it,
   * or none. Where a component draws one beside the text's own, the text's is
   * the one that stays: it is in the file. `places` in the text stay where they
   * are drawn. `typed`: a line break is one a person typed, and stays.
   */
  function tidy({ element, isPart, kept, undrawn }, places, typed = false) {
    const set = (node, text, moved) => {
      if (text === node.data) return;
      node.data = text;
      for (const place of places)
        if (place[0] === node) place[1] = moved(place[1]);
    };
    /** The text that ends in a space nothing has followed yet. */
    let spaced = null;
    let atStart = true;
    /** A piece that draws nothing came after what was drawn last. */
    let isPastEmpty = false;
    const dropSpace = () => {
      if (!spaced) return;
      const end = spaced.data.length - 1;
      set(spaced, spaced.data.slice(0, end), (at) => Math.min(at, end));
      spaced = null;
    };
    const endLine = () => {
      if (spaced && isPastEmpty) undrawn.after.add(spaced);
      dropSpace();
      atStart = true;
    };
    const read = (parent) => {
      for (const node of parent.childNodes) {
        if (isText(node)) {
          let text = "";
          const moved = [];
          for (const letter of node.data.split("")) {
            moved.push(text.length);
            if (letter === "\n" && typed) {
              if (spaced === node) text = text.slice(0, -1);
              else endLine();
              text += letter;
              spaced = null;
              atStart = true;
            } else if (!/[ \t\n\r\f]/.test(letter)) {
              text += letter;
              atStart = false;
              spaced = null;
              isPastEmpty = false;
            } else if (
              !atStart &&
              (!spaced || (kept.has(spaced) && !kept.has(node)))
            ) {
              dropSpace();
              text += " ";
              spaced = node;
              isPastEmpty = false;
            } else if (isPastEmpty && text === "" && !kept.has(node))
              undrawn.before.set(node, spaced);
          }
          moved.push(text.length);
          set(node, text, (at) => moved[at]);
          if (kept.has(node) && text === "") isPastEmpty = true;
        } else if (node.localName === "br") endLine();
        else if (isElement(node) && isPart(node)) read(node);
        else if (isElement(node)) {
          // One that takes no room does not part two spaces.
          isPastEmpty = takesNoRoom(node);
          if (isPastEmpty) continue;
          atStart = false;
          spaced = null;
        }
      }
    };
    read(element);
    endLine();
  }

  /** Last in a text with no words, or one that ends a line: the browser has a
   * place for the caret there. It is no part of the text. */
  const FILLER = document.createElement("br");

  /** Whether the undrawn space before a text is still there: the one drawn in
   * its place is, or the text starts its line now, where none is drawn. */
  function hasSpaceBefore(sentence, node) {
    const { element, undrawn } = sentence;
    const drawn = undrawn.before.get(node);
    if (drawn === undefined) return false;
    if (drawn === null || undrawn.after.has(drawn) || /\s$/.test(drawn.data))
      return true;
    const ahead = document.createRange();
    ahead.selectNodeContents(element);
    ahead.setEndBefore(node);
    const leaves = covered(sentence, ahead);
    const last = leaves.findLastIndex(
      ({ piece }) => piece?.nodes[0].localName === "br",
    );
    return leaves
      .slice(last + 1)
      .every(({ piece, letters }) => (piece ? isUnseen(piece) : letters === 0));
  }

  /** The words now, as the server takes them (src/words.ts, Piece). */
  function piecesOf(sentence) {
    const { element, kept, undrawn } = sentence;
    const textOf = (node) => {
      const { data } = node;
      const isThere = hasSpaceBefore(sentence, node);
      const before = isThere && !/^\s/.test(data) ? " " : "";
      const after = undrawn.after.has(node) && !/\s$/.test(data) ? " " : "";
      return data === "" ? before || after : before + data + after;
    };
    const read = (parent) => {
      const pieces = [];
      for (const node of parent.childNodes) {
        if (node === FILLER) continue;
        const piece = kept.get(node);
        if (piece) {
          if (piece.nodes[0] === node) pieces.push({ at: piece.at });
        } else if (isElement(node)) {
          pieces.push({
            at: node.getAttribute("data-bascik-at"),
            pieces: read(node),
          });
        } else if (isText(node) && textOf(node) !== "") {
          if (typeof pieces.at(-1) === "string")
            pieces.push(pieces.pop() + textOf(node));
          else pieces.push(textOf(node));
        }
      }
      return pieces;
    };
    return read(element);
  }

  /* ---- What a highlight covers ---- */

  /** What a range covers of a text, or null: { node, from, to, letters }. */
  function overText(range, node) {
    if (!range.intersectsNode(node)) return null;
    const { startContainer, startOffset, endContainer, endOffset } = range;
    const from = startContainer === node ? startOffset : 0;
    const to = endContainer === node ? endOffset : node.length;
    if (from >= to) return null;
    const letters = lettersOf(node.data.slice(from, to)).length;
    return { node, from, to, letters };
  }

  function* textsIn(node) {
    if (isText(node)) yield node;
    else for (const child of node.childNodes) yield* textsIn(child);
  }

  /** Whether a text of a piece can be seen. Words for screen readers alone are
   * drawn in a box of a pixel, out of anyone's reach. */
  function isDrawn(text, { nodes }) {
    const range = document.createRange();
    range.selectNodeContents(text);
    if (range.getClientRects().length === 0) return false;
    for (let each = text; !nodes.includes(each);) {
      each = each.parentElement;
      const { width, height } = each.getBoundingClientRect();
      const { overflow, visibility } = getComputedStyle(each);
      if (visibility !== "visible") return false;
      if (overflow !== "visible" && (width <= 1 || height <= 1)) return false;
    }
    return true;
  }

  /** What a range covers of a piece, or null: { piece, letters, isWhole,
   * texts }, by the words that can be seen. One without any is covered when it
   * can be seen itself. */
  function overPiece(range, piece) {
    const texts = piece.nodes
      .flatMap((node) => [...textsIn(node)])
      .filter((text) => isDrawn(text, piece));
    const all = lettersOf(texts.map(({ data }) => data).join("")).length;
    if (all > 0) {
      const over = texts
        .map((node) => overText(range, node))
        .filter((each) => each?.letters > 0);
      const letters = over.reduce((sum, each) => sum + each.letters, 0);
      return letters === 0
        ? null
        : { piece, letters, isWhole: letters === all, texts: over };
    }
    const isSeen = piece.nodes.some(
      (node) =>
        isElement(node) &&
        range.intersectsNode(node) &&
        (node.matches("br, wbr") || node.getClientRects().length > 0),
    );
    return isSeen ? { piece, letters: 0, isWhole: true, texts: [] } : null;
  }

  /** The words and the pieces of a text that a range covers, in order. */
  function covered({ element, kept }, range) {
    const leaves = [];
    const read = (parent) => {
      for (const node of parent.childNodes) {
        const piece = kept.get(node);
        let leaf = null;
        if (piece) {
          if (piece.nodes[0] === node) leaf = overPiece(range, piece);
        } else if (isText(node)) leaf = overText(range, node);
        else if (isElement(node)) read(node);
        if (leaf) leaves.push(leaf);
      }
    };
    read(element);
    return leaves;
  }

  /**
   * The highlight cut to words of one text: { leaves, range, inside }, or null
   * when it covers none. `inside`: they are the words of a piece alone, so they
   * are typed in there; while the text round it is typed in (`typing`), they
   * are left out instead. `prefer` picks a side of a cut, else the one with the
   * most letters stays.
   */
  function cut(sentence, range, { typing = false, prefer } = {}) {
    const groups = [{ leaves: [] }];
    for (const leaf of covered(sentence, range)) {
      const { piece, isWhole } = leaf;
      if (!piece || (isWhole && !piece.isFixed))
        groups.at(-1).leaves.push(leaf);
      else groups.push({ leaves: [leaf], inside: true }, { leaves: [] });
    }
    for (const group of groups) {
      group.letters = group.leaves.reduce((sum, leaf) => sum + leaf.letters, 0);
      const worded = group.leaves.filter(
        ({ piece, letters }) => piece || letters > 0,
      );
      if (!typing && worded.length === 1 && worded[0].piece && group.letters)
        Object.assign(group, { leaves: worded, inside: true });
    }
    const sides = groups.filter(({ leaves, letters, inside }) =>
      inside ? letters > 0 && !typing : leaves.length > 0,
    );
    const best =
      prefer?.(sides) ??
      sides.reduce((a, b) => (a && a.letters >= b.letters ? a : b), null);
    if (!best) return null;
    const { inside, letters } = best;
    const leaves = inside ? best.leaves[0].texts : best.leaves;
    const at = groups.indexOf(best);
    if (!inside && letters > 0) {
      const [first, last] = [leaves[0], leaves.at(-1)];
      const textOver = ({ node, from, to }) => node.data.slice(from, to);
      if (at > 0 && first.node)
        first.from += /^\s*/.exec(textOver(first))[0].length;
      if (at < groups.length - 1 && last.node)
        last.to -= /\s*$/.exec(textOver(last))[0].length;
    }
    return { leaves, range: rangeOver(leaves), inside: inside === true };
  }

  /** Whether the highlight was made from its end to its start. */
  function isBackward() {
    const selection = getSelection();
    if (selection.isCollapsed) return false;
    const { startContainer, startOffset } = selection.getRangeAt(0);
    return (
      startContainer === selection.focusNode &&
      startOffset === selection.focusOffset
    );
  }

  function rangeOver(leaves) {
    const range = document.createRange();
    const [first, last] = [leaves[0], leaves.at(-1)];
    if (first.piece) range.setStartBefore(first.piece.nodes[0]);
    else range.setStart(first.node, first.from);
    if (last.piece) range.setEndAfter(last.piece.nodes.at(-1));
    else range.setEnd(last.node, last.to);
    return range;
  }

  /* ---- Typing in it ---- */

  /** What a delete key takes, by the name the browser gives it. */
  const GRAINS = {
    Content: "character",
    Word: "word",
    SoftLine: "lineboundary",
    HardLine: "paragraphboundary",
  };
  /** A place to break a line, which is not seen when it is highlighted. */
  const isBreak = ({ nodes: [node] }) =>
    isElement(node) && node.matches("br, wbr");
  /** Letters typed within this many milliseconds are one step for Undo. */
  const ONE_STEP_MS = 1000;

  /** On a piece without letters that is highlighted. */
  const OVER = "data-bascik-studio-over";

  /** Type in a text, from now until `end`. `changed` is called after each
   * change, `openPiece` when words of a component in it are all that a press
   * highlighted: they are not this text's. */
  function edit(sentence, { changed, openPiece }) {
    const { element, kept, asWritten } = sentence;
    const selection = getSelection();
    /** The elements kept whole, which the caret steps over. */
    const stepped = [...kept.keys()].filter(
      (node) => isElement(node) && node.localName !== "br",
    );
    const undone = [];
    const done = [];
    /** The last change: its kind, and when. */
    let last = null;
    /** Where the caret was put, and where the browser says it is then: at the
     * end of a link it says the text after. */
    let caret = null;
    /** Set while an input method writes: how the text was before, what it has
     * written, and whether highlighted words went for it. */
    let composing = null;

    const place = () => [selection.focusNode, selection.focusOffset];
    const highlight = () =>
      selection.isCollapsed ? null : selection.getRangeAt(0);
    function putCaret(node, offset) {
      selection.collapse(node, offset);
      caret = { at: [node, offset], said: place() };
    }
    /** Highlight this, with the end that moves where it was. */
    function show(range, isBack = isBackward()) {
      const { startContainer, startOffset, endContainer, endOffset } = range;
      const ends = [
        [startContainer, startOffset],
        [endContainer, endOffset],
      ];
      if (isBack) ends.reverse();
      selection.setBaseAndExtent(...ends[0], ...ends[1]);
    }

    /** Where the caret was put, when it is still there. */
    const putAt = () =>
      selection.isCollapsed &&
      caret?.said.every((each, at) => each === place()[at])
        ? caret.at
        : null;
    /** Where a letter goes now. */
    const caretPlace = () => putAt() ?? textPlace(place());

    /** A place among the words, for any place in the text. */
    function textPlace([node, offset]) {
      if (node === FILLER)
        return textPlace([element, element.childNodes.length - 1]);
      const newText = (put) => {
        const text = new Text("");
        put(text);
        return [text, 0];
      };
      const beside = (piece, isBefore) =>
        newText((text) =>
          isBefore
            ? piece.nodes[0].before(text)
            : piece.nodes.at(-1).after(text),
        );
      for (let each = node; each !== element; each = each.parentNode)
        if (kept.has(each)) return beside(kept.get(each), offset === 0);
      if (isText(node)) {
        const link = node.parentElement.closest("a");
        if (!link || link === element || !element.contains(link))
          return [node, offset];
        const [ahead, rest] = [document.createRange(), document.createRange()];
        ahead.selectNodeContents(link);
        ahead.setEnd(node, offset);
        rest.selectNodeContents(link);
        rest.setStart(node, offset);
        const isAtEnd =
          covered(sentence, rest).length === 0 &&
          covered(sentence, ahead).length > 0 &&
          // A link that is all of the text takes the words added to it.
          lettersOf(link.textContent) !== lettersOf(element.textContent);
        if (!isAtEnd) return [node, offset];
        const next = link.nextSibling;
        return next && isText(next) && !kept.has(next)
          ? [next, 0]
          : newText((text) => link.after(text));
      }
      if (node.childNodes[offset - 1] === FILLER) offset--;
      const [before, after] = [offset - 1, offset].map(
        (at) => node.childNodes[at],
      );
      if (before && kept.has(before)) return beside(kept.get(before), false);
      if (before && isText(before)) return [before, before.length];
      if (before && isElement(before) && before.textContent !== "")
        return textPlace([before, before.childNodes.length]);
      if (after && kept.has(after)) return beside(kept.get(after), true);
      if (after && isText(after)) return [after, 0];
      return newText((text) => node.insertBefore(text, after ?? null));
    }

    /** Where new words go when these go. */
    function placeOf(going) {
      const worded = going.filter(({ piece, letters }) => piece || letters > 0);
      const [first, ...others] = worded.length > 0 ? worded : going;
      const nodeOf = ({ node, piece }) => node ?? piece.nodes[0];
      let holder = nodeOf(first).parentNode;
      while (!others.every((leaf) => holder.contains(nodeOf(leaf))))
        holder = holder.parentNode;
      if (first.node?.parentNode === holder) return [first.node, first.from];
      let child = nodeOf(first);
      while (child.parentNode !== holder) child = child.parentNode;
      // Words of a link that stay in it come before the new ones.
      const text = new Text("");
      child.after(text);
      return [text, 0];
    }

    /** Take these out and put `typed` there, or where the caret is: the one
     * way words change. */
    function write(going, typed) {
      const [text, offset] = going.length > 0 ? placeOf(going) : caretPlace();
      for (const { node, from, to, piece } of going) {
        if (piece) for (const each of piece.nodes) each.remove();
        else node.deleteData(from, to - from);
      }
      text.insertData(offset, typed);
      putCaret(text, offset + typed.length);
    }

    /* Undo: the text's nodes as they were, and what was highlighted. */
    function stateNow() {
      const nodes = [];
      const read = (node) => {
        nodes.push([node, isText(node) ? node.data : [...node.childNodes]]);
        if (!kept.has(node)) node.childNodes.forEach(read);
      };
      read(element);
      const { anchorNode, anchorOffset, isCollapsed } = selection;
      const at = putAt() ?? place();
      return { nodes, from: isCollapsed ? at : [anchorNode, anchorOffset], at };
    }
    function restore({ nodes, from, at }) {
      for (const [node, was] of nodes)
        if (isText(node)) node.data = was;
        else node.replaceChildren(...was);
      if (from.every((each, index) => each === at[index])) putCaret(...at);
      else selection.setBaseAndExtent(...from, ...at);
    }
    function step(from, to) {
      const state = from.pop();
      if (!state) return;
      to.push(stateNow());
      restore(state);
      last = null;
      finished();
    }
    function remember(kind, isMore) {
      const now = Date.now();
      const isSame =
        isMore &&
        kind === "insertText" &&
        last?.kind === kind &&
        now - last.when < ONE_STEP_MS;
      if (!isSame) done.push(stateNow());
      undone.length = 0;
      last = { kind, when: now };
    }

    function fill() {
      FILLER.remove();
      if (/(^|\n)$/.test(element.textContent)) element.append(FILLER);
    }
    function finished() {
      fill();
      changed();
    }
    function change(kind, going, typed) {
      remember(kind, going.length === 0);
      write(going, typed);
      finished();
    }

    /** What is highlighted, when all of it can go. When not, the highlight is
     * cut to what can, for the person to see first, and this is null. */
    function shown() {
      const range = highlight();
      const found = cut(sentence, range, { typing: true });
      const isAll =
        found &&
        lettersOf(found.range.toString()) === lettersOf(range.toString());
      // The browser takes no key for a highlight that ends in what it steps
      // over, also when it covers none or all of it.
      const { startContainer, endContainer } = range;
      const isInPiece = stepped.some((node) =>
        [startContainer, endContainer].some((end) => node.contains(end)),
      );
      if (found && (!isAll || isInPiece)) show(found.range);
      else if (!found) putCaret(...textPlace(place()));
      return isAll ? found.leaves : null;
    }
    function settleHighlight() {
      if (highlight() && !composing) shown();
    }

    /** The browser paints highlighted letters alone: a picture or an icon that
     * is highlighted, so that it goes too, is marked for the page's style. */
    let painted = [];
    function paint() {
      for (const node of painted) node.removeAttribute(OVER);
      const range = composing ? null : highlight();
      painted = (range ? covered(sentence, range) : [])
        .filter(({ piece, letters }) => piece && letters === 0)
        .flatMap(({ piece }) => piece.nodes.filter(isElement));
      for (const node of painted) node.setAttribute(OVER, "");
    }

    /** What a delete key takes when nothing is highlighted, or null. */
    function reach(type) {
      const [, grain, way] =
        /^delete(Content|Word|SoftLine|HardLine)(Backward|Forward)$/.exec(
          type,
        ) ?? [];
      if (!grain) return null;
      const isBack = way === "Backward";
      const next = (list) => list.at(isBack ? -1 : 0);
      const from = caretPlace();
      const side = document.createRange();
      side.selectNodeContents(element);
      if (isBack) side.setEnd(...from);
      else side.setStart(...from);
      const near = covered(sentence, side);
      if (isBack) near.reverse();
      const seen = near.findIndex(({ piece }) => !piece || !isUnseen(piece));
      const unseen = seen < 0 ? near : near.slice(0, seen);
      const { piece } = near[unseen.length] ?? {};
      if (piece && !isBreak(piece)) {
        if (!piece.isFixed) show(rangeOver([{ piece }]));
        return null;
      }
      const past = document.createRange();
      past.setStart(...from);
      if (unseen.length > 0) {
        const { nodes } = unseen.at(-1).piece;
        past.setStartBefore(nodes[0]);
        past.setEndAfter(nodes.at(-1));
        past.collapse(isBack);
      }
      // Chrome does not say what the key would take: the caret's own moves do,
      // from the far side of the pieces that nobody sees. At the end of a line the
      // key for all of it takes the line break, as in any text field.
      for (const by of [GRAINS[grain], "character"]) {
        selection.collapse(past.startContainer, past.startOffset);
        selection.modify("extend", way.toLowerCase(), by);
        const range = highlight();
        const found =
          range && cut(sentence, range, { typing: true, prefer: next });
        const going = (found?.leaves ?? []).filter(
          ({ piece }) => !piece || isBreak(piece) || !isUnseen(piece),
        );
        if (going.some(({ piece }) => piece && !isBreak(piece))) {
          show(found.range);
          return null;
        }
        if (going.length === 0) continue;
        putCaret(...from);
        return going;
      }
      putCaret(...from);
      return null;
    }

    /** What the browser would put another word in place of (a correction). */
    function replaced([target]) {
      if (!target || target.collapsed) return [];
      const range = document.createRange();
      range.setStart(target.startContainer, target.startOffset);
      range.setEnd(target.endContainer, target.endOffset);
      return cut(sentence, range, { typing: true })?.leaves ?? [];
    }

    function typedBy({ inputType, data, dataTransfer }) {
      if (/^insert(LineBreak|Paragraph)$/.test(inputType)) return "\n";
      if (!inputType.startsWith("insert")) return "";
      return data ?? dataTransfer?.getData("text/plain") ?? "";
    }

    /** Every change of the words comes here before the browser makes it. */
    function beforeInput(event) {
      event.stopPropagation();
      // An input method cannot be stopped: see composed.
      if (composing) return;
      event.preventDefault();
      const { inputType: type } = event;
      if (type === "historyUndo") return step(done, undone);
      if (type === "historyRedo") return step(undone, done);
      const typed = typedBy(event);
      const isDelete = type.startsWith("delete");
      if (typed === "" && !isDelete) return;
      let going;
      if (highlight()) going = shown();
      else if (isDelete) going = reach(type);
      else going = replaced(event.getTargetRanges());
      if (going) change(type, going, typed);
    }

    /** An input method writes into the page itself. What is highlighted goes
     * first, by us, so that it only adds. */
    function composeStart() {
      const going = highlight() ? (shown() ?? []) : [];
      remember("composition", false);
      write(going, "");
      fill();
      composing = { state: stateNow(), data: "", took: going.length > 0 };
    }
    function composeUpdate({ data }) {
      if (composing) composing.data = data;
    }
    function composed() {
      if (!composing) return;
      const { state, data, took } = composing;
      composing = null;
      restore(state);
      if (data) write([], data);
      else if (!took) done.pop();
      finished();
    }
    function composeEnd({ data }) {
      composeUpdate({ data });
      composed();
    }

    /** Whether only words of a component are highlighted, or a card's prop. */
    const isPieceAlone = () =>
      covered(sentence, highlight()).every(
        ({ piece, letters }) => piece || letters === 0,
      ) && cut(sentence, highlight())?.inside === true;
    // After the press or the key: the browser highlights a moment later.
    const letGo = ({ button }) =>
      setTimeout(() => {
        if (ended || composing || !highlight()) return;
        if (button === 0 && isPieceAlone()) openPiece();
        else shown();
      });
    let ended = false;
    const heard = [
      [element, "beforeinput", beforeInput],
      [element, "compositionstart", composeStart],
      [element, "compositionupdate", composeUpdate],
      [element, "compositionend", composeEnd],
      [element, "keyup", settleHighlight],
      [window, "pointerup", letGo],
      [document, "selectionchange", paint],
    ];
    for (const [target, type, listener] of heard)
      target.addEventListener(type, listener, true);

    for (const node of stepped) node.setAttribute("contenteditable", "false");
    element.setAttribute("contenteditable", "plaintext-only");
    element.focus({ preventScroll: true });
    finished();

    return {
      show,
      /** The caret there, or at the end. */
      caret: (at = [element, element.childNodes.length]) =>
        putCaret(...textPlace(at)),
      /** All of the text; beside a card's prop, the side that `at` is on, or
       * the caret. */
      all(at) {
        at ??= place();
        const range = document.createRange();
        range.selectNodeContents(element);
        const isAt = ({ node, piece }) =>
          node ? node === at[0] : piece.nodes.includes(at[0]);
        const found = cut(sentence, range, {
          typing: true,
          prefer: (sides) => sides.find(({ leaves }) => leaves.some(isAt)),
        });
        if (found) show(found.range);
        else putCaret(...textPlace([element, 0]));
      },
      /** A key whose own work the page must not do types this. */
      type(typed) {
        const going = highlight() ? shown() : [];
        if (going) change("insertText", going, typed);
      },
      undo: () => step(done, undone),
      redo: () => step(undone, done),
      end() {
        composed();
        ended = true;
        for (const [target, type, listener] of heard)
          target.removeEventListener(type, listener, true);
        for (const node of [element, ...stepped])
          node.removeAttribute("contenteditable");
        for (const node of painted) node.removeAttribute(OVER);
        FILLER.remove();
        if (asWritten) return;
        // Which undrawn spaces are still there, before the drawn ones go too.
        const { before } = sentence.undrawn;
        for (const node of [...before.keys()])
          if (hasSpaceBefore(sentence, node)) before.set(node, null);
          else before.delete(node);
        // Two spaces are one again.
        tidy(sentence, [], true);
      },
    };
  }

  window.bascikStudioTyping = {
    OVER,
    fits,
    open,
    piecesOf,
    cut,
    isBackward,
    edit,
  };
})();
