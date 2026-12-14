import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({
  originMarkers: false,
  isBuild: false,
  isProdServer: false,
}));
vi.mock("./config.ts", () => ({ BascikConfig: config }));

import {
  originMarkersOn,
  scriptOrigin,
  withComponentOrigins,
} from "./dev-origin-markers.ts";

const file = join(process.cwd(), "src", "components", "book-card.html");
const raw =
  '<style>p{}</style>\n<article data-testid="book-card">\n  <h2>Title</h2>\n</article>\n';

beforeEach(() => {
  config.originMarkers = false;
  config.isBuild = false;
  config.isProdServer = false;
});

it("records nothing unless the setting is on", () => {
  expect(originMarkersOn()).toBe(false);
  expect(withComponentOrigins(raw, raw, file)).toBe(raw);
  expect(scriptOrigin("build", file, 3)).toBeUndefined();
});

it("never records in a build or on the production server, whatever the setting", () => {
  config.originMarkers = true;
  config.isBuild = true;
  expect(withComponentOrigins(raw, raw, file)).toBe(raw);
  expect(scriptOrigin("server", file, 3)).toBeUndefined();
  config.isBuild = false;
  config.isProdServer = true;
  expect(originMarkersOn()).toBe(false);
});

it("marks each element of a component file with its file, from the project folder, and its line", () => {
  config.originMarkers = true;
  expect(withComponentOrigins(raw, raw, file)).toBe(
    '<style>p{}</style>\n<article data-bascik-origin="component src/components/book-card.html:2" data-testid="book-card">\n' +
      '  <h2 data-bascik-origin="component src/components/book-card.html:3">Title</h2>\n</article>\n',
  );
  // A relative path names the same file.
  expect(
    withComponentOrigins("<p>x</p>", "<p>x</p>", "src/components/a.html"),
  ).toBe('<p data-bascik-origin="component src/components/a.html:1">x</p>');
});

it("names a script's output only where it was written is known", () => {
  config.originMarkers = true;
  expect(scriptOrigin("build-once", file, 12)).toBe(
    "build-once src/components/book-card.html:12",
  );
  expect(scriptOrigin("stream", "src/pages/cart.html", 40)).toBe(
    "stream src/pages/cart.html:40",
  );
  expect(scriptOrigin("build", undefined, 12)).toBeUndefined();
  expect(scriptOrigin("build", file, undefined)).toBeUndefined();
  expect(scriptOrigin("build", file, Number.NaN)).toBeUndefined();
  expect(scriptOrigin("build", file, 0)).toBeUndefined();
});
