import { mkdir, open } from "node:fs/promises";

const token = process.env.MANAGE_WEBHOOKS;
if (!token) throw new Error("Set MANAGE_WEBHOOKS to a Printful API token.");

const api = "https://api.printful.com/v2/webhooks";
const callback =
  "https://bascik-shop-production.collin-inbox.workers.dev/api/webhooks/printful";
const headers = {
  Authorization: `Bearer ${token}`,
  "X-PF-Store-Id": "19022802",
  "Content-Type": "application/json",
};
const currentResponse = await fetch(api, {
  headers,
  signal: AbortSignal.timeout(30000),
});
if (!currentResponse.ok)
  throw new Error(
    `Printful webhook read failed: HTTP ${currentResponse.status}`,
  );
const currentBody = await currentResponse.json();
const current = currentBody.result ?? currentBody.data;
if (
  !current ||
  current.default_url ||
  !Array.isArray(current.events) ||
  current.events.length
)
  throw new Error("Printful webhook configuration is not empty; stopped.");

await mkdir(".local", { recursive: true, mode: 0o700 });
const path = ".local/printful-new-webhook.json";
const file = await open(path, "wx", 0o600);
try {
  let response: Response;
  try {
    response = await fetch(api, {
      method: "POST",
      headers,
      body: JSON.stringify({
        default_url: callback,
        events: [
          "shipment_sent",
          "shipment_returned",
          "shipment_canceled",
          "order_updated",
          "order_failed",
          "order_canceled",
          "order_put_hold",
          "order_remove_hold",
        ].map((type) => ({ type })),
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (error) {
    throw new Error(
      `Printful webhook creation outcome is unknown. Do not retry; inspect ${path} and the provider configuration.`,
      { cause: error },
    );
  }
  const text = await response.text();
  await file.writeFile(text);
  await file.sync();
  if (!response.ok)
    throw new Error(
      `Printful webhook creation failed: HTTP ${response.status}. Response saved in ${path}; inspect before retrying.`,
    );
  const body = JSON.parse(text);
  const webhook = body.result ?? body.data;
  if (
    webhook?.default_url !== callback ||
    typeof webhook.secret_key !== "string" ||
    !/^(?:[a-f0-9]{2}){32,}$/i.test(webhook.secret_key) ||
    typeof webhook.public_key !== "string" ||
    !webhook.public_key
  )
    throw new Error(
      `Printful response is missing expected credentials or callback. Inspect ${path}; do not retry.`,
    );
  console.log(
    `Printful webhook created. Credentials saved privately in ${path}.`,
  );
} finally {
  await file.close();
}
