# How-to Overview

Each how-to guide solves one task on a real Bascik site, from rendering Markdown to serving a strict Content Security Policy. Pick the task you have, follow the steps, and copy the working example.

## Build and Content

- [Markdown](/how-to/markdown): render Markdown files and front matter at build time.
- [Build Scripts with Page Context](/how-to/page-aware-scripts): generate canonical URLs, Open Graph tags, and sidebars that depend on the current page.
- [Templating](/how-to/templating): loops, conditionals, and data in vanilla HTML with build-time scripts.
- [Optimizing Images](/how-to/optimizing-images): responsive WebP, `srcset`, and layout-stable image markup.

## Interactivity and Style

- [Interactivity](/how-to/interactivity): patterns from no code at all to fetch calls and storage.
- [Theming](/how-to/theming): design tokens, light and dark themes, and a theme toggle.
- [Surfaces, Spacing & Motion](/how-to/surfaces-spacing-motion): surface layers, text strengths, line length, spacing, and panels that open without a jump.
- [JavaScript Libraries](/libraries): use CDN-delivered or bundled libraries alongside Bascik.
- [Third-Party Web Components](/how-to/third-party-web-components): load a custom element from npm.
- [Bundling npm Packages](/how-to/bundling-npm-packages): run any bundler in Bascik's lifecycle pipeline.

## Production

- [Asset Fingerprinting](/how-to/asset-fingerprinting): content-hash asset filenames for long-lived CDN caching.
- [Content Security Policy](/how-to/content-security-policy): serve a strict CSP with no `'unsafe-inline'`.
- [Sitemap Dates from Git](/how-to/sitemap-dates): give each page in `sitemap.xml` the day its Markdown file last changed.

## Teams and Migration

- [Sharing Components](/how-to/sharing-components): copy components between projects.
- [Publishing Components](/how-to/publishing-components): distribute components as npm packages.
- [Monorepos](/how-to/monorepos): several sites with shared components in one repository.
- [Migrating with Coding Agents](/how-to/agent-migration): move an existing site to Bascik with an agent.

## Next Steps

New to Bascik? Start with [Getting Started](/getting-started). Looking for a working component to copy? See [Example Components](/example-components).
