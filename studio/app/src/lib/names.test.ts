import { describe, expect, it } from "vitest";
import {
  deviceName,
  elementName,
  humanize,
  pageName,
  styleName,
} from "./names.ts";

describe("plain names", () => {
  it("names a block by its words and an element by its kind", () => {
    expect(elementName("site-header", true)).toBe("Site header");
    expect(elementName("book-card", true)).toBe("Book card");
    expect(elementName("h1", false)).toBe("Main heading");
    expect(elementName("P", false)).toBe("Paragraph");
    // Not in the table: its tag, never a guess.
    expect(elementName("dialog", false)).toBe("<dialog>");
  });

  it("names pages as a visitor would", () => {
    expect(pageName("index.html")).toBe("Home");
    expect(pageName("about.html")).toBe("About");
    expect(pageName("404.html")).toBe("Page not found");
    expect(pageName("blog/index.html")).toBe("Blog");
    expect(pageName("blog/tags/index.html")).toBe("Blog tags");
    expect(pageName("drafts/about-1.html")).toBe("Drafts about 1");
  });

  it("names a width as the device it is", () => {
    expect(deviceName(375)).toBe("Phone");
    expect(deviceName(768)).toBe("Tablet");
    expect(deviceName(1280)).toBe("Desktop");
    expect(deviceName(960)).toBe("960 wide");
  });

  it("names style properties by what they change, and keeps unknown ones", () => {
    expect(styleName("padding")).toBe("Inside spacing");
    expect(styleName("border-radius")).toBe("Rounded corners");
    expect(styleName("grid-template-columns")).toBe("grid-template-columns");
    expect(humanize("on_sale")).toBe("On sale");
  });
});
