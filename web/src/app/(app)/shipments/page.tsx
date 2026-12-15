import clsx from "clsx";
import {
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  Inbox,
  List,
  Map as MapIcon,
  Plus,
  Search,
} from "lucide-react";
import Link from "next/link";

import { ApiErrorState } from "@/components/ApiErrorState";
import { Topbar } from "@/components/shell/Topbar";
import { FilterChip } from "@/components/shipments/FilterChip";
import { ShipmentsBoard } from "@/components/shipments/ShipmentsBoard";
import { ShipmentsMap } from "@/components/shipments/ShipmentsMap";
import { AgentOrb, ButtonLink, TabLink } from "@/components/ui";
import { ShipmentPeek } from "@/components/shipments/ShipmentPeek";
import {
  api,
  getMe,
  type CustomerPage,
  type DriverPage,
  type ShipmentPage,
  type Suggestion,
} from "@/lib/api";
import { fmtInt } from "@/lib/format";
import { can } from "@/lib/roles";
import { getTimeZone } from "@/lib/timezone";

import { ShipmentsTable, type SortState } from "./ShipmentsTable";

export const metadata = { title: "Shipments" };

const SIZES = [10, 25, 50] as const;
const views = [
  { key: "all", label: "All" },
  { key: "in_transit", label: "In transit" },
  { key: "at_risk", label: "At risk" },
  { key: "delayed", label: "Delayed" },
  { key: "delivered", label: "Delivered" },
  { key: "exceptions", label: "Exceptions" },
] as const;

/** When this page was rendered: estimated map positions are worked out for this moment. */
const requestTime = () => Date.now();

const DAYS = [
  { key: "today", label: "Today" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "week", label: "Next 7 days" },
  { key: "past7", label: "Past 7 days" },
] as const;
const RISKS = [
  { key: "high", label: "High" },
  { key: "medium", label: "Medium" },
  { key: "low", label: "Low" },
] as const;
const MODES = [
  { key: "list", label: "List", icon: List },
  { key: "board", label: "Board", icon: Columns3 },
  { key: "map", label: "Map", icon: MapIcon },
] as const;
const SORT_LABEL: Record<string, string> = {
  priority: "Sorted by risk, then soonest ETA",
  number: "Sorted by shipment number",
  status: "Sorted by status",
  eta: "Sorted by ETA",
  risk: "Sorted by risk",
};

type Params = {
  view?: string;
  q?: string;
  customer_id?: string;
  page?: number;
  per?: number;
  day?: string;
  lane?: string;
  driver?: string;
  risk?: string;
  sort?: string;
  order?: string;
  mode?: string;
};

function href(p: Params) {
  const qs = new URLSearchParams();
  if (p.view && p.view !== "all") qs.set("view", p.view);
  if (p.q) qs.set("q", p.q);
  if (p.customer_id) qs.set("customer_id", p.customer_id);
  if (p.day) qs.set("day", p.day);
  if (p.lane) qs.set("lane", p.lane);
  if (p.driver) qs.set("driver", p.driver);
  if (p.risk) qs.set("risk", p.risk);
  if (p.sort && p.sort !== "priority") qs.set("sort", p.sort);
  if (p.order === "desc") qs.set("order", "desc");
  if (p.mode && p.mode !== "list") qs.set("mode", p.mode);
  if (p.page && p.page > 1) qs.set("page", String(p.page));
  if (p.per && p.per !== SIZES[0]) qs.set("per", String(p.per));
  const s = qs.toString();
  return `/shipments${s ? `?${s}` : ""}`;
}

function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const out: (number | "…")[] = [1];
  const from = Math.max(2, page - 1);
  const to = Math.min(pages - 1, page + 1);
  if (from > 2) out.push("…");
  for (let p = from; p <= to; p++) out.push(p);
  if (to < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

export default async function ShipmentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const view = views.some((v) => v.key === sp.view) ? sp.view! : "all";
  const page = Math.max(1, Number(sp.page) || 1);
  const per = SIZES.find((s) => String(s) === sp.per) ?? SIZES[0];
  const q = sp.q?.trim().slice(0, 100) || undefined;

  const customerId = /^[0-9a-f-]{36}$/i.test(sp.customer_id ?? "")
    ? sp.customer_id
    : undefined;
  const day = DAYS.find((d) => d.key === sp.day)?.key;
  const risk = RISKS.find((r) => r.key === sp.risk)?.key;
  const lane =
    sp.lane && sp.lane.includes("|") ? sp.lane.slice(0, 200) : undefined;
  const driver =
    sp.driver === "none" || /^[0-9a-f-]{36}$/i.test(sp.driver ?? "")
      ? sp.driver
      : undefined;
  const sort = ["number", "status", "eta", "risk"].includes(sp.sort ?? "")
    ? sp.sort!
    : "priority";
  const order = sp.order === "desc" ? "desc" : "asc";
  const mode = MODES.find((m) => m.key === sp.mode)?.key ?? "list";
  const tz = await getTimeZone();
  // Board and map show the whole filtered set (up to 200); the list pages through it.
  const paged = mode === "list";
  let data: ShipmentPage;
  let customers: CustomerPage;
  let requests = 0;
  let drivers: DriverPage | null;
  let lanes: { origin: string; destination: string; shipments: number }[];
  try {
    [data, customers, drivers, lanes] = await Promise.all([
      api.shipments({
        view,
        q,
        customer_id: customerId,
        driver_id: driver && driver !== "none" ? driver : undefined,
        unassigned: driver === "none" ? true : undefined,
        risk,
        lane,
        day,
        tz,
        sort,
        order,
        limit: paged ? per : 200,
        offset: paged ? (page - 1) * per : 0,
      }),
      // For the customer filter; roles that don't see customers just don't get it.
      api.customers(200).catch(() => ({ items: [] }) as unknown as CustomerPage),
      api.drivers().catch(() => null),
      api.shipmentLanes().catch(() => []),
    ]);
    requests = (await api.bookingRequests({ status: "pending", limit: 1 }).catch(() => null))?.pending ?? 0;
  } catch (e) {
    return (
      <>
        <Topbar breadcrumb="Shipments" title="Shipments" />
        <ApiErrorState error={e} />
      </>
    );
  }
  // Open agent suggestions name the load they are about in `ref` (the shipment number).
  const open: Suggestion[] = await api
    .suggestions({ status: "open", limit: 100 })
    .then((r) => r.items)
    .catch(() => []);
  const flaggedRefs = [...new Set(open.map((s) => s.ref).filter(Boolean))];
  const flagged = Object.fromEntries(
    open.filter((s) => s.ref).map((s) => [s.ref, s.agent_label]),
  );

  const base: Params = {
    view,
    q,
    customer_id: customerId,
    per,
    day,
    lane,
    driver,
    risk,
    sort,
    order,
    mode,
  };
  // The list as it stands (filters and page), so the side panel opens and closes in place.
  const listHref = href({ ...base, page });
  const peekId = /^[0-9a-f-]{36}$/i.test(sp.peek ?? "") ? sp.peek : undefined;
  const me = peekId ? await getMe() : null;
  const sortState: SortState = {
    key: sort,
    order,
    hrefs: Object.fromEntries(
      (["number", "status", "eta", "risk"] as const).map((k) => [
        k,
        href({
          ...base,
          sort: k,
          order: sort === k && order === "asc" ? "desc" : "asc",
          page: 1,
        }),
      ]),
    ) as SortState["hrefs"],
  };
  const driverName =
    driver === "none"
      ? "Unassigned"
      : drivers?.items.find((d) => d.id === driver)?.name;
  const anyFilter = Boolean(
    customerId || q || view !== "all" || day || lane || driver || risk,
  );
  const now = requestTime();
  const pages = Math.max(1, Math.ceil(data.total / per));
  const from = data.total ? (page - 1) * per + 1 : 0;
  const to = Math.min(page * per, data.total);
  const customer = customers.items.find((c) => c.id === customerId);
  const exportQs = new URLSearchParams(
    Object.entries({ view, q: q ?? "", customer_id: customerId ?? "" }).filter(
      ([, v]) => v && v !== "all",
    ),
  );

  return (
    <>
      <Topbar
        breadcrumb="Shipments"
        title="Shipments"
        actions={
          <>
            <form
              action="/shipments"
              role="search"
              className="relative hidden lg:block"
            >
              {view !== "all" && (
                <input type="hidden" name="view" value={view} />
              )}
              {customerId && (
                <input type="hidden" name="customer_id" value={customerId} />
              )}
              {per !== SIZES[0] && (
                <input type="hidden" name="per" value={per} />
              )}
              <Search
                size={16}
                className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted"
              />
              <input
                name="q"
                defaultValue={q}
                maxLength={100}
                placeholder="Search shipments, drivers…"
                aria-label="Search shipments"
                className="h-10 w-[240px] rounded-full bg-panel pr-4 pl-10 text-[13px] outline-none placeholder:text-faint focus:bg-white focus:ring-2 focus:ring-brand-200"
              />
            </form>
            <nav
              className="flex h-10 items-center rounded-lg bg-panel p-1"
              aria-label="View as"
            >
              {MODES.map((m) => (
                <Link
                  key={m.key}
                  href={href({ ...base, mode: m.key, page: 1 })}
                  aria-current={mode === m.key ? "page" : undefined}
                  className={clsx(
                    "flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px]",
                    mode === m.key
                      ? "bg-white font-medium shadow-card"
                      : "text-muted hover:text-ink",
                  )}
                >
                  <m.icon size={13} /> {m.label}
                </Link>
              ))}
            </nav>
            <a
              href={`/api/shipments/export?${exportQs}`}
              className="flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-white px-4 text-[13px] font-medium hover:bg-panel"
              title="Download every shipment in this view as CSV"
            >
              <Download size={15} /> Export
            </a>
            <ButtonLink
              href="/shipments/new"
              variant="primary"
              className="!h-10"
            >
              <Plus size={16} /> New shipment
            </ButtonLink>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-line">
        <nav className="flex flex-wrap gap-x-7" aria-label="Shipment views">
          {views.map((v) => (
            <TabLink
              key={v.key}
              href={href({ ...base, view: v.key })}
              active={view === v.key}
              count={fmtInt(data.counts[v.key])}
            >
              {v.label}
            </TabLink>
          ))}
        </nav>
        {requests > 0 && (
          <Link
            href="/shipments/requests"
            className="mb-2.5 flex items-center gap-2 rounded-full bg-warn-bg px-3 py-1 text-[12px] font-medium text-warn hover:opacity-90"
            title="Shipments customers asked for from the customer portal"
          >
            <Inbox size={14} /> {fmtInt(requests)} booking request{requests === 1 ? "" : "s"} to review
          </Link>
        )}
        {flaggedRefs.length > 0 && (
          <Link
            href="/agents"
            className="mb-2.5 flex items-center gap-2 rounded-full bg-brand-50 py-1 pr-3 pl-1 text-[12px] font-medium text-brand hover:bg-brand-100"
            title="Shipments with an open suggestion from an AI agent"
          >
            <AgentOrb size={20} />
            Agents flagged {fmtInt(flaggedRefs.length)} load
            {flaggedRefs.length === 1 ? "" : "s"}
          </Link>
        )}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <FilterChip
          label="Date"
          value={DAYS.find((d) => d.key === day)?.label ?? "Any"}
          options={[
            {
              label: "Any date",
              href: href({ ...base, day: undefined, page: 1 }),
              active: !day,
            },
            ...DAYS.map((d) => ({
              label: d.label,
              href: href({ ...base, day: d.key, page: 1 }),
              active: d.key === day,
            })),
          ]}
        />
        <FilterChip
          label="Customer"
          value={customer?.name ?? "All"}
          options={[
            {
              label: "All customers",
              href: href({ ...base, customer_id: undefined, page: 1 }),
              active: !customerId,
            },
            ...customers.items.map((c) => ({
              label: c.name,
              href: href({ ...base, customer_id: c.id, page: 1 }),
              active: c.id === customerId,
            })),
          ]}
        />
        <FilterChip
          label="Lane"
          value={lane ? lane.replace("|", " → ") : "Any"}
          options={[
            {
              label: "Any lane",
              href: href({ ...base, lane: undefined, page: 1 }),
              active: !lane,
            },
            ...lanes.map((l) => {
              const key = `${l.origin}|${l.destination}`;
              return {
                label: `${l.origin} → ${l.destination}`,
                href: href({ ...base, lane: key, page: 1 }),
                active: key === lane,
                hint: fmtInt(l.shipments),
              };
            }),
          ]}
        />
        <FilterChip
          label="Driver"
          value={driverName ?? "Any"}
          options={[
            {
              label: "Any driver",
              href: href({ ...base, driver: undefined, page: 1 }),
              active: !driver,
            },
            {
              label: "Unassigned",
              href: href({ ...base, driver: "none", page: 1 }),
              active: driver === "none",
            },
            ...(drivers?.items ?? []).map((d) => ({
              label: d.name,
              href: href({ ...base, driver: d.id, page: 1 }),
              active: d.id === driver,
            })),
          ]}
        />
        <FilterChip
          label="Risk"
          value={RISKS.find((r) => r.key === risk)?.label ?? "Any"}
          options={[
            {
              label: "Any risk",
              href: href({ ...base, risk: undefined, page: 1 }),
              active: !risk,
            },
            ...RISKS.map((r) => ({
              label: r.label,
              href: href({ ...base, risk: r.key, page: 1 }),
              active: r.key === risk,
            })),
          ]}
        />
        {q && (
          <Link
            href={href({ ...base, q: undefined, page: 1 })}
            className="flex h-8 items-center gap-2 rounded-lg bg-ink px-3 text-[12px] text-white"
            title="Clear search"
          >
            <span className="text-white/60">Search</span> “{q}”{" "}
            <span className="text-white/60">✕</span>
          </Link>
        )}
        {anyFilter && (
          <Link
            href={href({ per, mode, sort, order })}
            className="px-2 text-[12px] text-muted hover:text-ink"
          >
            Clear filters
          </Link>
        )}
        <div className="ml-auto flex items-center gap-2 text-[12px] text-muted">
          <span>
            {SORT_LABEL[sort]}
            {sort !== "priority" && order === "desc" ? ", descending" : ""}
          </span>
          <FilterChip
            label="Sort"
            value=""
            align="right"
            options={[
              {
                label: "Risk, then soonest ETA",
                href: href({
                  ...base,
                  sort: "priority",
                  order: "asc",
                  page: 1,
                }),
                active: sort === "priority",
              },
              {
                label: "ETA, soonest first",
                href: href({ ...base, sort: "eta", order: "asc", page: 1 }),
                active: sort === "eta" && order === "asc",
              },
              {
                label: "ETA, latest first",
                href: href({ ...base, sort: "eta", order: "desc", page: 1 }),
                active: sort === "eta" && order === "desc",
              },
              {
                label: "Shipment number",
                href: href({ ...base, sort: "number", order: "asc", page: 1 }),
                active: sort === "number",
              },
              {
                label: "Status",
                href: href({ ...base, sort: "status", order: "asc", page: 1 }),
                active: sort === "status",
              },
            ]}
          />
        </div>
      </div>

      {mode === "board" && (
        <ShipmentsBoard
          items={data.items}
          tz={tz}
          flagged={flagged}
          total={data.total}
        />
      )}
      {mode === "map" && <ShipmentsMap items={data.items} now={now} />}

      {mode === "list" && (
        <div className="rounded-2xl border border-line bg-white">
          <ShipmentsTable
            items={data.items}
            flagged={flagged}
            sort={sortState}
            peekBase={listHref}
            peekId={peekId}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-line bg-panel px-5 py-3 text-[12px] text-muted">
            <p>
              Showing{" "}
              <span className="num font-medium text-ink">
                {from}–{to}
              </span>{" "}
              of {fmtInt(data.total)} shipments
            </p>
            <nav className="flex items-center gap-1" aria-label="Pagination">
              {page > 1 ? (
                <Link
                  href={href({ ...base, page: page - 1 })}
                  aria-label="Previous page"
                  className="rounded-md p-1 text-ink hover:bg-white"
                >
                  <ChevronLeft size={15} />
                </Link>
              ) : (
                <span className="p-1 text-faint">
                  <ChevronLeft size={15} />
                </span>
              )}
              {pageList(page, pages).map((p, i) =>
                p === "…" ? (
                  <span key={`gap-${i}`} className="px-1">
                    …
                  </span>
                ) : (
                  <Link
                    key={p}
                    href={href({ ...base, page: p })}
                    aria-current={p === page ? "page" : undefined}
                    className={clsx(
                      "num min-w-7 rounded-md px-2 py-1 text-center",
                      p === page
                        ? "bg-ink font-medium text-white"
                        : "text-ink-2 hover:bg-white",
                    )}
                  >
                    {p}
                  </Link>
                ),
              )}
              {page < pages ? (
                <Link
                  href={href({ ...base, page: page + 1 })}
                  aria-label="Next page"
                  className="rounded-md p-1 text-ink hover:bg-white"
                >
                  <ChevronRight size={15} />
                </Link>
              ) : (
                <span className="p-1 text-faint">
                  <ChevronRight size={15} />
                </span>
              )}
            </nav>
            <FilterChip
              label="Rows"
              value={String(per)}
              align="right"
              up
              className="[&>summary]:bg-white"
              options={SIZES.map((s) => ({
                label: `${s} rows`,
                href: href({ ...base, per: s, page: 1 }),
                active: s === per,
              }))}
            />
          </div>
        </div>
      )}
      {peekId && me && <ShipmentPeek id={peekId} closeHref={listHref} tz={tz} canDispatch={can(me.access, "dispatch", "edit")} />}
    </>
  );
}
