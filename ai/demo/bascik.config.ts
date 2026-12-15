import { defineConfig } from "@bascik/bascik/config";

export default defineConfig({
  // src/components is the chat shell. src/genui is the catalog: every
  // component in it is one the model may write (see src/lib/chat.ts).
  // ../components is the package's own folder: the chat pieces and the
  // starter catalog a project gets with `bascik add @bascik/ai`.
  directory: { components: ["src/components", "src/genui", "../components"] },
  generate: { sitemap: false, robots: false },
  // The gallery's build script imports src/lib/gallery.ts, which is outside
  // the page and component roots, so a dev session would not see it change.
  pipeline: { watchPaths: ["src/lib/"] },
  scripts: {
    // A reply streams for as long as the model writes.
    timeout: 120_000,
    // The gallery lists the catalog folders' contents, which the cache key
    // cannot see: a warm build would keep a removed or renamed component.
    cache: { exclude: ["src/pages/gallery.html"] },
  },
  // The load test in ../stress sends everything from one address, so it runs
  // with the per-client rate limit off. Leave it on everywhere else.
  http: { rateLimit: process.env.GENUI_STRESS !== "1" },
});
