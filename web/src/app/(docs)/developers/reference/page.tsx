import { ChevronRight } from "lucide-react";

import { EndpointCode } from "@/components/docs/EndpointCode";
import { exampleBody } from "@/components/docs/endpointSamples";
import { API_BASE, DocsShell, type NavGroup } from "@/components/docs/DocsShell";
import data from "@/lib/api-reference.json";

export const metadata = { title: "API reference" };

type Field = {
  name: string;
  type: string;
  required: boolean;
  description: string;
};
type Param = Field & { in: string };
type Endpoint = (typeof data.endpoints)[number];
const MODELS = data.models as Record<string, { description: string; fields: Field[] }>;

const ORDER = [
  "shipments",
  "rating",
  "carriers",
  "customs",
  "shipping rules",
  "orders",
  "returns",
  "documents",
  "fleet",
  "routes",
  "routing",
  "telematics",
  "crm",
  "inbox",
  "insights",
  "reports",
  "dashboard",
  "search",
  "company",
  "ai",
];
const TITLES: Record<string, string> = {
  crm: "Customers (CRM)",
  ai: "AI assistant",
  "shipping rules": "Shipping rules",
  rating: "Rate quotes",
};
const title = (tag: string) => TITLES[tag] ?? tag.charAt(0).toUpperCase() + tag.slice(1);
const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").toLowerCase();

const METHOD: Record<string, string> = {
  GET: "bg-ok-bg text-ok",
  POST: "bg-brand-50 text-brand",
  PUT: "bg-warn-bg text-warn",
  PATCH: "bg-warn-bg text-warn",
  DELETE: "bg-bad-bg text-bad",
};

function groups() {
  const by = new Map<string, Endpoint[]>();
  for (const e of data.endpoints) by.set(e.tag, [...(by.get(e.tag) ?? []), e]);
  const tags = [...by.keys()].sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return tags.map((t) => ({ tag: t, endpoints: by.get(t)! }));
}

function TypeName({ type }: { type: string }) {
  // Link model names (and Model[]) to their definition further down the page.
  const parts = type.split(/(\s\|\s)/);
  return (
    <span className="font-mono text-[12px] tracking-normal text-muted normal-case">
      {parts.map((p, i) => {
        const name = p.replace(/\[\]$/, "");
        return MODELS[name] ? (
          <a key={i} href={`#model-${slug(name)}`} className="text-brand hover:underline">
            {p}
          </a>
        ) : (
          <span key={i}>{p}</span>
        );
      })}
    </span>
  );
}

function Fields({ fields, empty }: { fields: Field[]; empty?: string }) {
  if (!fields.length) return <p className="text-[13px] text-muted">{empty ?? "No fields."}</p>;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {fields.map((f) => (
        <li key={f.name} className="px-3.5 py-2.5">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-mono text-[12.5px] font-medium text-ink">{f.name}</span>
            <TypeName type={f.type} />
            {f.required && <span className="text-[11px] font-medium text-warn">required</span>}
            {"in" in f && (f as Param).in !== "query" && <span className="text-[11px] text-faint">{(f as Param).in}</span>}
          </span>
          {f.description && <span className="mt-0.5 block text-[13px] text-ink-2">{f.description}</span>}
        </li>
      ))}
    </ul>
  );
}

function EndpointCard({ e }: { e: Endpoint }) {
  const dep = (e as { deprecated?: { sunset: string | null } | null }).deprecated ?? null;
  const body = e.body ? MODELS[e.body] : undefined;
  const resName = e.response?.replace(/\[\]$/, "");
  const res = resName ? MODELS[resName] : undefined;
  return (
    <article id={e.id} className="scroll-mt-20 border-t border-line py-8 first:border-0">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className={`rounded-md px-2 py-0.5 font-mono text-[11.5px] font-semibold ${METHOD[e.method] ?? "bg-panel"}`}>{e.method}</span>
        <code className="font-mono text-[14px] font-medium break-all text-ink">{e.path}</code>
        {dep && (
          <a
            href="/developers/changelog#deprecations"
            className="rounded-full bg-warn-bg px-2.5 py-0.5 text-[11.5px] font-medium text-warn hover:underline"
          >
            Deprecated{dep.sunset ? ` · stops ${dep.sunset}` : ""}
          </a>
        )}
        <span
          className={`ml-auto rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${e.access === "write" ? "bg-ink text-white" : e.access === "device" ? "bg-brand-50 text-brand" : "bg-panel-2 text-ink-2"}`}
          title={
            e.access === "write"
              ? "Needs a read-and-write key"
              : e.access === "device"
                ? "Needs a device key (lwd_...), from Settings › Sensors; API keys can't call it"
                : "Any key, including read-only keys"
          }
        >
          {e.access === "write" ? "Read and write key" : e.access === "device" ? "Device key" : "Any key"}
        </span>
      </div>
      <h3 className="mt-3 text-[17px] font-semibold tracking-[-0.01em]">{e.summary}</h3>
      {e.description && <p className="mt-1 max-w-[760px] text-[14px] leading-relaxed whitespace-pre-line text-ink-2">{e.description}</p>}

      <div className="mt-5 grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          {e.params.length > 0 && (
            <div>
              <p className="eyebrow mb-2">Parameters</p>
              <Fields fields={e.params} />
            </div>
          )}
          {e.body && (
            <div>
              <p className="eyebrow mb-2">
                Body · <TypeName type={e.body} />
              </p>
              {body ? <Fields fields={body.fields} /> : <p className="text-[13px] text-muted">{e.body_type}</p>}
            </div>
          )}
          <div>
            <p className="eyebrow mb-2">
              Returns {e.status}
              {e.response && (
                <>
                  {" · "}
                  <TypeName type={e.response} />
                </>
              )}
              {!e.response && e.response_type && ` · ${e.response_type}`}
            </p>
            {res && (
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center gap-1 text-[13px] font-medium text-brand">
                  <ChevronRight size={14} className="transition group-open:rotate-90" /> {res.fields.length} fields
                </summary>
                <div className="mt-2">
                  <Fields fields={res.fields} />
                </div>
              </details>
            )}
            {e.status === 204 && <p className="text-[13px] text-muted">No content.</p>}
          </div>
        </div>
        <div className="min-w-0">
          <EndpointCode endpoint={e} body={exampleBody(e, MODELS)} base={API_BASE} />
        </div>
      </div>
    </article>
  );
}

export default function ApiReference() {
  const gs = groups();
  const nav: NavGroup[] = [
    {
      title: "Guide",
      items: [{ href: "/developers", label: "Back to the guide" }],
    },
    {
      title: "Endpoints",
      items: gs.map((g) => ({
        href: `#${slug(g.tag)}`,
        label: title(g.tag),
        badge: String(g.endpoints.length),
      })),
    },
    {
      title: "Objects",
      items: [
        {
          href: "#models",
          label: "All objects",
          badge: String(Object.keys(MODELS).length),
        },
      ],
    },
  ];
  return (
    <DocsShell current="reference" nav={nav}>
      <p className="eyebrow text-brand">Lanewise API · v1</p>
      <h1 className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.025em]">API reference</h1>
      <p className="mt-3 max-w-[700px] text-[15px] leading-relaxed text-muted">
        Every endpoint an API key can call: {data.endpoints.length} in all. Each says whether a read-only key is enough. Send{" "}
        <code className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink">Authorization: Bearer &lt;key&gt;</code> on every
        request; the base URL is <code className="font-mono text-[13px] text-ink">{API_BASE}</code>.
      </p>

      {gs.map((g) => (
        <section key={g.tag} id={slug(g.tag)} className="mt-14 scroll-mt-20">
          <h2 className="border-b border-line-strong pb-3 text-[24px] font-semibold tracking-[-0.015em]">{title(g.tag)}</h2>
          <ul className="mt-4 mb-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {g.endpoints.map((e) => (
              <li key={e.id}>
                <a href={`#${e.id}`} className="flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] hover:bg-panel">
                  <span className={`w-14 shrink-0 font-mono text-[11px] font-semibold ${METHOD[e.method]?.split(" ")[1] ?? ""}`}>{e.method}</span>
                  <span className="truncate font-mono text-[12.5px] text-ink-2">{e.path}</span>
                </a>
              </li>
            ))}
          </ul>
          {g.endpoints.map((e) => (
            <EndpointCard key={e.id} e={e} />
          ))}
        </section>
      ))}

      <section id="models" className="mt-16 scroll-mt-20">
        <h2 className="border-b border-line-strong pb-3 text-[24px] font-semibold tracking-[-0.015em]">Objects</h2>
        <div className="mt-6 grid gap-x-8 gap-y-8 xl:grid-cols-2">
          {Object.entries(MODELS).map(([name, m]) => (
            <div key={name} id={`model-${slug(name)}`} className="min-w-0 scroll-mt-20">
              <p className="font-mono text-[14px] font-semibold">{name}</p>
              {m.description && <p className="mt-1 text-[13px] text-muted">{m.description}</p>}
              <div className="mt-2">
                <Fields fields={m.fields} />
              </div>
            </div>
          ))}
        </div>
      </section>
    </DocsShell>
  );
}
