/**
 * @module component-expansion-core
 *
 * The component expansion loop with its host-bound calls as parameters
 * (prompt 157). `recursivelyTranspile` (component-expansion.ts) is this loop
 * with the build-time scope, id minter, config and diagnostics plugged in; a
 * request-time renderer plugs in a manifest-backed scope and a per-request id
 * minter and runs the same loop on server and stream script output inside a
 * Worker. The renderer is therefore the compiler's own loop, not a second
 * scanner: every masking, slot, prop and nesting rule here applies to both.
 *
 * This module must stay portable: no `node:*` imports, no `process`, no
 * `Buffer`, no config module. `serverless-contract.test.ts` bundles it for a
 * Web platform and fails on any Node reference.
 */
import {
  extractInheritableAttributes,
  mergeAttributesOntoRoot,
} from "./component-inheritance.ts";
import {
  blankForeignCdata,
  blankForeignCdataInForeignContent,
  maskBlankedHtml,
  maskRawTextContent,
  spliceRawTextMask,
  spliceWindow,
  type MaskCheckpoint,
  type MaskFacts,
} from "./component-masking.ts";
import {
  extractProps,
  injectPropAttributes,
  injectProps,
  type BindingPolicy,
} from "./component-props.ts";
import {
  extractDefaultSlotContent,
  extractNamedSlotContent,
  keepSlotRoot,
  replaceDefaultSlots,
  removeUnclaimedSlotWrappers,
  replaceNamedSlots,
  repeatedNamedSlots,
  withoutSlotWrappers,
} from "./component-slots.ts";
import { checkScanBudget, chargeScan } from "./component-scan-budget.ts";
import {
  declaredMembers,
  hasRenderableContent,
  mergeDeclared,
  sourceFileAt,
  type DeclaredMembers,
} from "./component-usage-members.ts";
import {
  __componentScanStatsForTests,
  __expansionProbeForTests,
} from "./component-scan-stats.ts";
import {
  findReplaceTagSpan,
  getFirstComponent,
  replaceTag,
} from "./component-tags.ts";
import type { ComponentSearchState } from "./component-attribute-scan.ts";
import { stampDirectiveSources } from "./directive-source.ts";
import { markElementOrigins, slotMarkingFor } from "./element-origin.ts";
import { USAGE_SOURCE_ATTRIBUTE, usageSource } from "./element-source.ts";
import { scriptOpenerPrefixStart } from "./element-content-scan.ts";
import { SEAM_SEPARATOR } from "./html-scanner.ts";
import {
  sourceFileEndPrefix,
  sourceFileStartPrefix,
  sourceFileEnd,
  sourceFileStart,
} from "./source-file-markers.ts";
import { numberInstanceSourceUrls } from "./script-source-lines.ts";
import { stripPreserveDirectives } from "./shielding.ts";
import {
  holdBoundReferences,
  releaseBoundReferences,
} from "./style-attributes.ts";
import type {
  BascikComponent,
  ComponentList,
  TranspileResult,
} from "./types.ts";

/** Per-page state shared by every expansion pass over that page. */
export interface ComponentInstanceState {
  /** Instances seen per component name; the next ordinal is the count + 1. */
  ordinalMap: Map<string, number>;
  /** Every instance id minted so far, so a minter can resolve collisions. */
  issuedIds: Set<string>;
  /**
   * Components met with an empty template. They render nothing and are not
   * used instances, but the page still depends on their files: the dev
   * server must rebuild it when the file gets markup.
   */
  emptyComponentNames?: Set<string>;
}

/**
 * The stage names reported through `onError`, in loop order. "" is the prop
 * extraction and id minting before the first stage.
 */
export type ExpansionStage =
  | ""
  | "attribute scoping"
  | "prop injection"
  | "slot resolution"
  | "attribute inheritance"
  | "substitution";

export interface ExpandOptions {
  /**
   * Scope one instance (ids, names, classes, scripts) under `instanceId`.
   * The loop reads the result's usage fields (`content`, `innerContent`,
   * `fileName`, the splice offsets) as well as its scoped output, so the
   * returned object must carry the usage it was given: either the same
   * object mutated (the build's `scopeComponentInstance`) or a copy such as
   * `applyScopingResult({ ...component }, result)` (scoping-instantiate.ts).
   * Returning null leaves the usage tag unexpanded and out of
   * `usedComponents`: the search continues after it.
   */
  scope: (
    component: BascikComponent,
    instanceId: string,
  ) => BascikComponent | null;
  /**
   * Mint the instance id for the `ordinal`-th instance of `componentName`.
   * Called before `scope`, which needs the id, so an instance that `scope`
   * declines still consumed its ordinal.
   */
  mintId: (componentName: string, ordinal: number) => string;
  /**
   * When `data-bascik-attr-*` bindings receive their values. The build injects
   * them before scoping so a value bound to `id`, `name` or `class` is scoped
   * like authored markup. A request-time renderer scopes through a recorded
   * template, which cannot see request values, so it injects after scoping;
   * that is byte-identical for every binding except id references (see
   * `rewriteIdRefs`).
   */
  injectAttrProps: "before-scope" | "after-scope";
  /**
   * With "after-scope": map a bound value through the instance's scoped id
   * names before it is injected, so the id references scoping would have
   * rewritten still point at the scoped ids. Called once per binding with
   * the target attribute's name, because the rule is per target (a fragment
   * `href`, the bare-id attributes `for`, `form`, `aria-*`, ...) and one prop
   * can be bound to an id-reference target and a plain one at once.
   */
  rewriteIdRefs?: (
    target: string,
    value: string,
    scopedIdNames: Record<string, string>,
  ) => string;
  /**
   * Append `?instance=N` to the sourceURL of the N-th instance's scripts
   * (N >= 2), as the build does so devtools can tell instances apart. A
   * request-time renderer passes false: its first-instance script hashes
   * assume identical script text across instances.
   */
  numberSourceUrls: boolean;
  /**
   * Applied to each filled instance after attribute inheritance and before it
   * is spliced into the page, never to the author's text around it. The
   * request path finishes whole top-level usages instead (request-render.ts,
   * `usageFinalizer`): an instance alone cannot tell whether a `<pre>` around
   * it keeps its whitespace.
   */
  finalizeInstance?: (html: string) => string;
  /** Merge non-bascik usage-tag attributes onto the instance root element. */
  inheritAttributes: boolean;
  /**
   * Dev `originMarkers`: mark each element of slot content with the slot it
   * fills (element-origin.ts). Component templates are marked when their
   * files are read, so the loop has nothing else to mark. A request-time
   * renderer leaves it off: script output it renders is already marked.
   */
  originMarkers?: boolean;
  instanceState: ComponentInstanceState;
  /**
   * Runaway-recursion tripwires: a component that (transitively) contains
   * itself would otherwise loop forever, doubling the HTML each pass. Either
   * limit throws a `ComponentExpansionLimitError`.
   */
  limits: { maxSubstitutions: number; maxOutputBytes: number };
  /**
   * `security.blockScriptUrls` / `security.blockCodeBindings` for every
   * binding, inheritance and prop receiver in this expansion. The build reads
   * them from its config; a request renderer from the component manifest,
   * so both agree. Absent: both on.
   */
  bindings?: BindingPolicy;
  /**
   * A stage threw for one instance. When this returns, the loop strips the
   * usage tag and continues (the build logs here); a host that must abort the
   * render throws instead, and that error propagates out of the loop. `html`
   * is the page as it stands, for diagnostics that locate the instance.
   */
  onError: (
    component: BascikComponent,
    stage: ExpansionStage,
    error: unknown,
    html: string,
  ) => void;
  /**
   * Applied to the finished page. Node passes a `Buffer.byteLength` flattener
   * (component-expansion.ts) so the splice-built cons string is materialized
   * once here instead of in the first downstream consumer; byte-neutral.
   */
  flatten?: (value: string) => string;
  /**
   * Per-instance authoring diagnostics: a malformed prop or attr binding, a
   * binding conflict, an unknown `data-bascik-preserve` token. Defaults to
   * `console.warn`, which is what the build prints; a request host routes it
   * to its own once-per-key log.
   */
  warn?: (message: string) => void;
  /**
   * Finish a filled instance in its own text. When set, the loop hands each
   * instance (template filled with props and slots, attributes inherited)
   * to this instead of splicing it and searching the page again from its
   * start, splices what comes back, and searches on after it. The callback
   * expands the usages inside `html` (through this loop, with `open` as
   * `openAncestors`), so an instance costs its own length instead of the
   * page's: a page-sized slot holding a thousand usages is otherwise
   * copied and searched a thousand times (request-render.ts,
   * `expandByUsage`). The callback's errors are the expansion's, not the
   * instance's: they propagate without `onError`.
   *
   * The instance is recorded in `usedComponents` before the call, so the
   * order stays the loop's (an instance before the ones inside it).
   * `maxOutputBytes` is what is left of the size tripwire for the instance.
   */
  expandInstance?: (html: string, context: InstanceExpansionContext) => string;
  /**
   * The instances this text sits in, outermost first, when it is one
   * instance's text handed to `expandInstance`: cycle detection reads the
   * chain as if the loop had expanded them in this page.
   */
  openAncestors?: ReadonlyArray<OpenAncestor>;
  /**
   * The text sits in SVG or MathML content opened outside it (an enclosing
   * instance's template, or the output around the usage), so a CDATA
   * section in it is text and a tag written there opens no component.
   */
  inForeignContent?: boolean;
}

/** An instance whose text is being expanded: its component and file. */
export interface OpenAncestor {
  name: string;
  fileName?: string;
}

/** What `ExpandOptions.expandInstance` is told about the instance. */
export interface InstanceExpansionContext {
  /** The instances around the text, outermost first, the instance last. */
  open: OpenAncestor[];
  /** The size the instance may grow to before the tripwire trips. */
  maxOutputBytes: number;
  /** The usage sat in SVG or MathML content, so the instance does too. */
  inForeignContent: boolean;
}

/** Thrown when `limits` trip. The build wraps it in a `PageProcessingError`. */
export class ComponentExpansionLimitError extends Error {
  constructor(substitutions: number, tag: string) {
    super(
      `component expansion exceeded safety limits (${substitutions} substitutions). ` +
        `This usually means a component recursively includes itself (e.g. ${tag} ` +
        `contains its own tag, directly or through another component). ` +
        "Recursive components are not supported; restructure to terminate the recursion. " +
        "If the page really is this large, raise components.expansionLimits in bascik.config.",
    );
    this.name = "ComponentExpansionLimitError";
  }
}

/**
 * Thrown when a component's template includes itself, directly or through
 * other templates, as soon as the expansion reaches the first repeat. It is a
 * `ComponentExpansionLimitError` so every host that stops on the limit stops
 * on it too; the message is the one `bascik --check` prints for the cycle.
 */
export class ComponentCycleError extends ComponentExpansionLimitError {
  readonly chain: string[];
  readonly sourceFile: string | undefined;
  constructor(chain: string[], sourceFile: string | undefined) {
    super(0, `<${chain[0]}>`);
    this.chain = chain;
    this.sourceFile = sourceFile;
    this.message =
      `component cycle detected: ${chain.map((name) => `<${name}>`).join(" -> ")}` +
      (sourceFile ? ` (${sourceFile})` : "") +
      ". Each of these templates includes the next, so the page would never finish expanding. " +
      "Recursive components are not supported; remove one of the tags or pass it through a slot.";
    this.name = "ComponentCycleError";
  }
}

/**
 * Remove every `<opener...-->` marker comment. An indexOf walk rather than
 * `/<!--opener[\s\S]*?-->/g`, which rescans to the end from every unclosed
 * opener: quadratic on request-time output that carries visitor text. Once
 * one opener has no `-->` after it, no later one does either, so the walk
 * stops and leaves the rest as written, as the regex did.
 */
const removeMarkerComments = (html: string, opener: string): string => {
  let start = html.indexOf(opener);
  if (start === -1) return html;
  let result = "";
  let cursor = 0;
  while (start !== -1) {
    const close = html.indexOf("-->", start + opener.length);
    if (close === -1) break;
    result += html.slice(cursor, start);
    cursor = close + 3;
    start = html.indexOf(opener, cursor);
  }
  return result + html.slice(cursor);
};

/**
 * Strip the `bascik-source-file` markers that locate diagnostics. Only the
 * markers expansion wrote, which carry this process's nonce
 * (source-file-markers.ts): a marker-shaped comment printed by a build script
 * is text, and removing it would close the text around it up.
 */
export const stripSourceFileComments = (html: string): string => {
  __componentScanStatsForTests.textPassBytesScanned += html.length;
  return removeMarkerComments(
    removeMarkerComments(html, sourceFileStartPrefix()),
    sourceFileEndPrefix(),
  );
};

/**
 * `text` as it is spliced in at `start` of `page`, with a `SEAM_SEPARATOR`
 * wherever the splice would close text up into a tag: before it when the page
 * text right before the splice is a lone `<`, and after it when the rendered
 * text, inside the instance's own `fileName` markers, ends in `<` or in `<`
 * and the start of `script`. Without them an empty template between a
 * printed `<` and printed `script data-bascik-build>…` would join the two
 * into a build script, and a template ending in `<` would do the same with
 * the text after its usage. (A usage is never found right after `<scr`: a
 * browser reads `<scr<x-empty>` as one tag name, and so does the search.)
 * The separator is an empty comment, so the page renders the same; it is
 * the HTML minifier's own seam.
 */
const withSeams = (
  page: string,
  start: number,
  text: string,
  fileName?: string,
): string => {
  const lead =
    start > 0 && page.charCodeAt(start - 1) === 0x3c /* < */
      ? SEAM_SEPARATOR
      : "";
  const endMarker = fileName ? sourceFileEnd(fileName) : "";
  const renderedEnd =
    endMarker && text.endsWith(endMarker)
      ? text.length - endMarker.length
      : text.length;
  const trail = endsInScriptOpenerPrefix(text, renderedEnd)
    ? SEAM_SEPARATOR
    : "";
  return lead === "" && trail === "" ? text : lead + text + trail;
};

/** Whether `html[0, end)` ends in `<`, or `<` and the start of `script`. Constant time. */
const endsInScriptOpenerPrefix = (html: string, end: number): boolean =>
  end > 0 && scriptOpenerPrefixStart(html, Math.max(0, end - 7), end) !== -1;

/**
 * The start of a close of any component name: `</name` before tag
 * whitespace, `/` or `>`, the start of the close `findMatchingClose` pairs
 * usages with (a greedy name that stops where the tag name ends, so a close
 * of `x-p` never reads as one of `x-pa` or `x-p-list`). Whether a `>`
 * follows is not checked: each entry stays an upper bound.
 */
const ANY_CLOSE = /<\/([a-zA-Z][\w:-]*)(?=[\t\n\f\r />])/g;

/**
 * Where the last close (`ANY_CLOSE`) of each component name starts in a
 * page's mask, or -1, so an unclosed usage after it is known to have none
 * without walking to the end (`ComponentSearchState.lastCloseAt`). A close
 * the mask blanks (in a comment or a script) is none; one in an attribute
 * value still counts, so each entry is an upper bound.
 */
class CloseFacts {
  /** Each tracked name (lowercase) and its entry in `last`. */
  private readonly slot = new Map<string, number>();
  private readonly last: Float64Array;
  private readonly reach: number;

  /** Every close in `masked`, read once for every name in `names`. */
  constructor(masked: string, names: Iterable<string>) {
    let longest = 0;
    for (const name of names) {
      const key = name.toLowerCase();
      if (!this.slot.has(key)) this.slot.set(key, this.slot.size);
      longest = Math.max(longest, name.length);
    }
    this.last = new Float64Array(this.slot.size).fill(-1);
    this.reach = longest + 2;
    this.record(masked, 0);
  }

  /** The upper bound for `tagName`; past any page for a name not tracked. */
  at(tagName: string): number {
    const slot = this.slot.get(tagName.toLowerCase());
    return slot === undefined ? Number.MAX_SAFE_INTEGER : this.last[slot];
  }

  /**
   * Move the facts from the mask `masked` to the one with `masked[start,
   * end)` replaced by `replacement`: a close after the replaced text moves
   * with it, one inside it or cut by it stays as an upper bound, and the
   * closes the window around the replacement holds are added, read once for
   * every name (`spliceWindow`).
   */
  splice(
    masked: string,
    start: number,
    end: number,
    replacement: string,
  ): void {
    const { last } = this;
    const delta = replacement.length - (end - start);
    for (let slot = 0; slot < last.length; slot++) {
      const at = last[slot];
      if (at >= end) last[slot] = at + delta;
      else if (at >= start) last[slot] = start - 1;
    }
    const window = spliceWindow(masked, start, end, replacement, this.reach);
    if (window === null) {
      const assumed = start + replacement.length;
      for (let slot = 0; slot < last.length; slot++)
        last[slot] = Math.max(last[slot], assumed);
    } else this.record(window.text, window.from);
  }

  /** Raise each name's entry to its last close in `text`, plus `offset`. */
  private record(text: string, offset: number): void {
    __componentScanStatsForTests.closeFactBytesScanned += text.length;
    ANY_CLOSE.lastIndex = 0;
    for (
      let match = ANY_CLOSE.exec(text);
      match;
      match = ANY_CLOSE.exec(text)
    ) {
      const slot = this.slot.get(match[1].toLowerCase());
      if (slot !== undefined)
        this.last[slot] = Math.max(this.last[slot], match.index + offset);
    }
  }
}

const warnedUsagesByState = new WeakMap<object, Set<string>>();
const warnedUsagesFor = (state: object): Set<string> => {
  let warned = warnedUsagesByState.get(state);
  if (!warned) warnedUsagesByState.set(state, (warned = new Set()));
  return warned;
};

/**
 * Name what a usage passes that its template does not declare: a named slot
 * or prop (finding 47) and children given to a template with no default slot
 * (finding 23). Each is dropped from the output, which used to happen with
 * no word outside `bascik --check`.
 */
const warnUndeclaredUsage = (
  usage: BascikComponent,
  declared: DeclaredMembers,
  props: Record<string, string>,
  html: string,
  filePath: string | undefined,
  componentNames: ReadonlySet<string>,
  warned: Set<string>,
  propWarn: (message: string) => void,
): void => {
  const inner = usage.innerContent ?? "";
  const propNames = Object.keys(props);
  const problems: Array<{ key: string; text: string; advice?: string }> = [];
  for (const name of propNames) {
    if (declared.props.has(name.toLowerCase())) continue;
    problems.push({
      key: `prop:${name.toLowerCase()}`,
      text: `prop "${name}" is not declared by the template, so its value`,
    });
  }
  if (inner.includes("data-bascik-slot")) {
    for (const name of Object.keys(
      extractNamedSlotContent(inner, componentNames),
    )) {
      if (declared.slots.has(name.toLowerCase())) continue;
      problems.push({
        key: `slot:${name.toLowerCase()}`,
        text: `slot "${name}" is not declared by the template, so its content`,
      });
    }
    // Only the last fill of a name reaches the slot. For a component tag
    // that carries the marker, an earlier fill is a whole component.
    for (const name of repeatedNamedSlots(inner, componentNames)) {
      if (!declared.slots.has(name.toLowerCase())) continue;
      problems.push({
        key: `repeat:${name.toLowerCase()}`,
        text: `slot "${name}" is filled more than once, so every fill but the last`,
        advice: `Put the content in one element with data-bascik-slot="${name}".`,
      });
    }
  }
  if (
    !declared.hasDefaultSlot &&
    hasRenderableContent(extractDefaultSlotContent(inner, componentNames))
  ) {
    problems.push({
      key: "children",
      text: "the template has no data-bascik-slot element, so the content between its tags",
    });
  }
  let usedIn: string | undefined;
  for (const { key, text, advice } of problems) {
    const id = `${usage.name}\0${key}`;
    if (warned.has(id)) continue;
    warned.add(id);
    const at = (usage as { startIndex?: number }).startIndex ?? 0;
    usedIn ??= sourceFileAt(html, at, filePath ?? "");
    propWarn(
      `${text} ${usedIn ? `used in "${usedIn}" ` : ""}was dropped. ` +
        (advice ?? `Run \`bascik --check\` for a full report.`),
    );
  }
};

/**
 * Expand every component usage in `transpiledHtmlBody`, innermost-first by
 * document position, until none remains. `usedComponents` receives each
 * expanded instance in expansion order; `filePath` names the page for the
 * `bascik-source-file` markers that locate diagnostics.
 */
export const expandComponents = (
  transpiledHtmlBody: string,
  componentList: ComponentList,
  opts: ExpandOptions,
  usedComponents: BascikComponent[] = [],
  filePath?: string,
): TranspileResult => {
  if (filePath && !transpiledHtmlBody.includes(sourceFileStartPrefix())) {
    transpiledHtmlBody = `${sourceFileStart(filePath)}${transpiledHtmlBody}${sourceFileEnd(filePath)}`;
  }

  const { ordinalMap } = opts.instanceState;
  const flatten = opts.flatten ?? ((value: string) => value);
  const warn = opts.warn ?? console.warn;

  // Iterative implementation — avoids keeping O(N) copies of the growing HTML
  // string simultaneously on the call stack (each recursive frame held its own
  // copy, leading to multi-GB heap usage on pages with many component instances).
  let substitutions = 0;
  // The instances being expanded around the search position, outermost
  // first: each template's span in the page, kept current by every splice.
  // A usage found inside an instance of its own name, through templates
  // that each include the next tag, is a cycle (finding 44). A usage nested
  // by the page's own slot content is not, so each step of the chain must be
  // in a template. Cleared whenever the page is edited by name, not offset.
  let openInstances: Array<{
    name: string;
    fileName?: string;
    start: number;
    end: number;
  }> = (opts.openAncestors ?? []).map((open) => ({
    name: open.name,
    fileName: open.fileName,
    // The whole text is inside each of them, whatever is spliced into it.
    start: 0,
    end: Number.POSITIVE_INFINITY,
  }));
  const templateIncludes = new Map<string, boolean>();
  const includesTag = (parent: string, child: string): boolean => {
    const key = `${parent}\0${child}`;
    let found = templateIncludes.get(key);
    if (found === undefined) {
      // Comments, raw text and slot fallback content do not render the tag.
      const template = maskRawTextContent(
        withoutSlotWrappers(
          componentList[parent]?.fileContent ?? "",
          (componentNames ??= new Set(Object.keys(componentList))),
        ),
      ).toLowerCase();
      found = new RegExp(
        `<${child.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s/>]`,
      ).test(template);
      templateIncludes.set(key, found);
    }
    return found;
  };
  // The page with its SVG and MathML CDATA sections blanked (the page
  // itself when it has none), which the mask is read from: a splice reads
  // tokens from it, so nothing inside a section opens a comment or element.
  const blankCdata = opts.inForeignContent
    ? blankForeignCdataInForeignContent
    : blankForeignCdata;
  let maskSource = blankCdata(transpiledHtmlBody);
  let masked = maskBlankedHtml(maskSource);
  // Search cursor (prompt 63). Replacement happens at the FIRST unresolved
  // component, so the prefix before its start is fully resolved and cannot
  // gain new tags; the next search resumes at that start (not its end, so
  // components nested inside the inserted template are still found first).
  // Any operation that edits text outside the known splice resets it to 0.
  let searchFrom = 0;
  // The masker's state at a position before the next substitution, so the
  // mask can be resumed there and the template's own mask spliced in instead
  // of re-masking the page (see spliceRawTextMask). Null when none is known:
  // the next substitution then reads from the start. Reset with the cursor.
  let maskFrom: MaskCheckpoint | null = null;
  // The state after the last spliced-in template, for a substitution at or
  // after it. Null when unknown.
  let maskFromEnd: MaskCheckpoint | null = null;
  // Where closers for a comment or raw-text element left open last occur
  // (found when first needed, then kept current by each splice).
  let maskFacts: MaskFacts = {};
  // Valid while the mask before the checkpoint is unchanged: the splice path only.
  const searchState: ComponentSearchState = {};
  // Where the last close of each component name starts in the mask (an
  // upper bound), found for every name in one pass when first needed and
  // moved with each splice, so an unclosed usage is known to have no close
  // without walking to the end. Found again after a whole re-mask, which
  // that pass is charged with.
  let closeFacts: CloseFacts | undefined;
  let closeFactsFound = false;
  searchState.lastCloseAt = (tagName: string): number => {
    if (closeFacts === undefined) {
      if (closeFactsFound) chargeScan(masked.length);
      closeFacts = new CloseFacts(masked, Object.keys(componentList));
      closeFactsFound = true;
    }
    return closeFacts.at(tagName);
  };
  let componentNames: Set<string> | undefined;
  // Undeclared slots, props, and dropped children are named once per page
  // (the instance state is the page's), not once per instance.
  const warnedUsages = warnedUsagesFor(opts.instanceState);
  const declaredByName = new Map<string, DeclaredMembers>();
  // Whether the next search re-reads the attribute state from the start
  // (after a whole re-mask), for the request-time scan budget.
  let rescanFromStart = false;
  /**
   * Splice `transpiledTag` over the instance found last (at its offsets when
   * known) and keep the mask, the search cursor and the mask checkpoints
   * current for the next search. `resolved`: the text has no usage left to
   * expand (`expandInstance` finished it), so the search goes on after it.
   */
  const spliceInstance = (
    component: BascikComponent,
    transpiledTag: string,
    resolved = false,
  ): void => {
    const { startIndex: sIdx, endIndex: eIdx } = component as {
      startIndex?: number;
      endIndex?: number;
    };
    const offsets =
      typeof sIdx === "number" && typeof eIdx === "number"
        ? { startIndex: sIdx, endIndex: eIdx }
        : undefined;
    // Seamed before any bookkeeping, so the delta, the open instances and the
    // mask all describe the text that is spliced in.
    if (offsets)
      transpiledTag = withSeams(
        transpiledHtmlBody,
        offsets.startIndex,
        transpiledTag,
        component.fileName,
      );
    if (offsets) {
      const delta =
        transpiledTag.length - (offsets.endIndex - offsets.startIndex);
      for (const open of openInstances) open.end += delta;
      if (transpiledTag && !resolved)
        openInstances.push({
          name: component.name,
          fileName: component.fileName,
          start: offsets.startIndex,
          end: offsets.startIndex + transpiledTag.length,
        });
    } else openInstances = [];
    const splicedMask: ReturnType<typeof spliceRawTextMask> | null = offsets
      ? spliceRawTextMask(
          maskSource,
          masked,
          offsets.startIndex,
          offsets.endIndex,
          transpiledTag,
          maskFromEnd && offsets.startIndex >= maskFromEnd.at
            ? maskFromEnd
            : (maskFrom ?? 0),
          maskFacts,
        )
      : null;
    const sourceIsBody = maskSource === transpiledHtmlBody;
    transpiledHtmlBody = replaceTag(
      transpiledHtmlBody,
      component.name,
      transpiledTag,
      masked,
      offsets,
    );
    __componentScanStatsForTests.spliceBytesCopied += transpiledHtmlBody.length;

    // Mask the inserted template too. Without HTML minification (the dev server, or
    // `minify.html: false`) a template keeps its comments, and a component tag named in
    // one, such as a usage note, must stay text instead of being expanded. When the
    // prefix, the replaced usage, and the template are each closed, the template's own
    // mask is spliced in; otherwise a comment or raw-text element could cross the
    // splice boundary, so the whole page is re-masked.
    if (splicedMask?.masked != null && offsets) {
      closeFacts?.splice(
        masked,
        offsets.startIndex,
        offsets.endIndex,
        splicedMask.masked.slice(
          offsets.startIndex,
          offsets.startIndex + transpiledTag.length,
        ),
      );
      masked = splicedMask.masked;
      // The splice brought in no CDATA section (else it fell back), so the
      // template goes into the blanked page as written.
      maskSource = sourceIsBody
        ? transpiledHtmlBody
        : maskSource.slice(0, offsets.startIndex) +
          transpiledTag +
          maskSource.slice(offsets.endIndex);
      searchFrom = offsets.startIndex;
    } else {
      closeFacts = undefined;
      maskSource = blankCdata(transpiledHtmlBody);
      masked = maskBlankedHtml(maskSource);
      chargeScan(transpiledHtmlBody.length);
      rescanFromStart = true;
      searchState.attributeCheckpoint = undefined;
      // A comment or raw-text element opened inside the new content could
      // extend a mask region across the splice boundary only forward, never
      // into the resolved prefix, so resuming at the instance start is still
      // safe; without known indices, be conservative.
      searchFrom = offsets ? offsets.startIndex : 0;
    }
    // Without offsets the edit position is unknown, so verify from the start again.
    maskFrom = splicedMask ? splicedMask.checkpoint : null;
    maskFromEnd = splicedMask?.endCheckpoint ?? null;
    if (!splicedMask) maskFacts = {};
    if (resolved && offsets)
      searchFrom = offsets.startIndex + transpiledTag.length;
    probeSplice(splicedMask?.masked != null && offsets !== undefined);
  };
  /** Report the loop's state to the test-only invariant oracle, when set. */
  const probeSplice = (incremental: boolean): void => {
    const { afterSplice } = __expansionProbeForTests;
    if (!afterSplice) return;
    const facts = closeFacts;
    afterSplice({
      html: transpiledHtmlBody,
      masked,
      searchFrom,
      incremental,
      lastCloseAt: facts && ((tagName) => facts.at(tagName)),
      closerFacts: maskFacts.last && { ...maskFacts.last },
    });
  };
  // Inside an instance's own text, the budget was last spent on it.
  const enclosing = opts.openAncestors?.at(-1);
  let lastTag = enclosing ? `<${enclosing.name}>` : "(unknown)";
  while (true) {
    // Request time only (component-scan-budget.ts): the rescans charged
    // below are bounded per script output, before the next search.
    checkScanBudget(lastTag);
    if (
      substitutions >= opts.limits.maxSubstitutions ||
      transpiledHtmlBody.length > opts.limits.maxOutputBytes
    ) {
      const partial = getFirstComponent(
        transpiledHtmlBody,
        componentList,
        masked,
        searchFrom,
      );
      const tag = partial.name ? `<${partial.name}>` : "(unknown)";
      throw new ComponentExpansionLimitError(substitutions, tag);
    }
    const partial = getFirstComponent(
      transpiledHtmlBody,
      componentList,
      masked,
      searchFrom,
      searchState,
    );
    __expansionProbeForTests.afterSearch?.({
      html: transpiledHtmlBody,
      masked,
      searchFrom,
      found: partial,
    });
    if (!partial.name) {
      return {
        transpiledHtmlBody: flatten(
          stripSourceFileComments(transpiledHtmlBody),
        ),
        usedComponents,
      };
    }
    // Cast: getFirstComponent merges component list data so all required fields are present
    let component = partial as BascikComponent;
    lastTag = `<${component.name}>`;
    {
      const at = (component as { startIndex?: number }).startIndex;
      if (typeof at !== "number") openInstances = [];
      else {
        while (
          openInstances.length > 0 &&
          (openInstances[openInstances.length - 1].end <= at ||
            openInstances[openInstances.length - 1].start > at)
        )
          openInstances.pop();
        const repeat = openInstances.findLastIndex(
          (open) => open.name === component.name,
        );
        if (repeat !== -1) {
          const chain = [
            ...openInstances.slice(repeat).map((open) => open.name),
            component.name,
          ];
          if (
            chain.every((name, i) => i === 0 || includesTag(chain[i - 1], name))
          )
            throw new ComponentCycleError(
              chain,
              openInstances[repeat].fileName,
            );
        }
      }
    }
    {
      // The rescans this search made, and the instance's own reads: the
      // attribute state from the start after a re-mask; a close looked for
      // to the end for a usage without one; and for one with a close, its
      // whole span, which the close search walks and slot resolution copies
      // (each nesting level reads its slot again).
      const found = component as {
        startIndex?: number;
        endIndex?: number;
        closeIndex?: number;
        contentStart?: number;
      };
      if (rescanFromStart)
        chargeScan(found.startIndex ?? transpiledHtmlBody.length);
      rescanFromStart = false;
      if (
        found.closeIndex === -1 &&
        typeof found.contentStart === "number" &&
        !/\/\s*>$/.test(component.content ?? "")
      ) {
        // Unless no close follows at all, which is known without a search.
        if (searchState.lastCloseAt(component.name) >= found.contentStart)
          chargeScan(transpiledHtmlBody.length - found.contentStart);
      } else if (
        typeof found.startIndex === "number" &&
        typeof found.endIndex === "number"
      )
        chargeScan(found.endIndex - found.startIndex);
    }

    if (!component.fileContent) {
      // An empty template (a component file created but not yet written)
      // renders nothing: the usage and what it wraps are removed, and the
      // search goes on to the rest of the page. It is not a used instance:
      // with no markup there is nothing for its CSS or scripts to apply to.
      // The name is kept so the page is rebuilt when the file gets markup.
      opts.instanceState.emptyComponentNames?.add(component.name);
      spliceInstance(component, "");
      substitutions++;
      continue;
    }

    let currentStage: ExpansionStage = "";
    // Prop and binding diagnostics name the component file they are about.
    // It also keeps the search's offsets, which a copy `scope` returns may not.
    const usage = component;
    // The page the search read, so a failure knows the offsets still hold.
    const searchedBody = transpiledHtmlBody;
    const propWarn = (message: string): void =>
      warn(`<${usage.name}> (${usage.fileName || "unknown file"}): ${message}`);
    // The filled instance, when `expandInstance` finishes it after the
    // `try`: a failure inside it is not this instance's.
    let unexpanded: string | undefined;
    try {
      // One stable ID shared across all attribute-scoping passes for this instance.
      const props = extractProps(component.content, warn);
      // Read before attribute bindings are filled (the build fills them
      // before scoping), for the undeclared-usage check below.
      const unscopedTemplate = component.fileContent;
      if (opts.injectAttrProps === "before-scope") {
        currentStage = "prop injection";
        component.fileContent = injectPropAttributes(
          component.fileContent,
          props,
          holdBoundReferences,
          propWarn,
          opts.bindings,
        );
      }
      if (component.fileName) {
        // Components read by listComponents were stamped from the raw file; this
        // only fills in components supplied some other way.
        component.fileContent = stampDirectiveSources(
          component.fileContent,
          component.fileName,
        );
      }

      // Run the scoping pipeline — each step is `BascikComponent → BascikComponent`.
      const currentOrdinal = (ordinalMap.get(component.name) ?? 0) + 1;
      ordinalMap.set(component.name, currentOrdinal);
      const instanceId = opts.mintId(component.name, currentOrdinal);
      currentStage = "attribute scoping";
      const scoped = opts.scope(component, instanceId);
      if (scoped === null) {
        // Not renderable here: the usage stays as written and the search moves
        // past it. Only the scanned prefix is skipped; the mask and the
        // checkpoint still describe an unchanged page.
        const endIndex = (component as { endIndex?: number }).endIndex;
        if (typeof endIndex !== "number") {
          return {
            transpiledHtmlBody: flatten(
              stripSourceFileComments(transpiledHtmlBody),
            ),
            usedComponents,
          };
        }
        searchFrom = endIndex;
        continue;
      }
      component = scoped;
      if (opts.injectAttrProps === "before-scope" && component.fileContent)
        component.fileContent = releaseBoundReferences(component.fileContent);
      if (
        Object.keys(props).length > 0 ||
        (usage.innerContent ?? "").trim() !== ""
      ) {
        componentNames ??= new Set(Object.keys(componentList));
        let declared = declaredByName.get(usage.name);
        if (!declared) {
          // The unscoped template where the build has it, the scoped one
          // where a request render first sees the markup.
          declared = mergeDeclared(
            declaredMembers(unscopedTemplate, componentNames),
            declaredMembers(component.fileContent ?? "", componentNames),
          );
          declaredByName.set(usage.name, declared);
        }
        warnUndeclaredUsage(
          usage,
          declared,
          props,
          searchedBody,
          filePath,
          componentNames,
          warnedUsages,
          propWarn,
        );
      }
      if (opts.injectAttrProps === "after-scope") {
        // A binding that fails is a prop injection failure, not scoping's.
        currentStage = "prop injection";
        const { rewriteIdRefs } = opts;
        const scopedIdNames = component.scopedIdNames ?? {};
        component.fileContent = injectPropAttributes(
          component.fileContent,
          props,
          rewriteIdRefs &&
            ((target, value) => rewriteIdRefs(target, value, scopedIdNames)),
          propWarn,
          opts.bindings,
        );
        currentStage = "attribute scoping";
      }
      // After scoping, not inside it: scoping results are reused across instances by renaming
      // instance IDs, and the ordinal is not an instance ID.
      if (opts.numberSourceUrls) {
        component.fileContent = numberInstanceSourceUrls(
          component.fileContent,
          currentOrdinal,
        );
      }
      component.fileContent = stripPreserveDirectives(
        component.fileContent,
        warn,
      );

      currentStage = "prop injection";
      // Inject props — always call so unused data-bascik-prop-* markers are stripped.
      component.fileContent = injectProps(
        component.fileContent,
        props,
        propWarn,
        opts.bindings,
      );

      currentStage = "slot resolution";
      let transpiledTag: string;
      const hasTemplateSlot =
        component.fileContent.includes("data-bascik-slot");
      if (hasTemplateSlot) {
        componentNames ??= new Set(Object.keys(componentList));
        component.fileContent = removeUnclaimedSlotWrappers(
          keepSlotRoot(component.fileContent),
          componentNames,
        );
      }
      const hasUsageSlot = Boolean(
        component.innerContent &&
        component.innerContent.includes("data-bascik-slot"),
      );
      if (!hasTemplateSlot && !hasUsageSlot) {
        const defaultSlotContent = extractDefaultSlotContent(
          component.innerContent,
        );
        const namedSlots = extractNamedSlotContent(component.innerContent);
        const slotTemplate = replaceNamedSlots(
          component.fileContent,
          namedSlots,
        );
        transpiledTag = replaceDefaultSlots(slotTemplate, defaultSlotContent);
      } else {
        componentNames ??= new Set(Object.keys(componentList));
        const protectedChildren: Array<{
          placeholder: string;
          content: string;
        }> = [];
        let slotTemplate = component.fileContent;
        let childSearchFrom = 0;
        // The usage site's default slot content, computed once. It is also what a default slot
        // marker written inside a nested child's usage tag receives (see below).
        // A usage-site wrapper inside another wrapper's content is slot
        // content no component reads as a wrapper: it renders as its content.
        const usageContent = hasUsageSlot
          ? removeUnclaimedSlotWrappers(
              component.innerContent ?? "",
              componentNames,
            )
          : component.innerContent;
        let defaultSlotContent = extractDefaultSlotContent(
          usageContent,
          componentNames,
        );
        // Dev `originMarkers`: slot content names the slot it fills, before
        // it is forwarded into a nested usage or placed in the template. A
        // usage the page did not write keeps every marker (`slotMarkingFor`).
        const slotMarking = opts.originMarkers
          ? slotMarkingFor(usage.content)
          : undefined;
        if (slotMarking && hasTemplateSlot && defaultSlotContent)
          defaultSlotContent = markElementOrigins(
            defaultSlotContent,
            `slot ${usage.name}`,
            slotMarking,
          );
        while (childSearchFrom < slotTemplate.length) {
          const child = getFirstComponent(
            slotTemplate,
            componentList,
            undefined,
            childSearchFrom,
          ) as Partial<BascikComponent> & {
            startIndex?: number;
            endIndex?: number;
            contentStart?: number;
            closeIndex?: number;
          };
          if (
            typeof child.startIndex !== "number" ||
            typeof child.endIndex !== "number"
          )
            break;
          const placeholder = `<!--__BASCIK_NESTED_COMPONENT_${protectedChildren.length}__-->`;
          let childContent = slotTemplate.slice(
            child.startIndex,
            child.endIndex,
          );
          // Forward the default slot: a valueless `data-bascik-slot` marker written between a
          // child's usage tags is this template's own marker (named wrappers stay with the
          // child). Only the child's inner content is touched, never its opening tag.
          if (
            typeof child.contentStart === "number" &&
            typeof child.closeIndex === "number" &&
            child.closeIndex > child.contentStart
          ) {
            const innerStart = child.contentStart - child.startIndex;
            const innerEnd = child.closeIndex - child.startIndex;
            childContent =
              childContent.slice(0, innerStart) +
              replaceDefaultSlots(
                childContent.slice(innerStart, innerEnd),
                defaultSlotContent,
              ) +
              childContent.slice(innerEnd);
          }
          protectedChildren.push({ placeholder, content: childContent });
          slotTemplate =
            slotTemplate.slice(0, child.startIndex) +
            placeholder +
            slotTemplate.slice(child.endIndex);
          childSearchFrom = child.startIndex + placeholder.length;
        }
        // Resolve named slots from the usage inner HTML.
        const namedSlots = extractNamedSlotContent(
          usageContent,
          componentNames,
        );
        if (slotMarking && hasTemplateSlot) {
          for (const [name, content] of Object.entries(namedSlots))
            namedSlots[name] = markElementOrigins(
              content,
              `slot ${usage.name} ${name}`,
              slotMarking,
            );
        }
        slotTemplate = replaceNamedSlots(
          slotTemplate,
          namedSlots,
          componentNames,
        );

        // Replace <element data-bascik-slot> default slot markers.
        // Named slots were already handled above by replaceNamedSlots.
        transpiledTag = replaceDefaultSlots(slotTemplate, defaultSlotContent);
        for (const { placeholder, content } of protectedChildren) {
          transpiledTag = transpiledTag.replace(placeholder, () => content);
        }
      }

      currentStage = "attribute inheritance";
      // Merge non-bascik attributes from the usage tag onto the component root element.
      if (opts.inheritAttributes) {
        const inheritableAttrs = extractInheritableAttributes(
          component.content,
        );
        transpiledTag = mergeAttributesOntoRoot(
          transpiledTag,
          inheritableAttrs,
          propWarn,
          component.name,
          opts.bindings,
        );
      }

      // Where this instance was written (dev `sourcePositions`), on its root.
      const usedAt = usageSource(component.content);
      if (usedAt !== undefined) {
        transpiledTag = mergeAttributesOntoRoot(transpiledTag, {
          [USAGE_SOURCE_ATTRIBUTE]: usedAt,
        });
      }

      currentStage = "substitution";
      if (opts.finalizeInstance) {
        transpiledTag = opts.finalizeInstance(transpiledTag);
      }
      const { startIndex, endIndex } = component as {
        startIndex?: number;
        endIndex?: number;
      };
      if (
        opts.expandInstance &&
        typeof startIndex === "number" &&
        typeof endIndex === "number"
      ) {
        unexpanded = transpiledTag;
      } else {
        if (component.fileName) {
          transpiledTag = `${sourceFileStart(component.fileName)}${transpiledTag}${sourceFileEnd(component.fileName)}`;
        }
        spliceInstance(component, transpiledTag);
      }

      // The usage slices are slices of the page string, which is a fresh
      // flat copy after each splice: kept, every recorded instance would pin
      // one copy of the whole page, so memory would grow as instances times
      // page size and a self-including component would exhaust the heap
      // before the substitution limit. Nothing after the loop reads them.
      delete component.content;
      delete component.innerContent;
      usedComponents.push(component);
      substitutions++;
    } catch (error) {
      // The usage is stripped below, so nothing of it is left to finish.
      unexpanded = undefined;
      // The limit tripwire throws before the `try`, so nothing here can be a
      // ComponentExpansionLimitError unless a host callback made one.
      opts.onError(component, currentStage, error, transpiledHtmlBody);
      const { startIndex, endIndex } = usage as {
        startIndex?: number;
        endIndex?: number;
      };
      if (
        transpiledHtmlBody === searchedBody &&
        typeof startIndex === "number" &&
        typeof endIndex === "number"
      ) {
        // Strip the usage that failed where the search found it, like an
        // empty template. A search by name from the start of the page would
        // strip the first usage of that name instead, which may lie inside a
        // usage `scope` declined (left as written), and the search would
        // then decline that usage again, minting it a second id.
        spliceInstance(usage, "");
        substitutions++;
      } else if (component.content) {
        // Where the usage is, so the strip gets the same seam a splice does.
        const span = findReplaceTagSpan(
          transpiledHtmlBody,
          component.name,
          masked,
        );
        if (span)
          transpiledHtmlBody =
            transpiledHtmlBody.slice(0, span.start) +
            withSeams(transpiledHtmlBody, span.start, "") +
            transpiledHtmlBody.slice(span.end);
        maskSource = blankCdata(transpiledHtmlBody);
        masked = maskBlankedHtml(maskSource);
        chargeScan(transpiledHtmlBody.length);
        rescanFromStart = true;
        // replaceTag without offsets re-searches from the document start and
        // may have edited text before the cursor; reset conservatively.
        searchFrom = 0;
        openInstances = [];
        maskFrom = null;
        maskFromEnd = null;
        maskFacts = {};
        closeFacts = undefined;
        searchState.attributeCheckpoint = undefined;
        probeSplice(false);
        substitutions++;
      } else {
        // No content to strip — replacing would be a no-op and the while(true)
        // loop would spin on the same tag forever.  Bail out instead.
        return {
          transpiledHtmlBody: stripSourceFileComments(transpiledHtmlBody),
          usedComponents,
        };
      }
    }
    if (unexpanded !== undefined && opts.expandInstance) {
      // Cast: `unexpanded` is set only when the search gave both offsets.
      const { startIndex, endIndex } = component as unknown as {
        startIndex: number;
        endIndex: number;
      };
      const finished = opts.expandInstance(unexpanded, {
        open: [
          ...(opts.openAncestors ?? []),
          { name: component.name, fileName: component.fileName },
        ],
        // The page may grow to the tripwire; the rest of it is not this
        // instance's to spend.
        maxOutputBytes:
          opts.limits.maxOutputBytes -
          (transpiledHtmlBody.length - (endIndex - startIndex)),
        inForeignContent: opts.inForeignContent === true,
      });
      spliceInstance(component, finished, true);
    }
  }
};
