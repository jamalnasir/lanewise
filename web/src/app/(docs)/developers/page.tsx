import { Download, FlaskConical, KeyRound, Radio, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

import { CodeBlock } from "@/components/docs/CodeBlock";
import { CodeTabs } from "@/components/docs/CodeTabs";
import { API_BASE, DocsShell, type NavGroup } from "@/components/docs/DocsShell";
import { guideSamples } from "@/components/docs/samples";
import reference from "@/lib/api-reference.json";

export const metadata = { title: "Developers" };

const NAV: NavGroup[] = [
  {
    title: "Getting started",
    items: [
      { href: "#overview", label: "Overview" },
      { href: "#quickstart", label: "Quickstart" },
      { href: "#sdks", label: "SDKs and Postman" },
    ],
  },
  {
    title: "Using the API",
    items: [
      { href: "#authentication", label: "Authentication" },
      { href: "#test-mode", label: "Test and live keys" },
      { href: "#rate-limits", label: "Rate limits" },
      { href: "#versioning", label: "Versioning" },
      { href: "#errors", label: "Errors" },
      { href: "#request-ids", label: "Request IDs and the log" },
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
  const samples = guideSamples(base);
  return (
    <DocsShell current="guide" nav={NAV}>
      <div className="mb-10">
        <p className="eyebrow text-brand">Lanewise API · v1</p>
        <h1 className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.025em]">Build on Lanewise</h1>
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
          <strong className="font-medium text-ink">2. Make a first call.</strong> List your five most recent shipments. Pick your language: every
          example on this page follows it.
        </p>
        <CodeTabs samples={samples.firstCall} />
        <p>
          <strong className="font-medium text-ink">3. Rate a shipment and buy a test label.</strong> Ask for rates, then buy the quote you want. With
          a test key only carrier sandbox accounts and the test carriers answer, so nothing is charged.
        </p>
        <CodeTabs samples={samples.buyLabel} />
        <p>
          The answer is the shipment, now with a tracking number. Download the label from <C>GET /v1/shipments/&#123;id&#125;/label</C>.
        </p>
      </Section>

      <Section id="sdks" title="SDKs and Postman">
        <p>
          The Python and Node.js libraries wrap every endpoint in the reference as a method, such as <C>shipments.buy_label</C> /{" "}
          <C>shipments.buyLabel</C>. They read the key from <C>LANEWISE_KEY</C> and retry rate limits for you, and they add an idempotency key to
          every label purchase. Errors come back typed, with the request ID. Both are generated from the same API contract as this reference.
        </p>
        <CodeTabs
          samples={{
            python: `from lanewise import Lanewise, NotFoundError

client = Lanewise()  # LANEWISE_KEY, and LANEWISE_BASE_URL="${base}"

page = client.shipments.list_shipments(limit=5)
rates = client.shipments.shipment_rates(shipment_id)
quote = min(rates["quotes"], key=lambda q: float(q["amount"]))
shipment = client.shipments.buy_label(
    shipment_id,
    carrier=quote["carrier"],
    carrier_account_id=quote["carrier_account_id"],
    service_code=quote["service_code"],
)

try:
    client.shipments.get_shipment("missing")
except NotFoundError as err:
    print(err.code, err.message, err.request_id)`,
            node: `import { Lanewise, NotFoundError } from "@lanewise/sdk";

const lanewise = new Lanewise(); // LANEWISE_KEY, and LANEWISE_BASE_URL="${base}"

const page = await lanewise.shipments.listShipments({ limit: 5 });
const { quotes } = await lanewise.shipments.shipmentRates(shipmentId);
const quote = quotes.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
const shipment = await lanewise.shipments.buyLabel(shipmentId, {
  carrier: quote.carrier,
  carrier_account_id: quote.carrier_account_id,
  service_code: quote.service_code,
});

try {
  await lanewise.shipments.getShipment("missing");
} catch (err) {
  if (err instanceof NotFoundError) console.log(err.code, err.detail, err.requestId);
}`,
          }}
        />
        <p>
          The packages aren&apos;t on PyPI or npm yet: ask your Lanewise contact for them (<C>lanewise</C> for Python 3.11+, <C>@lanewise/sdk</C> for
          Node.js 20.3+). The Postman collection is ready now: import it, then set <C>baseUrl</C> and <C>apiKey</C> (start with a test key).
        </p>
        <a
          href="/lanewise.postman_collection.json"
          download
          className="mt-4 inline-flex h-10 items-center gap-2 rounded-lg bg-ink px-4 text-[13px] font-medium text-white hover:bg-ink-2"
        >
          <Download size={15} /> Download the Postman collection
        </a>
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
        <CodeTabs samples={samples.retry} />
      </Section>

      <Section id="versioning" title="Versioning">
        <p>
          Breaking changes come with a new dated API version, so an integration keeps working unchanged until you decide to move it. The current
          version is <C>{reference.latest_version}</C>; the{" "}
          <a href="/developers/changelog" className="text-brand hover:underline">
            changelog
          </a>{" "}
          lists every version and what changed.
        </p>
        <Table
          head={["A request uses", "When"]}
          rows={[
            [<C key="h">Lanewise-Version: 2026-12-03</C>, "The request sends the header: it always wins"],
            ["The key's version", "No header: each key is pinned to the version that was current when it was made"],
          ]}
        />
        <p>
          Every response names the version it used in its own <C>Lanewise-Version</C> header. To upgrade, try the new version on a few requests with
          the header, then move the key in Settings › Developers. The SDKs send the version they were built for.
        </p>
        <p>
          New endpoints, new optional fields and new response fields are not breaking and can appear in any version: ignore fields you don&apos;t
          know. An endpoint being retired answers with <C>Deprecation</C> and <C>Sunset</C> headers and is listed in the changelog.
        </p>
      </Section>

      <Section id="errors" title="Errors">
        <p>Successful calls answer 2xx. A refused call answers with a status code and a message you can show or log:</p>
        <CodeBlock
          lang="json"
          code={`{
  "error": {
    "code": "not_found",
    "message": "shipment 0b6c1f2e-… not found"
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

      <Section id="request-ids" title="Request IDs and the log">
        <p>
          Every response to a key carries a <C>Lanewise-Request-Id</C> header. Log it next to your own errors: an owner or admin can paste it into the
          request log in Settings › Developers to see that exact call, with its status, timing, caller IP, user agent and error message.
        </p>
        <CodeBlock
          lang="http"
          code={`HTTP/1.1 404 Not Found
Lanewise-Request-Id: 3f9c2b7e8a1d4c6f9e0b5a7d2c4e6f81
X-RateLimit-Limit: 120
X-RateLimit-Remaining: 117
X-RateLimit-Reset: 42`}
        />
        <p>
          The log keeps every call made with your keys for 30 days, newest first, and can be narrowed to one key or to errors. It never stores request
          or response bodies.
        </p>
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
        <CodeTabs samples={samples.page} />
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
        <CodeTabs samples={samples.verify} />
      </Section>

      <Section id="topics" title="Event types">
        <Table head={["Event", "Sent when"]} rows={reference.webhook_topics.map((t) => [<C key={t.type}>{t.type}</C>, t.description])} />
      </Section>
    </DocsShell>
  );
}
