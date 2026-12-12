# Theme Toggle

A button that switches between light and dark themes and remembers the choice, plus `theme-init`, which applies the saved choice before the first paint. Without a saved choice, the operating system setting applies.

[Source on GitHub](https://github.com/bascikdev/bascik/tree/main/examples/components/theme-toggle)

## Usage

Put `<theme-init />` in the `<head>` of every page, usually through a shared head component, and `<theme-toggle />` wherever the button belongs. Both need the `color-scheme` rules from a token stylesheet; see [Theming](/how-to/theming).

<!-- demo:usage -->

```html
<theme-toggle />
```

<!-- example:demo -->

The button above switches only the preview theme. It stores the choice under `theme-demo`, separate from the docs site's `theme` setting.

## theme-init

<!-- example:file components/theme-init/theme-init.html -->

## How It Works

- `theme-init` runs synchronously in `<head>`, before the body renders, and sets `data-theme` on `<html>` from `localStorage`. Bascik keeps a component's script in `<head>` when the component is used there, so there is no flash of the wrong theme.
- On a normal site, the token stylesheet reads `data-theme` from `<html>`, so switching the attribute recolors the whole page. In this preview, the toggle instead changes the preview's `data-demo-theme` and stores the choice under `theme-demo`.
- The button is a 44px icon button named for what it does: "Switch to dark theme" with a moon icon in light theme, "Switch to light theme" with a sun icon in dark theme. The name changes with the theme, so the button has no `aria-pressed`; `data-current` holds the theme now showing, for the icon. The icons are inline SVG drawn in `currentColor`.
- It is `hidden` until its script runs, since it does nothing without one. The component's own `display: inline-flex` would override the `hidden` attribute, so a `.toggle[hidden]` rule restates `display: none`.
- Inside a container query container at least 15rem wide, such as the open menu of the [Site Header](/example-components/site-header), it becomes a full-width row that also shows `Dark` or `Light`, the theme it switches to. Elsewhere it shows only the icon.
- After each change it dispatches a bubbling `theme-change` event, so other components can react without reaching into this one.

## Adapt It

- For a three-way system, light, and dark choice, use a `<select>` and remove the stored value for "system". See [Theming](/how-to/theming#three-way-switch).
