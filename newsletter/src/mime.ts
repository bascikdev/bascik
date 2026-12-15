/**
 * Builds the RFC 5322 message Gmail sends: a text part and an HTML part, both UTF-8 in base64, so no line is
 * too long and no character needs escaping.
 */
export interface Mail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Extra headers, such as List-Unsubscribe. */
  headers?: Record<string, string>;
}

const encoder = new TextEncoder();

export function base64(text: string): string {
  const bytes = encoder.encode(text);
  let binary = "";
  // In chunks: String.fromCharCode(...bytes) overflows the stack on a long issue.
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

const wrap = (value: string): string => value.replace(/.{76}/g, "$&\r\n");

/** A header value on one line: a CR or LF in a subject must never start a new header. */
const oneLine = (value: string): string =>
  value.replace(/[\r\n]+/g, " ").trim();

/** RFC 2047: a non-ASCII header value as UTF-8 base64 words of at most 75 characters. */
export function encodeHeaderText(value: string): string {
  const text = oneLine(value);
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = "";
  for (const character of text) {
    // 36 bytes become 48 base64 characters: with "=?UTF-8?B?", "?=" and "Subject: " the line stays under 76.
    if (encoder.encode(chunk + character).length > 36) {
      words.push(chunk);
      chunk = "";
    }
    chunk += character;
  }
  words.push(chunk);
  return words.map((word) => `=?UTF-8?B?${base64(word)}?=`).join("\r\n ");
}

export function buildMessage(mail: Mail): string {
  const boundary = `bascik-${crypto.randomUUID()}`;
  const headers = [
    `From: ${oneLine(mail.from)}`,
    `To: ${oneLine(mail.to)}`,
    `Subject: ${encodeHeaderText(mail.subject)}`,
    "MIME-Version: 1.0",
    ...Object.entries(mail.headers ?? {}).map(
      ([name, value]) => `${name}: ${oneLine(value)}`,
    ),
    `Content-Type: multipart/alternative;\r\n boundary="${boundary}"`,
  ];
  const part = (type: string, body: string) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap(base64(body))}\r\n`;
  return `${headers.join("\r\n")}\r\n\r\n${part("text/plain", mail.text)}${part("text/html", mail.html)}--${boundary}--\r\n`;
}

/** Gmail's `raw` field: the whole message in base64url. */
export function rawMessage(mail: Mail): string {
  return base64(buildMessage(mail))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
