// `yarn newsletter:dev`: the service on http://127.0.0.1:8791 with a made-up Gmail on :8792, running the
// every-minute job every five seconds so a queued issue goes out while you watch.
// Run `yarn newsletter:build` first, and open the docs with NEWSLETTER_API_URL=http://127.0.0.1:8791.
import { LOCAL, startLocal } from "./local.ts";

const port = Number(process.env.NEWSLETTER_PORT ?? 8791);
const service = await startLocal({
  port,
  gmailPort: Number(process.env.NEWSLETTER_GMAIL_PORT ?? port + 1),
  siteOrigin: process.env.NEWSLETTER_SITE_ORIGIN,
});
const timer = setInterval(() => service.tick().catch(console.error), 5000);
console.log(`Newsletter service: ${service.origin}`);
console.log(`Made-up Gmail:      ${service.gmail.origin}/messages`);
console.log(`Admin token:        ${LOCAL.adminToken}`);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, async () => {
    clearInterval(timer);
    await service.close();
    process.exit(0);
  });
