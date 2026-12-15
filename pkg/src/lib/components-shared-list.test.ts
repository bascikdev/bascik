import { describe, expect, it } from "vitest";
import {
  invalidateComponentListCache,
  sharedComponentList,
} from "./components.ts";

// The unit project runs in pkg/, which has no src/components: each load
// gives an empty list. The rule here is how many loads run; a load that fails
// is covered end to end in route-graph.integration.test.ts.

describe("sharedComponentList", () => {
  it("shares one load between callers until a component changes", async () => {
    invalidateComponentListCache();
    const first = sharedComponentList();
    const second = sharedComponentList();
    expect(second).toBe(first);
    const list = await first;
    expect(list).toEqual({});
    // Cached: the next call loads nothing.
    expect(await sharedComponentList()).toBe(list);

    invalidateComponentListCache();
    const afterChange = sharedComponentList();
    expect(afterChange).not.toBe(first);
    await afterChange;
  });
});
