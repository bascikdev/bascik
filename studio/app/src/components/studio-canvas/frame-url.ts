/**
 * The address a frame loads its page from: the frame origin the studio was
 * started with (`bascik-studio --frame-origin`, src/hosting.ts), with
 * `{n}` replaced by the frame's number, and the page's route. By default
 * that is `http://f{n}.localhost:4801`, so frame `f3` loads
 * `http://f3.localhost:4801/about`: each page holds a live-reload
 * connection open, and a browser allows 6 HTTP/1.1 connections per host and
 * port, so with every frame on one name a frame added after 6 others never
 * got its page. Every `*.localhost` name is this computer (RFC 6761). A
 * pattern without `{n}` puts every frame on one origin (fine over HTTP/2,
 * which a reverse proxy usually speaks).
 */
export function frameUrl(
  frame: { id: string; route: string },
  frameOrigin: string,
): URL {
  return new URL(frame.route, frameOrigin.replace("{n}", frame.id.slice(1)));
}
