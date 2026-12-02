import { FlaskConical, KeyRound, Radio, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

import { CodeBlock } from "@/components/docs/CodeBlock";
import { API_BASE, DocsShell, type NavGroup } from "@/components/docs/DocsShell";
import reference from "@/lib/api-reference.json";

export const metadata = { title: "Developers" };

const NAV: NavGroup[] = [
  {
    title: "Getting started",
    items: [
      { href: "#overview", label: "Overview" },
      { href: "#quickstart", label: "Quickstart" },
    ],
  },
  {
    title: "Using the API",
    items: [
      { href: "#authentication", label: "Authentication" },
      { href: "#test-mode", label: "Test and live keys" },
      { href: "#rate-limits", label: "Rate limits" },
      { href: "#errors", label: "Errors" },
      { href: "#idempotency", label: "Idempotency" },
      { href: "#pagination", label: "Pagination" },
    ],
  },
  {
    title: "Events",
    items: [
      { href: "#webhooks", label: "Webhooks" },
      { href: "#verifying", label: "Verifying signatures" },
      { href: "#topics", label: "Event types" },
    ],
  },
  {
    title: "Reference",
    items: [
      {
        href: "/developers/reference",
        label: "All endpoints",
        badge: String(reference.endpoints.length),
      },
    ],
  },
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20 border-t border-line pt-10 pb-4 first:border-0 first:pt-0">
      <h2 className="text-[22px] font-semibold tracking-[-0.015em]">{title}</h2>
      <div className="mt-3 max-w-[760px] text-[14.5px] leading-[1.7] text-ink-2 [&>p]:mt-3">{children}</div>
    </section>
  );
}

const C = ({ children }: { children: ReactNode }) => (
  <code className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink">{children}</code>
);

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="my-4 overflow-hidden rounded-2xl border border-line">
      <table className="w-full text-left text-[13.5px]">
        <thead>
          <tr className="bg-panel text-[12px] text-muted">
            {head.map((h) => (
              <th key={h} className="px-4 py-2.5 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line align-top">
              {r.map((c, j) => (
                <td key={j} className="px-4 py-2.5">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const card = "rounded-2xl border border-line p-4";

export default function DevelopersGuide() {
  const base = API_BASE;
  return (
    <DocsShell current="guide" nav={NAV}>
      <div className="mb-10">
        <p className="eyebrow text-brand">Lanewise API · v1</p>
        <h1 className="mt-2 text-[40px] leading-[1.1] font-light tracking-[-0.025em]">Build on Lanewise</h1>
        <p className="mt-3 max-w-[680px] text-[16px] leading-relaxed text-muted">
          Create shipments, compare carrier rates, buy labels and follow every delivery from your own systems, with the same API the Lanewise app
          uses.
        </p>
        <div className="mt-7 grid max-w-[900px] gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[
            {
              icon: <KeyRound size={17} />,
              title: "API keys",
              text: "Read only, or read and write. Never admin.",
            },
            {
              icon: <FlaskConical size={17} />,
              title: "Test mode",
              text: "Test keys only reach carrier sandboxes.",
            },
            {
              icon: <ShieldCheck size={17} />,
              title: "Safe retries",
              text: "Idempotency keys on label purchases.",
            },
            {
              icon: <Radio size={17} />,
              title: "Webhooks",
              text: "Signed events, retried for about a day.",
            },
          ].map((f) => (
            <div key={f.title} className={card}>
              <span className="grid size-8 place-items-center rounded-lg bg-brand-50 text-brand">{f.icon}</span>
              <p className="mt-3 text-[14px] font-medium">{f.title}</p>
              <p className="mt-0.5 text-[12.5px] leading-snug text-muted">{f.text}</p>
            </div>
          ))}
        </div>
      </div>

      <Section id="overview" title="Overview">
        <p>
          The API is JSON over HTTPS. Every endpoint lives under <C>/v1</C> on the base URL below, and every request is made for one company: the
          company the key belongs to.
        </p>
        <CodeBlock lang="Base URL" code={base} />
        <p>
          Amounts are decimal strings (<C>&quot;12.50&quot;</C>) so they never lose a cent, and times are ISO 8601 in UTC. The{" "}
          <a href="/developers/reference" className="text-brand hover:underline">
            API reference
          </a>{" "}
          lists every endpoint a key can call.
        </p>
      </Section>

      <Section id="quickstart" title="Quickstart">
        <p>
          <strong className="font-medium text-ink">1. Create a test key.</strong> An owner or admin opens{" "}
          <strong className="font-medium text-ink">Settings › Developers</strong>, clicks Create key and picks <em>Test</em> and{" "}
          <em>Read and write</em>. The key starts with <C>lw_test_</C> and is shown once.
        </p>
        <p>
          <strong className="font-medium text-ink">2. Make a first call.</strong> List your five most recent shipments:
        </p>
        <CodeBlock
          lang="curl"
          code={`curl ${base}/v1/shipments?limit=5 \\
  -H "Authorization: Bearer $LANEWISE_KEY"`}
        />
        <p>
          <strong className="font-medium text-ink">3. Rate a shipment and buy a test label.</strong> Ask for rates, then buy the quote you want. With
          a test key only carrier sandbox accounts and the test carriers answer, so nothing is charged.
        </p>
        <CodeBlock
          lang="curl"
          code={`# Rates from every carrier the key may use
curl -X POST ${base}/v1/shipments/$SHIPMENT_ID/rates \\
  -H "Authorization: Bearer $LANEWISE_KEY"

# Buy one: copy carrier, carrier_account_id and service_code from a quote
curl -X POST ${base}/v1/shipments/$SHIPMENT_ID/label \\
  -H "Authorization: Bearer $LANEWISE_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '{"carrier": "ups", "carrier_account_id": "…", "service_code": "03"}'`}
        />
        <p>
          The answer is the shipment, now with a tracking number. Download the label from <C>GET /v1/shipments/&#123;id&#125;/label</C>.
        </p>
      </Section>

      <Section id="authentication" title="Authentication">
        <p>
          Send the key as a bearer token on every request. Keys are made in Settings › Developers by an owner or admin, and only a hash of each key is
          stored, so a lost key can&apos;t be shown again: revoke it and make a new one.
        </p>
        <CodeBlock lang="http" code={`Authorization: Bearer lw_live_…`} />
        <Table
          head={["Access", "Can call", "Can't"]}
          rows={[
            ["Read only", "Every GET in the reference, and the few other endpoints marked “Any key”", "Create or change anything"],
            ["Read and write", "Everything in the reference", "Manage the team, billing, keys or webhooks"],
          ]}
        />
        <p>
          A key stops working at once when it is revoked, or when the person who created it leaves the company. Keep keys on your servers: never put
          one in a browser or a mobile app.
        </p>
      </Section>

      <Section id="test-mode" title="Test and live keys">
        <p>
          Every key is either a test key (<C>lw_test_…</C>) or a live key (<C>lw_live_…</C>). Build and test with a test key, then swap in a live key.
        </p>
        <Table
          head={["", "Test key", "Live key"]}
          rows={[
            ["Carrier rates", "Carrier sandbox accounts and test carriers only", "All connected carrier accounts"],
            ["Buying labels", "Sandbox and test carriers only; anything else is refused with 403 test_mode", "Any carrier account"],
            ["Lanewise label fee", "Never charged", "Taken from the company's Lanewise credit"],
            ["Store orders and buyers", "Not updated, no return-label emails", "Store orders get tracking, buyers get return labels"],
            ["Rate limit", "60 requests a minute", "120 requests a minute"],
          ]}
        />
        <div className="my-4 flex gap-3 rounded-2xl bg-warn-bg p-4 text-[13.5px] text-ink-2">
          <FlaskConical size={17} className="mt-0.5 shrink-0 text-warn" />
          <p>
            Test keys work on your company&apos;s real data: shipments, customers and orders created with a test key are real records that everyone in
            the workspace can see. Test mode keeps money and carriers safe, not data separate.
          </p>
        </div>
      </Section>

      <Section id="rate-limits" title="Rate limits">
        <p>Each key has its own limit per minute, shown next to it in Settings. Every response made with a key says where it stands:</p>
        <Table
          head={["Header", "Meaning"]}
          rows={[
            [<C key="l">X-RateLimit-Limit</C>, "Requests allowed per minute for this key"],
            [<C key="r">X-RateLimit-Remaining</C>, "Requests left in the current minute"],
            [<C key="s">X-RateLimit-Reset</C>, "Seconds until the minute starts over"],
          ]}
        />
        <p>
          Over the limit, the answer is <C>429 Too Many Requests</C> with a <C>Retry-After</C> header in seconds. Wait that long, then retry. Settings
          › Developers shows each key&apos;s requests, errors and refused requests for the last 14 days.
        </p>
        <CodeBlock
          lang="python"
          code={`import time, httpx

def call(client: httpx.Client, method: str, path: str, **kw) -> httpx.Response:
    for _ in range(5):
        r = client.request(method, path, **kw)
        if r.status_code != 429:
            return r
        time.sleep(int(r.headers.get("Retry-After", "1")))
    return r

client = httpx.Client(base_url="${base}", headers={"Authorization": f"Bearer {KEY}"})`}
        />
      </Section>

      <Section id="errors" title="Errors">
        <p>Successful calls answer 2xx. A refused call answers with a status code and a message you can show or log:</p>
        <CodeBlock
          lang="json"
          code={`{
  "error": {
    "code": "not_found",
    "message": "Shipment not found"
  }
}`}
        />
        <Table
          head={["Status", "When"]}
          rows={[
            ["400", "The request can't be done as asked (for example, a missing postal code before rating)"],
            ["401", 'No key, or the key is unknown or revoked. Body: {"detail": "…"}'],
            ["402", "The company's Lanewise credit can't pay the label fee (live keys)"],
            ["403", "The key's access doesn't allow this, or a test key tried a live carrier"],
            ["404", "Not found in this company"],
            ["409", "Conflicts with the current state, such as a shipment that already has a label"],
            ["422", 'The body or query failed validation. Body: {"detail": [ … fields … ]}'],
            ["429", "Over the key's rate limit"],
            ["502", "The carrier failed or didn't answer"],
          ]}
        />
      </Section>

      <Section id="idempotency" title="Idempotency">
        <p>
          Buying a label spends money, so a network error must never turn into two labels. Send an <C>Idempotency-Key</C> header (any unique string,
          such as a UUID) with <C>POST /v1/shipments/&#123;id&#125;/label</C>. Retrying with the same key returns the first answer again, marked{" "}
          <C>Idempotent-Replayed: true</C>, instead of buying a second label.
        </p>
      </Section>

      <Section id="pagination" title="Pagination">
        <p>
          Long lists take <C>limit</C> and <C>offset</C>, and answer with <C>items</C> and the <C>total</C> count. Ask for the next page until{" "}
          <C>offset</C> reaches <C>total</C>.
        </p>
        <CodeBlock lang="curl" code={`curl "${base}/v1/shipments?limit=50&offset=50" -H "Authorization: Bearer $LANEWISE_KEY"`} />
      </Section>

      <Section id="webhooks" title="Webhooks">
        <p>
          Instead of polling, let Lanewise tell you when something happens. Add an HTTPS endpoint in Settings › Developers and choose its events. Each
          event is POSTed as JSON:
        </p>
        <CodeBlock
          lang="json"
          code={`{
  "id": "6f1c…",
  "type": "shipment.status_changed",
  "created_at": "2026-12-02T15:04:05+00:00",
  "data": { "key": "…", "number": "LW-10482", "status": "in_transit", … }
}`}
        />
        <p>
          Answer with any 2xx within a few seconds. Anything else is retried after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 12 hours.
          Because a retry can repeat an event you already handled, skip any <C>id</C> you have seen before. Settings shows the delivery log, and lets
          you resend a delivery or send a test event.
        </p>
      </Section>

      <Section id="verifying" title="Verifying signatures">
        <p>
          Every request carries <C>Lanewise-Signature: t=&lt;unix seconds&gt;,v1=&lt;hex&gt;</C>. <C>v1</C> is the HMAC-SHA256 of{" "}
          <C>t + &quot;.&quot; + raw body</C>, keyed with your endpoint&apos;s secret. Check it against the raw bytes, before parsing the JSON, and
          refuse requests older than 5 minutes.
        </p>
        <CodeBlock
          lang="python"
          code={`import hashlib, hmac, time

def verify(secret: str, header: str, raw_body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    t, sig = parts.get("t", ""), parts.get("v1", "")
    if not t.isdigit() or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig)`}
        />
        <CodeBlock
          lang="node"
          code={`import crypto from "node:crypto";

export function verify(secret, header, rawBody, tolerance = 300) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > tolerance) return false;
  const expected = crypto.createHmac("sha256", secret).update(\`\${t}.\`).update(rawBody).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(parts.v1 ?? "");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`}
        />
      </Section>

      <Section id="topics" title="Event types">
        <Table head={["Event", "Sent when"]} rows={reference.webhook_topics.map((t) => [<C key={t.type}>{t.type}</C>, t.description])} />
      </Section>
    </DocsShell>
  );
}
