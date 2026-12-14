import { describe, expect, it } from "vitest";
import {
  markElementOrigins,
  markScriptOutput,
  originAttributeValue,
  setAsideAuthorOrigins,
  slotMarkingFor,
} from "./element-origin.ts";
import type { ScriptJobOutput } from "./request-execution.ts";

const ORIGIN = "build src/pages/blog.html:12";
const M = ` data-bascik-origin="${ORIGIN}"`;

describe("markElementOrigins", () => {
  it("marks every element of the output, not only the outermost", () => {
    expect(markElementOrigins("<p>a<p>b", ORIGIN, "all")).toBe(
      `<p${M}>a<p${M}>b`,
    );
    expect(
      markElementOrigins("<ul><li>One<li>Two</ul><br/>", ORIGIN, "all"),
    ).toBe(`<ul${M}><li${M}>One<li${M}>Two</ul><br${M}/>`);
  });

  it("leaves text-only output, comments, raw text, scripts and styles alone", () => {
    expect(markElementOrigins("Just text", ORIGIN, "all")).toBe("Just text");
    expect(markElementOrigins("a < b", ORIGIN, "all")).toBe("a < b");
    const html =
      "<!-- <p> --><script>'<p>'</script><style>p{}</style><textarea><b></textarea>";
    expect(markElementOrigins(html, ORIGIN, "all")).toBe(
      html.replace("<textarea>", `<textarea${M}>`),
    );
  });

  it("marks SVG elements, and not a tag cut off at the end of the output", () => {
    expect(
      markElementOrigins('<svg><path d="M0"/></svg><di', ORIGIN, "all"),
    ).toBe(`<svg${M}><path${M} d="M0"/></svg><di`);
  });

  it("ends a tag name where the browser does, so a marker never makes a tag a script", () => {
    // \v is no HTML whitespace: this element's name is "script\vdata-bascik-build".
    expect(
      markElementOrigins("<script\vdata-bascik-build></script>", ORIGIN, "all"),
    ).toBe(`<script\vdata-bascik-build${M}></script>`);
  });

  it("puts the marker first, so it wins over an attribute of the same name", () => {
    expect(
      markElementOrigins(
        '<a href=/docs/ data-bascik-origin="mine">x</a>',
        ORIGIN,
        "all",
      ),
    ).toBe(`<a${M} href=/docs/ data-bascik-origin="mine">x</a>`);
  });

  it("escapes the value so a file name cannot end the attribute or spell a tag", () => {
    expect(
      originAttributeValue(`build a"b&<script data-bascik-build>.html:1`),
    ).toBe("build a&quot;b&amp;&lt;script data-bascik-build&gt;.html:1");
    expect(markElementOrigins("<p>x</p>", 'slot x" onclick="y', "all")).toBe(
      '<p data-bascik-origin="slot x&quot; onclick=&quot;y">x</p>',
    );
  });

  it("in slot content keeps other origins, replaces a slot further out and marks the rest", () => {
    const html =
      '<p data-bascik-origin="component src/components/a.html:2">a</p>' +
      '<em data-bascik-origin="slot outer-x">b</em><b>c</b>';
    expect(markElementOrigins(html, "slot inner-y", "unmarked-or-slot")).toBe(
      '<p data-bascik-origin="component src/components/a.html:2">a</p>' +
        '<em data-bascik-origin="slot inner-y">b</em><b data-bascik-origin="slot inner-y">c</b>',
    );
  });
});

describe("slotMarkingFor", () => {
  it("replaces slot markers only for a usage the page wrote", () => {
    expect(slotMarkingFor(undefined)).toBe("unmarked-or-slot");
    expect(slotMarkingFor("<outer-x>")).toBe("unmarked-or-slot");
    expect(slotMarkingFor('<inner-y data-bascik-origin="slot outer-x">')).toBe(
      "unmarked-or-slot",
    );
    expect(
      slotMarkingFor(
        '<inner-y data-bascik-origin="component src/components/outer-x.html:1">',
      ),
    ).toBe("unmarked");
    expect(
      slotMarkingFor(
        '<inner-y data-bascik-origin="server src/pages/a.html:3">',
      ),
    ).toBe("unmarked");
  });

  it("with unmarked keeps every marker, a slot's too", () => {
    const html = '<em data-bascik-origin="slot outer-x">b</em><b>c</b>';
    expect(markElementOrigins(html, "slot inner-y", "unmarked")).toBe(
      '<em data-bascik-origin="slot outer-x">b</em><b data-bascik-origin="slot inner-y">c</b>',
    );
  });
});

describe("setAsideAuthorOrigins", () => {
  it("keeps an origin an author typed in the page from passing as Bascik's", () => {
    const page =
      '<p data-bascik-origin="build src/pages/a.html:1">typed</p><b>x</b>';
    const set = setAsideAuthorOrigins(page);
    expect(set).toBe(
      '<p  data-bascik-origin="build src/pages/a.html:1">typed</p><b>x</b>',
    );
    // Placed in a slot, the page's text names the slot; the browser keeps
    // the first of the two attributes.
    expect(markElementOrigins(set, "slot c", "unmarked-or-slot")).toBe(
      '<p data-bascik-origin="slot c"  data-bascik-origin="build src/pages/a.html:1">typed</p><b data-bascik-origin="slot c">x</b>',
    );
  });

  it("leaves other attributes, comments, raw text and scripts alone", () => {
    for (const html of [
      '<p class="x" data-bascik-origin="mine">a</p>',
      '<!-- <p data-bascik-origin="x"> -->',
      '<script data-bascik-origin="x"></script>',
      '<textarea><p data-bascik-origin="x"></textarea>',
      "plain",
    ])
      expect(setAsideAuthorOrigins(html)).toBe(html);
  });
});

const collect = async (output: ScriptJobOutput): Promise<string[]> => {
  if (typeof output === "string") return [output];
  const all: string[] = [];
  for await (const chunk of output) all.push(chunk);
  return all;
};

async function* yielding(...chunks: string[]): AsyncGenerator<string> {
  for (const chunk of chunks) yield chunk;
}

/** Chunks that end inside a quoted attribute, raw text and a comment. */
const SPANNING: [string, string[]][] = [
  ["a quoted attribute", ['<div title="', '<p>">t</div>']],
  ["raw text", ['<script>let s="', '<b>";</script>']],
  ["a comment", ["<!--", "<i>--><u>"]],
];

describe("markScriptOutput", () => {
  it("marks a returned string at once", async () => {
    expect(await markScriptOutput("<p>x</p>", ORIGIN, "stream")).toBe(
      `<p${M}>x</p>`,
    );
    expect(await markScriptOutput("<p>x</p>", ORIGIN, "server")).toBe(
      `<p${M}>x</p>`,
    );
  });

  it.each(SPANNING)(
    "joins a server script's chunks before marking, across %s",
    async (_, chunks) => {
      const joined = chunks.join("");
      expect(
        await markScriptOutput(yielding(...chunks), ORIGIN, "server"),
      ).toBe(markElementOrigins(joined, ORIGIN, "all"));
    },
  );

  it("marks the server script's elements where the joined text has them", async () => {
    expect(
      await markScriptOutput(
        yielding('<div title="', '<p>">t</div>'),
        ORIGIN,
        "server",
      ),
    ).toBe(`<div${M} title="<p>">t</div>`);
  });

  it.each(SPANNING)(
    "stops marking a stream once a chunk ends inside %s",
    async (_, chunks) => {
      const output = await markScriptOutput(
        yielding(...chunks, "<section>later</section>"),
        ORIGIN,
        "stream",
      );
      const seen = await collect(output);
      // Nothing after the first chunk is marked, and the first chunk's
      // cut-off tag, comment or raw text is left as written.
      expect(seen.slice(1)).toEqual([
        ...chunks.slice(1),
        "<section>later</section>",
      ]);
      expect(seen.join("")).not.toContain(`${M}>">`);
      expect(seen[1]).not.toContain("data-bascik-origin");
    },
  );

  it("marks each chunk of a stream as it is pulled, and passes return() on", async () => {
    let returned = false;
    async function* chunks() {
      try {
        yield "<section>One</section>";
        yield "plain";
        yield "<section>Two</section>";
      } finally {
        returned = true;
      }
    }
    const output = await markScriptOutput(chunks(), ORIGIN, "stream");
    if (typeof output === "string") throw new Error("expected chunks");
    const iterator = output[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toBe(`<section${M}>One</section>`);
    expect((await iterator.next()).value).toBe("plain");
    await iterator.return?.();
    expect(returned).toBe(true);
    expect(
      await collect(await markScriptOutput(chunks(), ORIGIN, "stream")),
    ).toEqual([
      `<section${M}>One</section>`,
      "plain",
      `<section${M}>Two</section>`,
    ]);
  });

  it("passes a failure of the script on", async () => {
    async function* failing(): AsyncGenerator<string> {
      yield "<p>a</p>";
      throw new Error("script failed");
    }
    const output = (await markScriptOutput(
      failing(),
      ORIGIN,
      "stream",
    )) as AsyncIterable<string>;
    const seen: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of output) seen.push(chunk);
      })(),
    ).rejects.toThrow("script failed");
    expect(seen).toEqual([`<p${M}>a</p>`]);
    await expect(markScriptOutput(failing(), ORIGIN, "server")).rejects.toThrow(
      "script failed",
    );
  });
});
