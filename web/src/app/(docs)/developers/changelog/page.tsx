import { CalendarDays, CheckCircle2 } from "lucide-react";

import { DocsShell, type NavGroup } from "@/components/docs/DocsShell";
import data from "@/lib/api-reference.json";

export const metadata = { title: "API changelog" };

type Deprecated = { since: string; sunset: string | null; replacement: string; note: string };
type Change = { description: string; endpoints: string[] };
type DeprecatedEndpoint = { id: string; method: string; path: string; deprecated: Deprecated };

const fmt = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });

const C = ({ children }: { children: React.ReactNode }) => (
  <code className="rounded-md bg-panel-2 px-1.5 py-0.5 font-mono text-[12.5px] text-ink">{children}</code>
);

export default function Changelog() {
  const versions = data.versions as { date: string; summary: string; changes: Change[] }[];
  const deprecated = (data.endpoints as unknown as DeprecatedEndpoint[]).filter((e) => e.deprecated);
  const nav: NavGroup[] = [
    {
      title: "Versions",
      items: versions.map((v) => ({ href: `#v${v.date}`, label: v.date, badge: v.date === data.latest_version ? "latest" : undefined })),
    },
    { title: "Retiring", items: [{ href: "#deprecations", label: "Deprecations", badge: String(deprecated.length) }] },
  ];
  return (
    <DocsShell current="changelog" nav={nav}>
      <p className="eyebrow text-brand">Lanewise API</p>
      <h1 className="mt-2 text-[30px] leading-[1.1] font-semibold tracking-[-0.025em]">Changelog</h1>
      <p className="mt-3 max-w-[700px] text-[15px] leading-relaxed text-muted">
        A new dated version is added only for breaking changes. Each API key stays on the version it was made with until an admin upgrades it in
        Settings › Developers, and any request can ask for a version with the <C>Lanewise-Version</C> header. New endpoints and new fields arrive in
        every version without notice, so ignore fields you don&apos;t know.
      </p>

      <ol className="relative mt-10 border-l border-line-strong pl-8">
        {versions.map((v) => (
          <li key={v.date} id={`v${v.date}`} className="relative mb-10 scroll-mt-20">
            <span className="absolute top-1 -left-[41px] grid size-[18px] place-items-center rounded-full border-2 border-white bg-brand ring-4 ring-brand-50" />
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-mono text-[20px] font-semibold tracking-[-0.01em]">{v.date}</h2>
              {v.date === data.latest_version && (
                <span className="rounded-full bg-ink px-2.5 py-0.5 text-[11.5px] font-medium text-white">Latest</span>
              )}
              <span className="flex items-center gap-1 text-[12.5px] text-muted">
                <CalendarDays size={13} /> {fmt(v.date)}
              </span>
            </div>
            <p className="mt-2 max-w-[720px] text-[14.5px] leading-relaxed text-ink-2">{v.summary}</p>
            {v.changes.length > 0 ? (
              <ul className="mt-4 space-y-3">
                {v.changes.map((c) => (
                  <li key={c.description} className="rounded-2xl border border-line p-4">
                    <p className="text-[14px] font-medium">{c.description}</p>
                    <p className="mt-2 flex flex-wrap gap-1.5">
                      {c.endpoints.map((e) => (
                        <C key={e}>{e}</C>
                      ))}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-[13px] text-muted">No breaking changes: this is the starting point every later version is described against.</p>
            )}
          </li>
        ))}
      </ol>

      <section id="deprecations" className="mt-6 scroll-mt-20 border-t border-line pt-10">
        <h2 className="text-[24px] font-semibold tracking-[-0.015em]">Deprecations</h2>
        <p className="mt-2 max-w-[720px] text-[14.5px] leading-relaxed text-ink-2">
          A deprecated endpoint keeps working until its sunset date. Its responses carry <C>Deprecation</C>, <C>Sunset</C> and <C>Link</C> headers,
          and Settings › Developers counts each key&apos;s calls to it.
        </p>
        {deprecated.length === 0 ? (
          <p className="mt-5 flex items-center gap-2 rounded-2xl bg-ok-bg px-4 py-3 text-[13.5px] text-ok">
            <CheckCircle2 size={16} /> Nothing is deprecated.
          </p>
        ) : (
          <div className="mt-5 overflow-hidden rounded-2xl border border-line">
            <table className="w-full text-left text-[13.5px]">
              <thead>
                <tr className="bg-panel text-[12px] text-muted">
                  <th className="px-4 py-2.5 font-medium">Endpoint</th>
                  <th className="px-4 py-2.5 font-medium">Since</th>
                  <th className="px-4 py-2.5 font-medium">Stops working</th>
                  <th className="px-4 py-2.5 font-medium">Use instead</th>
                </tr>
              </thead>
              <tbody>
                {deprecated.map((e) => (
                  <tr key={e.id} className="border-t border-line align-top">
                    <td className="px-4 py-2.5">
                      <a href={`/developers/reference#${e.id}`} className="font-mono text-[12.5px] text-brand hover:underline">
                        {e.method} {e.path}
                      </a>
                      {e.deprecated.note && <span className="mt-1 block text-[12.5px] text-muted">{e.deprecated.note}</span>}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{fmt(e.deprecated.since)}</td>
                    <td className="px-4 py-2.5 whitespace-nowrap">{e.deprecated.sunset ? fmt(e.deprecated.sunset) : "Not decided"}</td>
                    <td className="px-4 py-2.5 font-mono text-[12.5px]">{e.deprecated.replacement || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </DocsShell>
  );
}
