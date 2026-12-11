/**
 * The address a frame loads its page from: the project's dev server under
 * a name of the frame's own, `http://f3.localhost:4801/about`. Each page
 * holds a live-reload connection open, and a browser allows 6 HTTP/1.1
 * connections per host and port: with every frame on `localhost`, a frame
 * added after 6 others never got its page. Every `*.localhost` name is this
 * computer (browsers resolve it themselves, RFC 6761, and Bascik's dev
 * server accepts it), so each frame has its own 6. A project address that
 * is not `localhost` is used as it is.
 */
export function frameUrl(
  frame: { id: string; route: string },
  base: string,
): URL {
  const url = new URL(frame.route, base);
  if (url.hostname === "localhost") url.hostname = `${frame.id}.localhost`;
  return url;
}
