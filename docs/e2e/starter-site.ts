// The starter site served by starter-server.ts, with the test page e2e/fixtures/example-components.html added at
// /example-components: two instances of every example component. Shared by examples.spec.ts and select-field.spec.ts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  serveStarterSite as serve,
  type StarterServer,
} from "./starter-server.ts";

const fixturePage = fileURLToPath(
  new URL("./fixtures/example-components.html", import.meta.url),
);

export type StarterSite = StarterServer;

/** Build the copy and wait until its server answers. Takes up to 3 minutes: give the calling hook that timeout. */
export function serveStarterSite(): Promise<StarterSite> {
  return serve((ws) =>
    ws.write(
      "starter-site/src/pages/example-components.html",
      readFileSync(fixturePage, "utf8"),
    ),
  );
}
