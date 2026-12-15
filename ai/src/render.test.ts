import { describe, expect, it } from "vitest";
import {
  catalogPrompt,
  describeComponent,
  filterCatalog,
  type Catalog,
} from "./catalog.ts";
import {
  DEFAULT_FRAME_SANDBOX,
  createRenderer,
  renderComponent,
  renderStream,
  renderText,
} from "./render.ts";

const catalog: Catalog = new Map(
  [
    describeComponent(
      "book-card.html",
      `<article><h3 data-bascik-prop-title></h3><p data-bascik-prop-author></p><span data-bascik-slot></span></article>`,
    )!,
    describeComponent(
      "card-grid.html",
      `<div><span data-bascik-slot></span></div>`,
    )!,
    describeComponent(
      "bar-row.html",
      `<li><meter data-bascik-attr-value="value" data-bascik-attr-max="max"></meter></li>`,
    )!,
  ].map((entry) => [entry.name, entry]),
);

const CARD = `<book-card title="Refactoring the Monolith" author="Grace Lin">Best seller</book-card>`;
const CARD_HTML = `<book-card data-bascik-prop-title="Refactoring the Monolith" data-bascik-prop-author="Grace Lin">Best seller</book-card>`;

/** Feed `text` in slices of `size` and collect every chunk the renderer gives back. */
function chunked(text: string, size: number): string[] {
  const renderer = createRenderer(catalog);
  const chunks: string[] = [];
  for (let at = 0; at < text.length; at += size) {
    const html = renderer.push(text.slice(at, at + size));
    if (html) chunks.push(html);
  }
  const rest = renderer.end();
  if (rest) chunks.push(rest);
  return chunks;
}

/** Every `<` that opens or closes a tag is matched inside the same chunk. */
function isWholeElements(html: string): boolean {
  const stack: string[] = [];
  for (const tag of html.matchAll(/<(\/?)([a-z][a-z0-9-]*)[^>]*>/g)) {
    if (tag[1]) {
      if (stack.pop() !== tag[2]) return false;
    } else {
      stack.push(tag[2]!);
    }
  }
  return stack.length === 0 && !/<[^>]*$/.test(html);
}

describe("renderText", () => {
  it("maps a catalog tag's attributes to props", () => {
    expect(renderText(CARD, catalog)).toBe(CARD_HTML);
  });

  it("accepts single quotes, bare values, and self-closing tags", () => {
    expect(renderText(`<bar-row value='12' max=40 />`, catalog)).toBe(
      `<bar-row data-bascik-prop-value="12" data-bascik-prop-max="40"></bar-row>`,
    );
  });

  it("renders catalog tags nested in a slot", () => {
    expect(renderText(`<card-grid>\n${CARD}\n</card-grid>`, catalog)).toBe(
      `<card-grid>${CARD_HTML}</card-grid>`,
    );
  });

  it("drops attributes the component does not declare", () => {
    const html = renderText(
      `<book-card title="x" onclick="alert(1)" data-bascik-prop-author="y" style="color:red">hi</book-card>`,
      catalog,
    );
    expect(html).toBe(`<book-card data-bascik-prop-title="x">hi</book-card>`);
  });

  it("escapes prop values and slot text", () => {
    const html = renderText(
      `<book-card title='"><script>alert(1)</script>'><img src=x onerror=alert(2)></book-card>`,
      catalog,
    );
    expect(html).toBe(
      `<book-card data-bascik-prop-title="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">&lt;img src=x onerror=alert(2)&gt;</book-card>`,
    );
  });

  it("shows every tag outside the catalog as text", () => {
    const html = renderText(
      `<script>alert(1)</script> <admin-panel secret="1"> <a href="javascript:x">y</a> 1 < 2`,
      catalog,
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<admin-panel");
    expect(html).not.toContain("<a ");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("1 &lt; 2");
  });

  it("does not let a directive script through a slot", () => {
    const html = renderText(
      `<card-grid><script data-bascik-server>export default () => "x"</script></card-grid>`,
      catalog,
    );
    expect(html).not.toContain("<script");
  });

  it("ends a component with no slot at its opening tag", () => {
    expect(renderText(`<bar-row value="1">text</bar-row>`, catalog)).toBe(
      `<bar-row data-bascik-prop-value="1"></bar-row>text`,
    );
  });

  it("keeps the prose after a component with no slot written with no closing tag", () => {
    expect(
      renderText(`Intro\n<bar-row value="1">\nAnd after, more prose.`, catalog),
    ).toBe(
      `Intro<div></div><bar-row data-bascik-prop-value="1"></bar-row><div></div>And after, more prose.`,
    );
    expect(
      renderText(
        `<card-grid><bar-row value="1">\nMore text</card-grid>\nAnd after.`,
        catalog,
      ),
    ).toBe(
      `<card-grid><bar-row data-bascik-prop-value="1"></bar-row>More text</card-grid><div></div>And after.`,
    );
  });

  it("drops the closing tag of a component with no slot", () => {
    expect(
      renderText(
        `<card-grid><bar-row value="1"></bar-row><bar-row value="2">\n</bar-row></card-grid> </bar-row>end`,
        catalog,
      ),
    ).toBe(
      `<card-grid><bar-row data-bascik-prop-value="1"></bar-row><bar-row data-bascik-prop-value="2"></bar-row></card-grid> end`,
    );
  });

  it("closes the elements inside one whose closing tag arrives", () => {
    expect(
      renderText(
        `<card-grid><book-card title="a">ctx</card-grid> after`,
        catalog,
      ),
    ).toBe(
      `<card-grid><book-card data-bascik-prop-title="a">ctx</book-card></card-grid> after`,
    );
  });

  it("applies bold and code in one pass, inside a component as outside", () => {
    const inside = renderText(
      "<card-grid>`a**b**c` **x**</card-grid>",
      catalog,
    );
    expect(inside).toBe(
      "<card-grid><code>a**b**c</code> <strong>x</strong></card-grid>",
    );
    expect(renderText("`a**b**c` **x**", catalog)).toBe(
      "<code>a**b**c</code> <strong>x</strong>",
    );
    expect(renderText("# `a**b**c`", catalog)).toBe(
      "<h3><code>a**b**c</code></h3>",
    );
  });

  it("renders headings, bullets, bold, code, and fences", () => {
    const html = renderText(
      "# Picks\n- **One** and `two`\n\n```\nlet x = 1 < 2;\n```\ndone",
      catalog,
    );
    expect(html).toBe(
      "<h3>Picks</h3><div></div>• <strong>One</strong> and <code>two</code><div></div><code data-line>let x = 1 &lt; 2;</code>done",
    );
  });

  it("streams a code fence one line at a time", () => {
    const renderer = createRenderer(catalog);
    expect(renderer.push("```ts\nconst a")).toBe("");
    expect(renderer.push(" = 1;\n\n  <book-card>")).toBe(
      "<code data-line>const a = 1;</code><code data-line><br></code>",
    );
    expect(renderer.push("\n```\nafter")).toBe(
      "<code data-line>  &lt;book-card&gt;</code>after",
    );
  });

  it("keeps at most one blank line between paragraphs", () => {
    expect(renderText("one\n\n\n\ntwo\nthree", catalog)).toBe(
      "one<br><br>two<br>three",
    );
  });

  it("shows an unfinished tag as text when the stream ends", () => {
    expect(renderText(`before <book-card title="x`, catalog)).toBe(
      `before &lt;book-card title=&quot;x`,
    );
  });

  it("leaves unclosed bold and code markers as written", () => {
    expect(renderText("2 ** 3 and a ` tick\nnext", catalog)).toBe(
      "2 ** 3 and a ` tick<br>next",
    );
  });
});

describe("createRenderer", () => {
  const reply = [
    "Here are **two** picks, with `code` too:",
    "",
    `<card-grid>`,
    CARD,
    `<book-card title="Practical Type Systems" author="Ada Okafor" />`,
    `</card-grid>`,
    "",
    "# After",
    "- a < b",
    "```",
    "<book-card>",
    "```",
    "The end.",
  ].join("\n");

  it("gives the same HTML however the stream is sliced", () => {
    const whole = renderText(reply, catalog);
    for (const size of [1, 2, 3, 5, 8, 13, 50, 1000]) {
      expect(chunked(reply, size).join(""), `slice size ${size}`).toBe(whole);
    }
  });

  it("gives the same HTML for every split of a tag across two chunks", () => {
    const text = `Intro <bar-row value="1">more <card-grid><book-card title="a">x</card-grid> after </bar-row>end`;
    const whole = renderText(text, catalog);
    expect(whole).toBe(
      `Intro <bar-row data-bascik-prop-value="1"></bar-row>more <card-grid><book-card data-bascik-prop-title="a">x</book-card></card-grid> after end`,
    );
    for (let cut = 0; cut <= text.length; cut++) {
      const renderer = createRenderer(catalog);
      const html =
        renderer.push(text.slice(0, cut)) +
        renderer.push(text.slice(cut)) +
        renderer.end();
      expect(html, `cut at ${cut}`).toBe(whole);
    }
  });

  it("only ever returns whole elements", () => {
    for (const size of [1, 2, 3, 7, 11]) {
      for (const chunk of chunked(reply, size)) {
        expect(isWholeElements(chunk), chunk).toBe(true);
      }
    }
  });

  it("streams text before a component is complete, and the component in one piece", () => {
    const chunks = chunked(`Hello there. ${CARD} Bye.`, 4);
    expect(chunks[0]).toBe("Hell");
    const withCard = chunks.filter((chunk) => chunk.includes("book-card"));
    expect(withCard).toHaveLength(1);
    expect(withCard[0]!.startsWith(CARD_HTML)).toBe(true);
  });

  it("does not hold back a `<` that cannot start a catalog tag", () => {
    const renderer = createRenderer(catalog);
    expect(renderer.push("a <")).toBe("a ");
    expect(renderer.push("3")).toBe("&lt;3");
    expect(renderer.push(" <boo")).toBe(" ");
    expect(renderer.push("m>")).toBe("&lt;boom&gt;");
  });

  it("closes an element where it stands when the stream ends inside it", () => {
    expect(
      renderText(`<card-grid>${CARD}<book-card title="B">half`, catalog),
    ).toBe(
      `<card-grid>${CARD_HTML}<book-card data-bascik-prop-title="B">half</book-card></card-grid>`,
    );
  });

  it("closes an element that buffers too much instead of holding it forever", () => {
    const renderer = createRenderer(catalog);
    expect(renderer.push(`<card-grid>`)).toBe("");
    let html = "";
    for (let sent = 0; sent < 300_000 && !html; sent += 10_000) {
      html = renderer.push("x".repeat(10_000));
    }
    expect(html.startsWith("<card-grid>xxx")).toBe(true);
    expect(html).toContain("</card-grid>");
  });

  it("leaves out components past the limit and says so", () => {
    const html = renderText(
      `<card-grid>${CARD.repeat(5)}</card-grid>after`,
      catalog,
      { maxComponents: 3 },
    );
    // The grid is a component too, counted before what it holds.
    expect(html.match(/<book-card/g)).toHaveLength(2);
    expect(html).toContain(
      "</card-grid>3 more items were left out to keep this reply a reasonable size.",
    );
    // The count is for the whole reply, not one element at a time: the
    // second grid is past the budget, and so is everything in it.
    const two = renderText(
      `<card-grid>${CARD}</card-grid><card-grid>${CARD.repeat(2)}</card-grid>`,
      catalog,
      { maxComponents: 2 },
    );
    expect(two.match(/<book-card/g)).toHaveLength(1);
    expect(two.match(/<card-grid>/g)).toHaveLength(1);
    expect(two).toContain("3 more items were left out");
  });

  it("counts top-level components against the limit too", () => {
    const html = renderText(`${CARD}\n`.repeat(1200) + "That is all.", catalog);
    expect(html.match(/<book-card/g)).toHaveLength(300);
    expect(html).toContain(
      "900 more items were left out to keep this reply a reasonable size.",
    );
    expect(html).toMatch(/That is all\.$/);
    // Self-closed tags, streamed in small slices, are held to the same budget.
    const renderer = createRenderer(catalog, { maxComponents: 5 });
    const tags = `<bar-row value="1" max="2" />\n`.repeat(40);
    let streamed = "";
    for (let at = 0; at < tags.length; at += 7) {
      streamed += renderer.push(tags.slice(at, at + 7));
    }
    streamed += renderer.end();
    expect(streamed.match(/<bar-row/g)).toHaveLength(5);
    expect(streamed).toContain("35 more items were left out");
  });

  it("shares one budget between renderers given the same budget", () => {
    const budget = { used: 0 };
    const first = renderText(
      CARD.repeat(3),
      catalog,
      { maxComponents: 4 },
      budget,
    );
    const second = renderText(
      CARD.repeat(3),
      catalog,
      { maxComponents: 4 },
      budget,
    );
    expect(first.match(/<book-card/g)).toHaveLength(3);
    expect(second.match(/<book-card/g)).toHaveLength(1);
    expect(second).toContain("2 more items were left out");
  });

  it("refuses nesting deeper than six levels", () => {
    const html = renderText("<card-grid>".repeat(8) + "x", catalog);
    expect(html.match(/<card-grid>/g)).toHaveLength(6);
    expect(html).toContain("&lt;card-grid&gt;&lt;card-grid&gt;x");
  });

  it("shows an opening tag that never ends as text", () => {
    const renderer = createRenderer(catalog);
    renderer.push(`<book-card title="`);
    const html = renderer.push("y".repeat(9000));
    expect(html.startsWith("&lt;book-card title=&quot;yyy")).toBe(true);
  });
});

describe("drawn fences", () => {
  it("shows a fence as code when its drawer throws", () => {
    const fences = {
      boom: () => {
        throw new Error("cannot draw");
      },
    };
    expect(renderText("```boom\na < b\n```\nafter", catalog, { fences })).toBe(
      "<code data-line>a &lt; b</code>after",
    );
  });

  it("shows a fence as code without drawing it once it grows too long", () => {
    let calls = 0;
    const fences = {
      art: () => {
        calls++;
        return "<figure></figure>";
      },
    };
    const renderer = createRenderer(catalog, { fences });
    expect(renderer.push("```art\n")).toBe("");
    const line = "x".repeat(1_000);
    let html = "";
    for (let sent = 0; sent < 300 && !html; sent++) {
      html = renderer.push(`${line}\n`);
    }
    expect(html.startsWith(`<code data-line>${line}</code>`)).toBe(true);
    // From there on, each line is shown as it arrives.
    expect(renderer.push("y\n")).toBe("<code data-line>y</code>");
    expect(renderer.push("```\n") + renderer.end()).toBe("");
    expect(calls).toBe(0);
  });
});

describe("passed-through elements", () => {
  const options = { elements: ["table", "thead", "tbody", "tr", "th", "td"] };

  it("passes a table through bare, with its attributes dropped", () => {
    const html = renderText(
      `<table class="x" onclick="alert(1)"><tr><th scope=col>Title</th></tr><tr><td style="color:red">A **bold** < b</td></tr></table>`,
      catalog,
      options,
    );
    expect(html).toBe(
      "<table><tr><th>Title</th></tr><tr><td>A <strong>bold</strong> &lt; b</td></tr></table>",
    );
  });

  it("shows the same tags as text when they are not asked for", () => {
    expect(renderText("<table><tr><td>x</td></tr></table>", catalog)).toBe(
      "&lt;table&gt;&lt;tr&gt;&lt;td&gt;x&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;",
    );
  });

  it("refuses an element outside the safe list", () => {
    expect(() => createRenderer(catalog, { elements: ["script"] })).toThrow();
    expect(() => createRenderer(catalog, { elements: ["a"] })).toThrow();
  });
});

describe("renderStream", () => {
  it("yields rendered chunks from an async stream", async () => {
    async function* deltas() {
      yield "Hi ";
      yield `<book-card title="A"`;
      yield ` />`;
    }
    const chunks: string[] = [];
    for await (const chunk of renderStream(deltas(), catalog)) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([
      "Hi ",
      `<book-card data-bascik-prop-title="A"></book-card>`,
    ]);
  });
});

describe("sendTo", () => {
  const forms: Catalog = new Map([
    [
      "ask-button",
      describeComponent(
        "ask-button.html",
        `<form action="/api/send"><input name="text" data-bascik-attr-value="say" /><button data-bascik-attr-formaction="send-to"><span data-bascik-slot></span></button></form>`,
      )!,
    ],
  ]);
  const ask = `<ask-button say="More">More</ask-button>`;

  it("sets where the catalog's forms post, on every one the model writes", () => {
    expect(renderText(ask, forms, { sendTo: "/assistant/api/send" })).toBe(
      `<ask-button data-bascik-prop-say="More" data-bascik-prop-send-to="/assistant/api/send">More</ask-button>`,
    );
    let streamed = "";
    const renderer = createRenderer(forms, { sendTo: "/two/send" });
    for (const piece of ask.match(/.{1,3}/gs)!)
      streamed += renderer.push(piece);
    streamed += renderer.end();
    expect(streamed).toContain(`data-bascik-prop-send-to="/two/send"`);
  });

  it("leaves it to the component's own action when unset", () => {
    expect(renderText(ask, forms)).toBe(
      `<ask-button data-bascik-prop-say="More">More</ask-button>`,
    );
  });
});

describe("resolve", () => {
  const frames: Catalog = new Map(
    [
      describeComponent(
        "embed-card.html",
        `<!-- @app-props src -->
<figure><figcaption data-bascik-prop-title></figcaption><a data-bascik-attr-href="src" data-bascik-attr-data-name="name">Open</a><span data-bascik-slot></span></figure>`,
      )!,
      describeComponent(
        "ask-button.html",
        `<form action="/api/send"><input name="text" data-bascik-attr-value="say" /><button data-bascik-attr-formaction="send-to"><span data-bascik-slot></span></button></form>`,
      )!,
      describeComponent(
        "card-grid.html",
        `<div><span data-bascik-slot></span></div>`,
      )!,
    ].map((entry) => [entry.name, entry]),
  );
  const SIGNED: Record<string, string> = { atlas: "/frames/atlas?sig=a&b" };
  const resolve = {
    "embed-card": (props: Readonly<Record<string, string>>) =>
      Object.hasOwn(SIGNED, props.name ?? "")
        ? { src: SIGNED[props.name!]!, title: "not an app prop" }
        : null,
  };

  it("sets the props the app resolves, escaped, and never the model's", () => {
    const text = `<embed-card name="atlas" title="Atlas" src="https://evil.example/">Map</embed-card>`;
    expect(renderText(text, frames, { resolve })).toBe(
      `<embed-card data-bascik-prop-title="Atlas" data-bascik-prop-name="atlas" data-bascik-prop-src="/frames/atlas?sig=a&amp;b">Map</embed-card>`,
    );
    // Without a resolver the app prop is simply unset: the model's is dropped.
    expect(renderText(text, frames)).toBe(
      `<embed-card data-bascik-prop-title="Atlas" data-bascik-prop-name="atlas">Map</embed-card>`,
    );
  });

  it("gives the resolver the props the model wrote, as written", () => {
    const seen: Record<string, string>[] = [];
    renderText(
      `<embed-card name='a "b" &amp; c' onclick="x" title="T" />`,
      frames,
      {
        resolve: {
          "embed-card": (props) => {
            seen.push({ ...props });
            return {};
          },
        },
      },
    );
    expect(seen).toEqual([{ title: "T", name: 'a "b" &amp; c' }]);
  });

  it("drops a tag, and what it holds, when the resolver returns null or throws", () => {
    const text = `Before <embed-card name="nope" title="X">Inside <ask-button say="Hi">Hi</ask-button></embed-card> after`;
    expect(renderText(text, frames, { resolve })).toBe(`Before  after`);
    expect(
      renderText(`<embed-card name="atlas" title="X" />`, frames, {
        resolve: {
          "embed-card": () => {
            throw new Error("no");
          },
        },
      }),
    ).toBe("");
  });

  it("drops a tag inside another one and keeps its siblings", () => {
    const text = `<card-grid><embed-card name="nope" title="X" /><embed-card name="atlas" title="Y" /></card-grid>`;
    expect(renderText(text, frames, { resolve })).toBe(
      `<card-grid><embed-card data-bascik-prop-title="Y" data-bascik-prop-name="atlas" data-bascik-prop-src="/frames/atlas?sig=a&amp;b"></embed-card></card-grid>`,
    );
  });

  it("gives the same HTML however the stream is sliced", () => {
    const text = `One <embed-card name="nope" title="X">gone</embed-card> two <embed-card name="atlas" title="Y" /> three`;
    const whole = renderText(text, frames, { resolve });
    for (const size of [1, 2, 5, 13]) {
      const renderer = createRenderer(frames, { resolve });
      let html = "";
      for (let at = 0; at < text.length; at += size) {
        html += renderer.push(text.slice(at, at + size));
      }
      html += renderer.end();
      expect(html).toBe(whole);
    }
  });

  it("does not count a dropped tag against the component budget", () => {
    const text = `<embed-card name="nope" title="X" /><embed-card name="atlas" title="Y" />`;
    expect(
      renderText(text, frames, { resolve, maxComponents: 1 }),
    ).not.toContain("left out");
  });

  it("keeps sendTo working, under a resolver of the same component", () => {
    const ask = `<ask-button say="More">More</ask-button>`;
    expect(
      renderText(ask, frames, {
        sendTo: "/two/send",
        resolve: { "ask-button": () => ({}) },
      }),
    ).toContain(`data-bascik-prop-send-to="/two/send"`);
    expect(
      renderText(ask, frames, {
        sendTo: "/two/send",
        resolve: { "ask-button": () => ({ "send-to": "/three/send" }) },
      }),
    ).toContain(`data-bascik-prop-send-to="/three/send"`);
    expect(
      renderText(ask, frames, {
        sendTo: "/two/send",
        resolve: { "ask-button": (props) => (props.say ? null : {}) },
      }),
    ).toBe("");
  });

  it("ignores a resolver named like an object's own property", () => {
    expect(
      renderText(`<card-grid>x</card-grid>`, frames, {
        resolve: JSON.parse(`{"__proto__": null}`),
      }),
    ).toBe(`<card-grid>x</card-grid>`);
  });
});

describe("frames", () => {
  const frames: Catalog = new Map(
    [
      describeComponent(
        "frame-view.html",
        `<!-- @app-props src allow sandbox height eager -->
<figure data-bascik-attr-data-name="name" data-bascik-attr-data-src="src" data-bascik-attr-data-allow="allow" data-bascik-attr-data-sandbox="sandbox" data-bascik-attr-data-height="height" data-bascik-attr-data-eager="eager"><figcaption data-bascik-prop-title></figcaption></figure>`,
      )!,
    ].map((entry) => [entry.name, entry]),
  );

  it("gives a registered frame its address and settings, from the app", () => {
    const html = renderText(
      `<frame-view name="atlas" title="The map" src="javascript:alert(1)" sandbox="allow-top-navigation" />`,
      frames,
      {
        frames: { atlas: { src: "/maps/atlas/index.html", allow: "autoplay" } },
      },
    );
    expect(html).toBe(
      `<frame-view data-bascik-prop-name="atlas" data-bascik-prop-title="The map" data-bascik-prop-src="/maps/atlas/index.html" data-bascik-prop-allow="autoplay" data-bascik-prop-sandbox="allow-scripts" data-bascik-prop-height="360"></frame-view>`,
    );
  });

  it("never gives a frame its own origin unless the app says so", () => {
    // A same-site page with allow-scripts and allow-same-origin could lift
    // its own sandbox and script the chat page.
    expect(DEFAULT_FRAME_SANDBOX).toBe("allow-scripts");
    const html = renderText(
      `<frame-view name="shelf" title="Shelf" />`,
      frames,
      {
        frames: { shelf: { src: "/shelf/index.html" } },
      },
    );
    expect(html).toContain(`data-bascik-prop-sandbox="allow-scripts"`);
    expect(html).not.toContain("allow-same-origin");
    expect(
      renderText(`<frame-view name="map" title="Map" />`, frames, {
        frames: {
          map: {
            src: "https://maps.example/",
            sandbox: "allow-scripts allow-same-origin",
          },
        },
      }),
    ).toContain(`data-bascik-prop-sandbox="allow-scripts allow-same-origin"`);
  });

  it("makes the address from the props the model wrote", () => {
    const html = renderText(`<frame-view name="book" title="Dune" />`, frames, {
      frames: {
        book: {
          src: ({ title }) => `/books?title=${encodeURIComponent(title ?? "")}`,
          sandbox: "",
          height: 500,
          eager: true,
        },
      },
    });
    expect(html).toContain(`data-bascik-prop-src="/books?title=Dune"`);
    expect(html).toContain(`data-bascik-prop-sandbox=""`);
    expect(html).toContain(`data-bascik-prop-height="500"`);
    expect(html).toContain(`data-bascik-prop-eager="eager"`);
  });

  it("renders nothing for a name the app did not register", () => {
    const options = {
      frames: {
        atlas: { src: "/maps/atlas/" },
        empty: { src: () => null },
      },
    };
    for (const name of ["nope", "empty", "__proto__", "constructor", ""]) {
      expect(
        renderText(
          `a <frame-view name="${name}" title="x" /> b`,
          frames,
          options,
        ),
      ).toBe("a  b");
    }
    expect(renderText(`<frame-view title="x" />`, frames, options)).toBe("");
  });

  it("renders nothing at all without registered frames, whatever the model wrote", () => {
    const tag = `a <frame-view name="x" title="Hi" /> b`;
    expect(renderText(tag, frames, {})).toBe("a  b");
    expect(renderText(tag, frames, { frames: {} })).toBe("a  b");
    // A resolve of its own does not stand in for a registration.
    expect(
      renderText(tag, frames, {
        resolve: { "frame-view": () => ({ src: "/x/" }) },
      }),
    ).toBe("a  b");
  });

  it("runs a resolve of frame-view after the registration, which it may veto", () => {
    const html = (title: string) =>
      renderText(`<frame-view name="atlas" title="${title}" />`, frames, {
        frames: { atlas: { src: "/maps/atlas/" } },
        resolve: {
          "frame-view": ({ title }) =>
            title === "secret" ? null : { src: "/maps/atlas/?signed=1" },
        },
      });
    expect(html("secret")).toBe("");
    expect(html("ok")).toContain(
      `data-bascik-prop-src="/maps/atlas/?signed=1"`,
    );
  });
});

describe("actions", () => {
  const acting: Catalog = new Map(
    [
      describeComponent(
        "map-card.html",
        `<article data-testid="map-card"><h3 data-bascik-prop-title></h3><button type="button" data-bascik-action="open-map" data-bascik-attr-data-map="map" data-testid="map-card-open">Open</button></article>`,
      )!,
      describeComponent(
        "pick-button.html",
        `<button type="button" data-bascik-attr-data-bascik-action="does" data-bascik-attr-data-value="value" data-testid="pick-button"><span data-bascik-slot></span></button>`,
      )!,
      describeComponent(
        "book-card.html",
        `<article><h3 data-bascik-prop-title></h3></article>`,
      )!,
    ].map((entry) => [entry.name, entry]),
  );

  it("reads the actions a component names, and the props bound to one", () => {
    expect(acting.get("map-card")).toMatchObject({
      props: ["title", "map"],
      actions: ["open-map"],
    });
    expect(acting.get("pick-button")).toMatchObject({
      props: ["does", "value"],
      actionProps: ["does"],
    });
    expect(acting.get("pick-button")).not.toHaveProperty("actions");
  });

  it("passes a component only when the app lists every action it names", () => {
    const tag = `<map-card title="Atlas" map="atlas" />`;
    expect(renderText(tag, acting)).toBe("");
    expect(renderText(tag, acting, { actions: ["other"] })).toBe("");
    expect(renderText(tag, acting, { actions: ["open-map"] })).toBe(
      `<map-card data-bascik-prop-title="Atlas" data-bascik-prop-map="atlas"></map-card>`,
    );
    // A component with no action is not affected.
    expect(renderText(`<book-card title="Dune" />`, acting)).toContain(
      "<book-card",
    );
  });

  it("drops a tag whose action prop names an action the app does not list", () => {
    const options = { actions: ["keep"] };
    expect(
      renderText(
        `<pick-button does="keep" value="1">Keep</pick-button>`,
        acting,
        options,
      ),
    ).toContain(`data-bascik-prop-does="keep"`);
    expect(
      renderText(
        `<pick-button does="delete-all">Go</pick-button>`,
        acting,
        options,
      ),
    ).toBe("");
    expect(
      renderComponent(acting, "pick-button", { does: "delete-all" }, options),
    ).toBe("");
  });

  it("leaves a component out of the prompt when the page does not handle its action", () => {
    expect(catalogPrompt(acting)).not.toContain("map-card");
    expect(catalogPrompt(acting, { actions: ["open-map"] })).toContain(
      `<map-card title="…" map="…" />`,
    );
  });

  it("tells the model which actions an action prop may name", () => {
    const prompt = catalogPrompt(acting, { actions: ["open-map", "play"] });
    expect(prompt).toContain(
      `<pick-button does="…" value="…">content</pick-button>\n  \`does\` is one of: open-map, play`,
    );
  });

  it("leaves a component with an action prop out of the prompt when the page handles no action", () => {
    expect(catalogPrompt(acting)).not.toContain("pick-button");
    expect(catalogPrompt(acting, { actions: [] })).not.toContain("pick-button");
  });
});

describe("only and except", () => {
  it("shows a component the filter leaves out as text, and keeps the rest", () => {
    const text = `${CARD} <bar-row value="1" max="2" />`;
    const options = { except: ["book-card"] };
    expect(renderText(text, catalog, options)).toBe(
      `&lt;book-card title=&quot;Refactoring the Monolith&quot; author=&quot;Grace Lin&quot;&gt;Best seller&lt;/book-card&gt; <bar-row data-bascik-prop-value="1" data-bascik-prop-max="2"></bar-row>`,
    );
    expect(renderText(text, catalog, { only: ["book-card"] })).toContain(
      CARD_HTML,
    );
    expect(renderText(text, catalog, { only: ["book-card"] })).toContain(
      "&lt;bar-row",
    );
    expect(renderComponent(catalog, "book-card", {}, options)).toBe("");
  });

  it("keeps the prompt and the renderer in step", () => {
    const filter = { only: ["book-card", "bar-row"], except: ["bar-row"] };
    const prompt = catalogPrompt(catalog, filter);
    expect(prompt).toContain("<book-card");
    expect(prompt).not.toContain("<bar-row");
    expect(prompt).not.toContain("<card-grid");
    expect(renderText(`<card-grid>x</card-grid>`, catalog, filter)).toBe(
      "&lt;card-grid&gt;x&lt;/card-grid&gt;",
    );
  });

  it("gives back the same catalog when there is nothing to filter", () => {
    expect(filterCatalog(catalog)).toBe(catalog);
    expect(filterCatalog(catalog, { except: [] })).toBe(catalog);
    expect([...filterCatalog(catalog, { only: [] }).keys()]).toEqual([]);
  });
});
