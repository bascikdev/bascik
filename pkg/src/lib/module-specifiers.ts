import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { REGEX_PRECEDING_KEYWORDS } from "./js-minifier.ts";
import { regexLiteralEnd } from "./js-literal-spans.ts";

export interface ModuleSpecifier {
  start: number;
  end: number;
  value: string;
}

interface Token {
  type: "identifier" | "string" | "punctuation";
  value: string;
  start: number;
  end: number;
}

// Character classes as char-code tests. `scanCode` runs these once per source
// character, and `RegExp.prototype.test` on a one-character string was the
// largest self-time frame family in the tokenizer. Each predicate is verified
// exhaustively against the regex it replaced across the whole BMP in
// module-specifiers-scan.test.ts.
const isSpaceCode = (code: number): boolean => {
  // ECMAScript WhiteSpace + LineTerminator, exactly the `\s` class.
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  if (code < 0xa0) return false;
  return (
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
};
const isAlphaCode = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
const isDigitCode = (code: number): boolean => code >= 48 && code <= 57;
// Outside ASCII, whatever is not a space can only be part of a name (`prixé`).
const isIdStartCode = (code: number): boolean =>
  isAlphaCode(code) ||
  code === 95 ||
  code === 36 ||
  (code > 127 && !isSpaceCode(code));
const isIdPartCode = (code: number): boolean =>
  isIdStartCode(code) || isDigitCode(code);
const isNumberPartCode = (code: number): boolean =>
  isAlphaCode(code) || isDigitCode(code) || code === 95 || code === 46;

/** Test-only: the predicates above, for the exhaustive BMP equivalence test. */
export const __charClassesForTests = {
  isSpace: isSpaceCode,
  isAlpha: isAlphaCode,
  isDigit: isDigitCode,
  isIdStart: isIdStartCode,
  isIdPart: isIdPartCode,
  isNumberPart: isNumberPartCode,
};

/** Test-only: counts tokenizer invocations for the single-pass guard. */
export const __tokenizeStatsForTests = {
  tokenizeCalls: 0,
  reset(): void {
    this.tokenizeCalls = 0;
  },
};

const CONTROL_HEAD_KEYWORDS = new Set([
  "catch",
  "for",
  "if",
  "switch",
  "while",
  "with",
]);
const STATEMENT_PREFIX_KEYWORDS = new Set(["do", "else", "finally", "try"]);

interface DelimiterContext {
  character: "(" | "{" | "[";
  allowsRegexAfterClose: boolean;
}

/**
 * Whether the operator at `index`, which follows a value, leaves it a value: `++`, `--`, or
 * TypeScript's `!`. A `/` after one divides.
 */
const isPostfixOperator = (source: string, index: number): boolean => {
  const character = source[index];
  if (character === "!") return !isSpaceCode(source.charCodeAt(index - 1));
  return (
    (character === "+" || character === "-") &&
    (source[index + 1] === character || source[index - 1] === character)
  );
};

/** Whether the name at `start` is a property or private name (`a.if`, `this.#in`), so never a keyword. */
const isMemberName = (source: string, start: number): boolean =>
  source[start - 1] === "." || source[start - 1] === "#";

const tokenizeJavaScript = (source: string): Token[] => {
  __tokenizeStatsForTests.tokenizeCalls++;
  const tokens: Token[] = [];

  const scanCode = (start: number, stopAtClosingBrace: boolean): number => {
    let index = start;
    let braceDepth = 0;
    let canStartRegex = true;
    let statementExpected = true;
    const delimiters: DelimiterContext[] = [];

    while (index < source.length) {
      const character = source[index];
      const code = source.charCodeAt(index);
      const next = source[index + 1];

      if (isSpaceCode(code)) {
        index++;
        continue;
      }

      if (character === "/" && next === "/") {
        index += 2;
        while (index < source.length && source[index] !== "\n") index++;
        continue;
      }

      if (character === "/" && next === "*") {
        index += 2;
        while (
          index < source.length &&
          !(source[index] === "*" && source[index + 1] === "/")
        )
          index++;
        index = Math.min(index + 2, source.length);
        continue;
      }

      if (character === "'" || character === '"') {
        const quote = character;
        const tokenStart = index;
        index++;
        while (index < source.length) {
          if (source[index] === "\\") {
            index += 2;
          } else if (source[index] === quote) {
            index++;
            break;
          } else {
            index++;
          }
        }
        tokens.push({
          type: "string",
          value: source.slice(tokenStart + 1, index - 1),
          start: tokenStart + 1,
          end: index - 1,
        });
        canStartRegex = false;
        continue;
      }

      if (character === "`") {
        index++;
        while (index < source.length) {
          if (source[index] === "\\") {
            index += 2;
          } else if (source[index] === "`") {
            index++;
            break;
          } else if (source[index] === "$" && source[index + 1] === "{") {
            index = scanCode(index + 2, true);
          } else {
            index++;
          }
        }
        canStartRegex = false;
        statementExpected = false;
        continue;
      }

      if (character === "/" && canStartRegex) {
        index = regexLiteralEnd(source, index);
        canStartRegex = false;
        statementExpected = false;
        continue;
      }

      if (isIdStartCode(code)) {
        const tokenStart = index++;
        while (index < source.length && isIdPartCode(source.charCodeAt(index)))
          index++;
        const value = source.slice(tokenStart, index);
        tokens.push({
          type: "identifier",
          value,
          start: tokenStart,
          end: index,
        });
        // Where an expression may start, `of` is a variable: the keyword of a
        // `for` follows a name.
        canStartRegex =
          REGEX_PRECEDING_KEYWORDS.has(value) &&
          !isMemberName(source, tokenStart) &&
          !(value === "of" && canStartRegex);
        statementExpected = STATEMENT_PREFIX_KEYWORDS.has(value);
        continue;
      }

      if (isDigitCode(code)) {
        index++;
        while (
          index < source.length &&
          isNumberPartCode(source.charCodeAt(index))
        )
          index++;
        canStartRegex = false;
        statementExpected = false;
        continue;
      }

      if (character === "{" && stopAtClosingBrace) {
        braceDepth++;
      } else if (character === "}" && stopAtClosingBrace) {
        if (braceDepth === 0) return index + 1;
        braceDepth--;
      }

      tokens.push({
        type: "punctuation",
        value: character,
        start: index,
        end: index + 1,
      });
      const previousToken = tokens[tokens.length - 2];
      if (character === "(") {
        delimiters.push({
          character,
          allowsRegexAfterClose:
            previousToken?.type === "identifier" &&
            CONTROL_HEAD_KEYWORDS.has(previousToken.value) &&
            !isMemberName(source, previousToken.start),
        });
        canStartRegex = true;
        statementExpected = false;
      } else if (character === "{") {
        const isStatementBlock =
          statementExpected ||
          previousToken?.value === ")" ||
          (previousToken?.value === ">" &&
            tokens[tokens.length - 3]?.value === "=");
        delimiters.push({ character, allowsRegexAfterClose: isStatementBlock });
        canStartRegex = true;
        statementExpected = true;
      } else if (character === "[") {
        delimiters.push({ character, allowsRegexAfterClose: false });
        canStartRegex = true;
        statementExpected = false;
      } else if (character === ")" || character === "}" || character === "]") {
        const expectedOpen =
          character === ")" ? "(" : character === "}" ? "{" : "[";
        const delimiter =
          delimiters.at(-1)?.character === expectedOpen
            ? delimiters.pop()
            : undefined;
        canStartRegex = delimiter?.allowsRegexAfterClose ?? false;
        statementExpected = canStartRegex;
      } else if (canStartRegex || !isPostfixOperator(source, index)) {
        canStartRegex = true;
        statementExpected = character === ";";
      }
      index++;
    }

    return index;
  };

  scanCode(0, false);
  return tokens.sort((left, right) => left.start - right.start);
};

/**
 * With `runOnly`, only the specifiers whose file runs when the source does: a
 * static `import` or `export ... from`, and `await import("...")`. An
 * `import type` or `export type` is erased, and `import("...")` without
 * `await` may be a type (`type Book = import("./book.ts").Book`).
 */
const moduleSpecifiersFromTokens = (
  tokens: Token[],
  runOnly = false,
): ModuleSpecifier[] => {
  const specifiers: ModuleSpecifier[] = [];

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (
      token.type !== "identifier" ||
      (token.value !== "import" && token.value !== "export")
    )
      continue;
    if (tokens[index - 1]?.value === ".") continue;

    const next = tokens[index + 1];
    if (runOnly && next?.value === "type") continue;
    if (token.value === "import" && next?.type === "string") {
      specifiers.push(next);
      continue;
    }
    if (
      token.value === "import" &&
      next?.value === "(" &&
      tokens[index + 2]?.type === "string"
    ) {
      if (!runOnly || tokens[index - 1]?.value === "await")
        specifiers.push(tokens[index + 2]);
      continue;
    }

    for (let cursor = index + 1; cursor < tokens.length; cursor++) {
      const candidate = tokens[cursor];
      if (
        candidate.value === ";" ||
        (candidate.type === "identifier" &&
          (candidate.value === "import" || candidate.value === "export"))
      ) {
        break;
      }
      if (
        candidate.type === "identifier" &&
        candidate.value === "from" &&
        tokens[cursor + 1]?.type === "string"
      ) {
        specifiers.push(tokens[cursor + 1]);
        break;
      }
    }
  }

  return specifiers;
};

const callArgumentLiteralsFromTokens = (tokens: Token[]): ModuleSpecifier[] =>
  tokens.filter(
    (token, index): token is Token & ModuleSpecifier =>
      token.type === "string" && ["(", ","].includes(tokens[index - 1]?.value),
  );

export const findModuleSpecifiers = (source: string): ModuleSpecifier[] =>
  moduleSpecifiersFromTokens(tokenizeJavaScript(source));

export const findCallArgumentStringLiterals = (
  source: string,
): ModuleSpecifier[] =>
  callArgumentLiteralsFromTokens(tokenizeJavaScript(source));

/**
 * True when the code reads the current time: `new Date()` or `Date()` with no
 * argument, `new Date` without parentheses, `Date.now`, or `Temporal.Now`.
 * `new Date(value)` does not count, nor do words in a comment, a string or the
 * text of a template literal: none of them is an identifier token.
 */
const readsClockInTokens = (source: string, tokens: Token[]): boolean =>
  tokens.some((token, index) => {
    if (token.type !== "identifier") return false;
    const next = tokens[index + 1];
    const afterNext = tokens[index + 2];
    if (token.value === "Temporal")
      return next?.value === "." && afterNext?.value === "Now";
    if (token.value !== "Date") return false;
    if (next?.value === ".") return afterNext?.value === "now";
    if (next?.value !== "(") return tokens[index - 1]?.value === "new";
    // Numbers and template literals are not tokens, so read what is written
    // between the parentheses.
    return (
      afterNext?.value === ")" &&
      source
        .slice(next.end, afterNext.start)
        .replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "")
        .trim() === ""
    );
  });

/**
 * The names of the environment variables the source reads where the name is
 * written out: `process.env.NAME`, `process.env["NAME"]`, and
 * `const { NAME } = process.env`. An assignment (`process.env.NAME = x`) or
 * a `delete` is not a read. A read after an assignment still counts: the
 * assignment may not have run. The tokens hold no comment or string text, so
 * a mention there is not a read either. One pass over the tokens.
 */
const environmentReadsFromTokens = (tokens: Token[]): string[] => {
  const names = new Set<string>();
  // The names listed so far in each open bracket: `{ A, B: b = 1 }` lists A and B.
  const open: string[][] = [];
  let closed: { index: number; names: string[] } | undefined;

  const punctuationAt = (index: number): string | undefined =>
    tokens[index]?.type === "punctuation" ? tokens[index].value : undefined;

  for (let index = 0; index < tokens.length; index++) {
    const { type, value } = tokens[index];
    if (type === "punctuation") {
      if (value === "{" || value === "(" || value === "[") open.push([]);
      else if (value === "}" || value === ")" || value === "]")
        closed = { index, names: open.pop() ?? [] };
      continue;
    }
    const before = punctuationAt(index - 1);
    if (before === "{" || before === ",") open.at(-1)?.push(value);
    if (type !== "identifier" || value !== "process") continue;

    // `process.env`, with `?.` written as two tokens.
    let next = index + 1;
    if (punctuationAt(next) === "?") next++;
    if (punctuationAt(next) !== "." || tokens[next + 1]?.value !== "env")
      continue;
    next += 2;
    if (punctuationAt(next) === "?" && punctuationAt(next + 1) === ".") next++;

    let name: string | undefined;
    if (punctuationAt(next) === "." && punctuationAt(next + 1) !== "[") {
      name = tokens[next + 1]?.value;
      next += 2;
    } else if (punctuationAt(next) === "." || punctuationAt(next) === "[") {
      if (punctuationAt(next) === ".") next++;
      if (
        tokens[next + 1]?.type === "string" &&
        punctuationAt(next + 2) === "]"
      )
        name = tokens[next + 1].value;
      next += 3;
    } else if (before === "=" && closed?.index === index - 2) {
      for (const listed of closed.names) names.add(listed);
    }
    if (name === undefined) continue;
    const isAssigned =
      punctuationAt(next) === "=" && punctuationAt(next + 1) !== "=";
    const isDeleted =
      tokens[index - 1]?.type === "identifier" &&
      tokens[index - 1].value === "delete";
    if (!isAssigned && !isDeleted) names.add(name);
  }
  return [...names];
};

export interface ScriptScan {
  moduleSpecifiers: ModuleSpecifier[];
  runtimeImports: ModuleSpecifier[];
  callArgumentLiterals: ModuleSpecifier[];
  environmentReads: string[];
  /** Whether the code reads the current time. */
  readsClock: boolean;
}

/**
 * Tokenize `source` once and derive the module specifiers, those whose file
 * runs, the call-argument string literals, the environment variable reads and
 * whether it reads the clock from the same token array. Dependency extraction
 * needs all five.
 */
export const scanScript = (source: string): ScriptScan => {
  const tokens = tokenizeJavaScript(source);
  return {
    moduleSpecifiers: moduleSpecifiersFromTokens(tokens),
    runtimeImports: moduleSpecifiersFromTokens(tokens, true),
    callArgumentLiterals: callArgumentLiteralsFromTokens(tokens),
    environmentReads: environmentReadsFromTokens(tokens),
    readsClock: readsClockInTokens(source, tokens),
  };
};

/**
 * True when `source` contains a dynamic import whose argument is not a static
 * string literal that static analysis can resolve, such as
 * `import(moduleName)`, `` import(`./${x}`) ``, or `import(name + '.mjs')`.
 * The tokenizer only emits a module-specifier token for `import(<string>)`;
 * a dynamic `import(` whose argument is an identifier, template, member
 * expression (`import(foo.bar)`, `import(pkg.method())`, `import(x[0])`), or
 * any other expression leaves no string token, so we detect it from the token
 * stream directly. Member-expression arguments are identifier-prefixed tokens
 * (a `.` or `[` follows the base identifier rather than `(`), but the generic
 * `import(` catch-all still classifies them dynamic: their resolved package is
 * computed at runtime and cannot be fingerprinted, so the script is
 * non-cacheable. Static `import()` of a fixed string literal is
 * Bascik-rewritten to an absolute URL and does NOT count.
 */
export const hasDynamicImportExpression = (source: string): boolean => {
  const tokens = tokenizeJavaScript(source);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type !== "identifier" || t.value !== "import") continue;
    // Skip static forms: `import "x"`, `import x from "x"`, `import {} from "x"`,
    // `import("x")` (dynamic import of a fixed literal).
    if (tokens[i + 1]?.type === "string") continue;
    if (tokens[i + 1]?.type === "identifier" && tokens[i + 2]?.value === "from")
      continue;
    if (tokens[i + 1]?.type === "punctuation" && tokens[i + 1]?.value === "{")
      continue;
    if (
      tokens[i + 1]?.type === "identifier" &&
      tokens[i + 2]?.type === "string"
    )
      continue;
    if (tokens[i + 1]?.value === "(" && tokens[i + 2]?.type === "string")
      continue;
    // `import.meta` and member `.import(...)` are not dynamic imports.
    if (tokens[i + 1]?.value === ".") continue;
    if (tokens[i - 1]?.value === ".") continue;
    // Remaining `import(` with a non-string argument is a dynamic expression.
    if (tokens[i + 1]?.value === "(") return true;
  }
  return false;
};

/**
 * True when `source` contains a static `import` or `export` declaration, the
 * two syntax forms that are only legal in an ES module and throw a
 * `SyntaxError` if they land in a classic (non-`type="module"`) `<script>`.
 * Bascik does not bundle or rewrite module graphs (see `scripts.typescript`
 * doc comment above): this check exists only to fail fast, with an actionable
 * message, instead of shipping a script that breaks at parse time in the
 * browser.
 *
 * Excluded on purpose, because they are valid in a classic script:
 * - Dynamic `import(...)` calls (`import(name)`, `await import('./a.js')`).
 * - `import.meta`.
 * - Member access or a call named `import`/`export` (`obj.export()`).
 * - An object literal property key named `export` (`{ export: 1 }`).
 * - Any `import`/`export` text inside a string, comment, or regex literal;
 *   the tokenizer already excludes those from producing identifier tokens.
 */
export const hasStaticModuleSyntax = (source: string): boolean => {
  const tokens = tokenizeJavaScript(source);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== "identifier") continue;
    if (token.value !== "import" && token.value !== "export") continue;
    if (tokens[index - 1]?.value === ".") continue;

    const next = tokens[index + 1];
    if (token.value === "import") {
      if (next?.value === ".") continue; // import.meta
      if (next?.value === "(") continue; // dynamic import(...) call
      return true;
    }
    // token.value === "export"
    if (next?.value === ":") continue; // object literal property key
    if (next?.value === "(") continue; // a call, never a real export form
    return true;
  }
  return false;
};

/**
 * True when `source` declares a default export in any ES module form:
 * `export default ...` (anywhere on a line), `export { handler as default }`,
 * `export { default } from "..."`, `export { a, b as default } from "..."`,
 * and `export * as default from "..."`. Text in comments, strings, template
 * literals and regex literals never counts; the tokenizer skips them.
 * `export { default as name }` re-exports under another name, so it does not
 * count either. Matches the language server's missing-default-export rule.
 */
export const hasDefaultExport = (source: string): boolean => {
  const tokens = tokenizeJavaScript(source);
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.type !== "identifier" || token.value !== "export") continue;
    if (tokens[index - 1]?.value === ".") continue;
    const next = tokens[index + 1];
    if (next?.type === "identifier" && next.value === "default") return true;
    if (
      next?.value === "*" &&
      tokens[index + 2]?.value === "as" &&
      tokens[index + 3]?.value === "default"
    )
      return true;
    if (next?.type !== "punctuation" || next.value !== "{") continue;
    for (let inner = index + 2; inner < tokens.length; inner++) {
      const part = tokens[inner];
      if (part.type === "punctuation" && part.value === "}") break;
      if (part.type !== "identifier" || part.value !== "default") continue;
      const before = tokens[inner - 1];
      const after = tokens[inner + 1];
      if (before?.type === "identifier" && before.value === "as") return true;
      if (
        (before?.value === "{" || before?.value === ",") &&
        (after?.value === "," || after?.value === "}")
      )
        return true;
    }
  }
  return false;
};

/**
 * How a module specifier (or a script tag `src=` value) is resolved by Bascik.
 *
 * - `relative`: `./` or `../`, resolved against the containing file's directory.
 * - `root`: `@/`, resolved against the configured import root
 *   (`scripts.importRoot`, default `src`).
 * - `root-slash`: a leading `/`. Rejected with a hard error. A bare slash is
 *   ambiguous between "filesystem root" (what Node means) and "site root"
 *   (what an HTML `src=` attribute means), so Bascik refuses to guess and
 *   points the author at `@/` or `./` instead.
 * - `external`: everything else (bare packages such as `marked` or `@scope/pkg`,
 *   `node:` builtins, `file:`/`https:`/`data:` URLs). Left untouched for Node.
 *
 * `@scope/pkg` is deliberately NOT a root alias: only the exact `@/` prefix is.
 */
export type SpecifierClass = "relative" | "root" | "root-slash" | "external";

export const classifySpecifier = (value: string): SpecifierClass => {
  if (value.startsWith("./") || value.startsWith("../")) return "relative";
  if (value.startsWith("@/")) return "root";
  if (value.startsWith("/")) return "root-slash";
  return "external";
};

/**
 * Thrown when a build, server, or routes script uses a leading-slash specifier
 * or `src=` value. Carries the two valid rewrites so callers (the compiler
 * error surface and the VS Code diagnostic) can show the same suggestion.
 */
export class LeadingSlashSpecifierError extends Error {
  readonly specifier: string;
  readonly aliasSuggestion: string;
  readonly relativeSuggestion: string;

  constructor(specifier: string) {
    const rest = specifier.replace(/^\/+/, "");
    const aliasSuggestion = `@/${rest}`;
    const relativeSuggestion = `./${rest}`;
    super(
      formatLeadingSlashMessage(specifier, aliasSuggestion, relativeSuggestion),
    );
    this.name = "LeadingSlashSpecifierError";
    this.specifier = specifier;
    this.aliasSuggestion = aliasSuggestion;
    this.relativeSuggestion = relativeSuggestion;
  }
}

/**
 * Single source of truth for the leading-slash error text. The VS Code
 * extension reproduces this wording in its diagnostic so the editor and the
 * compiler agree.
 */
export const formatLeadingSlashMessage = (
  specifier: string,
  aliasSuggestion: string,
  relativeSuggestion: string,
): string =>
  `Leading-slash specifier '${specifier}' is not supported in Bascik scripts. ` +
  `A bare '/' is ambiguous (filesystem root vs. site root). ` +
  `Use '${aliasSuggestion}' to resolve against scripts.importRoot, ` +
  `or '${relativeSuggestion}' to resolve relative to this file.`;

/** Strip the `@/` alias prefix so the remainder can be joined onto the import root. */
const stripRootPrefix = (value: string): string => value.slice(2);

export interface RewriteModuleSpecifierOptions {
  /** Absolute path of the import root that `@/` resolves against. */
  importRoot: string;
}

/**
 * Where a specifier's URL query or fragment starts (`./a.ts?v=2`, `./a.ts#x`),
 * or its length when it has none. Node reads a specifier as a URL, so the
 * suffix names a module instance, not part of the file name.
 */
const specifierSuffixStart = (value: string): number => {
  const index = value.search(/[?#]/);
  return index === -1 ? value.length : index;
};

/**
 * Resolve a specifier to an absolute filesystem path using Bascik's rules.
 * A query or fragment (`./a.ts?v=2`) is not part of the path.
 * Returns `undefined` for external specifiers, which are left to Node.
 * Throws `LeadingSlashSpecifierError` for a leading `/`.
 */
export const resolveSpecifierPath = (
  value: string,
  baseDir: string,
  importRoot: string,
): string | undefined => {
  const path = value.slice(0, specifierSuffixStart(value));
  switch (classifySpecifier(value)) {
    case "relative":
      return resolve(baseDir, path);
    case "root":
      return resolve(importRoot, stripRootPrefix(path));
    case "root-slash":
      throw new LeadingSlashSpecifierError(value);
    default:
      return undefined;
  }
};

/**
 * Resolve the `src="…"` attribute of a build, server, or routes script tag.
 * Relative and bare paths resolve against the containing file's directory
 * (unchanged behavior); `@/` resolves against the import root; a leading `/`
 * throws. This is the single helper every script kind must use so `src=`
 * semantics cannot drift.
 */
export const resolveScriptSrcPath = (
  srcPath: string,
  containingDir: string,
  importRoot: string,
): string => {
  const kind = classifySpecifier(srcPath);
  if (kind === "root") return resolve(importRoot, stripRootPrefix(srcPath));
  if (kind === "root-slash") throw new LeadingSlashSpecifierError(srcPath);
  return resolve(containingDir, srcPath);
};

/**
 * Rewrite every genuine ESM specifier (static import, bare import, export-from,
 * dynamic import) that Bascik owns to an absolute `file://` URL, so the script
 * can execute from a temp module under `node_modules/.cache/bascik/` while
 * still resolving the author's helpers. External specifiers, comments, strings,
 * template raw text, and regex literals are left byte-for-byte unchanged.
 */
export const rewriteModuleSpecifiers = (
  source: string,
  baseDir: string,
  options: RewriteModuleSpecifierOptions,
): string => rewriteModuleSpecifiersWithEdits(source, baseDir, options).code;

/**
 * One specifier rewrite, at its 1-based line and column in the source. A
 * rewrite never adds a newline, so lines are unchanged, and only columns after
 * a rewrite on the same line move (by `newLength - oldLength`).
 */
export interface SpecifierEdit {
  line: number;
  column: number;
  oldLength: number;
  newLength: number;
}

/** {@link rewriteModuleSpecifiers}, plus the edits it made, so error columns can be mapped back to the source. */
export const rewriteModuleSpecifiersWithEdits = (
  source: string,
  baseDir: string,
  { importRoot }: RewriteModuleSpecifierOptions,
): { code: string; edits: SpecifierEdit[] } => {
  const replacements = findModuleSpecifiers(source)
    .map((specifier) => ({
      ...specifier,
      resolved: resolveSpecifierPath(specifier.value, baseDir, importRoot),
    }))
    .filter(
      (specifier): specifier is ModuleSpecifier & { resolved: string } =>
        specifier.resolved !== undefined,
    )
    .sort((left, right) => right.start - left.start);

  const edits: SpecifierEdit[] = [];
  let rewritten = source;
  for (const { start, end, resolved, value } of replacements) {
    // The query or fragment goes back on the URL as authored: in the path,
    // pathToFileURL would percent-encode it into a file name that does not exist.
    const href =
      pathToFileURL(resolved).href + value.slice(specifierSuffixStart(value));
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    let line = 1;
    for (
      let index = source.indexOf("\n");
      index !== -1 && index < start;
      index = source.indexOf("\n", index + 1)
    )
      line++;
    edits.push({
      line,
      column: start - lineStart + 1,
      oldLength: end - start,
      newLength: href.length,
    });
    // String concatenation (not String.replace) so `$&`, `$1`, and similar
    // tokens in paths are inserted literally.
    rewritten = rewritten.slice(0, start) + href + rewritten.slice(end);
  }
  return { code: rewritten, edits: edits.reverse() };
};
