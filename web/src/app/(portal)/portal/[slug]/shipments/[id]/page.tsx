import { ArrowLeft, ExternalLink, FileText, MapPin, Tag, Thermometer } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { StatusPill } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { fmtDateWith, fmtDay, fmtTime, fmtWindow } from "@/lib/format";
import { brandStyle } from "@/lib/brand";
import { portalApi, type PortalShipmentDetail } from "@/lib/portal";
import { getTimeZone } from "@/lib/timezone";

import { PortalHeader, PortalSupport } from "../../PortalHeader";
import { ReturnCard } from "./ReturnCard";

export const metadata: Metadata = { title: "Shipment · Customer portal", robots: { index: false, follow: false } };

const DOC_KIND: Record<string, string> = { proof_of_delivery: "Proof of delivery", bill_of_lading: "Bill of lading" };
const docLink = "flex items-center gap-2 rounded-xl px-2.5 py-2 text-[13px] hover:bg-panel";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-t border-line py-2.5 text-[13px] first:border-t-0">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

function tempRange(min: string | null | undefined, max: string | null | undefined) {
  if (min != null && max != null) return `${Number(min)}–${Number(max)} °C`;
  return max != null ? `at most ${Number(max)} °C` : `at least ${Number(min)} °C`;
}

export default async function PortalShipmentPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const tz = await getTimeZone();
  const me = await portalApi.me(slug);
  if (me.slug !== slug) redirect(`/portal/${me.slug}`);
  let s: PortalShipmentDetail;
  try {
    s = await portalApi.shipment(slug, id);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 422)) notFound();
    throw e;
  }
  const files = `/portal/${slug}/files/shipments/${s.id}`;
  const when = (iso: string) => fmtDateWith(iso, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <main className="mx-auto w-full max-w-[1080px] space-y-6" style={brandStyle(me.brand.color)}>
      <PortalHeader me={me} />
      <Link href={`/portal/${slug}`} className="inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline">
        <ArrowLeft size={15} /> All shipments
      </Link>
      <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
        <div className="space-y-5">
          <section className="rounded-3xl bg-white p-6 shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-mono text-[13px] font-medium">{s.number}</p>
                {s.reference && <p className="text-[12.5px] text-muted">Your reference {s.reference}</p>}
              </div>
              <StatusPill status={s.status} risk_level="low" delay_minutes={0} />
            </div>
            <p className="mt-4 text-[24px] leading-tight tracking-[-0.02em]">
              {s.origin_city} → {s.destination_city}
            </p>
            <dl className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl bg-panel p-4">
                <dt className="eyebrow">{s.delivered_at ? "Delivered" : s.eta ? "Estimated arrival" : "Delivery window"}</dt>
                <dd className="num mt-1 text-[18px]">
                  {s.delivered_at ? when(s.delivered_at) : s.eta ? when(s.eta) : fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}
                </dd>
                <dd className="num text-[12px] text-muted">
                  Window {fmtDay(s.delivery_window_start, tz)}, {fmtWindow(s.delivery_window_start, s.delivery_window_end, tz)}
                </dd>
              </div>
              <div className="rounded-2xl bg-panel p-4">
                <dt className="eyebrow">Pickup window</dt>
                <dd className="num mt-1 text-[18px]">{fmtWindow(s.pickup_window_start, s.pickup_window_end, tz)}</dd>
                <dd className="num text-[12px] text-muted">{fmtDay(s.pickup_window_start, tz)}</dd>
              </div>
            </dl>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {[
                {
                  label: "From",
                  name: s.origin_name,
                  line1: s.origin_line1,
                  city: s.origin_city,
                  region: s.origin_region,
                  zip: s.origin_postal_code,
                },
                {
                  label: "To",
                  name: s.destination_name,
                  line1: s.destination_line1,
                  city: s.destination_city,
                  region: s.destination_region,
                  zip: s.destination_postal_code,
                },
              ].map((a) => (
                <div key={a.label} className="flex gap-2.5 text-[13px]">
                  <MapPin size={15} className="mt-0.5 shrink-0 text-muted" />
                  <p>
                    <span className="eyebrow block">{a.label}</span>
                    <span className="font-medium">{a.name}</span>
                    {a.line1 && <span className="block text-ink-2">{a.line1}</span>}
                    <span className="block text-ink-2">
                      {a.city}, {a.region} {a.zip}
                    </span>
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-3xl bg-white p-6 shadow-card">
            <h2 className="text-[15px] font-medium">Updates</h2>
            {s.events.length ? (
              <ol className="relative mt-4 flex flex-col gap-4 pl-5">
                <span aria-hidden className="absolute top-1.5 bottom-1.5 left-[3px] w-px bg-line-strong" />
                {s.events.map((e, i) => (
                  <li key={`${e.occurred_at}-${i}`} className="relative flex flex-col gap-0.5 text-[13px] leading-[18px]">
                    <span
                      aria-hidden
                      className={`absolute top-1.5 -left-5 h-[7px] w-[7px] rounded-full ${i === 0 ? "bg-brand ring-3 ring-brand-100" : "bg-line-strong"}`}
                    />
                    <span className={i === 0 ? "font-medium" : "text-ink-2"}>{e.description}</span>
                    <span className="num text-[12px] text-muted">
                      {fmtTime(e.occurred_at, tz)} · {fmtDay(e.occurred_at, tz)}
                      {e.location ? ` · ${e.location}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-[13px] text-muted">No updates yet.</p>
            )}
          </section>
        </div>

        <aside className="space-y-5">
          <section className="rounded-3xl bg-white p-6 shadow-card">
            <h2 className="text-[15px] font-medium">Details</h2>
            <dl className="mt-3">
              <Row label="Carrier">{s.carrier ? <span className="uppercase">{s.carrier}</span> : "—"}</Row>
              {s.service && <Row label="Service">{s.service}</Row>}
              {s.tracking_number && (
                <Row label="Tracking number">
                  <span className="font-mono">{s.tracking_number}</span>
                </Row>
              )}
              {s.pallets > 0 && <Row label="Pallets">{s.pallets}</Row>}
              {s.weight_lb > 0 && <Row label="Weight">{s.weight_lb.toLocaleString("en-US")} lb</Row>}
              {s.commodity && <Row label="Contents">{s.commodity}</Row>}
            </dl>
            <a
              href={s.tracking_url}
              target="_blank"
              rel="noreferrer"
              className="mt-4 flex items-center justify-center gap-1.5 rounded-full border border-line-strong px-3 py-2 text-[12.5px] font-medium hover:bg-panel"
            >
              <ExternalLink size={14} /> Tracking page to share with the receiver
            </a>
          </section>
          {(s.documents.length > 0 || s.has_label || s.has_commercial_invoice) && (
            <section className="rounded-3xl bg-white p-6 shadow-card">
              <h2 className="text-[15px] font-medium">Documents</h2>
              <ul className="mt-3 space-y-1.5">
                {s.documents.map((d) => (
                  <li key={d.id}>
                    <a href={`${files}/documents/${d.id}`} target="_blank" rel="noreferrer" className={docLink}>
                      <FileText size={15} className="shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{DOC_KIND[d.kind] ?? d.filename}</span>
                      <span className="text-[11.5px] text-muted">{fmtDateWith(d.created_at, tz, { month: "short", day: "numeric" })}</span>
                    </a>
                  </li>
                ))}
                {s.has_label && (
                  <li>
                    <a href={`${files}/label`} target="_blank" rel="noreferrer" className={docLink}>
                      <Tag size={15} className="shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">Shipping label</span>
                    </a>
                  </li>
                )}
                {s.has_commercial_invoice && (
                  <li>
                    <a href={`${files}/commercial-invoice`} target="_blank" rel="noreferrer" className={docLink}>
                      <FileText size={15} className="shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">Commercial invoice</span>
                    </a>
                  </li>
                )}
              </ul>
            </section>
          )}
          <ReturnCard slug={slug} s={s} />
          {s.temperature && (
            <section className="rounded-3xl bg-white p-6 shadow-card">
              <h2 className="flex items-center gap-2 text-[15px] font-medium">
                <Thermometer size={16} className="text-muted" /> Temperature
              </h2>
              <p className="mt-2 text-[13px] text-ink-2">
                {s.temperature.kept_in_range ? "Kept within " : "Required range "}
                <span className="num font-medium">{tempRange(s.temperature.min_c, s.temperature.max_c)}</span>
                {s.temperature.kept_in_range
                  ? ` across ${s.temperature.readings} sensor readings.`
                  : `: out of range for ${s.temperature.minutes_out_of_range} min in total across ${s.temperature.readings} readings.`}
              </p>
              <a
                href={`${files}/temperature-log`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-1.5 text-[13px] font-medium text-brand hover:underline"
              >
                <FileText size={15} /> Temperature log (PDF)
              </a>
            </section>
          )}
        </aside>
      </div>
      <PortalSupport brand={me.brand} company={me.company} />
    </main>
  );
}
