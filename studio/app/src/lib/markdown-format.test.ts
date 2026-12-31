import { describe, expect, it } from "vitest";
import { format } from "./markdown-format.ts";

const run = (text: string, kind: Parameters<typeof format>[3]) => {
  // [ and ] in the text mark the selection.
  const start = text.indexOf("[");
  const end = text.indexOf("]") - 1;
  const plain = text.replace("[", "").replace("]", "");
  const out = format(plain, start, end, kind);
  return (
    out.text.slice(0, out.start) +
    "[" +
    out.text.slice(out.start, out.end) +
    "]" +
    out.text.slice(out.end)
  );
};

describe("the formatting bar writes plain Markdown", () => {
  it("wraps the selection in bold and italic, or a placeholder to type over", () => {
    expect(run("A [good] book", "bold")).toBe("A **[good]** book");
    expect(run("A [good] book", "italic")).toBe("A _[good]_ book");
    expect(run("A [] book", "bold")).toBe("A **[bold words]** book");
  });

  it("makes a link of the selection and selects the address to type", () => {
    expect(run("Read [the review] now", "link")).toBe(
      "Read [the review]([https://]) now",
    );
    const out = format("Read the review", 5, 15, "link");
    expect(out.text).toBe("Read [the review](https://)");
    expect(out.text.slice(out.start, out.end)).toBe("https://");
  });

  it("marks every line the selection touches, and takes the mark off again", () => {
    const text = "Intro\nFirst book\nSecond book\nEnd";
    const from = text.indexOf("First") + 2;
    const to = text.indexOf("Second") + 3;
    const listed = format(text, from, to, "list");
    expect(listed.text).toBe("Intro\n- First book\n- Second book\nEnd");
    const numbered = format(text, from, to, "numbered");
    expect(numbered.text).toBe("Intro\n1. First book\n2. Second book\nEnd");
    const back = format(listed.text, listed.start, listed.end, "list");
    expect(back.text).toBe(text);
    expect(format("Title", 0, 0, "heading").text).toBe("## Title");
    expect(format("## Title", 3, 3, "heading").text).toBe("Title");
    expect(format("Said so", 2, 2, "quote").text).toBe("> Said so");
  });
});
