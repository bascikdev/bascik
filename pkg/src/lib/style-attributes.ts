/**
 * @module style-attributes
 *
 * The attributes whose value a browser reads as CSS: `style` on any element,
 * and the SVG presentation attributes (`fill`, `stop-color`, ...) on SVG
 * elements. A component's custom properties are renamed in its stylesheet, so
 * the names these values use are renamed with them; text in any other
 * attribute (`title="var(--x)"`) is text.
 *
 * Portable: output-scope.ts runs in a Worker, so no `node:*` imports here.
 */
import { scanWholeAttributes } from "./component-attribute-scan.ts";

/**
 * SVG 2, "Presentation attributes" (https://www.w3.org/TR/SVG2/styling.html),
 * the SVG 1.1 ones browsers still read, and the two other names of
 * `transform`. SVG animation values (`<set to="var(--x)">`) are not here:
 * browsers do not resolve `var()` in them.
 */
const PRESENTATION_ATTRIBUTES = new Set(
  (
    "alignment-baseline baseline-shift clip clip-path clip-rule color " +
    "color-interpolation color-interpolation-filters color-rendering cursor " +
    "cx cy d direction display dominant-baseline fill fill-opacity fill-rule " +
    "filter flood-color flood-opacity font-family font-size font-size-adjust " +
    "font-stretch font-style font-variant font-weight " +
    "glyph-orientation-horizontal glyph-orientation-vertical " +
    "gradienttransform height image-rendering letter-spacing lighting-color " +
    "marker-end marker-mid marker-start mask mask-type opacity overflow " +
    "paint-order patterntransform pointer-events r rx ry shape-rendering " +
    "stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset " +
    "stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity " +
    "stroke-width text-anchor text-decoration text-overflow text-rendering " +
    "transform transform-origin unicode-bidi vector-effect visibility " +
    "white-space width word-spacing writing-mode x y"
  ).split(" "),
);

/** The elements of SVG 2 and its filter, mask and animation modules, lowercased. */
const SVG_ELEMENTS = new Set(
  (
    "a animate animatemotion animatetransform circle clippath defs desc " +
    "ellipse feblend fecolormatrix fecomponenttransfer fecomposite " +
    "feconvolvematrix fediffuselighting fedisplacementmap fedistantlight " +
    "fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur " +
    "feimage femerge femergenode femorphology feoffset fepointlight " +
    "fespecularlighting fespotlight fetile feturbulence filter foreignobject " +
    "g image line lineargradient marker mask metadata mpath path pattern " +
    "polygon polyline radialgradient rect set stop svg switch symbol text " +
    "textpath tspan use view"
  ).split(" "),
);

export const isPresentationAttribute = (name: string): boolean =>
  PRESENTATION_ATTRIBUTES.has(name.toLowerCase());

/**
 * What a style value may hold: an escape, a string or a `url()` argument
 * (all kept as written), a `var(--name)` reference, or a `--name:`
 * declaration. Every alternative consumes what it scans, so the pass is
 * linear on a value a visitor wrote.
 */
const CUSTOM_PROPERTY_IN_VALUE =
  /\\[\s\S]|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|url\((?!\s*["'])[^)]*|(var\(\s*)--(\w[\w-]*)(?=\s*[,)])|(?<![\w\u0080-\uffff\\-])--(\w[\w-]*)(?=\s*:)/gi;

/**
 * Rename custom properties in one style value: `--name:` declarations and
 * `var(--name)` references. `scoped` maps each name the component's
 * stylesheets declare (without `--`) to its scoped name; any other name is
 * global and stays as written.
 */
export const scopeCustomPropertiesInStyleValue = (
  value: string,
  scoped: Readonly<Record<string, string>>,
): string => {
  if (!value.includes("--")) return value;
  return value.replace(
    CUSTOM_PROPERTY_IN_VALUE,
    (match, reference?: string, used?: string, declared?: string) => {
      const name = used ?? declared;
      return name !== undefined && Object.hasOwn(scoped, name)
        ? `${reference ?? ""}--${scoped[name]}`
        : match;
    },
  );
};

/**
 * Rename custom properties in the attributes of one opening tag that hold
 * CSS. A custom element tag, such as a nested component, keeps its values as
 * written: it reads the global name, as it does on a page.
 */
export const scopeCustomPropertiesInTag = (
  tag: string,
  scoped: Readonly<Record<string, string>>,
): string => {
  if (!tag.includes("--")) return tag;
  const tagName = /^<([a-zA-Z0-9-]+)/.exec(tag)?.[1].toLowerCase();
  if (tagName === undefined || tagName.includes("-")) return tag;
  const isSvg = SVG_ELEMENTS.has(tagName);
  let result = "";
  let cursor = 0;
  // In a script's string the quotes can be escaped (`"<g fill=\"...\">"`). The
  // scan reads them as quotes; the offsets stay those of `tag`.
  const quotes = tag.replace(/\\(?=["'])/g, " ");
  for (const { name, valueStart, valueEnd } of scanWholeAttributes(quotes)) {
    if (valueStart === -1) continue;
    if (
      name.toLowerCase() !== "style" &&
      !(isSvg && isPresentationAttribute(name))
    )
      continue;
    result +=
      tag.slice(cursor, valueStart) +
      scopeCustomPropertiesInStyleValue(
        tag.slice(valueStart, valueEnd),
        scoped,
      );
    cursor = valueEnd;
  }
  return result + tag.slice(cursor);
};

// A noncharacter, which no HTML document may contain.
const HELD = "\uFDD0";

/**
 * A prop bound to a presentation attribute (`data-bascik-attr-fill="tint"`)
 * is the page's value, so its `var(--tint)` means the page's `--tint`, not a
 * property of the same name in the component. The build fills it in before
 * the component's names are scoped, so its references are held until after;
 * a request render fills it in afterwards and needs neither step.
 */
export const holdBoundReferences = (
  targetName: string,
  value: string,
): string =>
  isPresentationAttribute(targetName)
    ? value.replace(/(var\(\s*)--/gi, `$1${HELD}--`)
    : value;

export const releaseBoundReferences = (html: string): string =>
  html.replaceAll(`${HELD}--`, "--");
