import { defineConfig } from "@bascik/bascik/config";

export default defineConfig({
  generate: { sitemap: false, robots: false },
  // The app's API routes import the studio's own modules from ../src (canvas.ts, posts.ts, project.ts). The dev
  // server watches only the app's folders, so without this an edit to ../src kept the old module until restart.
  pipeline: { watchPaths: ["../src"] },
});
