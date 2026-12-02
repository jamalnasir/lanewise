// The built client (dist/) against a fake fetch: auth, arguments, retries, idempotency, errors,
// downloads and webhook signatures. Run: npm run build && npm test
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

import { API_VERSION, InternalServerError, Lanewise, NotFoundError, RateLimitError, ValidationError, webhooks } from "../dist/index.js";

function fake(...responses) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    const r = responses.shift();
    return typeof r === "function" ? r() : r;
  };
  return { fetch, calls };
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Lanewise-Request-Id": "req1", ...headers } });

function client(f, extra = {}) {
  const slept = [];
  const c = new Lanewise({ apiKey: "lw_test_abc", baseUrl: "https://api.example.test/", fetch: f.fetch, sleep: async (ms) => slept.push(ms), ...extra });
  return { c, slept };
}

test("lists with the key and only the query given", async () => {
  const f = fake(json({ items: [{ number: "SL-1" }], total: 1 }));
  const { c } = client(f);
  const page = await c.shipments.listShipments({ limit: 5, unassigned: true, customer_id: undefined });
  assert.equal(page.items[0].number, "SL-1");
  const { url, headers, method } = f.calls[0];
  assert.equal(method, "GET");
  assert.equal(url.pathname, "/v1/shipments");
  assert.deepEqual(Object.fromEntries(url.searchParams), { limit: "5", unassigned: "true" });
  assert.equal(headers.Authorization, "Bearer lw_test_abc");
  assert.match(headers["User-Agent"], /^lanewise-node\//);
  assert.equal(headers["Lanewise-Version"], API_VERSION);
  assert.equal(c.testMode, true);
});

test("encodes path parameters", async () => {
  const f = fake(json({}));
  const { c } = client(f);
  await c.shipments.getShipment("a/b c");
  assert.equal(f.calls[0].url.pathname, "/v1/shipments/a%2Fb%20c");
});

test("a label purchase keeps one Idempotency-Key across retries", async () => {
  const f = fake(new Response(null, { status: 503 }), json({ tracking_number: "1Z" }));
  const { c, slept } = client(f);
  const out = await c.shipments.buyLabel("s1", { carrier: "ups", service_code: "03" });
  assert.equal(out.tracking_number, "1Z");
  assert.equal(slept.length, 1);
  const [first, second] = f.calls;
  assert.deepEqual(JSON.parse(first.body), { carrier: "ups", service_code: "03" });
  assert.ok(first.headers["Idempotency-Key"]);
  assert.equal(second.headers["Idempotency-Key"], first.headers["Idempotency-Key"]);
});

test("your own idempotency key is used", async () => {
  const f = fake(json({}));
  const { c } = client(f);
  await c.shipments.buyLabel("s1", { carrier: "ups", service_code: "03" }, { idempotencyKey: "order-77" });
  assert.equal(f.calls[0].headers["Idempotency-Key"], "order-77");
});

test("429 waits for Retry-After, then gives up with the request ID", async () => {
  const limited = () => json({ detail: "Rate limit reached" }, 429, { "Retry-After": "7", "Lanewise-Request-Id": "req9" });
  const f = fake(limited, limited, limited);
  const { c, slept } = client(f);
  await assert.rejects(c.shipments.listShipments(), (err) => {
    assert.ok(err instanceof RateLimitError);
    assert.equal(err.status, 429);
    assert.equal(err.requestId, "req9");
    return true;
  });
  assert.deepEqual(slept, [7000, 7000]);
  assert.equal(f.calls.length, 3);
});

test("a POST without an idempotency key isn't retried on 5xx", async () => {
  const f = fake(json({ error: { code: "x", message: "down" } }, 503));
  const { c, slept } = client(f);
  await assert.rejects(c.shipments.refreshTracking("s1"), InternalServerError);
  assert.deepEqual(slept, []);
  assert.equal(f.calls.length, 1);
});

test("errors carry code, message and validation details", async () => {
  const f = fake(
    json({ error: { code: "not_found", message: "shipment s1 not found" } }, 404, { "Lanewise-Request-Id": "abc" }),
    json({ detail: [{ loc: ["query", "limit"], msg: "Input should be a valid integer" }] }, 422),
  );
  const { c } = client(f);
  await assert.rejects(c.shipments.getShipment("s1"), (err) => {
    assert.ok(err instanceof NotFoundError);
    assert.deepEqual([err.code, err.detail, err.requestId], ["not_found", "shipment s1 not found", "abc"]);
    return true;
  });
  await assert.rejects(c.shipments.listShipments(), (err) => err instanceof ValidationError && err.detail === "query.limit: Input should be a valid integer");
});

test("network errors on GET are retried, then reported", async () => {
  const boom = () => {
    throw new TypeError("fetch failed");
  };
  const f = fake(boom, boom, boom);
  const { c, slept } = client(f);
  await assert.rejects(c.shipments.listShipments(), /Couldn't reach https:\/\/api.example.test/);
  assert.equal(slept.length, 2);
});

test("downloads give bytes and 204 gives nothing", async () => {
  const f = fake(new Response("%PDF-1.7", { status: 200 }), new Response(null, { status: 204 }));
  const { c } = client(f);
  const pdf = await c.shipments.downloadLabel("s1");
  assert.equal(Buffer.from(pdf).toString(), "%PDF-1.7");
  assert.equal(await c.inbox.deleteTemplate("t1"), undefined);
  assert.equal(f.calls[1].method, "DELETE");
});

test("needs a key", () => {
  const saved = process.env.LANEWISE_KEY;
  delete process.env.LANEWISE_KEY;
  assert.throws(() => new Lanewise(), /LANEWISE_KEY/);
  process.env.LANEWISE_KEY = "lw_live_x";
  assert.equal(new Lanewise().testMode, false);
  if (saved === undefined) delete process.env.LANEWISE_KEY;
  else process.env.LANEWISE_KEY = saved;
});

test("webhook signatures", () => {
  const secret = "whsec_1";
  const body = '{"id":"evt_1","type":"webhook.test"}';
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const header = `t=${t},v1=${sig}`;
  assert.equal(webhooks.constructEvent(body, header, secret).type, "webhook.test");
  assert.equal(webhooks.verify("wrong", header, body), false);
  assert.equal(webhooks.verify(secret, `t=${t - 1000},v1=${sig}`, body), false);
  assert.throws(() => webhooks.constructEvent(body, "garbage", secret), webhooks.SignatureVerificationError);
});
