# Select Field

A labeled native `<select>` that draws its own arrow. The browser's arrow ignores padding and sits against the right border; this one is a chevron set in by the same padding as the text. A long option ends in an ellipsis instead of widening the field.

[Source on GitHub](https://github.com/bascikdev/bascik/tree/main/examples/components/select-field)

## Usage

`label` is the text above the select and `name` is the key its value is submitted under. The default slot holds the `<option>` elements. Pass `data-bascik-prop-disabled="disabled"` to turn the select off.

<!-- demo:usage -->

```html
<select-field data-bascik-prop-label="Format" data-bascik-prop-name="format">
  <option value="hardcover">Hardcover</option>
  <option value="paperback">Paperback</option>
  <option value="audiobook">Audiobook, unabridged, read by the author</option>
</select-field>
```

<!-- example:demo -->

## How It Works

- `appearance: none` removes the browser's arrow and keeps everything else native: the keyboard, the option list, and the phone's picker.
- The chevron is a `background-image` placed `0.75rem` from the right edge, the same as the padding on the left. The right padding is `2.5rem`: the chevron's `1rem` with `0.75rem` on each side, so the text never runs under it.
- The image comes from a `--select-chevron` token in the global stylesheet. A data URI cannot read `currentColor`, a custom property, or `light-dark()`, so the token is declared once per theme, each time stroked in that theme's text color.
- `min-width: 0`, `max-width: 100%`, and `text-overflow: ellipsis` keep a long option inside the field's container.
- The label and the select are paired with `for="select"` and `id="select"`. Bascik rewrites both per instance, so two fields on a page never share an ID.
- `data-bascik-attr-name="name"` writes the `name` prop as given, because the server reads that key. See [Component Best Practices](/component-best-practices#name-form-controls-and-groups).
- The border uses `--color-muted`, which has at least 3:1 contrast against the page in both themes. A disabled select has a gray fill, muted text, and a dashed border, so an enabled one never looks off.

The starter site's stylesheet declares the token three times: on `:root`, in the dark media query for visitors with no saved choice, and on the saved dark choice.

<!-- example:file starter-site/src/pages/css/styles.css -->

## Adapt It

- Change the stroke color in each `--select-chevron` when you change `--color-text`.
- For a right-to-left page, move the chevron to the left: swap the left and right padding and use `background-position: left 0.75rem center`.
- To preselect a choice, put `selected` on that `<option>`.
