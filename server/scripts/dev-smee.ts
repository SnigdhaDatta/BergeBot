import SmeeClient from "smee-client";

const webhookProxyUrl = Bun.env.WEBHOOK_PROXY_URL;
const webhookTarget = Bun.env.WEBHOOK_TARGET ?? "http://localhost:3000/webhook";

if (!webhookProxyUrl) {
  throw new Error("WEBHOOK_PROXY_URL is required (see server/.env.example)");
}

const smee = new SmeeClient({
  source: webhookProxyUrl,
  target: webhookTarget,
  logger: console,
});

const events = smee.start();

// Stop forwarding events
// events.close()
