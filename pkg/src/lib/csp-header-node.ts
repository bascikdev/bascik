/**
 * @module csp-header-node
 *
 * The opt-in `contentSecurityPolicy` header on the Node servers. The hashes
 * come from the build, never from a response body:
 *
 * - `bascik --server` reads .bascik/dist/csp-hashes.json (already widened
 *   for routes that render components at request time) once.
 * - The dev server reads the hashes stored with the page in the memory
 *   store when it was compiled, and widens a page with server or stream scripts with its
 *   component manifest, as the build does.
 *
 * Without the option nothing is computed and no header is added.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BascikConfig } from "./config.ts";
import { cspHashCollector, type CspHashesManifest } from "./csp-hashes.ts";
import {
  manifestCspHashes,
  type ComponentManifest,
} from "./component-manifest-file.ts";
import {
  contentSecurityPolicyHeader,
  widenCspRouteHashes,
  type ContentSecurityPolicyConfig,
  type CspRouteHashes,
} from "./content-security-policy.ts";
import { getHttpPath } from "./paths.ts";
import type { StoredPage } from "./stored-page.ts";
import { privateDirFor } from "./private-dir.ts";

let prodManifest: CspHashesManifest | null | undefined;

const readProdManifest = (): CspHashesManifest | null => {
  if (prodManifest !== undefined) return prodManifest;
  try {
    prodManifest = JSON.parse(
      readFileSync(
        join(privateDirFor(BascikConfig.directory.out), "csp-hashes.json"),
        "utf8",
      ),
    ) as CspHashesManifest;
  } catch {
    prodManifest = null;
  }
  return prodManifest;
};

const componentHashes = new WeakMap<object, CspRouteHashes>();

const hashesOf = (manifest: ComponentManifest): CspRouteHashes => {
  let hashes = componentHashes.get(manifest);
  if (!hashes) {
    hashes = manifestCspHashes(manifest);
    componentHashes.set(manifest, hashes);
  }
  return hashes;
};

const withDevScriptSources = (
  policy: ContentSecurityPolicyConfig,
): ContentSecurityPolicyConfig => {
  if (
    BascikConfig.isBuild ||
    BascikConfig.isProdServer ||
    !BascikConfig.devScripts?.length
  )
    return policy;
  const origins = BascikConfig.devScripts.map((url) =>
    url.startsWith("/") ? "'self'" : new URL(url).origin,
  );
  const directives = Object.fromEntries(
    Object.entries(policy.directives).map(([name, sources]) => [
      name.toLowerCase(),
      sources,
    ]),
  );
  for (const name of ["script-src", "script-src-elem"]) {
    const sources =
      directives[name] ??
      (name === "script-src" ? directives["default-src"] : undefined);
    // An unrestricted script policy must not become restrictive in dev.
    if (sources === undefined) continue;
    directives[name] = [
      ...new Set([
        ...sources.filter((source) => source.toLowerCase() !== "'none'"),
        ...origins,
      ]),
    ];
  }
  return { ...policy, directives };
};

/** The CSP header for an HTML page response, or {} when the option is unset. */
export const cspHeadersForPage = (
  page: Pick<
    StoredPage,
    "relativePagePath" | "componentManifest" | "serverScriptPlan" | "cspHashes"
  >,
): Record<string, string> => {
  const policy = BascikConfig.contentSecurityPolicy;
  if (!policy) return {};
  const route = getHttpPath(page.relativePagePath);
  const own = BascikConfig.isProdServer
    ? (readProdManifest()?.[route] ?? undefined)
    : // The hashes stored with the content being sent. The collector is
      // one disk write behind the memory store, so right after a compile it
      // has no hashes for the route, or the previous build's.
      (page.cspHashes ?? cspHashCollector.getRoute(route));
  // A page with server or stream scripts can render any manifest component
  // at request time, so it carries their hashes too (a build already wrote
  // them into csp-hashes.json; the dev server adds them here).
  const extra =
    page.serverScriptPlan && page.componentManifest
      ? hashesOf(page.componentManifest)
      : undefined;
  const { name, value } = contentSecurityPolicyHeader(
    withDevScriptSources(policy),
    widenCspRouteHashes(own, extra),
  );
  return { [name]: value };
};
