/**
 * The keys that zoom, with Ctrl or Cmd held: in the studio they zoom the
 * canvas, never the browser's page. `=` and `+` zoom in, `-` and `_` out,
 * `0` back to 100%, as a browser's own page zoom does.
 */
export function zoomKey(key: string): "in" | "out" | "reset" | null {
  if (key === "=" || key === "+") return "in";
  if (key === "-" || key === "_") return "out";
  if (key === "0") return "reset";
  return null;
}
