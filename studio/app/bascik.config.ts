import { defineConfig } from "@bascik/bascik/config";

export default defineConfig({
  generate: { sitemap: false, robots: false },
  // The app's API routes import the studio's own modules from ../src (canvas.ts, posts.ts, project.ts). The dev
  // server watches only the app's folders, so without this an edit to ../src kept the old module until restart.
  // Each long thing the studio does ends by its own limit (a save hook, 10 s a file; a build; a review). Cut off by
  // the dev server's 10 s, a change that was written would be answered as if it was not.
  http: { apiTimeout: 0 },
  pipeline: { watchPaths: ["../src"] },
});
