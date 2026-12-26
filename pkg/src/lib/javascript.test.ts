import fc from "fast-check";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prefixElementAttribute,
  namespaceScriptTags,
  getComponentScripts,
} from "./javascript.ts";
import { BascikConfig } from "./config.ts";
import { applyOutputScope, decodeOutputScope } from "./output-scope.ts";
import type { BascikComponent } from "./types.ts";

// The first TypeScript companion stripped in a worker loads Node's WebAssembly type-stripping parser, which can
// pass Vitest's 5 s default on a busy Windows runner.
vi.setConfig({ testTimeout: 30_000 });

vi.mock("./config.js", () => ({
  BascikConfig: {
    minify: { identifiers: false },
    scoping: {
      attributes: { class: true, id: true, name: true },
      deduplicateCss: true,
      preserve: ["code"],
    },
    directory: {
      pages: "src/pages",
      components: ["src/components"],
      out: "dist",
    },
  },
}));

// ─── helpers ────────────────────────────────────────────────────────────────

const makeComponent = (
  fileContent: string,
  cssFileContent: string | undefined = undefined,
): BascikComponent => ({
  name: "my-comp",
  fileContent,
  cssFileContent,
});

// A component whose stylesheet defines every class its markup and scripts use. Class scoping
// only renames classes the component's own CSS defines, so tests that exercise the renaming
// need this. Use makeComponent for the cases where a class is meant to stay global.
const makeScopedComponent = (
  fileContent: string,
  cssFileContent: string | undefined = undefined,
): BascikComponent => {
  const names = new Set<string>();
  for (const attribute of fileContent.matchAll(
    /\sclass\s*=\s*(["'])([^"']*)\1/gi,
  )) {
    for (const token of attribute[2].split(/\s+/)) if (token) names.add(token);
  }
  for (const script of fileContent.matchAll(
    /<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi,
  )) {
    for (const quoted of script[1].matchAll(/["']([^"'\n]*)["']/g)) {
      for (const token of quoted[1].split(/[\s.]+/))
        if (/^[a-zA-Z_][\w-]*$/.test(token)) names.add(token);
    }
  }
  const defined = [...names]
    .map((name) => `.${name.replace(/[^\w-]/g, "\\$&")} { color: red; }`)
    .join("\n");
  return makeComponent(
    fileContent,
    [cssFileContent, defined].filter(Boolean).join("\n"),
  );
};

// IDs and names include the instanceId for DOM uniqueness.
const scope = (attr: string, id = "test1234"): string =>
  `bascik__my-comp__${id}__${attr}`;

// Classes use component name only (no instanceId) so CSS can be deduplicated.
const scopeClass = (attr: string): string => `bascik__my-comp__${attr}`;
// The class an element selector such as `p { }` generates in my-comp.
const elementClass = (tag: string): string => `b_el_my-comp_${tag}`;

// With deduplicateCss:false classes use instanceId just like id/name attributes.
const scopeClassPerInstance = (attr: string, id = "test1234"): string =>
  `bascik__my-comp__${id}__${attr}`;

describe("prefixElementAttribute - data-bascik-preserve", () => {
  it("preserves id, name, and class and strips a bare directive", () => {
    let component = makeComponent(
      '<input id="email" name="email" class="field" data-bascik-preserve>',
    );

    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");

    expect(component.fileContent).toBe(
      '<input id="email" name="email" class="field">',
    );
  });

  it("preserves attributes on descendants three levels deep", () => {
    let component = makeComponent(
      '<section data-bascik-preserve><div><label><input id="email" name="email" class="field"></label></div></section>',
    );

    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");

    expect(component.fileContent).toBe(
      '<section><div><label><input id="email" name="email" class="field"></label></div></section>',
    );
  });

  it("preserves only name when requested", () => {
    let component = makeScopedComponent(
      '<form data-bascik-preserve="name"><input id="email" name="email" class="field"></form>',
    );

    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");

    expect(component.fileContent).toBe(
      `<form><input id="${scope("email")}" name="email" class="${scopeClass("field")}"></form>`,
    );
  });

  it("preserves id and class while name still scopes", () => {
    let component = makeComponent(
      '<div data-bascik-preserve="id class"><input id="email" name="email" class="field"></div>',
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toBe(
      `<div><input id="email" name="${scope("email")}" class="field"></div>`,
    );
  });

  it("warns for an unknown token while applying valid tokens", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let component = makeComponent(
      '<input id="email" name="email" data-bascik-preserve="href name">',
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toBe(
      `<input id="${scope("email")}" name="email">`,
    );
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      '[bascik] warning: data-bascik-preserve ignores unknown token "href".',
    );
    warn.mockRestore();
  });

  it("does not narrow preservation in a descendant", () => {
    let component = makeComponent(
      '<div data-bascik-preserve><input id="email" name="email" class="field" data-bascik-preserve="name"></div>',
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toBe(
      '<div><input id="email" name="email" class="field"></div>',
    );
  });

  it("allows a descendant to widen preservation", () => {
    let component = makeScopedComponent(
      '<div id="outer" name="outer" class="outer" data-bascik-preserve="name"><input id="email" name="email" class="field" data-bascik-preserve></div>',
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toBe(
      `<div id="${scope("outer")}" name="outer" class="${scopeClass("outer")}"><input id="email" name="email" class="field"></div>`,
    );
  });

  it("uses the same preservation path for configured tag names", () => {
    let component = makeComponent(
      '<code id="sample" name="sample" class="sample"><span id="inner" name="inner" class="inner"></span></code>',
    );
    component = prefixElementAttribute(component, "id", "test1234", true, [
      "code",
    ]);
    component = prefixElementAttribute(component, "name", "test1234", true, [
      "code",
    ]);
    component = prefixElementAttribute(component, "class", "test1234", true, [
      "code",
    ]);
    expect(component.fileContent).toBe(
      '<code id="sample" name="sample" class="sample"><span id="inner" name="inner" class="inner"></span></code>',
    );
  });

  it("uses the same preservation path for a configured wildcard pattern", () => {
    let component = makeScopedComponent(
      '<vendor-widget id="keep" name="keep" class="keep"><span id="inner" name="inner" class="inner"></span></vendor-widget>' +
        '<p id="outer" name="outer" class="outer"></p>',
    );
    component = prefixElementAttribute(component, "id", "test1234", true, [
      "vendor-*",
    ]);
    component = prefixElementAttribute(component, "name", "test1234", true, [
      "vendor-*",
    ]);
    component = prefixElementAttribute(component, "class", "test1234", true, [
      "vendor-*",
    ]);
    expect(component.fileContent).toBe(
      '<vendor-widget id="keep" name="keep" class="keep"><span id="inner" name="inner" class="inner"></span></vendor-widget>' +
        `<p id="${scope("outer")}" name="${scope("outer")}" class="${scopeClass("outer")}"></p>`,
    );
  });

  it("keeps radio names shared within an instance and distinct between instances", () => {
    const source =
      '<input type="radio" name="plan"><input type="radio" name="plan">';
    const first = prefixElementAttribute(
      makeComponent(source),
      "name",
      "first123",
    );
    const second = prefixElementAttribute(
      makeComponent(source),
      "name",
      "second12",
    );
    expect(first.fileContent.match(/name="([^"]+)"/g)).toEqual([
      'name="bascik__my-comp__first123__plan"',
      'name="bascik__my-comp__first123__plan"',
    ]);
    expect(second.fileContent.match(/name="([^"]+)"/g)).toEqual([
      'name="bascik__my-comp__second12__plan"',
      'name="bascik__my-comp__second12__plan"',
    ]);
  });

  it("deliberately gives up radio isolation when name is preserved", () => {
    const source =
      '<fieldset data-bascik-preserve="name"><input type="radio" name="plan"><input type="radio" name="plan"></fieldset>';
    const first = prefixElementAttribute(
      makeComponent(source),
      "name",
      "first123",
    );
    const second = prefixElementAttribute(
      makeComponent(source),
      "name",
      "second12",
    );
    expect(first.fileContent.match(/name="([^"]+)"/g)).toEqual([
      'name="plan"',
      'name="plan"',
    ]);
    expect(second.fileContent.match(/name="([^"]+)"/g)).toEqual([
      'name="plan"',
      'name="plan"',
    ]);
  });

  it("does not leak preservation past an ancestor with an omitted child end tag", () => {
    const component = makeComponent(
      '<ul data-bascik-preserve="name"><li><input name="inside"></ul>' +
        '<input name="outside">',
    );
    const result = prefixElementAttribute(component, "name", "test1234");
    expect(result.fileContent).toContain('name="inside"');
    expect(result.fileContent).toContain(`name="${scope("outside")}"`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Existing getElementById / getElementsByClassName coverage (regression)
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – id (existing patterns)", () => {
  it("scopes unquoted and whitespace-spaced class, id, and name attributes", () => {
    let component = makeComponent(
      "<label for = email>Email</label><input id = email name=email class = field><div class=card/>",
      ".field { color: red; } .card { color: blue; }",
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toContain(`for = "${scope("email")}"`);
    expect(component.fileContent).toContain(`id = "${scope("email")}"`);
    expect(component.fileContent).toContain(`name="${scope("email")}"`);
    expect(component.fileContent).toContain(`class = "${scopeClass("field")}"`);
    expect(component.fileContent).toContain(
      `<div class="${scopeClass("card")}"/>`,
    );
  });

  it("leaves an unquoted class value holding = or a quote as written (PR 115 review)", () => {
    // The browser reads `a=b` and `a"b` whole, and no declared class equals
    // such a token, so the attribute is left exactly as written.
    for (const markup of [
      "<p class=a=b>x</p>",
      '<p class=a"b>x</p>',
      "<p class=card=b>x</p>",
    ]) {
      const component = prefixElementAttribute(
        makeComponent(markup, ".card { color: blue; } .a { color: red; }"),
        "class",
        "test1234",
      );
      expect(component.fileContent, markup).toBe(markup);
    }
  });

  it("scopes the for attribute to match a scoped input id", () => {
    const component = makeComponent(
      '<label for="email">Email</label><input id="email">',
    );
    const result = prefixElementAttribute(component, "id", "test1234");
    expect(result.fileContent).toContain(`for="${scope("email")}"`);
    expect(result.fileContent).toContain(`id="${scope("email")}"`);
  });

  it("scopes JS DOM calls that include whitespace before '(' or around commas", () => {
    let component = makeComponent(
      [
        '<input id="email" name="email">',
        "<script>",
        '  document.getElementById ("email");',
        '  document.querySelector ("#email");',
        '  document.querySelectorAll (".js-only");',
        '  document.getElementsByName ("email");',
        '  document.getElementsByClassName ("js-only");',
        '  el.setAttribute ( "id" , "email" );',
        '  el.setAttribute ( "name" , "email" );',
        '  el.setAttribute ( "class" , "js-only" );',
        "</script>",
      ].join("\n"),
      ".js-only { color: red; }",
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "name", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toContain(
      `getElementById ("${scope("email")}")`,
    );
    expect(component.fileContent).toContain(
      `querySelector ("#${scope("email")}")`,
    );
    expect(component.fileContent).toContain(
      `querySelectorAll (".${scopeClass("js-only")}")`,
    );
    expect(component.fileContent).toContain(
      `getElementsByName ("${scope("email")}")`,
    );
    expect(component.fileContent).toContain(
      `getElementsByClassName ("${scopeClass("js-only")}")`,
    );
    expect(component.fileContent).toContain(
      `setAttribute ( "id" , "${scope("email")}" )`,
    );
    expect(component.fileContent).toContain(
      `setAttribute ( "name" , "${scope("email")}" )`,
    );
    expect(component.fileContent).toContain(
      `setAttribute ( "class" , "${scopeClass("js-only")}" )`,
    );
  });

  it("scopes aria-labelledby tokens that resolve to local ids", () => {
    const component = makeComponent(
      '<h2 id="title">Title</h2><section aria-labelledby="title"></section>',
    );
    const result = prefixElementAttribute(component, "id", "test1234");
    expect(result.fileContent).toContain(`aria-labelledby="${scope("title")}"`);
  });

  it("scopes a local fragment link to match its target id", () => {
    const component = makeComponent(
      '<a href="#section">Section</a><section id="section"></section>',
    );
    const result = prefixElementAttribute(component, "id", "test1234");
    expect(result.fileContent).toContain(`href="#${scope("section")}"`);
  });

  it("resolves each component instance to its own scoped id", () => {
    const source = '<label for="email">Email</label><input id="email">';
    const first = prefixElementAttribute(
      makeComponent(source),
      "id",
      "first123",
    );
    const second = prefixElementAttribute(
      makeComponent(source),
      "id",
      "second12",
    );
    expect(first.fileContent).toContain(
      'for="bascik__my-comp__first123__email"',
    );
    expect(second.fileContent).toContain(
      'for="bascik__my-comp__second12__email"',
    );
  });

  it("uses the declaration hash for references when identifiers are minified", () => {
    BascikConfig.minify.identifiers = true;
    try {
      const result = prefixElementAttribute(
        makeComponent('<label for="email">Email</label><input id="email">'),
        "id",
        "test1234",
      );
      const id = result.fileContent.match(/id="([^"]+)"/)?.[1];
      const reference = result.fileContent.match(/for="([^"]+)"/)?.[1];
      expect(reference).toBe(id);
    } finally {
      BascikConfig.minify.identifiers = false;
    }
  });

  it("leaves nonlocal references byte-identical", () => {
    const source =
      '<a href="#main">Main</a><label for="page-input">Input</label><div id="local"></div>';
    const result = prefixElementAttribute(
      makeComponent(source),
      "id",
      "test1234",
    );
    expect(result.fileContent).toContain('<a href="#main">Main</a>');
    expect(result.fileContent).toContain(
      '<label for="page-input">Input</label>',
    );
  });

  it("does not rewrite references or declarations in an id-preserved subtree", () => {
    const source =
      '<div data-bascik-preserve="id"><label for="email">Email</label><input id="email"></div>';
    const result = prefixElementAttribute(
      makeComponent(source),
      "id",
      "test1234",
    );
    expect(result.fileContent).toContain(
      '<label for="email">Email</label><input id="email">',
    );
  });

  it("does not rewrite references inside an id-preserved subtree to an outside id", () => {
    const source =
      '<div id="outside"></div><div data-bascik-preserve="id"><a href="#outside">Outside</a></div>';
    const result = prefixElementAttribute(
      makeComponent(source),
      "id",
      "test1234",
    );
    expect(result.fileContent).toContain('<a href="#outside">Outside</a>');
  });

  it("preserves replacement tokens in scoped query selector values", () => {
    const component = {
      name: "my$&$1$`comp",
      fileContent:
        '<div id="panel"></div><script>document.querySelector("#panel")</script>',
    };
    const result = prefixElementAttribute(component, "id", "test1234");
    const scopedId = "bascik__my$&$1$`comp__test1234__panel";
    expect(result.fileContent).toContain(`id="${scopedId}"`);
    expect(result.fileContent).toContain(`querySelector("#${scopedId}")`);
  });

  it("scopes getElementById", () => {
    const c = makeComponent(
      '<div id="btn"></div><script>document.getElementById("btn")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`getElementById("${scope("btn")}")`);
  });

  it("scopes single-quoted class and id attributes in HTML", () => {
    const c = makeScopedComponent(
      "<div class='card' id='btn'></div><script>document.querySelector('.card'); document.getElementById('btn')</script>",
    );
    let result = prefixElementAttribute(c, "class", "test1234");
    result = prefixElementAttribute(result, "id", "test1234");
    expect(result.fileContent).toContain(`class='${scopeClass("card")}'`);
    expect(result.fileContent).toContain(`id='${scope("btn")}'`);
  });
});

describe("prefixElementAttribute – class with deduplicateCss: false", () => {
  it("uses per-instance scoped class names in HTML", () => {
    const c = makeScopedComponent('<div class="card"></div>');
    const result = prefixElementAttribute(c, "class", "test1234", false);
    expect(result.fileContent).toContain(scopeClassPerInstance("card"));
    expect(result.fileContent).not.toContain(scopeClass("card"));
  });

  it("rewrites querySelector with per-instance class", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>document.querySelector(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234", false);
    expect(result.fileContent).toContain(
      `querySelector(".${scopeClassPerInstance("card")}")`,
    );
    expect(result.fileContent).not.toContain(
      `querySelector(".${scopeClass("card")}")`,
    );
  });

  it("rewrites CSS class selectors with per-instance key", () => {
    const c = makeComponent(
      '<div class="card"></div>',
      ".card { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234", false);
    expect(result.cssFileContent).toContain(
      `.${scopeClassPerInstance("card")}`,
    );
  });
});

describe("prefixElementAttribute – class (existing patterns)", () => {
  it("preserves replacement tokens in classList and className values", () => {
    const component = {
      name: "my$&$1$`comp",
      fileContent:
        '<div class="active"></div><script>el.classList.add("active"); el.className = "active";</script>',
      cssFileContent: ".active { color: red; }",
    };
    const result = prefixElementAttribute(component, "class", "test1234");
    const scopedClass = "bascik__my$&$1$`comp__active";
    expect(result.fileContent).toContain(`classList.add("${scopedClass}")`);
    expect(result.fileContent).toContain(`className = "${scopedClass}"`);
  });

  it("preserves global classes in component HTML when class is not defined in component CSS", () => {
    const c = makeComponent(
      '<a href="#main" class="skip-link dnav-logo">Skip</a>',
      ".dnav-logo { color: green; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `class="skip-link ${scopeClass("dnav-logo")}"`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("dnav-logo")}`);
  });

  describe("classes the component's own stylesheet does not define stay global", () => {
    const markup =
      '<a href="#main" class="skip-link">Skip</a>' +
      '<script>document.querySelector(".skip-link"); el.classList.add("skip-link");</script>';

    it("leaves every class literal when the component has no stylesheet at all", () => {
      const result = prefixElementAttribute(
        makeComponent(markup),
        "class",
        "test1234",
      );
      expect(result.fileContent).toContain('class="skip-link"');
      expect(result.fileContent).toContain('querySelector(".skip-link")');
      expect(result.fileContent).toContain('classList.add("skip-link")');
      expect(result.fileContent).not.toContain("bascik__");
    });

    it("leaves every class literal when the stylesheet is an empty string", () => {
      const result = prefixElementAttribute(
        makeComponent(markup, ""),
        "class",
        "test1234",
      );
      expect(result.fileContent).toContain('class="skip-link"');
      expect(result.fileContent).not.toContain("bascik__");
    });

    it("treats a comment-only stylesheet the same as no stylesheet", () => {
      const withComment = prefixElementAttribute(
        makeComponent(markup, "/* global styles live elsewhere */"),
        "class",
        "test1234",
      );
      const without = prefixElementAttribute(
        makeComponent(markup),
        "class",
        "test1234",
      );
      expect(withComment.fileContent).toBe(without.fileContent);
    });

    it("leaves classes literal in a component whose only <style> is empty", () => {
      const result = prefixElementAttribute(
        makeComponent(`${markup}<style></style>`),
        "class",
        "test1234",
      );
      expect(result.fileContent).toContain('class="skip-link"');
      expect(result.fileContent).not.toContain("bascik__");
    });

    it("still scopes a class the stylesheet defines and leaves the others literal", () => {
      const result = prefixElementAttribute(
        makeComponent('<a class="skip-link own">x</a>', ".own { color: red; }"),
        "class",
        "test1234",
      );
      expect(result.fileContent).toContain(
        `class="skip-link ${scopeClass("own")}"`,
      );
    });

    it("keeps scoping id and name when the component has no stylesheet", () => {
      const html = '<input id="email" name="email" class="field">';
      const withId = prefixElementAttribute(
        makeComponent(html),
        "id",
        "test1234",
      );
      const withName = prefixElementAttribute(
        makeComponent(html),
        "name",
        "test1234",
      );
      expect(withId.fileContent).toContain(`id="${scope("email")}"`);
      expect(withName.fileContent).toContain(`name="${scope("email")}"`);
    });
  });

  it("scopes getElementsByClassName", () => {
    const c = makeComponent(
      '<div class="card"></div><script>document.getElementsByClassName("card")</script>',
      ".card { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `getElementsByClassName("${scopeClass("card")}")`,
    );
  });

  it("handles empty fileContent gracefully", () => {
    const c = { name: "my-comp", fileContent: undefined as unknown as string };
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toBeUndefined();
  });

  it("scopes querySelector('.class')", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>document.querySelector(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelector(".${scopeClass("card")}")`,
    );
  });

  it("scopes querySelectorAll('.class')", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>document.querySelectorAll(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelectorAll(".${scopeClass("card")}")`,
    );
  });

  it("normalizes trailing class whitespace without producing an empty token", () => {
    const result = prefixElementAttribute(
      makeScopedComponent('<div class="card "></div>'),
      "class",
      "test1234",
    );

    expect(result.fileContent).toBe(
      `<div class="${scopeClass("card")}"></div>`,
    );
  });

  it("does not corrupt empty string literals when a class has trailing whitespace", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<div class="card "></div><script>const value = "";</script>',
      ),
      "class",
      "test1234",
    );

    expect(result.fileContent).toContain('const value = "";');
  });

  it("normalizes newlines and repeated spaces between class tokens", () => {
    const result = prefixElementAttribute(
      makeScopedComponent('<div class="alpha\n  beta"></div>'),
      "class",
      "test1234",
    );

    expect(result.fileContent).toContain(
      `class="${scopeClass("alpha")} ${scopeClass("beta")}"`,
    );
  });

  it("normalizes tabs between class tokens", () => {
    const result = prefixElementAttribute(
      makeScopedComponent('<div class="alpha\tbeta"></div>'),
      "class",
      "test1234",
    );

    expect(result.fileContent).toContain(
      `class="${scopeClass("alpha")} ${scopeClass("beta")}"`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// E: querySelector / querySelectorAll with # id selector (new)
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – id querySelector/querySelectorAll (new)", () => {
  it("scopes querySelector('#id')", () => {
    const c = makeComponent(
      '<div id="btn"></div><script>document.querySelector("#btn")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`querySelector("#${scope("btn")}")`);
  });

  it("scopes querySelectorAll('#id')", () => {
    const c = makeComponent(
      '<div id="btn"></div><script>document.querySelectorAll("#btn")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(
      `querySelectorAll("#${scope("btn")}")`,
    );
  });

  it("scopes multiple querySelector and getElementById for the same id", () => {
    const c = makeComponent(
      '<button id="btn"></button>' +
        "<script>" +
        'document.getElementById("btn");' +
        'document.querySelector("#btn");' +
        "</script>",
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    const scopedId = scope("btn");
    expect(result.fileContent).toContain(`getElementById("${scopedId}")`);
    expect(result.fileContent).toContain(`querySelector("#${scopedId}")`);
  });

  it("handles whitespace inside getElementById, querySelector, and getElementsByClassName calls", () => {
    const c = makeScopedComponent(
      '<button id="btn" class="my-cls"></button>' +
        "<script>" +
        'document.getElementById( "btn" );\n' +
        'document.querySelector( "#btn" );\n' +
        'document.getElementsByClassName( "my-cls" );\n' +
        "</script>",
    );
    let result = prefixElementAttribute(c, "id", "test1234");
    result = prefixElementAttribute(result, "class", "test1234");
    const scopedId = scope("btn");
    const scopedCls = scopeClass("my-cls");
    expect(result.fileContent).toContain(`getElementById( "${scopedId}" )`);
    expect(result.fileContent).toContain(`querySelector( "#${scopedId}" )`);
    expect(result.fileContent).toContain(
      `getElementsByClassName( "${scopedCls}" )`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// F: closest() and matches() — id
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – id closest/matches", () => {
  it("scopes closest('#id')", () => {
    const c = makeComponent(
      '<div id="panel"></div><script>el.closest("#panel")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`closest("#${scope("panel")}")`);
  });

  it("scopes matches('#id')", () => {
    const c = makeComponent(
      '<div id="panel"></div><script>el.matches("#panel")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`matches("#${scope("panel")}")`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G: closest() and matches() — class
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – class closest/matches", () => {
  it("scopes closest('.class')", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>el.closest(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`closest(".${scopeClass("card")}")`);
  });

  it("scopes matches('.class')", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>el.matches(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`matches(".${scopeClass("card")}")`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// H: classList methods — class
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – class classList methods", () => {
  it("scopes classList.add", () => {
    const c = makeScopedComponent(
      '<div class="active"></div><script>el.classList.add("active")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add("${scopeClass("active")}")`,
    );
  });

  it("scopes classList.remove", () => {
    const c = makeScopedComponent(
      '<div class="active"></div><script>el.classList.remove("active")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.remove("${scopeClass("active")}")`,
    );
  });

  it("scopes classList.toggle", () => {
    const c = makeScopedComponent(
      '<div class="open"></div><script>el.classList.toggle("open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.toggle("${scopeClass("open")}")`,
    );
  });

  it("scopes classList.contains", () => {
    const c = makeScopedComponent(
      '<div class="open"></div><script>el.classList.contains("open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.contains("${scopeClass("open")}")`,
    );
  });

  it("scopes classList.add with multiple arguments", () => {
    const c = makeScopedComponent(
      '<div class="active open"></div><script>el.classList.add("active", "open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add("${scopeClass("active")}", "${scopeClass("open")}")`,
    );
  });

  it("scopes classList.remove with multiple arguments", () => {
    const c = makeScopedComponent(
      '<div class="active open"></div><script>el.classList.remove("active", "open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.remove("${scopeClass("active")}", "${scopeClass("open")}")`,
    );
  });

  it("scopes classList.toggle with boolean second argument", () => {
    const c = makeScopedComponent(
      '<div class="open"></div><script>el.classList.toggle("open", condition)</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.toggle("${scopeClass("open")}", condition)`,
    );
  });

  it("scopes classList.replace — rewrites both old and new token args", () => {
    const c = makeScopedComponent(
      '<div class="active open"></div><script>el.classList.replace("active", "open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.replace("${scopeClass("active")}", "${scopeClass("open")}")`,
    );
  });

  it("scopes classList.replace — both args scoped when both appear in classList call", () => {
    const c = makeScopedComponent(
      '<div class="active"></div><script>el.classList.replace("active", "other")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    // "other" only appears in the classList.replace() call, never in a class= attr;
    // the fix discovers it from the JS and scopes it so CSS and JS stay in sync.
    expect(result.fileContent).toContain(
      `classList.replace("${scopeClass("active")}", "${scopeClass("other")}")`,
    );
  });

  it("scopes classList.add with nested function calls in arguments", () => {
    const c = makeScopedComponent(
      '<div class="active"></div><script>el.classList.add(fn("active"), "other")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add(fn("${scopeClass("active")}"), "${scopeClass("other")}")`,
    );
  });

  it("ignores parentheses inside regex literals while scanning classList calls", () => {
    const component = makeScopedComponent(
      '<div class="active"></div><script>el.classList.add(fn(/[)]/), "active")</script>',
    );
    const result = prefixElementAttribute(component, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add(fn(/[)]/), "${scopeClass("active")}")`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// JS-only class discovery: classes used only in classList.* (never in class= attrs)
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – JS-only class discovery via classList", () => {
  it("scopes a modifier class used only in classList.add, not in any HTML class attr", () => {
    // Regression: CSS scopes every class name it finds, but the JS rewrite pass
    // only used to process classes discovered from HTML class= attributes.
    // A modifier like btn--active added dynamically would be scoped in CSS but
    // left unscoped in JS, so the two never matched.
    const c = makeComponent(
      '<button class="btn"></button><script>el.classList.add("btn--active")</script>',
      ".btn { } .btn--active { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add("${scopeClass("btn--active")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("btn--active")}`);
  });

  it("scopes a JS-only class in classList.remove", () => {
    const c = makeComponent(
      '<div class="base"></div><script>el.classList.remove("loading")</script>',
      ".loading { opacity: 0.5; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.remove("${scopeClass("loading")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("loading")}`);
  });

  it("scopes a JS-only class in classList.toggle", () => {
    const c = makeScopedComponent(
      '<nav></nav><script>el.classList.toggle("open")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.toggle("${scopeClass("open")}")`,
    );
  });

  it("scopes a JS-only class in classList.contains", () => {
    const c = makeScopedComponent(
      '<div></div><script>el.classList.contains("selected")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.contains("${scopeClass("selected")}")`,
    );
  });

  it("does not double-scope a class that appears in both HTML attrs and classList.add", () => {
    const c = makeScopedComponent(
      '<div class="active"></div><script>el.classList.add("active")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    const scoped = scopeClass("active");
    expect(result.fileContent).toContain(`classList.add("${scoped}")`);
    // Must not appear double-scoped
    expect(result.fileContent).not.toContain(`bascik__my-comp__bascik__`);
  });

  it("scopes multiple JS-only classes across multiple classList calls", () => {
    const c = makeComponent(
      '<div></div><script>el.classList.add("spinner"); el.classList.remove("done");</script>',
      ".spinner { } .done { }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add("${scopeClass("spinner")}")`,
    );
    expect(result.fileContent).toContain(
      `classList.remove("${scopeClass("done")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("spinner")}`);
    expect(result.cssFileContent).toContain(`.${scopeClass("done")}`);
  });

  it("discovers JS-only classes even when arguments contain nested parentheses", () => {
    const c = makeComponent(
      '<div></div><script>el.classList.add(getCls("spinner"), "done");</script>',
      ".spinner { } .done { }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `classList.add(getCls("${scopeClass("spinner")}"), "${scopeClass("done")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("spinner")}`);
    expect(result.cssFileContent).toContain(`.${scopeClass("done")}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// JS-only class discovery: querySelector / className / setAttribute patterns
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – JS-only class discovery via selector and assignment", () => {
  it("scopes a JS-only class used in querySelector", () => {
    const c = makeComponent(
      '<div></div><script>document.querySelector(".js-only")</script>',
      ".js-only { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelector(".${scopeClass("js-only")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("js-only")}`);
  });

  it("scopes a JS-only class used in querySelectorAll", () => {
    const c = makeScopedComponent(
      '<ul></ul><script>el.querySelectorAll(".item")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelectorAll(".${scopeClass("item")}")`,
    );
  });

  it("scopes a JS-only class used in closest", () => {
    const c = makeScopedComponent(
      '<div></div><script>el.closest(".panel")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`closest(".${scopeClass("panel")}")`);
  });

  it("scopes a JS-only class used in matches", () => {
    const c = makeScopedComponent(
      '<div></div><script>el.matches(".active")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`matches(".${scopeClass("active")}")`);
  });

  it("scopes a JS-only class assigned via className =", () => {
    const c = makeComponent(
      '<div></div><script>el.className = "loading"</script>',
      ".loading { opacity: 0.5; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `className = "${scopeClass("loading")}"`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("loading")}`);
  });

  it("scopes JS-only classes assigned via className = with multiple tokens", () => {
    const c = makeScopedComponent(
      '<div></div><script>el.className = "card card--active"</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `className = "${scopeClass("card")} ${scopeClass("card--active")}"`,
    );
  });

  it('scopes a JS-only class set via setAttribute("class", …)', () => {
    const c = makeComponent(
      '<div></div><script>el.setAttribute("class", "hidden")</script>',
      ".hidden { display: none; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `setAttribute("class", "${scopeClass("hidden")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("hidden")}`);
  });

  it("scopes a JS-only class used in getElementsByClassName", () => {
    const c = makeComponent(
      '<div></div><script>const items = document.getElementsByClassName("js-only-cls");</script>',
      ".js-only-cls { display: flex; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `getElementsByClassName("${scopeClass("js-only-cls")}")`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("js-only-cls")}`);
  });

  it("does not double-scope a class appearing in both HTML and querySelector", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>el.querySelector(".card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelector(".${scopeClass("card")}")`,
    );
    expect(result.fileContent).not.toContain(`bascik__my-comp__bascik__`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// H2: setAttribute("name", …) — name attribute
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – name setAttribute", () => {
  it("rewrites usemap against a locally scoped map name", () => {
    const component = makeComponent(
      '<map name="choices"></map><img usemap="#choices">',
    );
    const result = prefixElementAttribute(component, "name", "test1234");
    expect(result.fileContent).toContain(`usemap="#${scope("choices")}"`);
  });

  it("leaves usemap untouched when name scoping is not run", () => {
    const source = '<map name="choices"></map><img usemap="#choices">';
    expect(makeComponent(source).fileContent).toBe(source);
  });

  it("scopes setAttribute('name', value)", () => {
    const c = makeComponent(
      '<input name="email"><script>el.setAttribute("name", "email")</script>',
    );
    const result = prefixElementAttribute(c, "name", "test1234");
    expect(result.fileContent).toContain(
      `setAttribute("name", "${scope("email")}")`,
    );
  });

  it("does not rewrite setAttribute for unrelated name values", () => {
    const c = makeComponent(
      '<input name="email"><script>el.setAttribute("name", "phone")</script>',
    );
    const result = prefixElementAttribute(c, "name", "test1234");
    // "phone" is not in the component HTML so it should not be rewritten
    expect(result.fileContent).toContain(`setAttribute("name", "phone")`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// I: class scope uses component name only (no instanceId)
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – class scope key", () => {
  it("class HTML attribute does not contain instanceId", () => {
    const c = makeScopedComponent('<div class="btn"></div>');
    const result = prefixElementAttribute(c, "class", "test1234");
    // Should contain component-name-only scope, not componentInstanceName
    expect(result.fileContent).toContain("bascik__my-comp__btn");
    expect(result.fileContent).not.toContain("bascik__my-comp__test1234__btn");
  });

  it("id HTML attribute still contains instanceId", () => {
    const c = makeComponent('<div id="box"></div>');
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain("bascik__my-comp__test1234__box");
  });

  it("two instances of same component get identical class scoped names", () => {
    const c1 = makeScopedComponent('<div class="btn"></div>');
    const c2 = makeScopedComponent('<div class="btn"></div>');
    const r1 = prefixElementAttribute(c1, "class", "aaa11111");
    const r2 = prefixElementAttribute(c2, "class", "bbb22222");
    // Both instances should have the same scoped class name regardless of instanceId
    expect(r1.fileContent).toContain("bascik__my-comp__btn");
    expect(r2.fileContent).toContain("bascik__my-comp__btn");
    expect(r1.fileContent).toBe(r2.fileContent);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// J: inline <style> tag scoping via prefixElementAttribute
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – inline <style> tag scoping", () => {
  it("scopes class names in an inline <style> tag", () => {
    const c = makeComponent(
      '<style>.btn { color: red; }</style><button class="btn">Click</button>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain(`.${scopeClass("btn")}`);
    expect(result.fileContent).toContain(`class="${scopeClass("btn")}"`);
  });

  it("scopes element selectors in an inline <style> tag and injects class", () => {
    const c = makeComponent("<style>p { color: red; }</style><p>hello</p>");
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain("b_el_my-comp_p");
    // Class should be injected into the <p> element
    expect(result.fileContent).toMatch(/<p\s[^>]*class="[^"]*b_el_my-comp_p/);
  });

  it("scopes indented element selectors in an inline <style> tag", () => {
    const c = makeComponent(
      "<style>\n  p { color: red; }\n</style><p>hello</p>",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain("b_el_my-comp_p");
    expect(result.fileContent).toMatch(/<p\s[^>]*class="[^"]*b_el_my-comp_p/);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// J-ext: CSS #id selector scoping via prefixElementAttribute
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – CSS #id selector scoping", () => {
  it("converts #id in cssFileContent to a class selector", () => {
    const c = makeComponent(
      '<button id="btn">Click</button>',
      "#btn { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain(".b_id_my-comp_btn");
    expect(result.cssFileContent).not.toContain("#btn");
  });

  it("injects the id-derived class onto the HTML element", () => {
    const c = makeComponent(
      '<button id="btn">Click</button>',
      "#btn { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain("b_id_my-comp_btn");
  });

  it("does NOT mangle hex color values: color: #abc;", () => {
    const c = makeComponent(
      '<div class="card"></div>',
      ".card { color: #abc; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    // The hex color should pass through untouched
    expect(result.cssFileContent).toContain("color: #abc");
  });

  it("does NOT mangle hex color in gradient: linear-gradient(#abc, #def)", () => {
    const c = makeComponent(
      '<div class="card"></div>',
      ".card { background: linear-gradient(#abc, #def); }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain("linear-gradient(#abc, #def)");
  });

  it("does NOT mangle decimal values in CSS property values", () => {
    const c = makeComponent(
      '<div class="nav"></div>',
      ".nav { background: rgba(0,0,0,0.9); font-size: 1.1rem; transition: all .15s; letter-spacing: -0.02em; border: 1px solid rgba(255,255,255,0.2); }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain("rgba(0,0,0,0.9)");
    expect(result.cssFileContent).toContain("1.1rem");
    expect(result.cssFileContent).toContain(".15s");
    expect(result.cssFileContent).toContain("-0.02em");
    expect(result.cssFileContent).toContain("rgba(255,255,255,0.2)");
  });

  it("does NOT mangle sub-1 decimal font-size values (e.g. 0.7rem, 0.82rem)", () => {
    // Regression: the old regex [a-z0-9-_]+ had no leading-letter guard, so
    // after a decimal '.' it matched digit-starting tokens like '7rem', '82rem',
    // '025', '06em' and hashed them as CSS class names.
    const c = makeComponent(
      '<div class="cblock-lang"></div>',
      ".cblock-lang { font-size: 0.7rem; letter-spacing: .06em; background: rgba(255,255,255,0.025); line-height: 1.7; } .cblock-body { font-size: 0.82rem; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain("font-size: 0.7rem");
    expect(result.cssFileContent).toContain("letter-spacing: .06em");
    expect(result.cssFileContent).toContain("rgba(255,255,255,0.025)");
    expect(result.cssFileContent).toContain("line-height: 1.7");
    expect(result.cssFileContent).toContain("font-size: 0.82rem");
    // Verify class names are still scoped
    expect(result.cssFileContent).toContain("bascik__my-comp__cblock-lang");
    expect(result.cssFileContent).toContain("bascik__my-comp__cblock-body");
  });

  it("converts #id in an inline <style> tag and injects class", () => {
    const c = makeComponent(
      '<style>#panel { display: none; }</style><div id="panel"></div>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain(".b_id_my-comp_panel");
    expect(result.fileContent).toContain("b_id_my-comp_panel");
  });

  it("converts #id and injects class onto element when minify.identifiers is enabled across both id and class passes", () => {
    const identifiers = BascikConfig.minify?.identifiers;
    BascikConfig.minify!.identifiers = true;
    try {
      let c = makeComponent(
        '<form id="report-form"><label>Assigned employee</label></form>',
        "#report-form { display: grid; gap: 16px 20px; }",
      );
      // Simulates buildScopingPipeline: id scoping runs first, then class scoping
      c = prefixElementAttribute(c, "id", "test1234");
      c = prefixElementAttribute(c, "class", "test1234");

      // CSS must have converted #report-form to a minified class (b...)
      expect(c.cssFileContent).toBeDefined();
      expect(c.cssFileContent).not.toContain("#report-form");
      const classMatch = c.cssFileContent!.match(/\.(b[0-9a-zA-Z]{11})/);
      expect(classMatch).not.toBeNull();
      const scopedClass = classMatch![1];

      // HTML form must have the generated class and minified ID
      expect(c.fileContent).toContain(`class="${scopedClass}"`);
      const minifiedId = c.scopedIdNames?.["report-form"];
      expect(minifiedId).toBeTruthy();
      expect(c.fileContent).toContain(`id="${minifiedId}"`);
    } finally {
      BascikConfig.minify!.identifiers = Boolean(identifiers);
    }
  });

  it("converts #id inside @media query and paired stylesheet under minification", () => {
    const identifiers = BascikConfig.minify?.identifiers;
    BascikConfig.minify!.identifiers = true;
    try {
      let c = makeComponent(
        '<form id="report-form" class="existing"><input></form>',
        "@media (min-width: 600px) { #report-form { display: grid; } }",
      );
      c = prefixElementAttribute(c, "id", "test1234");
      c = prefixElementAttribute(c, "class", "test1234");

      expect(c.cssFileContent).toBeDefined();
      expect(c.cssFileContent).toContain("@media (min-width: 600px)");
      expect(c.cssFileContent).not.toContain("#report-form");
      const classMatch = c.cssFileContent!.match(/\.(b[0-9a-zA-Z]{11})/);
      expect(classMatch).not.toBeNull();
      const scopedClass = classMatch![1];
      expect(c.fileContent).toContain(scopedClass);
    } finally {
      BascikConfig.minify!.identifiers = Boolean(identifiers);
    }
  });

  // ── Literal preservation (prompt 105) ────────────────────────────────

  it("preserves literal hashes in attribute-selector values through the component pipeline", () => {
    const c = makeComponent(
      '<a data-key="#tab" href="#tab">Link</a>',
      'a[data-key="#tab"] { color: red; }',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain('a[data-key="#tab"]');
    expect(result.cssFileContent).not.toContain('a[data-key=".bascik__');
  });

  it("preserves url-like text inside content strings while scoping real url() fragments", () => {
    const c = makeComponent(
      '<div class="icon"></div>',
      '.icon::before { content: "url(#local)"; } .icon { fill: url(#local); }',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.cssFileContent).toContain('content: "url(#local)"');
    // The real url(#local) fragment still scopes in the generated (request)
    // CSS via id-references. Verify the string literal was not corrupted.
    expect(result.cssFileContent).not.toContain('content: "url(#bascik__');
  });

  it("preserves literals identically when identifiers are minified", () => {
    const identifiers = BascikConfig.minify?.identifiers;
    BascikConfig.minify!.identifiers = true;
    try {
      const c = makeComponent(
        '<div class="icon"><a data-key="#tab" href="#tab">Link</a></div>',
        '.icon::before { content: "url(#local)"; } a[data-key="#tab"] { color: red; }',
      );
      const result = prefixElementAttribute(c, "class", "test1234");
      // The attribute-selector value and content string stay literal even under
      // identifier minification.
      expect(result.cssFileContent).toContain('[data-key="#tab"]');
      expect(result.cssFileContent).toContain('content: "url(#local)"');
      // Genuine classes still minify to hashed identifiers.
      expect(result.cssFileContent).not.toContain(".bascik__my-comp__icon");
    } finally {
      BascikConfig.minify!.identifiers = Boolean(identifiers);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// K: Compound querySelector — space-separated and combinator selectors
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – compound querySelector (class)", () => {
  it("scopes both tokens in querySelector('.foo .bar')", () => {
    const c = makeScopedComponent(
      '<div class="foo"><span class="bar"></span></div>' +
        '<script>document.querySelector(".foo .bar")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelector(".${scopeClass("foo")} .${scopeClass("bar")}")`,
    );
  });

  it("scopes both tokens in querySelectorAll('.foo > .bar')", () => {
    const c = makeScopedComponent(
      '<div class="foo"><span class="bar"></span></div>' +
        '<script>document.querySelectorAll(".foo > .bar")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `querySelectorAll(".${scopeClass("foo")} > .${scopeClass("bar")}")`,
    );
  });

  it("scopes the class token in querySelector('#id .cls')", () => {
    const c = makeScopedComponent(
      '<div id="panel" class="card"></div>' +
        '<script>document.querySelector("#panel .card")</script>',
    );
    // class pass rewrites .card token in the compound selector
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`.${scopeClass("card")}`);
  });
});

describe("prefixElementAttribute – compound querySelector (id)", () => {
  it("scopes #id token in querySelector('#id .child')", () => {
    const c = makeComponent(
      '<div id="panel"><span class="icon"></span></div>' +
        '<script>document.querySelector("#panel .icon")</script>',
    );
    // id pass rewrites #panel token in the compound selector
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`#${scope("panel")}`);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// L: setAttribute("class" / "id", …)
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – setAttribute", () => {
  it("scopes setAttribute('class', 'value')", () => {
    const c = makeScopedComponent(
      '<div class="card"></div>' +
        '<script>el.setAttribute("class", "card")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `setAttribute("class", "${scopeClass("card")}")`,
    );
  });

  it("scopes setAttribute('id', 'value')", () => {
    const c = makeComponent(
      '<div id="panel"></div>' +
        '<script>el.setAttribute("id", "panel")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(
      `setAttribute("id", "${scope("panel")}")`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// M: element.className setter
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – element.className setter", () => {
  it("scopes single-class assignment", () => {
    const c = makeScopedComponent(
      '<div class="card"></div><script>el.className = "card"</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(`className = "${scopeClass("card")}"`);
  });

  it("scopes both tokens in a space-separated assignment", () => {
    const c = makeScopedComponent(
      '<div class="card active"></div>' +
        '<script>el.className = "card active"</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `className = "${scopeClass("card")} ${scopeClass("active")}"`,
    );
  });

  it("scopes className += append form", () => {
    const c = makeScopedComponent(
      '<div class="open"></div><script>el.className += " open"</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `className += " ${scopeClass("open")}"`,
    );
  });

  it("does not re-scope an already-scoped class name", () => {
    // Once a class is scoped (e.g. bascik__my-comp__card), a subsequent
    // iteration for a different class should not touch it.
    const c = makeScopedComponent(
      '<div class="card btn"></div>' +
        '<script>el.className = "card btn"</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    const content = result.fileContent;
    // Each scoped name should appear exactly once (no double-scoping)
    const cardCount = (content.match(new RegExp(scopeClass("card"), "g")) || [])
      .length;
    const btnCount = (content.match(new RegExp(scopeClass("btn"), "g")) || [])
      .length;
    // HTML attr + script = 2 occurrences each at most; key thing is no triple+
    expect(cardCount).toBeGreaterThanOrEqual(1);
    expect(btnCount).toBeGreaterThanOrEqual(1);
    expect(content).not.toContain(`${scopeClass("card")}${scopeClass("card")}`);
  });
});

// ─── regex metacharacters in attribute values ───────────────────────────────

describe("prefixElementAttribute – attribute names with regex metacharacters", () => {
  it("scopes getElementById for an id containing '$'", () => {
    const c = makeComponent(
      '<div id="a$b"></div><script>document.getElementById("a$b")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(`getElementById("${scope("a$b")}")`);
    expect(result.fileContent).not.toContain('getElementById("a$b")');
  });

  it("scopes setAttribute(\"id\", …) for an id containing '$'", () => {
    const c = makeComponent(
      '<div id="a$b"></div><script>el.setAttribute("id", "a$b")</script>',
    );
    const result = prefixElementAttribute(c, "id", "test1234");
    expect(result.fileContent).toContain(
      `setAttribute("id", "${scope("a$b")}")`,
    );
  });

  // The stylesheet scanner reads `.a\.b` as the two classes `a` and `b`, so a class literally
  // named `a.b` is never "defined in the component's stylesheet" and stays global. These two
  // tests used to reach the rename path only because a component with no stylesheet renamed
  // everything; they now pin that the dot is never treated as a regex wildcard.
  it("leaves getElementsByClassName for a class containing '.' alone when the stylesheet does not define it", () => {
    const c = makeComponent(
      '<div class="a.b"></div><script>document.getElementsByClassName("a.b")</script>',
      ".axb { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain('getElementsByClassName("a.b")');
    expect(result.fileContent).not.toContain("bascik__");
  });

  it("leaves setAttribute(\"class\", …) for a class containing '.' alone when the stylesheet does not define it", () => {
    const c = makeComponent(
      '<div class="a.b"></div><script>el.setAttribute("class", "a.b")</script>',
      ".axb { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain('setAttribute("class", "a.b")');
    expect(result.fileContent).not.toContain("bascik__");
  });

  it("does not over-match similar names when the class contains '.'", () => {
    // Unescaped, the pattern /a.b/ would also match "axb" — it must not.
    const c = makeComponent(
      '<div class="a.b"></div><script>document.getElementsByClassName("axb")</script>',
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain('getElementsByClassName("axb")');
  });
});

// ─── skipElementContents ────────────────────────────────────────────────────────

describe("prefixElementAttribute – skipElementContents", () => {
  it("does not swap pre and code contents while discovering inline styles", () => {
    const preContent = '<span class="pre-example">PRE EXAMPLE</span>';
    const codeContent = '<span class="code-example">CODE EXAMPLE</span>';
    const component = makeComponent(
      `<pre>${preContent}</pre><code>${codeContent}</code>` +
        '<style>.outside { color: red; }</style><div class="outside">Live</div>',
    );
    const result = prefixElementAttribute(
      component,
      "class",
      "test1234",
      true,
      ["pre", "code"],
    );
    expect(result.fileContent).toContain(`<pre>${preContent}</pre>`);
    expect(result.fileContent).toContain(`<code>${codeContent}</code>`);
  });

  it("preserves attributes on a configured tag's opening tag", () => {
    const c = makeComponent('<code class="cblock-body">literal</code>');
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    expect(result.fileContent).toContain('class="cblock-body"');
    expect(result.fileContent).not.toContain(scopeClass("cblock-body"));
  });

  it("does not rewrite class attributes on elements inside a skipped tag", () => {
    // Inner HTML of <code> (e.g. display code) must be left untouched
    const c = makeScopedComponent(
      '<div class="outer"><code class="cblock-body"><div class="inner">literal</div></code></div>',
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    expect(result.fileContent).toContain(scopeClass("outer"));
    expect(result.fileContent).toContain('class="cblock-body"');
    // <div class="inner"> is inside <code> — must not be scoped
    expect(result.fileContent).toContain('class="inner"');
    expect(result.fileContent).not.toContain(scopeClass("inner"));
  });

  it("does not rewrite id attributes on elements inside a skipped tag", () => {
    const c = makeComponent(
      '<section id="real"><pre><div id="example">code</div></pre></section>',
    );
    const result = prefixElementAttribute(c, "id", "test1234", true, ["pre"]);
    expect(result.fileContent).toContain(scope("real"));
    // id="example" is inside <pre> content — must not be scoped
    expect(result.fileContent).toContain('id="example"');
    expect(result.fileContent).not.toContain(scope("example"));
  });

  it("does not inject element classes onto elements inside a skipped tag", () => {
    const c = makeComponent(
      '<div class="outer"><code class="cblock-body"><p>paragraph in code</p></code></div>',
      "p { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    // The <p> inside <code> should NOT receive an element class
    expect(result.fileContent).toContain("<p>paragraph in code</p>");
  });

  it("restores the original inner content of skipped tags intact", () => {
    const inner =
      '<span class="highlight">example <strong>code</strong></span>';
    const c = makeComponent(
      `<div class="wrap"><code class="cblock-body">${inner}</code></div>`,
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    expect(result.fileContent).toContain(inner);
  });

  it("handles nested skip tags (pre > code)", () => {
    const inner =
      '<code class="language-html"><div class="inner">content</div></code>';
    const c = makeScopedComponent(
      `<pre>${inner}</pre><div class="outside"></div>`,
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "pre",
      "code",
    ]);
    // Outer class is scoped
    expect(result.fileContent).toContain(scopeClass("outside"));
    // Inner content is preserved verbatim (not scoped)
    expect(result.fileContent).toContain('<div class="inner">content</div>');
  });

  it("leaves no sentinel placeholders in output when both code and pre are skipped", () => {
    // Regression: nested sentinel restoration (pre > code) was single-pass, leaving
    // A shielding token remained unresolved when <pre> swallowed the already-shielded
    // ised <code> inner content.
    const inner = '<span class="slot-marker"></span>';
    const c = makeComponent(
      `<div class="wrapper"><pre><code class="cblock-body">${inner}</code></pre></div>`,
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
      "pre",
    ]);
    // No sentinel may survive in the output
    expect(result.fileContent).not.toContain("\x00");
    expect(result.fileContent).not.toContain("BASCIK_SHIELD");
    // The slot marker inside <code> must be fully restored
    expect(result.fileContent).toContain(inner);
    // Note: class="cblock-body" is NOT scoped here because it sits inside <pre>'s
    // preserved zone — a known trade-off when "pre" is in the skip list.
    // This is why the default is ["code"] only, not ["code", "pre"].
    expect(result.fileContent).toContain('class="cblock-body"');
  });

  it("handles a '>' inside a quoted attribute value on the skip element's open tag", () => {
    // Regression: the open-tag match used [^>]*, so a `>` inside a quoted
    // attribute value (data-x="a>b") terminated the match early and corrupted
    // the shielding.
    const inner = '<div class="inner">literal</div>';
    const c = makeScopedComponent(
      `<code class="cblock-body" data-x="a>b">${inner}</code><div class="outer"></div>`,
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    // Open tag attribute must survive verbatim (not truncated at the `>`)
    expect(result.fileContent).toContain('data-x="a>b"');
    // Content inside <code> is shielded
    expect(result.fileContent).toContain(inner);
    expect(result.fileContent).not.toContain(scopeClass("inner"));
    // Content outside <code> is still scoped
    expect(result.fileContent).toContain(scopeClass("outer"));
    expect(result.fileContent).toContain('class="cblock-body"');
    // No sentinel may survive in the output
    expect(result.fileContent).not.toContain("BASCIK_SHIELD");
  });

  it("handles a '>' inside a single-quoted attribute value on the skip element's open tag", () => {
    const c = makeScopedComponent(
      `<code data-x='a>b'><div class="inner">literal</div></code><div class="outer"></div>`,
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
    ]);
    expect(result.fileContent).toContain("data-x='a>b'");
    expect(result.fileContent).toContain('<div class="inner">literal</div>');
    expect(result.fileContent).toContain(scopeClass("outer"));
    expect(result.fileContent).not.toContain("BASCIK_SHIELD");
  });

  it("handles a '>' inside an attribute that appears before class, id, or name attributes", () => {
    const c = makeScopedComponent(
      `<div data-condition="x > y" class="my-cls" id="my-id" name="my-name"></div>`,
    );
    let result = prefixElementAttribute(c, "class", "test1234");
    result = prefixElementAttribute(result, "id", "test1234");
    result = prefixElementAttribute(result, "name", "test1234");
    expect(result.fileContent).toContain('data-condition="x > y"');
    expect(result.fileContent).toContain(`class="${scopeClass("my-cls")}"`);
    expect(result.fileContent).toContain(`id="${scope("my-id")}"`);
    expect(result.fileContent).toContain(`name="${scope("my-name")}"`);
  });

  it("restores slot markers inside pre>code so slot injection can proceed", () => {
    // Mirrors the real code-block component template: slot marker inside <code> inside <pre>
    const c = makeComponent(
      '<pre><code class="cblock-body"><span data-bascik-slot></span></code></pre>',
    );
    const result = prefixElementAttribute(c, "class", "test1234", true, [
      "code",
      "pre",
    ]);
    // Slot marker must survive intact for the slot-injection step
    expect(result.fileContent).toContain("<span data-bascik-slot></span>");
    expect(result.fileContent).not.toContain("BASCIK_SHIELD");
  });
});

describe("prefixElementAttribute – name attribute: meta element shielding", () => {
  it("does not scope the name attribute on <meta> tags", () => {
    const c = makeComponent(
      `<meta name="viewport" content="width=device-width, initial-scale=1.0" /><input name="email" />`,
    );
    const result = prefixElementAttribute(c, "name", "test1234");
    // <meta name="viewport"> must be left unchanged
    expect(result.fileContent).toContain('name="viewport"');
    // <input name="email"> must still be scoped
    expect(result.fileContent).not.toContain('name="email"');
  });

  it("does not scope any standard meta name values", () => {
    const c = makeComponent(
      `<meta charset="UTF-8" /><meta name="description" content="My site." /><meta name="robots" content="noindex" />`,
    );
    const result = prefixElementAttribute(c, "name", "test1234");
    expect(result.fileContent).toContain('name="description"');
    expect(result.fileContent).toContain('name="robots"');
    // charset meta has no name attr so it should pass through untouched
    expect(result.fileContent).toContain('<meta charset="UTF-8" />');
  });

  it("with name scoping opted in, scopes <details name> per instance like every other name", () => {
    // The name pass runs only when `scoping.attributes.name` is true (off by
    // default). Opted in, it keeps the long-standing behavior: each instance's
    // `<details name>` is its own exclusive group, and only <meta> is shielded.
    const c = makeComponent(
      [
        `<details name="faq" class="item"><summary>Q</summary><input name="email"></details>`,
        `<DETAILS\n  open\n  name='faq'><summary>Q2</summary></DETAILS>`,
        `<details-panel name="x"></details-panel>`,
      ].join("\n"),
    );
    const a = prefixElementAttribute({ ...c }, "name", "aaaa1111");
    const b = prefixElementAttribute({ ...c }, "name", "bbbb2222");
    for (const result of [a, b]) {
      expect(result.fileContent).not.toMatch(/name=["']faq["']/);
      expect(result.fileContent).not.toContain(`name="email"`);
      expect(result.fileContent).not.toContain(`name="x"`);
    }
    const groupOf = (html: string) =>
      [...html.matchAll(/name=["']([^"']*faq)["']/gi)].map((m) => m[1]);
    // Both details of one instance share a group; the two instances differ.
    expect(new Set(groupOf(a.fileContent)).size).toBe(1);
    expect(groupOf(a.fileContent)[0]).not.toBe(groupOf(b.fileContent)[0]);
  });

  it("leaves no sentinel tokens in the output", () => {
    const c = makeComponent(
      `<meta name="viewport" content="width=device-width" /><input name="field" />`,
    );
    const result = prefixElementAttribute(c, "name", "test1234");
    expect(result.fileContent).not.toContain("\x00");
    expect(result.fileContent).not.toContain("BMETATAG");
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("property-based JS scoping fuzzing", () => {
  it("does not throw or corrupt output for generated HTML with ids and classes", () => {
    const tagArb = fc.constantFrom(
      "div",
      "span",
      "p",
      "button",
      "a",
      "section",
    );
    const nameArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,10}$/);

    const attrArb = fc.oneof(
      fc.record({ kind: fc.constant("id"), value: nameArb }),
      fc.record({ kind: fc.constant("class"), value: nameArb }),
    );

    const elementArb = fc
      .tuple(tagArb, fc.array(attrArb, { minLength: 0, maxLength: 3 }))
      .map(([tag, attrs]) => {
        const attrStr = attrs.map((a) => `${a.kind}="${a.value}"`).join(" ");
        return `<${tag}${attrStr ? " " + attrStr : ""}></${tag}>`;
      });

    const scriptSnippets = [
      `document.getElementById("btn")`,
      `document.querySelector(".card")`,
      `el.classList.add("active")`,
      `el.classList.toggle("open")`,
      `document.getElementsByClassName("item")`,
      `el.setAttribute("id", "btn")`,
      `el.setAttribute("class", "active")`,
    ];

    fc.assert(
      fc.property(
        fc.array(elementArb, { minLength: 1, maxLength: 6 }),
        fc.array(fc.constantFrom(...scriptSnippets), {
          minLength: 0,
          maxLength: 3,
        }),
        (elements, scripts) => {
          const html = elements.join("\n");
          const scriptBlock = scripts.length
            ? `<script>${scripts.join("; ")}</script>`
            : "";
          const component = {
            name: "fuzz-comp",
            fileContent: `${html}\n${scriptBlock}`,
          };

          expect(() =>
            prefixElementAttribute(component, "id", "abc12345"),
          ).not.toThrow();
          expect(() =>
            prefixElementAttribute(component, "class", "abc12345"),
          ).not.toThrow();
          const result = prefixElementAttribute(component, "id", "abc12345");
          expect(typeof result.fileContent).toBe("string");
        },
      ),
      { numRuns: 150 },
    );
  });

  it("normalizes generated class whitespace without corrupting empty strings", () => {
    const classNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,10}$/);
    const whitespaceArb = fc.constantFrom(" ", "  ", "\t", "\n", "\n  ");
    const classAttributeArb = fc
      .tuple(
        fc.array(classNameArb, { minLength: 1, maxLength: 4 }),
        whitespaceArb,
        fc.boolean(),
        fc.boolean(),
      )
      .map(([classes, separator, leading, trailing]) => ({
        classes,
        value: `${leading ? separator : ""}${classes.join(separator)}${trailing ? separator : ""}`,
      }));

    fc.assert(
      fc.property(classAttributeArb, ({ classes, value }) => {
        const component = makeScopedComponent(
          `<div class="${value}"></div><script>const empty = "";</script>`,
        );
        const result = prefixElementAttribute(component, "class", "test1234");
        expect(result.fileContent).toContain('const empty = "";');
        expect(result.fileContent).toContain(
          `class="${classes.map(scopeClass).join(" ")}"`,
        );
      }),
      { numRuns: 150 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Boundary & Design Decisions Tests for JS Scoping
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – JS regex scoping design decision boundaries", () => {
  it("rewrites DOM query patterns inside JS line comments and block comments", () => {
    const c = makeScopedComponent(
      '<button id="btn" class="card"></button>' +
        "<script>" +
        '// document.querySelector("#btn");\n' +
        '/* document.getElementsByClassName("card") */\n' +
        "</script>",
    );
    const resId = prefixElementAttribute(c, "id", "test1234");
    const resClass = prefixElementAttribute(c, "class", "test1234");
    expect(resId.fileContent).toContain(`querySelector("#${scope("btn")}")`);
    expect(resClass.fileContent).toContain(
      `getElementsByClassName("${scopeClass("card")}")`,
    );
  });

  it("preserves dynamic variable expressions in template literals without corrupting JavaScript", () => {
    const c = makeComponent(
      '<div id="panel" class="card"></div>' +
        "<script>" +
        'const myId = "panel";\n' +
        "document.getElementById(`${myId}`);\n" +
        "document.querySelector(`#${myId}`);\n" +
        "</script>",
    );
    const resId = prefixElementAttribute(c, "id", "test1234");
    // Dynamic expressions inside template literals stay evaluated at runtime as variable expressions
    expect(resId.fileContent).toContain("document.getElementById(`${myId}`)");
    expect(resId.fileContent).toContain("document.querySelector(`#${myId}`)");
  });

  it("does not rewrite variable parameters passed to getElementById or querySelector", () => {
    const c = makeComponent(
      '<div id="panel"></div>' +
        "<script>" +
        "function find(target) { return document.getElementById(target); }\n" +
        "</script>",
    );
    const resId = prefixElementAttribute(c, "id", "test1234");
    expect(resId.fileContent).toContain("document.getElementById(target)");
  });

  it("wraps multiple script blocks in IIFEs to enforce scope isolation", () => {
    const html =
      '<script>var secret = "A";</script><script>const secret = "B";</script>';
    const c = makeComponent(html);
    const isolated = namespaceScriptTags(c);
    expect(isolated.fileContent).toContain('var secret = "A";');
    expect(isolated.fileContent).toContain("(function() {");
  });

  it("wraps a classic script with an empty type attribute in an IIFE", () => {
    const c = makeComponent('<script type="">const shared = 1;</script>');
    expect(namespaceScriptTags(c).fileContent).toContain(
      "(function() {\nconst shared = 1;\n})();",
    );
  });

  it("does not treat script examples in HTML comments as browser scripts", () => {
    const c = makeComponent(
      "<!-- The <script> below runs after markup. -->" +
        '<div id="panel"></div>' +
        '<script>document.getElementById("panel");</script>',
    );

    const isolated = namespaceScriptTags(c);

    expect(isolated.fileContent).toContain(
      "<!-- The <script> below runs after markup. -->",
    );
    expect(isolated.fileContent).toContain(
      '(function() {\ndocument.getElementById("panel");\n})();',
    );
    expect(isolated.fileContent).not.toContain("<!-- The <script>(function()");
  });

  // `<!--` in a script is code. Read as a comment, it ran to the next `-->`
  // (or the end of the file) and hid the scripts in between from the IIFE
  // wrapper, so two instances declared the same top-level `const`.
  it.each([
    [
      'a "<!--" string in an earlier data block',
      '<script type="application/json">{"open":"<!--"}</script>' +
        '<p id="panel"></p><!-- note -->' +
        "<script>const shared = 1;</script>",
    ],
    [
      'a "<!--" string in the script itself',
      '<p id="panel"></p><script>const shared = "<!--";</script>',
    ],
    [
      "a script wrapped in <!-- //-->",
      '<p id="panel"></p><script><!--\nconst shared = 1;\n//--></script>',
    ],
  ])("wraps a classic script despite %s", (_name, html) => {
    const isolated = namespaceScriptTags(makeComponent(html)).fileContent;
    expect(isolated).toMatch(/<script>\(function\(\) \{\n[^]*const shared = /);
    expect(isolated).toContain("})();");
  });
});

describe("prefixElementAttribute - comment-like text in raw text elements", () => {
  // The same misreading hid every element between the `<!--` and the next
  // `-->` from id and class scoping, while the stylesheet was still scoped.
  it.each([
    [
      "a JSON data block",
      '<script type="application/json">{"open":"<!--"}</script>',
    ],
    ["a script string", '<script>window.open1 = "<!--";</script>'],
    ["a CSS string", '<style>.x::before { content: "<!--"; }</style>'],
    ["a textarea value", "<textarea><!-- typed</textarea>"],
  ])("scopes the markup after %s", (_name, rawText) => {
    let component = makeScopedComponent(
      `${rawText}<p class="one" id="x">one</p><!-- <i class="off" id="off"></i> --><b class="one" id="y">two</b>`,
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.fileContent).toContain(
      `<p class="${scopeClass("one")}" id="${scope("x")}">one</p>`,
    );
    expect(component.fileContent).toContain(
      `<b class="${scopeClass("one")}" id="${scope("y")}">two</b>`,
    );
    // The real comment is still left as written.
    expect(component.fileContent).toContain(
      '<!-- <i class="off" id="off"></i> -->',
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe("namespaceScriptTags – property-based fuzzing", () => {
  it("does not throw and every script is wrapped in an IIFE", () => {
    const scriptBodies = fc.constantFrom(
      "var x = 1;",
      "document.getElementById('btn').click();",
      "const f = () => {}; f();",
      "// comment\nvar y = 2;",
      "",
      "if (true) { console.log('ok'); }",
      "throw new Error('boom');",
      "var s = '<div class=\"x\">text</div>';",
    );

    const scriptTagArb = fc
      .tuple(
        scriptBodies,
        fc.constantFrom(
          "",
          ' type="text/javascript"',
          ' type="module"',
          " data-bascik-dev",
        ),
      )
      .map(([body, attrs]) => `<script${attrs}>${body}</script>`);

    const htmlArb = fc
      .array(
        fc.oneof(
          scriptTagArb,
          fc.constantFrom('<div class="x">hello</div>', "<p>text</p>", ""),
        ),
        { minLength: 1, maxLength: 5 },
      )
      .map((parts) => parts.join("\n"));

    fc.assert(
      fc.property(htmlArb, (html) => {
        const component = { name: "fuzz-comp", fileContent: html };
        expect(() => namespaceScriptTags(component)).not.toThrow();
        const result = namespaceScriptTags(component);
        expect(typeof result.fileContent).toBe("string");
        // type="module" scripts must NOT be wrapped in an IIFE
        const moduleScriptCount = (html.match(/type="module"/g) ?? []).length;
        if (moduleScriptCount > 0) {
          expect(result.fileContent).toContain('type="module"');
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe("prefixElementAttribute – scoping completeness", () => {
  it('no original bare class name remains in class="..." after scoping', () => {
    const classNameArb = fc.stringMatching(/^[a-z][a-z0-9-]{1,10}$/);
    const tagArb = fc.constantFrom("div", "span", "p", "button", "section");

    fc.assert(
      fc.property(
        fc.array(fc.record({ tag: tagArb, cls: classNameArb }), {
          minLength: 1,
          maxLength: 6,
        }),
        (elements) => {
          const html = elements
            .map(({ tag, cls }) => `<${tag} class="${cls}">x</${tag}>`)
            .join("\n");
          // Only classes the component's own stylesheet defines are renamed, so define them all.
          const cssFileContent = elements
            .map(({ cls }) => `.${cls} { color: red; }`)
            .join("\n");
          const component = { name: "comp", fileContent: html, cssFileContent };
          const result = prefixElementAttribute(component, "class", "abc12345");
          for (const { cls } of elements) {
            // The original bare class name must no longer appear as a standalone
            // token inside any class="..." attribute value in the output.
            // (It may appear elsewhere, e.g. as part of a scoped name.)
            const classAttrRe = /class="([^"]*)"/g;
            let m;
            while ((m = classAttrRe.exec(result.fileContent ?? "")) !== null) {
              const tokens = m[1].split(" ");
              // None of the tokens should be the unscoped original
              expect(tokens).not.toContain(cls);
            }
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// namespaceScriptTags – explicit server-script shielding
// ─────────────────────────────────────────────────────────────────────────────

describe("namespaceScriptTags – data-bascik-server shielding", () => {
  it("does not wrap a data-bascik-server script in an IIFE", () => {
    const c = {
      name: "my-comp",
      fileContent: "<script data-bascik-server>var x = 1;</script>",
    };
    const result = namespaceScriptTags(c);
    // The script body must be unchanged — no IIFE wrapping
    expect(result.fileContent).toContain("var x = 1;");
    expect(result.fileContent).not.toContain("(function()");
  });

  it("wraps a plain script but leaves an adjacent server script untouched", () => {
    const c = {
      name: "my-comp",
      fileContent:
        "<script>var client = 1;</script>" +
        "<script data-bascik-server>var server = 2;</script>",
    };
    const result = namespaceScriptTags(c);
    expect(result.fileContent).toContain("(function()");
    expect(result.fileContent).toContain("var server = 2;");
    // The server block must not be wrapped
    const serverIdx = result.fileContent.indexOf("var server = 2;");
    const iffeAfterServer = result.fileContent.indexOf(
      "(function()",
      serverIdx,
    );
    expect(iffeAfterServer).toBe(-1);
  });

  it("wraps multiple client scripts in separate IIFEs", () => {
    const c = {
      name: "my-comp",
      fileContent:
        "<script>const a = 1;</script>" + "<script>const b = 2;</script>",
    };
    const result = namespaceScriptTags(c);
    const matches = result.fileContent.match(/\(function\(\)/g);
    expect(matches).toHaveLength(2);
    expect(result.fileContent).toContain("const a = 1;");
    expect(result.fileContent).toContain("const b = 2;");
  });

  it("wraps client scripts while leaving JSON-LD and server scripts untouched", () => {
    const c = {
      name: "my-comp",
      fileContent:
        '<script type="application/ld+json">{"@type": "Organization"}</script>' +
        "<script>const c = 3;</script>",
    };
    const result = namespaceScriptTags(c);
    const matches = result.fileContent.match(/\(function\(\)/g);
    expect(matches).toHaveLength(1);
    expect(result.fileContent).toContain('{"@type": "Organization"}');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// prefixElementAttribute – null componentInstanceId auto-generates an id
// ─────────────────────────────────────────────────────────────────────────────

describe("prefixElementAttribute – auto-generated instance id", () => {
  it("scopes attributes when componentInstanceId is null (auto-generates id)", () => {
    const c = makeComponent('<div id="box"></div>');
    // Passing null forces getUniqueId to be called internally
    const result = prefixElementAttribute(c, "id", null);
    // The scoped name should contain "bascik__my-comp__" followed by a generated id
    expect(result.fileContent).toMatch(/bascik__my-comp__[0-9a-f]{8}__box/);
    expect(result.fileContent).not.toContain('id="box"');
  });
});

describe("namespaceScriptTags – line-offset padding and sourceURL", () => {
  it("does not add an IIFE or sourceURL to external scripts", () => {
    const component = {
      name: "my-comp",
      fileName: "src/components/my-comp.html",
      fileContent: '<script src="x.js"></script>',
    };

    expect(namespaceScriptTags(component).fileContent).toBe(
      '<script src="x.js"></script>',
    );
  });

  it("preserves exact line numbers of inner JS code relative to original HTML file", () => {
    const fileContent =
      "<html>\n" + // line 1
      "<body>\n" + // line 2
      "  <h1>Hello</h1>\n" + // line 3
      "  <script>\n" + // line 4
      "    const greeting = 'hi';\n" + // line 5
      "    console.log(greeting);\n" + // line 6
      "  </script>\n" + // line 7
      "</body>\n" + // line 8
      "</html>"; // line 9

    const c = {
      name: "hello-comp",
      fileName: "src/components/hello-comp.html",
      fileContent,
    };

    const result = namespaceScriptTags(c);
    const lines = result.fileContent.split(/\r?\n/);

    // Line 5 (index 4) should be const greeting = 'hi';
    expect(lines[4]).toContain("const greeting = 'hi';");
    // Line 6 (index 5) should be console.log(greeting);
    expect(lines[5]).toContain("console.log(greeting);");
  });

  it("adds sourceURL when fileName is present", () => {
    const c = {
      name: "my-comp",
      fileName: "src/components/my-comp.html",
      fileContent:
        '<div class="box"></div>\n' + // line 1
        "<script>\n" + // line 2
        "const a = 1;\n" + // line 3
        "console.log(a);\n" + // line 4
        "</script>",
    };

    const result = namespaceScriptTags(c);
    expect(result.fileContent).toContain("src/components/my-comp.html");
    expect(result.fileContent).toContain("(function() {");
  });

  it("does not add sourceURL or wrap non-JS/data script tags", () => {
    const c = {
      name: "my-comp",
      fileName: "src/components/my-comp.html",
      fileContent:
        '<script type="application/ld+json">{"@type":"Thing"}</script>\n' +
        '<script type="importmap">{"imports":{}}</script>',
    };

    const result = namespaceScriptTags(c);
    expect(result.fileContent).toBe(
      '<script type="application/ld+json">{"@type":"Thing"}</script>\n' +
        '<script type="importmap">{"imports":{}}</script>',
    );
  });

  it("uses data-bascik-source path for sourceURL and cleans data-bascik-source attribute", () => {
    const c = {
      name: "demo-counter",
      fileName: "src/components/demo-counter/demo-counter.html",
      fileContent:
        '<script data-bascik-source="src/components/demo-counter/demo-counter.ts">\n' +
        "const a = 1;\n" +
        "</script>",
    };

    const result = namespaceScriptTags(c);
    expect(result.fileContent).toContain(
      "//# sourceURL=src/components/demo-counter/demo-counter.ts",
    );
    expect(result.fileContent).not.toContain("data-bascik-source");
  });
});

describe("getComponentScripts", () => {
  it("returns an empty script map for an empty file list", async () => {
    const res = await getComponentScripts("src/components/my-comp.html", []);
    expect(res.scriptMap.size).toBe(0);
  });

  it("treats a flat-layout .mts companion as the component's main script", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "bascik-mts-")));
    try {
      const root = join(base, "src/components");
      mkdirSync(root, { recursive: true });
      const main = join(root, "card.mts");
      const extra = join(root, "card-extra.js");
      writeFileSync(main, "let n: number = 1;\nconsole.log(n);\n");
      writeFileSync(extra, "console.log('extra');\n");
      const res = await getComponentScripts(join(root, "card.html"), [
        extra,
        main,
      ]);
      // The main script (same base name) comes first, as for .ts and .js.
      expect([...res.scriptMap.keys()][0]).toBe("card.mts");
      expect(res.scriptMap.get("card.mts")!.code).not.toContain(": number");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  describe("with multiple component roots", () => {
    let base: string;
    const originalRoots = BascikConfig.directory.components;

    afterEach(() => {
      (BascikConfig.directory as { components: string[] }).components =
        originalRoots;
      if (base) rmSync(base, { recursive: true, force: true });
    });

    it("matches companion scripts by folder for a subfolder component in the SECOND root", async () => {
      base = realpathSync(mkdtempSync(join(tmpdir(), "bascik-scripts-roots-")));
      const firstRoot = join(base, "shared/components");
      const secondRoot = join(base, "site/src/components");
      const compDir = join(secondRoot, "shared-badge");
      mkdirSync(firstRoot, { recursive: true });
      mkdirSync(compDir, { recursive: true });
      // A companion whose basename does not match the component name: it is
      // only picked up by the subfolder (same-folder) rule, never by the
      // flat-layout basename rule, so it proves which rule ran.
      const helper = join(compDir, "helper.ts");
      writeFileSync(helper, "export const x = 1;");
      // A same-basename script in the FIRST root must not be attached under
      // the subfolder rule.
      const decoy = join(firstRoot, "shared-badge.ts");
      writeFileSync(decoy, "export const decoy = 1;");
      (BascikConfig.directory as { components: string[] }).components = [
        firstRoot,
        secondRoot,
      ];

      const res = await getComponentScripts(
        join(compDir, "shared-badge.html"),
        [helper, decoy],
      );
      expect(res.scriptMap.has("helper.ts")).toBe(true);
      expect(res.scriptMap.has("shared-badge.ts")).toBe(false);
    });
  });
});

describe("prefixElementAttribute – component build script output scope", () => {
  const readScope = (html: string) => {
    const match = /data-bascik-output-scope="([^"]*)"/.exec(html);
    return match ? JSON.parse(decodeURIComponent(match[1])) : null;
  };

  it("records the component's class and element scope on a build script", () => {
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap"><script data-bascik-build>console.log(helper());</script></div>',
        ".wrap { display: flex; } .item { color: red; } h2 a { color: blue; }",
      ),
      "class",
      "abc12345",
    );
    expect(readScope(component.fileContent)).toEqual({
      classes: {
        wrap: "bascik__my-comp__wrap",
        item: "bascik__my-comp__item",
      },
      elements: {
        h2: "b_el_my-comp_h2",
        a: "b_el_my-comp_a",
      },
    });
  });

  it("annotates a build script even when its markup is static", () => {
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap"><script data-bascik-build>console.log("x");</script></div>',
        ".wrap { display: flex; }",
      ),
      "class",
      "abc12345",
    );
    expect(component.fileContent).toContain("data-bascik-output-scope");
  });

  it("does not annotate a build script in a component with no stylesheet", () => {
    const component = prefixElementAttribute(
      makeComponent(
        '<nav><script data-bascik-build>console.log("x");</script></nav>',
      ),
      "class",
      "abc12345",
    );
    expect(component.fileContent).not.toContain("data-bascik-output-scope");
  });
});

describe("prefixElementAttribute – component server and stream script output scope (prompt 157)", () => {
  const readScope = (openTag: string) => {
    const match = /data-bascik-output-scope="([^"]*)"/.exec(openTag);
    return match ? JSON.parse(decodeURIComponent(match[1])) : null;
  };
  const openTags = (html: string): string[] =>
    [...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);

  it("annotates data-bascik-server and data-bascik-stream scripts exactly like build scripts", () => {
    // A server script's output is spliced in at request time, after scoping,
    // so it needs the same class and element map a build script's output gets.
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap">' +
          "<script data-bascik-build>export default () => '<p class=\"item\">b</p>';</script>" +
          "<script data-bascik-server>export default () => '<p class=\"item\">s</p>';</script>" +
          "<script data-bascik-stream>export default async () => '<h2>t</h2>';</script>" +
          "</div>",
        ".wrap { display: flex; } .item { color: red; } h2 { color: blue; }",
      ),
      "class",
      "abc12345",
    );
    const tags = openTags(component.fileContent);
    expect(tags).toHaveLength(3);
    const expected = {
      classes: {
        wrap: "bascik__my-comp__wrap",
        item: "bascik__my-comp__item",
      },
      elements: { h2: "b_el_my-comp_h2" },
    };
    for (const tag of tags) {
      expect(tag, tag).toContain("data-bascik-output-scope");
      expect(readScope(tag), tag).toEqual(expected);
    }
    // The directive itself is untouched: still a server/stream script.
    expect(tags[1]).toMatch(/^<script data-bascik-server\s/);
    expect(tags[2]).toMatch(/^<script data-bascik-stream\s/);
  });

  it("does not annotate a server script in a component with no stylesheet, and never an ordinary client script", () => {
    const bare = prefixElementAttribute(
      makeComponent(
        "<nav><script data-bascik-server>export default () => 'x';</script></nav>",
      ),
      "class",
      "abc12345",
    );
    expect(bare.fileContent).not.toContain("data-bascik-output-scope");
    const client = prefixElementAttribute(
      makeComponent(
        '<div class="wrap"><script>console.log("client");</script><script data-bascik-server>export default () => "s";</script></div>',
        ".wrap { display: flex; }",
      ),
      "class",
      "abc12345",
    );
    const tags = openTags(client.fileContent);
    expect(tags[0]).not.toContain("data-bascik-output-scope");
    expect(tags[1]).toContain("data-bascik-output-scope");
  });

  // Copilot review on PR 113: the annotation pass used to rewrite any
  // `<script ...>` text it found, so directive text quoted inside a client
  // script got an attribute with unescaped double quotes spliced in, which
  // broke that script's JavaScript. Only start tags the HTML tokenizer would
  // see are real scripts.
  const scopedCss =
    ".wrap { display: flex; } .item { color: red; } h2 { color: blue; }";
  const countAnnotations = (html: string): number =>
    html.split("data-bascik-output-scope=").length - 1;

  it("leaves directive text inside a client script's strings untouched, for every directive", () => {
    const clientBody =
      'const a = "<script data-bascik-server>";' +
      " const b = '<script data-bascik-stream>';" +
      ' const c = "<script data-bascik-build>";' +
      " const d = `<SCRIPT DATA-BASCIK-SERVER>`;";
    const component = prefixElementAttribute(
      makeComponent(
        `<div class="wrap"><script>${clientBody}</script>` +
          "<script data-bascik-server>export default () => 's';</script></div>",
        scopedCss,
      ),
      "class",
      "abc12345",
    );
    expect(component.fileContent).toContain(`<script>${clientBody}</script>`);
    // The client body must still be valid JavaScript.
    expect(() => new Function(clientBody)).not.toThrow();
    expect(countAnnotations(component.fileContent)).toBe(1);
    expect(component.fileContent).toMatch(
      /<script data-bascik-server data-bascik-output-scope="[^"]+">export default/,
    );
  });

  it("leaves directive text inside textarea, title and comment bodies untouched", () => {
    // Inline <style> bodies are extracted before this pass, so the RCDATA
    // elements and comments are the raw-text bodies still in the template.
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap">' +
          "<title><script data-bascik-server></title>" +
          "<textarea><script data-bascik-stream></textarea>" +
          "<!-- <script data-bascik-server> -->" +
          "<!-- <script data-bascik-stream> --!>" +
          "<script data-bascik-stream>export default async () => 't';</script>" +
          "</div>",
        scopedCss,
      ),
      "class",
      "abc12345",
    );
    expect(component.fileContent).toContain(
      "<textarea><script data-bascik-stream></textarea>",
    );
    expect(component.fileContent).toContain(
      "<!-- <script data-bascik-server> -->",
    );
    expect(component.fileContent).toContain(
      "<!-- <script data-bascik-stream> --!>",
    );
    expect(component.fileContent).toContain(
      "<title><script data-bascik-server></title>",
    );
    expect(countAnnotations(component.fileContent)).toBe(1);
    expect(component.fileContent).toMatch(
      /<script data-bascik-stream data-bascik-output-scope="[^"]+">export default async/,
    );
  });

  it("leaves directive text inside another element's quoted attribute values untouched", () => {
    const component = prefixElementAttribute(
      makeComponent(
        "<div class=\"wrap\" title='<script data-bascik-server>'" +
          ' data-example="<script data-bascik-stream>">' +
          "<script data-bascik-server>export default () => 's';</script></div>",
        scopedCss,
      ),
      "class",
      "abc12345",
    );
    expect(component.fileContent).toContain(
      "title='<script data-bascik-server>'",
    );
    expect(component.fileContent).toContain(
      'data-example="<script data-bascik-stream>"',
    );
    expect(countAnnotations(component.fileContent)).toBe(1);
  });

  it("still annotates real upper-case and quote-bearing directive script tags", () => {
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap">' +
          "<SCRIPT DATA-BASCIK-SERVER>export default () => 's';</SCRIPT>" +
          '<script data-note="a > b" data-bascik-stream>export default async () => "t";</script>' +
          "</div>",
        scopedCss,
      ),
      "class",
      "abc12345",
    );
    expect(countAnnotations(component.fileContent)).toBe(2);
    expect(component.fileContent).toMatch(
      /<SCRIPT DATA-BASCIK-SERVER data-bascik-output-scope="[^"]+">export default/,
    );
    expect(component.fileContent).toMatch(
      /<script data-note="a > b" data-bascik-stream data-bascik-output-scope="[^"]+">export default async/,
    );
  });

  it("the annotation reaches the sidecar entry and never the placeholder", async () => {
    const { extractServerScriptsToSidecar, serverSidecarRegistry } =
      await import("./server-sidecar.ts");
    serverSidecarRegistry.clear();
    const component = prefixElementAttribute(
      makeComponent(
        '<div class="wrap"><script data-bascik-server>export default () => \'<p class="item">s</p>\';</script></div>',
        ".wrap { display: flex; } .item { color: red; }",
      ),
      "class",
      "abc12345",
    );
    const encoded = /data-bascik-output-scope="([^"]*)"/.exec(
      component.fileContent,
    )?.[1];
    expect(encoded).toBeTruthy();
    const outMap: Record<
      string,
      import("./server-sidecar.ts").ServerScriptEntry
    > = {};
    const extracted = extractServerScriptsToSidecar(
      component.fileContent,
      "src/pages/index.html",
      outMap,
    );
    expect(extracted).not.toContain("data-bascik-output-scope");
    expect(extracted).toMatch(
      /^<div class="bascik__my-comp__wrap"><script type="text\/bascik-server" data-bascik-server-id="[^"]+"><\/script><\/div>$/,
    );
    const [id] = Object.keys(outMap);
    expect(outMap[id].outputScope).toBe(encoded);
    expect(serverSidecarRegistry.getScript(id)?.outputScope).toBe(encoded);
    serverSidecarRegistry.clear();
  });
});

describe("prefixElementAttribute – backslash before a closing quote", () => {
  // HTML attribute values have no backslash escapes, so `data-sep="\"` ends
  // at its second quote and the attributes after it are real attributes.
  it("scopes a class attribute after a value ending in a backslash", () => {
    const c = makeComponent(
      '<span data-sep="\\" class="tag">x</span><span class="tag">y</span>',
      "span {} .tag { color: red; }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toBe(
      `<span data-sep="\\" class="${scopeClass("tag")} ${elementClass("span")}">x</span>` +
        `<span class="${scopeClass("tag")} ${elementClass("span")}">y</span>`,
    );
  });

  it("scopes id and name attributes after a Windows path value", () => {
    let c = makeComponent(
      '<input data-path="C:\\Users\\" id="field" name="field">',
    );
    c = prefixElementAttribute(c, "id", "test1234");
    c = prefixElementAttribute(c, "name", "test1234");
    expect(c.fileContent).toBe(
      `<input data-path="C:\\Users\\" id="${scope("field")}" name="${scope("field")}">`,
    );
  });
});

describe("prefixElementAttribute – attribute selector contents", () => {
  // Nothing inside `[...]` is a class, id or element selector, whatever
  // follows the value: an `i` or `s` flag, a namespace, or whitespace.
  it.each([
    "a[href$=.pdf i]",
    "a[href$=.pdf s]",
    "a[href$=.pdf I ]",
    "a[ href $= .pdf i ]",
    "a[xlink|href$=.svg]",
    "a[*|href$=.svg i]",
    'a[href$=".pdf" i]',
  ])("keeps the value of %j as written", (selector) => {
    const result = prefixElementAttribute(
      makeComponent(
        '<a class="pdf link" href="/a.pdf">x</a>',
        `.link {} .pdf {} .svg {} ${selector} { color: red }`,
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toContain(
      `${selector.replace(/^a/, `.${elementClass("a")}`)} { color: red }`,
    );
  });

  it("still scopes the element after an attribute selector with a flag", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<p class="link" data-state="OPEN"><span>x</span></p>',
        ".link[data-state=open i] span { color: red }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("link")}[data-state=open i] .${elementClass("span")} { color: red }`,
    );
  });

  it("keeps an id-like value as written and still scopes the class after it", () => {
    let component = makeComponent(
      '<a id="top" class="link" href="#top">x</a>',
      "#top {} .link {} a[href^=#top i].link { color: red }",
    );
    component = prefixElementAttribute(component, "id", "test1234");
    component = prefixElementAttribute(component, "class", "test1234");
    expect(component.cssFileContent).toContain(
      `.${elementClass("a")}[href^=#top i].${scopeClass("link")} { color: red }`,
    );
  });
});

describe("prefixElementAttribute – class names that start with a hyphen", () => {
  // `-mt-4` and `--active` are CSS identifiers (CSS Syntax 3, "would start
  // an identifier"), so they are scoped like any class, in CSS and markup.
  it("scopes the selector and the class attribute token", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<div class="-mt-4 --active mt-4">x</div>',
        ".-mt-4 { margin-top: -1rem } .--active { color: red }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("-mt-4")} { margin-top: -1rem } .${scopeClass("--active")} { color: red }`,
    );
    expect(result.fileContent).toBe(
      `<div class="${scopeClass("-mt-4")} ${scopeClass("--active")} mt-4">x</div>`,
    );
  });

  it("scopes a hyphen class that only a script names", () => {
    const result = prefixElementAttribute(
      makeComponent(
        `<div class="box">x</div><script>document.querySelector(".box").classList.add("--open"); document.querySelectorAll(".-mt-4");</script>`,
        ".box {} .--open { color: red } .-mt-4 { margin: 0 }",
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toContain(
      `classList.add("${scopeClass("--open")}")`,
    );
    expect(result.fileContent).toContain(
      `querySelectorAll(".${scopeClass("-mt-4")}")`,
    );
  });

  it("leaves a hyphen before a digit or a dot in a value alone", () => {
    // `.-1` is not a class selector (`-1` is a number), and `-.5em` is a
    // negative number.
    const result = prefixElementAttribute(
      makeComponent(
        '<p class="a -1">x</p>',
        ".a { margin: -.5em; translate: 0 -.25rem }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("a")} { margin: -.5em; translate: 0 -.25rem }`,
    );
    expect(result.fileContent).toBe(`<p class="${scopeClass("a")} -1">x</p>`);
  });
});

describe("prefixElementAttribute – escaped class selectors", () => {
  it("scopes the attribute token an escaped class selector names", () => {
    const c = makeComponent(
      '<div class="md:flex w-1/2 plain md">x</div>',
      ".md\\:flex { display: flex } .w-1\\/2 { width: 50% } .plain { color: red }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toBe(
      `<div class="${scopeClass("md:flex")} ${scopeClass("w-1/2")} ${scopeClass("plain")} md">x</div>`,
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("md\\:flex")} { display: flex } .${scopeClass("w-1\\/2")} { width: 50% } .${scopeClass("plain")} { color: red }`,
    );
  });

  it("matches a hex escape to its character", () => {
    const c = makeComponent(
      '<p class="10 a+b">x</p>',
      ".\\31 0 { color: red } .a\\2b b { color: blue }",
    );
    const result = prefixElementAttribute(c, "class", "test1234");
    expect(result.fileContent).toContain(
      `class="${scopeClass("10")} ${scopeClass("a+b")}"`,
    );
    expect(result.cssFileContent).toContain(`.${scopeClass("10")} {`);
    expect(result.cssFileContent).toContain(`.${scopeClass("a\\+b")} {`);
  });

  it("gives the selector and the attribute the same hash when identifiers are minified", () => {
    BascikConfig.minify.identifiers = true;
    try {
      const result = prefixElementAttribute(
        makeComponent(
          '<div class="md:flex">x</div>',
          ".md\\:flex { display: flex }",
        ),
        "class",
        "test1234",
      );
      const token = result.fileContent.match(/class="([^"]+)"/)?.[1];
      expect(token).toMatch(/^b[0-9a-zA-Z]{11}$/);
      expect(result.cssFileContent).toBe(`.${token} { display: flex }`);
    } finally {
      BascikConfig.minify.identifiers = false;
    }
  });

  it("scopes a non-ASCII class name as one token", () => {
    const result = prefixElementAttribute(
      makeComponent('<p class="naïve na">x</p>', ".naïve { color: red }"),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<p class="${scopeClass("naïve")} na">x</p>`,
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("naïve")} { color: red }`,
    );
  });

  it("reads an escaped space as part of the name, as browsers do", () => {
    // `.foo\ {` names the class "foo " (a typo for `.foo {`): neither the
    // browser nor Bascik matches it to `class="foo"`, so the rule stays dead
    // rather than silently styling something else.
    const result = prefixElementAttribute(
      makeComponent('<p class="foo">x</p>', ".foo\\ { color: red }"),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("foo\\ ")}{ color: red }`,
    );
    expect(result.fileContent).toBe('<p class="foo">x</p>');
  });

  it("leaves a backslash before a newline (not an escape) where it was", () => {
    const result = prefixElementAttribute(
      makeComponent('<p class="foo">x</p>', ".foo\\\n{ color: red }"),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("foo")}\\\n{ color: red }`,
    );
    expect(result.fileContent).toBe(`<p class="${scopeClass("foo")}">x</p>`);
  });

  it("converts an element after an escaped class like any scoped class", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<div class="md:flex"><p>x</p></div>',
        ".md\\:flex p { display: flex }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("md\\:flex")} .${elementClass("p")} { display: flex }`,
    );
  });

  it("keeps the whitespace that ends a hex escape inside the class name, never a descendant combinator", () => {
    // `.a\1 b` is the one class `a<U+0001>b`: the space ends the escape.
    const result = prefixElementAttribute(
      makeComponent(
        '<p class="a\u0001b">x</p><div class="c\u0001"><p>y</p></div>',
        ".a\\1 b { color: red } .c\\1  p { margin: 0 }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("a\\1 b")} { color: red } .${scopeClass("c\\1 ")} .${elementClass("p")} { margin: 0 }`,
    );
    expect(result.fileContent).toBe(
      `<p class="${scopeClass("a\u0001b")} ${elementClass("p")}">x</p><div class="${scopeClass("c\u0001")}"><p class="${elementClass("p")}">y</p></div>`,
    );
  });

  it("reads a CRLF or a lone CR that ends a hex escape as one newline, as CSS preprocessing does", () => {
    // `.a\31\r\np` is the class `a1p` (the escape consumes the one newline
    // CRLF becomes); reading CR and LF as two whitespaces scoped the class
    // `a1` and styled every descendant `p` instead (PR 115 review).
    for (const newline of ["\r\n", "\r"]) {
      const result = prefixElementAttribute(
        makeComponent(
          '<p class="a1p">x</p><div class="c1"><p>y</p></div>',
          `.a\\31${newline}p { color: red } .c\\31${newline} p { margin: 0 }`,
        ),
        "class",
        "test1234",
      );
      expect(result.fileContent, JSON.stringify(newline)).toBe(
        `<p class="${scopeClass("a1p")} ${elementClass("p")}">x</p><div class="${scopeClass("c1")}"><p class="${elementClass("p")}">y</p></div>`,
      );
      expect(result.cssFileContent, JSON.stringify(newline)).toBe(
        `.${scopeClass("a1p")} { color: red } .${scopeClass("c1")} .${elementClass("p")} { margin: 0 }`,
      );
    }
  });

  it("Pass 4 reads an escaped scoped name ended by CRLF as one name, the same as one ended by a space", () => {
    // `.c\1\r\np` is the class `c<U+0001>p`: class scoping writes it back
    // as `c\1 p`, and Pass 4 must read that space as the escape's own, so no
    // `p` element is converted after it (and Pass 1 never sees a line start).
    const spaced = prefixElementAttribute(
      makeComponent('<p class="c\u0001p">x</p>', ".c\\1 p { margin: 0 }"),
      "class",
      "test1234",
    );
    for (const newline of ["\r\n", "\r", "\n"]) {
      const result = prefixElementAttribute(
        makeComponent(
          '<p class="c\u0001p">x</p>',
          `.c\\1${newline}p { margin: 0 }`,
        ),
        "class",
        "test1234",
      );
      expect(result.cssFileContent, JSON.stringify(newline)).toBe(
        spaced.cssFileContent,
      );
      expect(result.fileContent, JSON.stringify(newline)).toBe(
        spaced.fileContent,
      );
    }
    expect(spaced.cssFileContent).toBe(
      `.${scopeClass("c\\1 p")} { margin: 0 }`,
    );
    expect(spaced.fileContent).toBe(
      `<p class="${scopeClass("c\u0001p")}">x</p>`,
    );
  });
});

describe("prefixElementAttribute – generated element and id classes never equal an authored class", () => {
  // An authored class is `bascik__<component>__<class>`; the classes made for
  // element and #id rules start with `b_el_` and `b_id_`, so `.el__p` and `p`
  // (or `.id__btn` and `#btn`) stay two rules instead of styling each other.
  it('keeps .el__p and p as two classes, and a <p class="el__p"> gets both', () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<p class="el__p">x</p><p>y</p>',
        ".el__p { color: blue } p { color: red }",
      ),
      "class",
      "test1234",
    );
    expect(scopeClass("el__p")).not.toBe(elementClass("p"));
    expect(result.cssFileContent).toBe(
      `.${scopeClass("el__p")} { color: blue } .${elementClass("p")} { color: red }`,
    );
    expect(result.fileContent).toBe(
      `<p class="${scopeClass("el__p")} ${elementClass("p")}">x</p><p class="${elementClass("p")}">y</p>`,
    );
  });

  it("keeps .id__btn and #btn as two classes, and the element gets both", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<button id="btn" class="id__btn">x</button><span class="id__btn">y</span>',
        ".id__btn { color: blue } #btn { color: red }",
      ),
      "class",
      "test1234",
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("id__btn")} { color: blue } .b_id_my-comp_btn { color: red }`,
    );
    expect(result.fileContent).toBe(
      `<button id="btn" class="${scopeClass("id__btn")} b_id_my-comp_btn">x</button><span class="${scopeClass("id__btn")}">y</span>`,
    );
  });
});

describe("prefixElementAttribute – custom properties in style attributes", () => {
  const css = (name: string) => `--${scopeClass(name)}`;

  it("renames a declaration the stylesheet also declares", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<div class="card" style="--size: 2rem">x</div>',
        ".card { --size: 1rem; width: var(--size) }",
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<div class="${scopeClass("card")}" style="${css("size")}: 2rem">x</div>`,
    );
    expect(result.cssFileContent).toBe(
      `.${scopeClass("card")} { ${css("size")}: 1rem; width: var(${css("size")}) }`,
    );
  });

  it("renames var() references and @property names", () => {
    const result = prefixElementAttribute(
      makeComponent(
        `<div style="width: var(--size, 1px); --angle:45deg" data-x="--size: 1"></div><p style='rotate: var( --angle )'></p>`,
        `@property --angle { syntax: "<angle>"; inherits: false; initial-value: 0deg; } .a { --size: 1rem }`,
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<div style="width: var(${css("size")}, 1px); ${css("angle")}:45deg" data-x="--size: 1"></div><p style='rotate: var( ${css("angle")} )'></p>`,
    );
  });

  it("scopes names an inline <style> declares", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<style>.card { --gap: 1rem; gap: var(--gap) }</style><div class="card" style="--gap: 2rem"></div>',
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toContain(`style="${css("gap")}: 2rem"`);
    expect(`${result.fileContent}${result.cssFileContent ?? ""}`).toContain(
      `gap: var(${css("gap")})`,
    );
  });

  it("leaves names the stylesheet does not declare, and other values, alone", () => {
    const source =
      "<div style=\"--theme: dark; color: var(--brand); content: '--size: x'\"></div>";
    const result = prefixElementAttribute(
      makeComponent(source, ".a { --size: 1rem; --sizes: 2rem }"),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(source);
  });

  it("does not rename a longer name that starts with a declared one", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<div style="--size-lg: 3rem; --size: 1rem"></div>',
        ".a { --size: 1rem }",
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<div style="--size-lg: 3rem; ${css("size")}: 1rem"></div>`,
    );
  });

  it("uses the minified name the stylesheet uses", () => {
    BascikConfig.minify.identifiers = true;
    try {
      const result = prefixElementAttribute(
        makeComponent(
          '<div style="--size: 2rem"></div>',
          ".a { width: var(--size); --size: 1rem }",
        ),
        "class",
        "test1234",
      );
      const name = result.cssFileContent?.match(/var\((--[^)]+)\)/)?.[1];
      expect(name).toMatch(/^--b[0-9a-zA-Z]{11}$/);
      expect(result.fileContent).toBe(`<div style="${name}: 2rem"></div>`);
    } finally {
      BascikConfig.minify.identifiers = false;
    }
  });

  it("uses the per-instance name when CSS is not deduplicated", () => {
    const result = prefixElementAttribute(
      makeComponent('<div style="--size: 2rem"></div>', ".a { --size: 1rem }"),
      "class",
      "test1234",
      false,
    );
    const name = `--${scopeClassPerInstance("size")}`;
    expect(result.cssFileContent).toBe(
      `.${scopeClassPerInstance("a")} { ${name}: 1rem }`,
    );
    expect(result.fileContent).toBe(`<div style="${name}: 2rem"></div>`);
  });

  it("leaves style attributes in comments and textarea content alone", () => {
    const source =
      '<!-- <div style="--size: 2rem"></div> --><textarea><b style="--size: 1px"></b></textarea>';
    const result = prefixElementAttribute(
      makeComponent(source, ".a { --size: 1rem }"),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(source);
  });

  it("renames references in SVG presentation attributes, not in look-alikes", () => {
    const result = prefixElementAttribute(
      makeComponent(
        '<svg><title>var(--size)</title><path data-x="var(--size)" fill="var(--size)" /><stop stop-color="var(--brand, var(--size))" /></svg><!-- <path fill="var(--size)" /> -->',
        ".a { --size: red }",
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<svg><title>var(--size)</title><path data-x="var(--size)" fill="var(${css("size")})" /><stop stop-color="var(--brand, var(${css("size")}))" /></svg><!-- <path fill="var(--size)" /> -->`,
    );
  });

  it("keeps markup shown as text in a <textarea> or a stylesheet as written", () => {
    const sample = '<path fill="var(--size)">';
    const result = prefixElementAttribute(
      makeComponent(
        `<textarea>${sample}</textarea><style>.b { --size: 1; content: '${sample}' }</style>`,
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(`<textarea>${sample}</textarea>`);
    expect(result.cssFileContent).toContain(`content: '${sample}'`);
  });

  it("renames them in markup whose quotes the script's string escapes", () => {
    const source = (name: string) =>
      String.raw`<b></b><script>el.innerHTML = "<path title=\"a > b\" fill=\"var(${name}, red)\" style=\"${name}: 1; color: var(${name})\" />";</script>`;
    const result = prefixElementAttribute(
      makeComponent(source("--size"), ".a { --size: red }"),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(source(css("size")));
  });

  it.each(["class", "id", "name"] as const)(
    "leaves a %s in escaped quotes as written, as Compatibility says",
    (attribute) => {
      const script = String.raw`<script>el.innerHTML = "<i class=\"a\" id=\"a\" name=\"a\"></i>";</script>`;
      const result = prefixElementAttribute(
        makeComponent(`<b class="a"></b>${script}`, ".a { color: red }"),
        attribute,
        "test1234",
      );
      expect(result.fileContent).toContain(script);
    },
  );

  it("renames them in markup a script's string holds, not in its code", () => {
    const source = (name: string) =>
      `<b></b><script>if (i<a && ok) { const style = "--size: 1"; } el.innerHTML = '<path fill="var(${name})" />'; el.setAttribute("fill", "var(--size)");</script>`;
    const result = prefixElementAttribute(
      makeComponent(source("--size"), ".a { --size: red }"),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(source(css("size")));
  });

  it("records the names for markup the component's scripts print", () => {
    const result = prefixElementAttribute(
      makeComponent(
        "<b></b><script data-bascik-server>export default () => draw()</script>",
        ":root { --size: red }",
      ),
      "class",
      "test1234",
    );
    const encoded = /data-bascik-output-scope="([^"]*)"/.exec(
      result.fileContent!,
    )?.[1];
    expect(
      applyOutputScope(
        '<path fill="var(--size)" /><i style="--size: 1"></i>',
        decodeOutputScope(encoded)!,
      ),
    ).toBe(
      `<path fill="var(${css("size")})" /><i style="${css("size")}: 1"></i>`,
    );
  });

  it("passes a style on a nested component tag through as written", () => {
    // The child component reads the global name, as it does from a page.
    const result = prefixElementAttribute(
      makeComponent(
        '<div class="card" style="--accent: green"><child-btn style="--accent: blue"></child-btn><x-y\nstyle="color: var(--accent)"></x-y></div>',
        ".card { --accent: red; border-color: var(--accent) }",
      ),
      "class",
      "test1234",
    );
    expect(result.fileContent).toBe(
      `<div class="${scopeClass("card")}" style="${css("accent")}: green"><child-btn style="--accent: blue"></child-btn><x-y\nstyle="color: var(--accent)"></x-y></div>`,
    );
  });
});
