// Bundles the Worker into .output/worker.js for the local runtime (scripts/local.ts) and the integration
// tests. Deploys bundle src/index.ts themselves through Wrangler, which uses esbuild the same way.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: ".output/worker.js",
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
});
