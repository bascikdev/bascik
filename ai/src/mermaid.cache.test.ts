import { describe, expect, it, vi } from "vitest";
import { mermaidFence } from "./mermaid.ts";

const draws = vi.hoisted(() => ({ count: 0 }));

vi.mock("beautiful-mermaid", async (importOriginal) => {
  const actual = await importOriginal<typeof import("beautiful-mermaid")>();
  return {
    ...actual,
    renderMermaidSVG: (
      ...args: Parameters<typeof actual.renderMermaidSVG>
    ): ReturnType<typeof actual.renderMermaidSVG> => {
      draws.count++;
      return actual.renderMermaidSVG(...args);
    },
  };
});

describe("mermaidFence cache", () => {
  it("keeps the diagrams drawn most recently", () => {
    const render = mermaidFence({ cache: 2 });
    const a = "graph LR\n  A --> B";
    const b = "graph LR\n  C --> D";
    const c = "graph LR\n  E --> F";
    render(a);
    render(b);
    // Drawing a again makes b the one drawn longest ago.
    render(a);
    render(c);
    draws.count = 0;
    render(a);
    expect(draws.count).toBe(0);
    render(b);
    expect(draws.count).toBe(1);
  });
});
