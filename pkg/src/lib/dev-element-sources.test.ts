import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ sourcePositions: false, isBuild: false }));
vi.mock("./config.ts", () => ({ BascikConfig: config }));

import { withElementSources } from "./dev-element-sources.ts";

const file = join(process.cwd(), "src", "pages", "index.html");

beforeEach(() => {
  config.sourcePositions = false;
  config.isBuild = false;
});

it("records nothing unless the setting is on", () => {
  expect(withElementSources("<p>x</p>", "<p>x</p>", file)).toBe("<p>x</p>");
});

it("names the file from the project folder, with forward slashes", () => {
  config.sourcePositions = true;
  expect(withElementSources("<p>x</p>", "<p>x</p>", file)).toBe(
    '<p data-bascik-at="src/pages/index.html:1:1">x</p>',
  );
});

it("never records in a build, whatever the setting", () => {
  config.sourcePositions = true;
  config.isBuild = true;
  expect(withElementSources("<p>x</p>", "<p>x</p>", file)).toBe("<p>x</p>");
});
