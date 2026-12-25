import { getLiveReloadScript } from "./live-reload.ts";

/**
 * boot-page.ts: In-memory dev-server boot page.
 *
 * Shown while the initial transpile/build is in progress. The page
 * connects to the live-reload endpoint and reloads automatically once
 * the build completes or when the user focuses the tab. The message is a
 * status message in the page's <main>, and the spinner stops for visitors
 * who ask for reduced motion.
 * Its empty icon keeps the browser from asking for /favicon.ico, which would log a 404 while the site builds.
 * Only live reload is injected here, never devScripts: tools need a compiled page.
 *
 * With `failed` it answers for a page that has never built: it says so, without the spinner, behind the
 * error overlay that live reload opens.
 */

export const getBootPageHtml = (
  liveReloadUrl = "/bascik-live-reload?boot=1",
  failed = false,
): Buffer => {
  const message = failed ? "This page did not build" : "Building site\u2026";
  return Buffer.from(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${message}</title>
<link rel="icon" href="data:,">
<style>
body{display:flex;align-items:center;justify-content:center;height:100vh;margin:0;
font-family:system-ui,sans-serif;background:#0f0f0f;color:#ccc}
.box{text-align:center}
.spinner{width:36px;height:36px;border:3px solid #333;border-top-color:#888;
border-radius:50%;animation:spin .7s linear infinite;margin:0 auto 1rem}
@keyframes spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.spinner{animation:none}}
p{margin:0;font-size:.875rem;opacity:.5}
</style>
</head>
<body>
<main class="box">
  ${failed ? "" : `<div class="spinner"></div>`}
  <p role="status">${message}</p>
</main>
${getLiveReloadScript(liveReloadUrl)}
</body>
</html>`);
};

export const BOOT_PAGE_HTML = getBootPageHtml();
