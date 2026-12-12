/**
 * Signed links. A token is `<subscriber id>.<HMAC-SHA-256 of "<purpose>:<id>">`, so nothing is stored for it
 * and a confirm link cannot be used to unsubscribe. A token stops working when its subscriber row is deleted.
 */
export type Purpose = "confirm" | "unsubscribe";

const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function mac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64url(
    await crypto.subtle.sign("HMAC", key, encoder.encode(message)),
  );
}

/** Compares in time that depends only on the length, so a wrong token leaks nothing about the right one. */
export function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index++)
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return difference === 0;
}

export async function signToken(
  secret: string,
  purpose: Purpose,
  id: string,
): Promise<string> {
  return `${id}.${await mac(secret, `${purpose}:${id}`)}`;
}

/** The subscriber id a token names, or null when the token is malformed or was not signed by us. */
export async function readToken(
  secret: string,
  purpose: Purpose,
  token: string,
): Promise<string | null> {
  const match = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const expected = await mac(secret, `${purpose}:${match[1]}`);
  return sameText(expected, match[2]) ? match[1] : null;
}
