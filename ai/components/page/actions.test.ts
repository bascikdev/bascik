import { describe, expect, it } from "vitest";
import { actionProps, componentOf } from "./actions.ts";

describe("actionProps", () => {
  it("keeps the data props, without data-testid or Bascik's own", () => {
    expect(
      actionProps([
        { name: "data-map", value: "atlas" },
        { name: "data-show", value: "node:corrections" },
        { name: "data-testid", value: "map-card-open" },
        { name: "data-bascik-action", value: "open-map" },
        { name: "class", value: "x" },
        { name: "data-", value: "empty" },
        { name: "data-__proto__", value: "y" },
      ]),
    ).toEqual({ map: "atlas", show: "node:corrections" });
  });
});

describe("componentOf", () => {
  it("finds the root the element's own test id extends", () => {
    expect(
      componentOf(["map-card-open", "map-card-actions", "map-card", "thread"]),
    ).toBe("map-card");
  });
  it("is the element's own id when it is the root", () => {
    expect(componentOf(["map-card", "thread"])).toBe("map-card");
  });
  it("is the nearest id above an element that has none", () => {
    expect(componentOf([undefined, undefined, "map-card", "thread"])).toBe(
      "map-card",
    );
    expect(componentOf([undefined])).toBe("");
  });
});
