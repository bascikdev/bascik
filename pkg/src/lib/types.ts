import type { UnhandledRejectionPolicy } from "./crash-policy.ts";
// Central TypeScript types for the Bascik transpile pipeline
//
// Config naming: three concepts, three names.
//   UserConfig          — the user-facing input type written in bascik.config (see defineConfig.ts)
//   BascikConfigOptions — the resolved runtime type after defaults and mode overrides are merged
//   BascikConfig        — the frozen runtime value exported from config.ts
import type { ContentSecurityPolicyConfig } from "./content-security-policy.ts";
import type { BuildScriptStats } from "./build-script-stats.ts";
import type { SafeHtml } from "./html-template.ts";
import type { PlatformContext } from "./request-execution.ts";

export type ExecPhase = "pre" | "post" | "parallel";

export interface ExecEntry {
  /** Path to the script (relative to project root). */
  script: string;
  /** Source globs selecting this script for a phase-ordered dev rebuild of associated pages. Never watch outputs. */
  watch?: string | string[];
  /**
   * When this script runs relative to page transpilation.
   * - 'pre' (default): awaited before any page is transpiled, in dev and build alike.
   * - 'post': runs after all pages are transpiled and written to dist.
   * - 'parallel': started before transpilation and run concurrently with it. Build joins it before
   *   dist/ is finalized; dev observes every outcome without awaiting or recompiling on completion.
   */
  phase?: ExecPhase;
  /** Working directory for the script execution. Defaults to process.cwd(). */
  cwd?: string;
  /** Environment variables passed to the script, merged with process.env. */
  env?: Record<string, string>;
  /** Command line arguments passed to the Node script (process.argv). */
  args?: string[];
  /** Execution timeout in milliseconds (default: 60,000ms). */
  timeout?: number;
}

export interface RouteParams {
  [key: string]: string | number;
}

export interface RouteEntry {
  params: Record<string, string | number>;
  data?: unknown;
}

/**
 * The default export of a `data-bascik-build` or `data-bascik-build-once`
 * script: it returns the markup that replaces the tag, as a string or an
 * `html` value from `@bascik/bascik/html`, or a promise of either.
 */
export type BuildScript = () => string | SafeHtml | Promise<string | SafeHtml>;

/** The default export of a `data-bascik-routes` script: the routes to generate. */
export type RoutesScript = () =>
  readonly RouteEntry[] | Promise<readonly RouteEntry[]>;

/** Request context passed to every `data-bascik-server` and `data-bascik-stream` script. */
export interface ServerScriptContext {
  /** The remote IP address of the client. */
  remoteIp: string;
  /** Host capabilities (prompt 131). The Node server passes `{ name: "node" }`. */
  platform?: PlatformContext;
}

/**
 * The default export of a `data-bascik-server` or `data-bascik-stream`
 * script. Its result is the markup for the slot; Bascik checks it when the
 * script runs.
 */
export type ServerScript = (
  request: Request,
  context: ServerScriptContext,
  options: { signal: AbortSignal },
) => unknown;

export interface BascikComponent {
  name: string;
  /** Set during file loading; not required for in-test component objects */
  fileName?: string;
  fileContent: string;
  /** Preserved raw HTML before build script execution for dependency extraction */
  scriptDependenciesContent?: string;
  /**
   * Project-relative paths of the files bundled into the component's
   * TypeScript browser scripts (see `browser-imports.ts`), so a page using the
   * component rebuilds when one changes.
   */
  browserImportDependencies?: string[];
  /**
   * With `sourceHashes` on: the component's `.html`, companion stylesheet and
   * companion scripts, each with the SHA-256 of the bytes this component was
   * made from (see `source-hashes.ts`).
   */
  sourceHashes?: Record<string, string>;
  cssFileContent?: string;
  /** The full matched usage tag string from the page HTML, e.g. `<my-nav class="x">...</my-nav>` */
  content?: string;
  /** Inner HTML content from the usage site (slot content) */
  innerContent?: string;
  /** Position of the tag in the HTML string */
  index?: number;
  /** Internal original-to-scoped ID map shared with later CSS processing. */
  scopedIdNames?: Record<string, string>;
  /** Internal flag for component instances whose CSS references per-instance IDs. */
  requiresPerInstanceCss?: boolean;
}

export type ComponentList = Record<string, Omit<BascikComponent, "name">>;

export interface TranspileResult {
  transpiledHtmlBody: string;
  usedComponents: BascikComponent[];
}

/** Inline script/style SHA-256 hashes for one page's emitted HTML. */
export interface PageCspHashes {
  scripts: string[];
  styles: string[];
}

export interface TranspilePageResult {
  relativePagePath: string;
  absolutePagePath: string;
  distHtml: string;
  usedComponentsNames: string[];
  fileDependencies?: string[];
  /** How many build scripts ran or came from cache for this page, and the child time. */
  buildScripts?: BuildScriptStats;
  serverScripts?: Record<
    string,
    {
      id: string;
      mode: "server" | "stream";
      source: string;
      modulePath?: string;
      sourceFile?: string;
      sourceLine?: number;
      sourceColumn?: number;
    }
  >;
  /**
   * Inline script/style CSP hashes for this page's final emitted HTML,
   * computed at the defined publishing point (see `computePageCspHashes`).
   * Both the serial and worker paths compute this before the HTML bytes leave
   * the compiling agent, so the manifest writer never decodes large HTML
   * solely for CSP bookkeeping.
   */
  cspHashes?: PageCspHashes;
}
export interface MinifyOptions {
  /**
   * Minify HTML output: strip comments and collapse excess whitespace.
   * Defaults to `false` in dev mode and `true` during `bascik --build` and `bascik --server`.
   */
  html: boolean;
  /**
   * Collapse whitespace and newlines in component `<style>` blocks, inline styles,
   * and static `.css` files.
   * Accepts `boolean` or a custom CSS minifier/transformer function.
   * Defaults to `false` in dev mode and `true` during `bascik --build` and `bascik --server`.
   *
   * ```ts
   * minify: {
   *   css: async (css) => (await transform(css, { minify: true })).code,
   * }
   * ```
   */
  css: boolean | ((code: string) => string | Promise<string>);
  /**
   * Minify inline `<script>` content and `.js` static files in the output.
   * Accepts `boolean` or a custom minifier function.
   * Defaults to `false` in dev mode and `true` during `bascik --build` and `bascik --server`.
   *
   * ```ts
   * minify: {
   *   js: async (js) => (await transform(js, { minify: true })).code,
   * }
   * ```
   */
  js: boolean | ((code: string) => string | Promise<string>);
  /**
   * Hash/shorten scoped attribute names (classes, ids, names) to short hex strings (e.g. `ba1b2c3d`) for compression.
   * Defaults to `false` in dev mode and `true` during `bascik --build` and `bascik --server`.
   */
  identifiers: boolean;
}

export interface DirectoryOptions {
  pages: string;
  /**
   * Every configured components root, resolved to an absolute path (realpath
   * when the directory exists), deduplicated, in author order. Normalized once
   * in `config.ts`; consumers never re-check for a single string. Roots may sit
   * outside the project root (monorepo shared components).
   */
  components: string[];
  out: string;
  api: string;
}

/** User-facing `directory` shape: `components` accepts one path or many. */
export interface DirectoryInput {
  pages?: string;
  components?: string | string[];
  out?: string;
  api?: string;
}

export interface ScopingAttributesOptions {
  class: boolean;
  id: boolean;
  /**
   * Scope `name` per component instance. Off by default: `name` is a
   * page-level contract (the key a form field is submitted under, a radio
   * group, an `<iframe>` target, a `<map>` for `usemap`, an exclusive
   * `<details>` accordion), so it ships as written. On, every `name` except
   * `<meta name>` is rewritten per instance and `usemap` follows its map.
   */
  name: boolean;
}

export interface ScopingOptions {
  scriptBlocks: boolean;
  inheritAttributes: boolean;
  attributes: ScopingAttributesOptions;
  /**
   * Tag names whose `id`, `name`, and `class` attributes, contents, and
   * descendants stay unscoped. Entries are exact tag names or `*` wildcard
   * patterns (for example `vendor-*`); both use the same semantics.
   */
  preserve: string[];
  deduplicateCss: boolean;
}

export interface PagesOptions {
  /**
   * Pages that `bascik --build` leaves out and the dev server still serves,
   * such as `drafts/**`. Entries are files, folders or `node:path` globs
   * relative to `directory.pages`; `[` and `]` are literal. Other files an
   * entry names (an image in `drafts/`) are left out too. Default `[]`.
   */
  excludeFromBuild: string[];
}

export interface ComponentsOptions {
  /**
   * Tags owned by a browser custom element or third-party library, or right as
   * they are though close to a component's name, not by a Bascik component file.
   * Entries are exact tag names, which may hold an underscore, or `*` wildcard
   * patterns (for example `heading-anchors` or `vendor-*`). Matching tags are
   * left out of the "Unresolved component tag" build warning and the
   * `bascik --check` unmatched-tag findings. Resolution and scoping are
   * unchanged; use `scoping.preserve` to stop attribute scoping.
   */
  external: string[];
  /**
   * Component files written as tags only at request time, for example by a
   * model that outputs generative UI. Entries are folders or `node:path`
   * globs relative to the project root (`src/components/catalog` or
   * `src/components/catalog/**`). `bascik --check` does not report them as
   * unused. Building and rendering are unchanged.
   */
  runtime: string[];
  /** Build-time runaway guard for one page's component expansion. */
  expansionLimits: ExpansionLimitsOptions;
}

/**
 * Bounds on how far component expansion may grow one page at build and dev
 * compile time. Reaching one stops that page with an error naming the key.
 */
export interface ExpansionLimitsOptions {
  /** Component instances expanded on one page. Default 10,000. */
  maxInstances: number;
  /** Characters in one page's expanded HTML. Default 50 Mi (52,428,800). */
  maxPageLength: number;
}

/**
 * Bounds on what one server or stream script's output may render at request
 * time. Reaching one fails that script like any other script error.
 */
export interface RenderLimitsOptions {
  /** Component instances rendered from one script's output. Default 1000. */
  maxInstances: number;
  /** Characters in one script's output, and in its rendered HTML. Default 4 Mi. */
  maxOutputLength: number;
  /** Scripts that rendered components may run for one script's output. Default 64. */
  maxNestedScripts: number;
  /** Levels of scripts inside rendered components. Default 4. */
  maxDepth: number;
  /** Rescan budget: characters read again per character of output. Default 16. */
  rescanFactor: number;
  /** Rescan budget: characters read again on top of `rescanFactor`. Default 32 Mi. */
  rescanBase: number;
}

/** Response headers `security.headers` can change (lowercase). */
export type SecurityHeaderName =
  | "x-content-type-options"
  | "x-frame-options"
  | "referrer-policy"
  | "cross-origin-opener-policy"
  | "cross-origin-resource-policy";

/** `security.hsts` as an object; the header is built from it. */
export interface HstsOptions {
  /** Seconds browsers remember to use HTTPS. Default 31536000 (one year). `0` tells them to forget. */
  maxAge?: number;
  /** Also apply to every subdomain. Default `false`. */
  includeSubDomains?: boolean;
  /** Ask to be added to the browser preload list. Default `false`. */
  preload?: boolean;
}

/**
 * Every protection that changes, drops or refuses something in the author's
 * output. All on by default; each one can be turned off by name.
 */
export interface SecurityOptions {
  /** Script URLs such as `javascript:` in bound URL attributes become `about:invalid`. */
  blockScriptUrls: boolean;
  /** Props are refused for event handlers, `srcdoc`, meta refresh, SVG animation targets, unsafe styles, and `<script>`/`<style>` receivers. */
  blockCodeBindings: boolean;
  /** The default response security headers; an object overrides or removes single headers. */
  headers: boolean | Partial<Record<SecurityHeaderName, string | false>>;
  /** Strict-Transport-Security over HTTPS. `true` is `max-age=31536000`. */
  hsts: boolean | HstsOptions;
  /** `cache-control: private, no-store` on pages with server or stream scripts. */
  privateDynamicPages: boolean;
  /** Directive scripts printed by build scripts are removed. */
  stripDirectiveScripts: boolean;
  /** Requests for dotfile paths get 404 (except `/.well-known/`); dotfiles in pages are not published. */
  hideDotfiles: boolean;
}

export interface AssetsOptions {
  inlineStyles: boolean | string[];
  exclude: string[];
  /**
   * In development, link pass-through static assets into the output directory
   * instead of copying them. Builds always emit regular files.
   */
  symlink: boolean;
}

/** One group of `robots.txt`: the crawlers it is for, and what they may visit. */
export interface RobotsRule {
  /** Crawler names such as `"GPTBot"`, or `"*"` for every crawler no other rule names. */
  userAgent: string | string[];
  /** URL paths these crawlers may visit, written as given. Each starts with `/`. */
  allow?: string | string[];
  /** URL paths these crawlers are asked not to visit. `"/"` is the whole site. */
  disallow?: string | string[];
}

export interface RobotsOptions {
  /** Written in order, in place of the default "every crawler may visit everything". */
  rules?: RobotsRule[];
}

export interface GenerateOptions {
  sitemap: boolean;
  /** `true` lets every crawler in; an object writes your own rules. */
  robots: boolean | RobotsOptions;
  sitemapLastmod: boolean;
  cspHashes: boolean;
  manifest: boolean;
}

export interface PipelineOptions {
  watchPaths: string[];
  exec?: ExecEntry[];
  /**
   * Compile pages in a pool of worker threads. `true` sizes the pool to the
   * CPUs (and the pages, and the child-process budget); a positive integer
   * does the same with that number as the maximum. Default: `false`.
   */
  workers: boolean | number;
  /**
   * What a failing `exec` script does. `'error'` stops (a build exits 1, a dev
   * session exits 1); `'warn'` reports and continues. Default: `'error'` for
   * `--build`, `'warn'` for the dev server.
   */
  onExecError?: "error" | "warn";
}

export interface ScopableOptions {
  enabled: boolean;
  include?: string[];
  exclude?: string[];
  /**
   * Environment variable names whose resolved values are folded into the
   * build-script cache key. Only exact names are supported. A changed value
   * invalidates cached build-script output; values are hashed, never persisted.
   * A cached script that reads a variable not listed here gets a warning.
   * Only meaningful for `scripts.cache`.
   */
  environment?: string[];
}

export type ScopableConfig =
  | boolean
  | {
      enabled?: boolean;
      include?: string[];
      exclude?: string[];
      environment?: string[];
    };

/**
 * Context passed to a custom `scripts.typescript` compiler.
 * `kind` is `"companion"` for a referenced `.ts`/`.mts` file (then
 * `sourcePath` is that file) or `"inline"` for a `type="text/typescript"`
 * block (then `sourcePath` is the page or component `.html` that contains it).
 * `runtime` is `"browser"` for a browser script, which Bascik inlines as a
 * classic script unless its tag is `type="module"`, and `"server"` for a
 * build, routes, server or stream script written in TypeScript, which runs
 * as an ES module on the server: keep its `import` and `export` statements
 * (esbuild: `format: 'esm'`).
 */
export interface TypeScriptCompileContext {
  sourcePath: string;
  kind: "companion" | "inline";
  runtime: "browser" | "server";
}

/**
 * Compiler for browser TypeScript on the two supported paths (referenced
 * `.ts`/`.mts` companions and inline `type="text/typescript"` blocks).
 * `true` (default) uses Node's built-in strip-only mode (erasable syntax
 * only, line-preserving). `false` disables the transform so a project can
 * compile elsewhere. A function receives the TypeScript source and must
 * return plain JavaScript; it runs before scoping and before `minify.js`.
 *
 * ```ts
 * scripts: {
 *   typescript: async (code, { sourcePath }) =>
 *     (await transform(code, { loader: 'ts', target: 'es2020', sourcefile: sourcePath })).code,
 * }
 * ```
 */
export type TypeScriptCompilerOption =
  | boolean
  | ((
      code: string,
      context: TypeScriptCompileContext,
    ) => string | Promise<string>);

export interface ScriptsOptions {
  cache: ScopableOptions;
  /** See {@link TypeScriptCompilerOption}. Default `true`. */
  typescript: TypeScriptCompilerOption;
  onBuildScriptError: "warn" | "error" | "ignore";
  onRoutesScriptError: "warn" | "error" | "ignore";
  onServerScriptError: "warn" | "error" | "ignore";
  timeout: number;
  /**
   * Directory that `@/` import specifiers (and script tag `src=` values)
   * resolve against inside build, server, and routes scripts. A bare leading
   * `/` is not an alias and is rejected with an error.
   * Relative to the project root; kept as written and resolved at use sites.
   * Independent of `directory.pages` and `directory.components`; may point
   * outside the project (for example `../shared/scripts` in a monorepo).
   * Default `"src"`.
   */
  importRoot: string;
  /** Remove ANSI terminal color codes from server, stream and component script output. Default `true`. */
  stripAnsi: boolean;
  /** Request-time render limits for one script's output. */
  renderLimits: RenderLimitsOptions;
}

export interface HttpTlsOptions {
  enabled: boolean;
  keyFile?: string;
  certFile?: string;
}

export interface HttpTimeoutsOptions {
  request?: number;
  headers?: number;
  keepAlive?: number;
  drain?: number;
}

/** `http.rateLimit` as an object: the sliding window and the table cap. */
export interface RateLimitOptions {
  /** Sliding window in milliseconds. Default `10000`. */
  window?: number;
  /** Requests allowed per client in one window. Default `500`. */
  max?: number;
  /**
   * Clients tracked at once. A full table evicts the least recently seen
   * client (its count starts over) and logs a warning once per window; it
   * never refuses a request because the table is full. Default `10000`.
   */
  maxTrackedIps?: number;
}

export interface HttpOptions {
  httpCache: boolean;
  /** TCP port to listen on. Defaults to `8080` for HTTP, or `8443` when TLS is enabled. */
  port?: number;
  hostname: string;
  tls: HttpTlsOptions;
  rateLimit: boolean | RateLimitOptions;
  trustProxy: boolean;
  cacheControl: string | Record<string, string>;
  compression: boolean;
  /**
   * Emit verified `.br`/`.gz` sidecars with `.bmeta` provenance for
   * compressible static assets at build time, so `bascik --server` serves them
   * without on-the-fly compression. Default `false` (costs build time and
   * roughly doubles the on-disk footprint of compressible assets).
   */
  precompress: boolean;
  timeouts?: HttpTimeoutsOptions;
  maxBodySize: number;
  apiTimeout: number;
  /**
   * Hosts the server answers for. `"local"`: `localhost`, `*.localhost`,
   * `127.0.0.0/8` and `::1`. A list names hostnames (no port),
   * `*.example.com` for subdomains, and may include `"local"`. Other `Host`
   * values get 403, and so does a `POST`, `PUT`, `PATCH` or `DELETE` whose
   * `Origin` is not an allowed host. `"*"` (or a list with `"*"`) allows any
   * host and origin. Unset: the dev server allows local names, the
   * machine's own name and any IP address; `bascik --server` allows any.
   */
  allowedHosts?: "local" | "*" | string[];
  /**
   * Per-route overrides of `maxBodySize` and `apiTimeout`, keyed by the route
   * as it maps to a URL without `base` (`/api/upload`, `/api/users/[id]`).
   */
  apiRoutes?: Record<string, ApiRouteLimits>;
}

/** The limits one API route may set apart from `http.maxBodySize` and `http.apiTimeout`. */
export interface ApiRouteLimits {
  maxBodySize?: number;
  apiTimeout?: number;
}

export interface LoggingOptions {
  level: "silent" | "error" | "warn" | "info" | "debug";
  requests: boolean;
  copies: boolean;
  deletes: boolean;
  transpiles: boolean;
  /** Warn when `bascik --build` finds API routes a static build cannot serve. */
  staticApiRouteWarning: boolean;
}

/** What `hooks.start` is told about the server it runs in. */
export interface ServerStartInfo {
  /** `"dev"` for `bascik`, `"server"` for `bascik --server`. */
  mode: "dev" | "server";
}

/**
 * The app's own start-up and shutdown in the dev server and `bascik --server`.
 * A build never calls them, and neither do the page workers, which load the
 * config too.
 */
export interface ServerHooks {
  /** Runs once before the server binds its port; awaited. Throwing stops the start. */
  start?: (info: ServerStartInfo) => void | Promise<void>;
  /**
   * Runs once on graceful shutdown, after the last request has finished and
   * within `http.timeouts.drain`; awaited. Throwing, or running past the
   * deadline, makes the exit code 1.
   */
  shutdown?: () => void | Promise<void>;
}

export interface BascikConfigOptions {
  directory: DirectoryOptions;
  pages: PagesOptions;
  components: ComponentsOptions;
  scoping: ScopingOptions;
  minify: MinifyOptions;
  assets: AssetsOptions;
  generate: GenerateOptions;
  pipeline: PipelineOptions;
  scripts: ScriptsOptions;
  onMinifyError: "warn" | "error";
  /** What a running server does with an unhandled promise rejection. */
  onUnhandledRejection: UnhandledRejectionPolicy;
  http: HttpOptions;
  logging: LoggingOptions;
  base: string;
  /**
   * Dev server only: record on every element where it was written, as
   * `data-bascik-at="<file>:<line>:<column>"`, and on a component's root
   * where it was used, as `data-bascik-used-at`. Never applied in a build.
   */
  sourcePositions: boolean;
  /**
   * Dev server only: record on each compiled page which source files it was
   * compiled from, each with the SHA-256 of the bytes read, as
   * `data-bascik-source-hashes` on the live-reload script. Never applied in
   * a build or by the production server.
   */
  sourceHashes: boolean;
  /**
   * Dev server only: record on each element a component, a slot or a script
   * produced what produced it, as `data-bascik-origin="<kind> <source>"`.
   * Never applied in a build or by the production server.
   */
  originMarkers: boolean;
  /**
   * Dev server only: script URLs added in order to compiled pages, except
   * error pages. HTTP(S) URLs or root-relative paths. Default `[]`.
   * Never added by a build or the production server.
   */
  devScripts: string[];
  /** Opt-in Content-Security-Policy header for HTML responses (unset: none). */
  contentSecurityPolicy?: ContentSecurityPolicyConfig;
  security: SecurityOptions;
  hooks?: ServerHooks;
  isBuild: boolean;
  isProdServer: boolean;
  only?: string[];
  /** Serverless deployment target requested with `--build --target`. */
  target?: string;
}

export type UserConfig = {
  directory?: DirectoryInput;
  pages?: Partial<PagesOptions>;
  components?: {
    external?: string[];
    runtime?: string[];
    expansionLimits?: Partial<ExpansionLimitsOptions>;
  };
  scoping?: {
    scriptBlocks?: boolean;
    inheritAttributes?: boolean;
    attributes?: Partial<ScopingAttributesOptions>;
    preserve?: string[];
    deduplicateCss?: boolean;
  };
  minify?: boolean | Partial<MinifyOptions>;
  assets?: {
    inlineStyles?: boolean | string[];
    exclude?: string[];
    symlink?: boolean;
  };
  generate?: Partial<GenerateOptions>;
  pipeline?: {
    watchPaths?: string[];
    exec?: ExecEntry[];
    workers?: boolean | number;
    onExecError?: "error" | "warn";
  };
  scripts?: {
    cache?: ScopableConfig;
    typescript?: TypeScriptCompilerOption;
    onBuildScriptError?: "error" | "warn" | "ignore";
    onRoutesScriptError?: "error" | "warn" | "ignore";
    onServerScriptError?: "error" | "warn" | "ignore";
    timeout?: number;
    importRoot?: string;
    stripAnsi?: boolean;
    renderLimits?: Partial<RenderLimitsOptions>;
  };
  onMinifyError?: "warn" | "error";
  /** Start-up and shutdown hooks for the dev server and `bascik --server`. */
  hooks?: ServerHooks;
  /**
   * What the dev server and `bascik --server` do with an unhandled promise
   * rejection: `"exit"` (default) ends the process, `"log"` prints it and keeps
   * serving, a function receives the reason and the server keeps serving.
   * A build always exits, and an uncaught exception always exits.
   */
  onUnhandledRejection?: UnhandledRejectionPolicy;
  http?: {
    httpCache?: boolean;
    /** TCP port to listen on. Defaults to `8080` for HTTP, or `8443` when TLS is enabled. */
    port?: number;
    hostname?: string;
    tls?: Partial<HttpTlsOptions>;
    rateLimit?: boolean | RateLimitOptions;
    trustProxy?: boolean;
    /**
     * `Cache-Control` for static files under `bascik --server`: one value for
     * every file, or a map from file extension (`".css"`) to its value.
     */
    cacheControl?: string | Record<string, string>;
    compression?: boolean;
    precompress?: boolean;
    timeouts?: HttpTimeoutsOptions;
    maxBodySize?: number;
    apiTimeout?: number;
    /**
     * Hosts the server answers for: `"local"`, `"*"` (any), or a list of
     * hostnames that may include `"local"` and `"*"`. Unset, the dev server
     * allows local names, the machine's own name and any IP address, and
     * `bascik --server` allows any host.
     */
    allowedHosts?: "local" | "*" | string[];
    apiRoutes?: Record<string, ApiRouteLimits>;
  };
  logging?: Partial<LoggingOptions>;
  base?: string;
  /**
   * Dev server only: record on every element where it was written
   * (`data-bascik-at`, `data-bascik-used-at`), for tools that edit source
   * from the rendered page. Default `false`. Never applied in a build.
   */
  sourcePositions?: boolean;
  /**
   * Dev server only: record on each compiled page which source files it was
   * compiled from (the page, and each component's `.html`, companion
   * stylesheet and companion scripts), each with the SHA-256 of the bytes
   * read, as `data-bascik-source-hashes` on the live-reload script. For
   * tools that write a source file and need to know the page they see was
   * compiled from that write. Default `false`. Never applied in a build or
   * by the production server.
   */
  sourceHashes?: boolean;
  /**
   * Dev server only: record on each element a component, a slot or a
   * script produced what produced it, as
   * `data-bascik-origin="<kind> <source>"` (`component
   * src/components/book-card.html:3`, `slot book-card`, `build
   * src/pages/blog.html:12`, `server src/pages/cart.html:40`), for tools that
   * show what a page is made of. Default `false`. Never applied in a build
   * or by the production server.
   */
  originMarkers?: boolean;
  /**
   * Dev server only: script URLs added in order to compiled pages, except
   * error pages. HTTP(S) URLs or root-relative paths. Default `[]`.
   * Never added by a build or the production server.
   */
  devScripts?: string[];
  /**
   * Opt in to a Content-Security-Policy header on every HTML response: the
   * directives as written, plus each route's inline script and style hashes
   * from the build. Setting it turns on `generate.cspHashes`. Unset (the
   * default), no header is sent.
   */
  contentSecurityPolicy?: ContentSecurityPolicyConfig;
  /**
   * Turn off, by name, a protection that changes your output. Every one is
   * on by default; see the Security page before turning one off.
   */
  security?: Partial<SecurityOptions>;
};
