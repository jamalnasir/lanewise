# @lanewise/sdk (Node.js)

```ts
import { Lanewise, NotFoundError } from "@lanewise/sdk";

const lanewise = new Lanewise(); // LANEWISE_KEY, and LANEWISE_BASE_URL for your Lanewise API

const page = await lanewise.shipments.listShipments({ limit: 5 });
for (const s of page.items) console.log(s.number, s.status);

const { quotes } = await lanewise.shipments.shipmentRates(shipmentId);
const quote = quotes.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
const shipment = await lanewise.shipments.buyLabel(shipmentId, {
  carrier: quote.carrier,
  carrier_account_id: quote.carrier_account_id,
  service_code: quote.service_code,
}); // an Idempotency-Key is added for you

try {
  await lanewise.shipments.getShipment("missing");
} catch (err) {
  if (err instanceof NotFoundError) console.log(err.code, err.detail, err.requestId);
}
```

- **Organization:** every area of the API is a property of the client, such as `lanewise.shipments`, `lanewise.fleet` and `lanewise.crm`. Each endpoint is a camelCase method.
- **Arguments:** path parameters first, then the JSON body, then query parameters, and finally per-call options (`idempotencyKey`, `signal`, `timeoutMs`, `maxRetries`).
- **Types:** request bodies, query parameters and responses are typed from the OpenAPI schema.
- **Responses:** file downloads return an `ArrayBuffer`.
- **Webhooks:** `webhooks.constructEvent(rawBody, signatureHeader, secret)` checks the signature and returns the event.

Needs Node.js 20.3 or newer, which has built-in `fetch` and `AbortSignal.any`.
