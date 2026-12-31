import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { PARITY } from "./parity.ts";
import { openProject } from "./project.ts";
import { readChange } from "./element.ts";
import { studioTools } from "./tools.ts";

const tools = (() => {
  const root = mkdtempSync(join(tmpdir(), "studio-parity-"));
  mkdirSync(join(root, "src", "pages"), { recursive: true });
  writeFileSync(join(root, "src", "pages", "index.html"), "<p>Hi</p>\n");
  return studioTools(openProject(root, [join(root, "src", "components")]));
})();

test("every control that changes the project names a tool the studio has", () => {
  const names = new Set(tools.map((tool) => tool.name));
  const missing = Object.entries(PARITY)
    .filter(([, entry]) => "tool" in entry && !names.has(entry.tool))
    .map(([testid, entry]) => `${testid} → ${"tool" in entry && entry.tool}`);
  expect(missing).toEqual([]);
});

test("every op a control names is one change_element takes", () => {
  const ops = (
    tools.find((tool) => tool.name === "change_element")!.inputSchema.properties
      .op as { enum: readonly string[] }
  ).enum;
  for (const entry of Object.values(PARITY)) {
    if ("op" in entry && entry.op) expect(ops).toContain(entry.op);
  }
});

test("every change the inspector sends has a tool", () => {
  // The ops readChange accepts, each with the fields it needs.
  const all = [
    { op: "text", text: "a" },
    { op: "prop", name: "a", value: "b" },
    { op: "style", property: "color", value: "red" },
    { op: "remove" },
    { op: "duplicate" },
    { op: "insert", name: "a-b" },
    { op: "extract", name: "a-b" },
    { op: "move", target: "x", where: "before" },
    { op: "step", by: 1 },
    { op: "variant", name: "a" },
    { op: "new-variant", name: "a", componentVersion: "0123456789" },
    {
      op: "variant-style",
      property: "color",
      value: "red",
      componentVersion: "0123456789",
    },
  ];
  const ops = (
    tools.find((tool) => tool.name === "change_element")!.inputSchema.properties
      .op as { enum: readonly string[] }
  ).enum;
  for (const body of all) {
    expect(() => readChange(body)).not.toThrow();
    // extract is extract_selection's.
    if (body.op === "extract") {
      expect(tools.some((tool) => tool.name === "extract_selection")).toBe(
        true,
      );
    } else expect(ops).toContain(body.op);
  }
});

test("a control that only changes the view says why", () => {
  for (const [testid, entry] of Object.entries(PARITY)) {
    if ("view" in entry) expect(entry.view.length, testid).toBeGreaterThan(10);
  }
});
