/** Said when a change to the site is saved, with when it was asked for. */
export const SAVED = "studio:saved";

/**
 * `fetch`, for a request that saves a change to the site: every way the studio
 * has of writing a file goes through it, so what waits for a saved change (Undo
 * by its key, after words that were not) hears of each.
 */
export async function sendChange(
  url: string,
  init: RequestInit,
): Promise<Response> {
  const asked = performance.now();
  const response = await fetch(url, init);
  if (response.ok)
    document.dispatchEvent(new CustomEvent(SAVED, { detail: asked }));
  return response;
}
