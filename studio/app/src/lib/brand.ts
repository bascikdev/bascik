// The brand the interface draws (`/api/theme/theme.json`, src/theme.ts
// states its rules): read once, shared by the header and the panel, so
// both draw the same theme. Null when the studio's server does not answer:
// the default brand stays and the canvas says the server is down.
// The shape is the server's own (src/theme.ts), imported as a type only,
// so the two never drift apart and nothing of the server is bundled.
import type { Brand, Link } from "../../../src/theme.ts";

export type { Brand, Link };

let read: Promise<Brand | null> | null = null;

export function brand(): Promise<Brand | null> {
  read ??= fetch("/api/theme/theme.json")
    .then((response) =>
      response.ok ? (response.json() as Promise<Brand>) : null,
    )
    .catch(() => null);
  return read;
}
