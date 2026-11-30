import { describe, expect, it } from "vitest";
import {
  checkToolCall,
  invalidToolInput,
  scriptedModel,
  type Tool,
  type ToolInputSchema,
} from "./model.ts";

const schema: ToolInputSchema = {
  type: "object",
  properties: {
    query: { type: "string" },
    limit: { type: "integer" },
    exact: { type: "boolean" },
  },
  required: ["query"],
};

describe("checkToolCall", () => {
  const tool = (approval?: Tool["approval"]): Tool => ({
    name: "search",
    description: "Search.",
    inputSchema: schema,
    run: async () => "",
    ...(approval === undefined ? {} : { approval }),
  });

  it("names a tool that is not offered", () => {
    expect(checkToolCall(undefined, "gone", {})).toEqual({
      error: "Invalid call: there is no tool named gone.",
    });
  });

  it("says what is wrong with the input", () => {
    expect(checkToolCall(tool(), "search", {})).toEqual({
      error: 'Invalid call: missing "query".',
    });
  });

  it("asks for approval as the tool says, by input when it is a function", () => {
    expect(checkToolCall(tool(), "search", { query: "a" })).toEqual({
      approval: false,
    });
    expect(checkToolCall(tool(true), "search", { query: "a" })).toEqual({
      approval: true,
    });
    const byLimit = tool((input) => input.limit === 1);
    expect(checkToolCall(byLimit, "search", { query: "a", limit: 1 })).toEqual({
      approval: true,
    });
    expect(checkToolCall(byLimit, "search", { query: "a", limit: 2 })).toEqual({
      approval: false,
    });
  });
});

describe("invalidToolInput", () => {
  it("accepts input that matches the schema", () => {
    expect(invalidToolInput(schema, { query: "a" })).toBeNull();
    expect(
      invalidToolInput(schema, { query: "a", limit: 3, exact: false }),
    ).toBeNull();
  });

  it("names what is wrong with input a model got wrong", () => {
    expect(invalidToolInput(schema, {})).toBe('missing "query"');
    expect(invalidToolInput(schema, { query: 1 })).toBe(
      '"query" must be a string',
    );
    expect(invalidToolInput(schema, { query: "a", limit: 1.5 })).toBe(
      '"limit" must be a integer',
    );
    expect(invalidToolInput(schema, { query: "a", extra: 1 })).toBe(
      'unknown property "extra"',
    );
    expect(invalidToolInput(schema, null)).toBe("input must be an object");
    expect(invalidToolInput(schema, ["a"])).toBe("input must be an object");
    expect(invalidToolInput(schema, "query")).toBe("input must be an object");
  });
});

describe("invalidToolInput with enum", () => {
  const kinds = {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["reader", "writer"] },
      level: { type: "integer", enum: [1, 2, 3] },
    },
    required: ["kind"],
  } as const satisfies ToolInputSchema;

  it("accepts a listed value", () => {
    expect(invalidToolInput(kinds, { kind: "writer", level: 2 })).toBeNull();
  });

  it("refuses a value that is not listed, naming the ones that are", () => {
    expect(invalidToolInput(kinds, { kind: "editor" })).toBe(
      '"kind" must be one of "reader", "writer"',
    );
    expect(invalidToolInput(kinds, { kind: "reader", level: 4 })).toBe(
      '"level" must be one of 1, 2, 3',
    );
  });

  it("checks the type before the list", () => {
    expect(invalidToolInput(kinds, { kind: "reader", level: "2" })).toBe(
      '"level" must be a integer',
    );
  });
});

describe("scriptedModel", () => {
  it("streams text in slices and tool calls whole, in the order written", async () => {
    const call = { type: "tool-call" as const, name: "look_up", input: {} };
    const model = scriptedModel(() => ["abcd", call, "ef"], {
      chunkSize: 3,
      delayMs: 0,
    });
    const events: unknown[] = [];
    for await (const event of model({ system: "", messages: [] }))
      events.push(event);
    expect(events).toEqual(["abc", "d", call, "ef"]);
  });

  it("streams the reply in slices and stops when the request is aborted", async () => {
    const model = scriptedModel(() => "abcdefghij", {
      chunkSize: 3,
      delayMs: 0,
    });
    const slices: unknown[] = [];
    for await (const slice of model({ system: "", messages: [] }))
      slices.push(slice);
    expect(slices).toEqual(["abc", "def", "ghi", "j"]);

    const controller = new AbortController();
    const stopped: unknown[] = [];
    for await (const slice of model({
      system: "",
      messages: [],
      signal: controller.signal,
    })) {
      stopped.push(slice);
      controller.abort();
    }
    expect(stopped).toEqual(["abc"]);
  });
});
