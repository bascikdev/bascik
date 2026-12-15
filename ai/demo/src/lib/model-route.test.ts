import { describe, expect, it } from "vitest";
import { POST } from "../api/model.ts";

const post = (headers: Record<string, string>): Request =>
  new Request("http://localhost:8080/api/model", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: "app=books&model=demo",
  });

describe("POST /api/model", () => {
  it.each([
    ["Sec-Fetch-Site says cross-site", { "sec-fetch-site": "cross-site" }],
    ["the Origin is another site", { origin: "https://elsewhere.test" }],
  ])("refuses a post when %s, and sets no cookie", async (_, headers) => {
    const answer = await POST(post(headers));
    expect(answer.status).toBe(403);
    expect(answer.headers.get("set-cookie")).toBeNull();
  });

  it("stores a choice posted from this site and sends the reader back", async () => {
    const answer = await POST(post({ "sec-fetch-site": "same-origin" }));
    expect(answer.status).toBe(303);
    expect(answer.headers.get("set-cookie")).toMatch(/model/);
  });
});
