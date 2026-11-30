// Guard re-run for the printed-directive check: runs
// pkg/src/lib/output-directives-reassembly.test.ts unchanged against one
// in-memory mutation of the product code. Nothing on disk changes: a Vite
// transform rewrites the module text as it loads. Each mutation removes one
// piece of the fix alone. Run it through guards.sh, or one mutation by hand
// from pkg/:
//
//   DIRECTIVE_GUARD_MUTANT=no-e1a npx vitest run \
//     --config ../.github/skills/bascik-verify-printed-directives/guards.vitest.config.mjs
//
// DIRECTIVE_GUARD_MUTANT=none is the unmutated baseline. Each mutation's
// `find` must occur exactly once in its file, or the run fails naming it:
// resync the text after a refactor.
import { fileURLToPath } from "node:url";

const pkg = fileURLToPath(new URL("../../../pkg/", import.meta.url));

const names = (alternation) => ({
  file: "html-patterns.ts",
  find: "/data-bascik-(?:build-once|build|server|stream|routes)/gi;",
  replace: `/data-bascik-(?:${alternation})/gi;`,
  extra: {
    find: "/\\s(data-bascik-(?:build-once|build|server|stream|routes))(?=",
    replace: `/\\s(data-bascik-(?:${alternation}))(?=`,
  },
});

// Removal reads placeholders with its own, narrower copy of the planner's
// grammar, which keeps its own.
const narrowPlaceholderType = (regex) => ({
  file: "html-patterns.ts",
  find: "export const findPlaceholderTypeAnchors = (html: string): number[] =>\n  findMarkerAnchors(html, PLACEHOLDER_TYPE_RE, (at) => at);",
  replace: `const NARROW_PLACEHOLDER_TYPE_RE = ${regex};\nexport const findPlaceholderTypeAnchors = (html: string): number[] =>\n  findMarkerAnchors(html, NARROW_PLACEHOLDER_TYPE_RE, (at) => at);`,
});

export const MUTANTS = {
  "no-removal": {
    file: "output-directives.ts",
    find: "const { spans, kept } = scanDirectiveScripts(html);",
    replace:
      "const { spans, kept } = { spans: [] as DirectiveSpan[], kept: [] as KeptOpener[] }; void scanDirectiveScripts;",
  },
  "blind-build": names("build-once|server|stream|routes"),
  "blind-build-once": names("build|server|stream|routes"),
  "blind-server": names("build-once|build|stream|routes"),
  "blind-stream": names("build-once|build|server|routes"),
  "blind-routes": names("build-once|build|server|stream"),
  "case-sensitive": {
    file: "html-patterns.ts",
    find: "/data-bascik-(?:build-once|build|server|stream|routes)/gi;",
    replace: "/data-bascik-(?:build-once|build|server|stream|routes)/g;",
    extra: {
      find: "(data-bascik-(?:build-once|build|server|stream|routes))(?=[\\s=/>]|$)/iy;",
      replace:
        "(data-bascik-(?:build-once|build|server|stream|routes))(?=[\\s=/>]|$)/y;",
    },
  },
  "adapter-no-agreement": {
    file: "site-graph-paths.ts",
    find: "if (end === -1 || plannerEnds.get(open.start) !== end) continue;",
    replace: "if (end === -1) continue;",
  },
  "adapter-no-binding": {
    file: "site-graph.ts",
    find: "  const placed = new Set<string>();\n  for (const id of scriptIds) {",
    replace:
      "  const placed = new Set<string>();\n  for (const id of scriptIds.slice(0, 0)) {",
  },
  "tag-space-marker": {
    file: "html-patterns.ts",
    find: "/\\s(data-bascik-(?:build-once",
    replace: "/[\\t\\n\\f\\r ](data-bascik-(?:build-once",
  },
  "tag-space-after-name": {
    file: "html-patterns.ts",
    find: "(data-bascik-(?:build-once|build|server|stream|routes))(?=[\\s=/>]|$)/iy;",
    replace:
      "(data-bascik-(?:build-once|build|server|stream|routes))(?=[\\t\\n\\f\\r =/>]|$)/iy;",
  },
  "opener-no-slash": {
    file: "output-directives.ts",
    find: "    if (!isScriptOpenerAt(html, at)) {",
    replace: '    if (!isScriptOpenerAt(html, at) || html[at + 7] === "/") {',
  },
  // The old ATTR chain: a name after the first raw `>`, quoted or not, is
  // not read.
  "chain-not-quote-aware": {
    file: "output-directives.ts",
    find: "    const marker = markerAt(chainStart);\n",
    replace:
      '    const rawGt = html.indexOf(">", chainStart);\n    const anyMarker = markerAt(chainStart);\n    const marker = anyMarker !== -1 && rawGt !== -1 && anyMarker > rawGt ? -1 : anyMarker;\n',
  },
  "chain-stops-at-js-space": {
    file: "output-directives.ts",
    find: "    const marker = markerAt(chainStart);\n",
    replace:
      "    const jsSpace = html.slice(chainStart).search(/[\\u00a0\\v\\u2028\\ufeff]/);\n    const anyMarker = markerAt(chainStart);\n    const marker = anyMarker !== -1 && jsSpace !== -1 && anyMarker > chainStart + jsSpace ? -1 : anyMarker;\n",
  },
  "placeholder-space-only": narrowPlaceholderType(
    String.raw`/ type[\t\n\f\r ]*=[\t\n\f\r ]*(?:"[\t\n\f\r ]*text\/bascik-server[\t\n\f\r ]*"|'[\t\n\f\r ]*text\/bascik-server[\t\n\f\r ]*'|text\/bascik-server(?=[\t\n\f\r >]))/gi`,
  ),
  "placeholder-tight-equals": narrowPlaceholderType(
    String.raw`/[\t\n\f\r /]type=(?:"text\/bascik-server"|'text\/bascik-server'|text\/bascik-server(?=[\t\n\f\r >]))/gi`,
  ),
  "no-placeholders": {
    file: "output-directives.ts",
    find: "const placeholderAnchors = findPlaceholderTypeAnchors(html);",
    replace:
      "const placeholderAnchors: number[] = []; void findPlaceholderTypeAnchors;",
  },
  "no-tail-prefix": {
    file: "output-directives.ts",
    find: "const tail = scriptOpenerPrefixStart(html, from, to);",
    replace: "const tail = -1 as number; void scriptOpenerPrefixStart;",
  },
  "tail-only-at-output-end": {
    file: "output-directives.ts",
    find: "const tail = scriptOpenerPrefixStart(html, from, to);",
    replace:
      "const tail = to === html.length ? scriptOpenerPrefixStart(html, from, to) : -1;",
  },
  "tail-only-before-spans": {
    file: "output-directives.ts",
    find: "const tail = scriptOpenerPrefixStart(html, from, to);",
    replace:
      "const tail = to !== html.length ? scriptOpenerPrefixStart(html, from, to) : -1;",
  },
  "tail-only-bare-lt": {
    file: "output-directives.ts",
    find: "const tail = scriptOpenerPrefixStart(html, from, to);",
    replace:
      "const anyTail = scriptOpenerPrefixStart(html, from, to);\n    const tail = anyTail !== -1 && to - anyTail > 1 ? -1 : anyTail;",
  },
  "tail-skipped-after-kept-escape": {
    file: "output-directives.ts",
    find: "if (tail !== -1 && escapes.at(-1)?.[0] !== tail) {",
    replace: "if (tail !== -1 && escapes.length === 0) {",
  },
  "prefix-case-sensitive": {
    file: "element-content-scan.ts",
    find: 'return nameAt(html.slice(lt + 1, to), 0, "script".slice(0, letters))',
    replace: 'return html.slice(lt + 1, to) === "script".slice(0, letters)',
  },
  "prefix-max-4-letters": {
    file: "element-content-scan.ts",
    find: "for (let letters = 0; letters <= 6; letters++) {",
    replace: "for (let letters = 0; letters <= 4; letters++) {",
  },
  "no-guard-at-all": {
    file: "output-directives.ts",
    find: '    let text = "";\n    let cursor = from;',
    replace:
      '    escapes.length = 0;\n    let text = "";\n    let cursor = from;',
  },
  "no-unfinished-escape": {
    file: "output-directives.ts",
    find: "if (gt === -1 || runsAcrossMarkup(at, gt)) {",
    replace: "if (gt !== -1 && runsAcrossMarkup(at, gt)) {",
  },
  "no-e1a": {
    file: "output-directives.ts",
    find: "if (gt === -1 || runsAcrossMarkup(at, gt)) {",
    replace: "if (gt === -1) {",
  },
  "markup-without-comments": {
    file: "output-directives.ts",
    find: "if (letter || code === 0x21) starts.push(lt);",
    replace: "if (letter) starts.push(lt);",
  },
  "markup-lowercase-only": {
    file: "output-directives.ts",
    find: "const letter = (code | 0x20) >= 0x61 && (code | 0x20) <= 0x7a;",
    replace: "const letter = code >= 0x61 && code <= 0x7a;",
  },
  "markup-no-end-tags": {
    file: "output-directives.ts",
    find: "else if (code === 0x2f && !isScriptEndTagAt(lt)) starts.push(lt);",
    replace: "else if (false as boolean) starts.push(lt);",
  },
  "script-end-tags-count": {
    file: "output-directives.ts",
    find: "else if (code === 0x2f && !isScriptEndTagAt(lt)) starts.push(lt);",
    replace: "else if (code === 0x2f) starts.push(lt);",
  },
  "pointer-skips-chain": {
    file: "output-directives.ts",
    find: "return first < markup.length && markup[first] < gt;",
    replace:
      "const hit = first < markup.length && markup[first] < gt;\n    while (first < markup.length && markup[first] < gt) first++;\n    return hit;",
  },
  "code-kept-as-tag": {
    file: "output-directives.ts",
    find: 'kept.push([at, insideBody ? textInBody() : "html"]);',
    replace:
      'kept.push([at, insideBody && textInBody() !== "html" ? "tag" : "html"]);',
  },
  "code-as-html-text": {
    file: "output-directives.ts",
    find: 'kept.push([at, insideBody ? textInBody() : "html"]);',
    replace: 'kept.push([at, "html"]); void textInBody;',
  },
  "code-escapes-lt": {
    file: "output-directives.ts",
    find: 'return [as === "code" ? `<\\\\u00${hex}` : `<\\\\${hex} `, 2];',
    replace: 'return [as === "code" ? "\\\\u003c" : `<\\\\${hex} `, 1];',
  },
  "css-as-html-text": {
    file: "output-directives.ts",
    find: "if (at >= rawTo && isStyleOpenerAt(html, at)) {",
    replace: "if (at < 0 && isStyleOpenerAt(html, at)) {",
  },
  "unfinished-only-with-names": {
    file: "output-directives.ts",
    find: "if (gt === -1 || runsAcrossMarkup(at, gt)) {",
    replace:
      "if ((anchors.length > 0 && gt === -1) || (gt !== -1 && runsAcrossMarkup(at, gt))) {",
  },
  "markup-only-with-names": {
    file: "output-directives.ts",
    find: "if (gt === -1 || runsAcrossMarkup(at, gt)) {",
    replace:
      "if (gt === -1 || (anchors.length > 0 && runsAcrossMarkup(at, gt))) {",
  },
  "open-tag-only": {
    file: "output-directives.ts",
    find: "end = closer === -1 ? gt + 1 : closers.ends[closer];",
    replace: "end = gt + 1;",
  },
  "unfinished-tag-alone": {
    file: "output-directives.ts",
    find: "let end = html.length;",
    replace: "let end = chainStart;",
  },
  "call-site-off": {
    file: "build-scripts.ts",
    find: ": removeOutputDirectives(scoped);",
    replace: ": { html: scoped, removed: [] as string[] };",
  },
  "scope-after-removal": {
    file: "build-scripts.ts",
    find: ": removeOutputDirectives(scoped);",
    replace:
      ': ((cleaned) => ({ ...cleaned, html: outputScope ? applyOutputScope(cleaned.html, outputScope) : cleaned.html }))(removeOutputDirectives(output ?? ""));',
  },
  "scope-twice": {
    file: "build-scripts.ts",
    find: ": removeOutputDirectives(scoped);",
    replace:
      ": ((cleaned) => ({ ...cleaned, html: outputScope ? applyOutputScope(cleaned.html, outputScope) : cleaned.html }))(removeOutputDirectives(scoped));",
  },
  "base-ascii-space": {
    file: "base-path.ts",
    find: "return `${match[0]}${rawName}=${quote}${rewritten}${quote}`;",
    replace: "return ` ${rawName}=${quote}${rewritten}${quote}`;",
  },
  "base-js-space-to-ascii": {
    file: "base-path.ts",
    find: "return `${match[0]}${rawName}=${quote}${rewritten}${quote}`;",
    replace:
      'return `${/[\\t\\n\\f\\r ]/.test(match[0]) ? match[0] : " "}${rawName}=${quote}${rewritten}${quote}`;',
  },
  "escaped-warning-no-causes": {
    file: "build-scripts.ts",
    find: '`That is an open tag with no >, one where an apostrophe in an unquoted value (data-author=O\'Brien) opens a quote, or one holding markup in an attribute value (data-note="a<b"). ` +\n',
    replace: "",
  },
  "no-escaped-warning": {
    file: "build-scripts.ts",
    find: "  if (escapedOpenTags > 0) {",
    replace: "  if ((false as boolean) && escapedOpenTags > 0) {",
  },
  "placeholder-warning-dropped": {
    file: "build-scripts.ts",
    find: "    removedPlaceholders += placeholders;",
    replace: "    void placeholders;",
  },
  "splice-left-to-right": {
    file: "build-scripts.ts",
    find: "tasks.sort((a, b) => b.index - a.index);",
    replace: "tasks.sort((a, b) => a.index - b.index);",
  },
  "no-splice-lead": {
    file: "build-scripts.ts",
    find: "scriptOpenerPrefixStart(result, Math.max(0, index - 7), index) !== -1",
    replace: "false",
  },
  "splice-lead-only-bare-lt": {
    file: "build-scripts.ts",
    find: "scriptOpenerPrefixStart(result, Math.max(0, index - 7), index) !== -1",
    replace: "result.charCodeAt(index - 1) === 0x3c",
  },
  "splice-lead-only-nonempty": {
    file: "build-scripts.ts",
    find: "BascikConfig.security?.stripDirectiveScripts !== false &&\n      scriptOpenerPrefixStart(",
    replace:
      'emitted !== "" &&\n      BascikConfig.security?.stripDirectiveScripts !== false &&\n      scriptOpenerPrefixStart(',
  },
  "no-lead-seam": {
    file: "component-expansion-core.ts",
    find: "start > 0 && page.charCodeAt(start - 1) === 0x3c /* < */",
    replace: "false",
  },
  "lead-seam-only-empty": {
    file: "component-expansion-core.ts",
    find: "start > 0 && page.charCodeAt(start - 1) === 0x3c /* < */",
    replace:
      'text === "" && start > 0 && page.charCodeAt(start - 1) === 0x3c /* < */',
  },
  "error-strip-no-seam": {
    file: "component-expansion-core.ts",
    find: 'withSeams(transpiledHtmlBody, span.start, "") +',
    replace: '"" +',
  },
  "no-trail-seam": {
    file: "component-expansion-core.ts",
    find: "const trail = endsInScriptOpenerPrefix(text, renderedEnd)",
    replace:
      "const trail = false && endsInScriptOpenerPrefix(text, renderedEnd)",
  },
  "trail-only-bare-lt": {
    file: "component-expansion-core.ts",
    find: "const trail = endsInScriptOpenerPrefix(text, renderedEnd)",
    replace:
      'const trail = endsInScriptOpenerPrefix(text, renderedEnd) && text[renderedEnd - 1] === "<"',
  },
  "trail-ignores-end-marker": {
    file: "component-expansion-core.ts",
    find: "const trail = endsInScriptOpenerPrefix(text, renderedEnd)",
    replace:
      "const trail = endsInScriptOpenerPrefix(text, text.length + 0 * renderedEnd)",
  },
  "no-seams-at-all": {
    file: "component-expansion-core.ts",
    find: '  return lead === "" && trail === "" ? text : lead + text + trail;',
    replace: '  return lead === "" && trail === "" ? text : text;',
  },
  "no-marker-nonce": {
    file: "component-expansion-core.ts",
    find: "removeMarkerComments(html, sourceFileStartPrefix()),\n    sourceFileEndPrefix(),",
    replace:
      'removeMarkerComments(html, "<!--bascik-source-file:"),\n    "<!--bascik-source-file-end:",',
  },
  "nonce-guessable": {
    file: "source-file-markers.ts",
    find: "globalThis.crypto.getRandomValues(bytes);",
    replace: "bytes.fill(0);",
  },
  "no-page-binding": {
    file: "server-scripts.ts",
    find: "if (owner !== undefined && owner !== ownPage)",
    replace: "if (owner !== undefined && owner !== ownPage && false)",
  },
  "no-once": {
    file: "server-scripts.ts",
    find: "if (plannedIds.has(placeholderId))",
    replace: "if (plannedIds.has(placeholderId) && false)",
  },
  "mem-unbound": {
    file: "mem.ts",
    find: "          absolutePagePath,\n          relativePagePath,\n        );",
    replace: "          absolutePagePath,\n        );",
  },
  "mem-shadowed": {
    file: "mem.ts",
    find: "        const plan = planServerScripts(",
    replace:
      "        const relativePagePath = undefined;\n        const plan = planServerScripts(",
  },
  "readsitegraph-unbound": {
    file: "site-graph.ts",
    find: "      assertPageOwnsPlaceholders(rel, scriptIds);",
    replace: "",
  },
  "causes-old-advice": {
    file: "server-scripts.ts",
    find: '  "Its HTML in dist/ was copied or edited from another page (by hand or by a pipeline.exec step), or a build script printed the placeholder with security.stripDirectiveScripts off. " +\n  "Remove the placeholder from the page, or run `bascik --build` again if dist/ is out of date.";',
    replace: '  "Run `bascik --build` to regenerate dist/.";',
  },
  "no-js-guard": {
    file: "page-minification.ts",
    find: 'return unlessDirectivesChanged(html, parts.join(""), "inline scripts", where);',
    replace: 'return parts.join("");',
  },
  "no-css-guard": {
    file: "page-minification.ts",
    find: 'return unlessDirectivesChanged(html, minified, "inline styles", where);',
    replace: "return minified;",
  },
  "no-html-guard": {
    file: "page-minification.ts",
    find: 'return unlessDirectivesChanged(html, minified, "HTML", where, {',
    replace:
      'return minified ?? unlessDirectivesChanged(html, minified, "HTML", where, {',
  },
  "baseline-no-seams": {
    file: "html-minifier.ts",
    find: "withoutComments: removeHtmlRanges(htmlString, plan.comments).html,",
    replace:
      "withoutComments: plan.comments.reduceRight((text, c) => text.slice(0, c.start) + text.slice(c.end), htmlString),",
  },
  "html-guard-raw-baseline": {
    file: "page-minification.ts",
    find: "baseline: withoutComments,",
    replace: "baseline: html,",
  },
  "no-open-compare": {
    file: "page-minification.ts",
    find: "element.open === is[index].open &&",
    replace: "",
  },
  "no-body-compare": {
    file: "page-minification.ts",
    find: "element.body === is[index].body &&",
    replace: "",
  },
  "no-close-compare": {
    file: "page-minification.ts",
    find: "&&\n        element.close === is[index].close,",
    replace: ",",
  },
  "count-only": {
    file: "page-minification.ts",
    find: "    was.length === is.length &&\n    was.every(",
    replace: "    was.length === is.length &&\n    ([] as typeof was).every(",
  },
  "no-removal-parts": {
    file: "page-minification.ts",
    find: "  return directiveScriptParts(html).map(({ open, body, close }) => ({",
    replace:
      "  return directiveScriptParts(html).slice(0, 0).map(({ open, body, close }) => ({",
  },
  "early-return-on-length": {
    file: "page-minification.ts",
    find: "    minified === html ||\n",
    replace: "    minified.length === html.length ||\n",
  },
  "no-ts-guard": {
    file: "page-typescript.ts",
    find: "if (!sameDirectiveScripts(html, compiled))",
    replace: "if (false && !sameDirectiveScripts(html, compiled))",
  },
  "ts-guard-after-inline": {
    file: "page-typescript.ts",
    find: "if (!sameDirectiveScripts(html, compiled))",
    replace: "if (!sameDirectiveScripts(pageTs.html, compiled))",
  },
  "collapse-js-space": {
    file: "page-minification.ts",
    find: String.raw`collapseTagSpace ? text.replace(/[\t\n\f\r ]+/g, " ") : text;`,
    replace: String.raw`collapseTagSpace ? text.replace(/\s+/g, " ") : text;`,
  },
  "transpile-ts-fallback": {
    file: "page-transpile.ts",
    find: "      return value;\n    },\n  );\n  htmlWithBuildOutput = pageTs.html;",
    replace:
      "      return value;\n    },\n  ).catch(async () => {\n    const inlined = await inlinePageTypeScriptScripts(htmlWithBuildOutput, pagePath, rawHtml);\n    const html = await transformTypeScriptScriptTags(inlined.html, pagePath, {\n      afterCompile: async (code) => (await bundleBrowserImports(code, { sourceFile: pagePath, inline: true, wrap: true })).code,\n    });\n    return { html, dependencies: inlined.dependencies };\n  });\n  htmlWithBuildOutput = pageTs.html;",
    extra: {
      find: 'import { recursivelyTranspile } from "./component-expansion.ts";',
      replace:
        'import { recursivelyTranspile } from "./component-expansion.ts";\nimport { transformTypeScriptScriptTags } from "./typescript.ts";\nimport { bundleBrowserImports } from "./browser-imports.ts";\nimport { inlinePageTypeScriptScripts } from "./page-typescript.ts";',
    },
  },
  "transpile-html-bypass": {
    file: "page-transpile.ts",
    find: "      transpiledHtmlBody = minifyPageHtml(transpiledHtmlBody, relativePagePath);",
    replace:
      "      transpiledHtmlBody = (minifyPageHtml(transpiledHtmlBody, relativePagePath), minifyHtmlRaw(transpiledHtmlBody));",
    extra: {
      find: 'import { recursivelyTranspile } from "./component-expansion.ts";',
      replace:
        'import { recursivelyTranspile } from "./component-expansion.ts";\nimport { minifyHtml as minifyHtmlRaw } from "./html-minifier.ts";',
    },
  },
};

const name = process.env.DIRECTIVE_GUARD_MUTANT ?? "";
const mutant = name === "none" ? undefined : MUTANTS[name];
if (name && name !== "none" && !mutant)
  throw new Error(`unknown DIRECTIVE_GUARD_MUTANT ${name}`);

const count = (code, text) => code.split(text).length - 1;
const apply = (code, { find, replace }, file) => {
  const found = count(code, find);
  if (found !== 1)
    throw new Error(
      `mutation ${name}: ${JSON.stringify(find)} occurs ${found} times in ${file}`,
    );
  return code.replace(find, () => replace);
};

export default {
  root: pkg,
  plugins: [
    {
      name: "directive-guard-mutant",
      enforce: "pre",
      transform(code, id) {
        if (!mutant || !id.endsWith(`/src/lib/${mutant.file}`)) return null;
        let next = apply(code, mutant, mutant.file);
        if (mutant.extra) next = apply(next, mutant.extra, mutant.file);
        console.error(`[guard mutant ${name}] applied to ${mutant.file}`);
        return { code: next, map: null };
      },
    },
  ],
  test: {
    // DIRECTIVE_GUARD_INCLUDE names other test files (comma-separated), for
    // the rows a unit test catches instead of the check.
    include: process.env.DIRECTIVE_GUARD_INCLUDE?.split(",") ?? [
      "src/lib/output-directives-reassembly.test.ts",
    ],
    env: { BASCIK_VERIFY_SCOPING_TEMPLATES: "1" },
    globalSetup: ["./vitest.coverage-setup.ts"],
    // Vitest 5 caches transformed modules on disk by file content, which
    // would replay one mutation's module in the next run.
    fsModuleCache: false,
    testTimeout: 600_000,
  },
};
