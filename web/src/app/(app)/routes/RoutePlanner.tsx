"use client";

import clsx from "clsx";
import { Check, ChevronDown, Download, GripVertical, Info, ListOrdered, Plus, Send, Sparkles, Trash2, Warehouse } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

import { DismissButton } from "@/components/agents/DismissButton";
import { Dialog, Field } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { MoreMenu } from "@/components/routes/MoreMenu";
import { PlanSwitcher, type PlanChoice } from "@/components/routes/PlanSwitcher";
import { toast } from "@/components/shell/Toaster";
import { AgentOrb, Avatar, Button, CompanyMark, Pill } from "@/components/ui";
import type { RoutePlan, RouteStopIn, Suggestion } from "@/lib/api";
import { hm } from "@/lib/clock";
import { CITY_COORDS, alongPath } from "@/lib/geo";

import { approveSuggestionAction, dismissSuggestionAction } from "@/app/(app)/agents/actions";

import { applyAction, createPlanAction, keepCurrentAction, optimizeAction, replaceStopsAction, updatePlanAction } from "./actions";

type Path = [number, number][];
type Option = { id: string; label: string; detail?: string };

const win = (a: string, b: string) => `${hm(a).replace(/ (AM|PM)$/, "")}–${hm(b)}`;
/** A window as the stop list shows it, without AM/PM (the ETA beside it carries that). */
const shortWin = (a: string, b: string) => `${hm(a).replace(/ (AM|PM)$/, "")}–${hm(b).replace(/ (AM|PM)$/, "")}`;
const mins = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;

const DEPOTS = [
  { name: "Oakland DC", lat: 37.8044, lng: -122.2711 },
  { name: "Stockton DC", lat: 37.9577, lng: -121.2908 },
  { name: "Sacramento DC", lat: 38.5816, lng: -121.4944 },
];

/** One row of the current-vs-optimized table; `good` colours the change pill. */
function Metric({ label, cur, opt, change, good }: { label: ReactNode; cur: string; opt: string; change: string; good: boolean | null }) {
  return (
    <tr className="border-t border-line">
      <td className="py-2.5 text-[13px]">{label}</td>
      <td className="num py-2.5 pl-2 text-right text-[13px] whitespace-nowrap text-faint">{cur}</td>
      <td className="num py-2.5 pl-2 text-right text-[13px] font-semibold whitespace-nowrap">{opt}</td>
      <td className="pt-[7px] pb-2 pl-2 text-right">
        <span
          className={clsx(
            "num inline-flex h-6 items-center rounded-full px-2 text-[12px] font-medium whitespace-nowrap",
            good === null ? "bg-panel text-muted" : good ? "bg-[#f3fbdd] text-[#4a6600]" : "bg-bad-bg text-bad",
          )}
        >
          {change}
        </span>
      </td>
    </tr>
  );
}

type KeyedStop = RouteStopIn & { key: string };
// The row being dragged: where it started and where it would land, how far the pointer has
// moved, and each row's position measured when the drag began.
type Drag = { key: string; from: number; to: number; startY: number; startScroll: number; dy: number; tops: number[]; heights: number[] };
const ROW_GAP = 8; // space-y-2 between rows

function EditStops({ plan, onClose }: { plan: RoutePlan; onClose: () => void }) {
  const [stops, setStops] = useState<KeyedStop[]>(
    plan.current.map((s) => ({ key: s.id, id: s.id, name: s.name, customer_id: s.customer_id, shipment_id: s.shipment_id, address: s.address, city: s.city, lat: s.lat, lng: s.lng, window_start: s.window_start, window_end: s.window_end, service_minutes: s.service_minutes, notes: s.notes })),
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  // Drag and drop with pointer events (mouse, touch and pen): the grabbed row follows the
  // pointer and the other rows slide aside to show where it will land. The order is only
  // changed when the row is dropped.
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragKey = drag?.key ?? null;
  const rows = useRef(new Map<string, HTMLLIElement>());
  const list = useRef<HTMLOListElement>(null);
  const newKeys = useRef(0);
  const cities = Object.keys(CITY_COORDS).sort();
  const moveTo = (from: number, to: number) =>
    setStops((p) => {
      if (to < 0 || to >= p.length || from === to) return p;
      const n = [...p];
      const [x] = n.splice(from, 1);
      n.splice(to, 0, x!);
      return n;
    });
  const startDrag = (e: ReactPointerEvent<HTMLButtonElement>, key: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId); // keep receiving moves outside the handle
    } catch {
      // the pointer is already gone; moves over the handle still work
    }
    // Measure every row once; while dragging, transforms move rows but not their layout.
    const tops: number[] = [];
    const heights: number[] = [];
    stops.forEach((s) => {
      const el = rows.current.get(s.key);
      tops.push(el?.offsetTop ?? 0);
      heights.push(el?.offsetHeight ?? 0);
    });
    const from = stops.findIndex((s) => s.key === key);
    setDrag({ key, from, to: from, startY: e.clientY, startScroll: list.current?.scrollTop ?? 0, dy: 0, tops, heights });
  };
  const dragMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const el = list.current;
    // Scroll the list when the pointer nears its top or bottom edge.
    if (el) {
      const r = el.getBoundingClientRect();
      if (e.clientY < r.top + 30) el.scrollTop -= 12;
      else if (e.clientY > r.bottom - 30) el.scrollTop += 12;
    }
    const dy = e.clientY - drag.startY + ((el?.scrollTop ?? 0) - drag.startScroll);
    const { from, tops, heights } = drag;
    const centre = tops[from]! + heights[from]! / 2 + dy;
    let to = from;
    for (let j = from + 1; j < tops.length; j++) if (centre > tops[j]! + heights[j]! / 2) to = j;
    for (let j = from - 1; j >= 0; j--) if (centre < tops[j]! + heights[j]! / 2) to = j;
    setDrag({ ...drag, dy, to });
  };
  const endDrag = () => {
    if (drag) moveTo(drag.from, drag.to);
    setDrag(null);
  };
  // How far each row is drawn from its place: the grabbed row follows the pointer, the rows
  // it has passed shift by one slot to open a gap.
  const offset = (j: number) => {
    if (!drag) return 0;
    if (j === drag.from) return drag.dy;
    const slot = drag.heights[drag.from]! + ROW_GAP;
    if (drag.from < drag.to && j > drag.from && j <= drag.to) return -slot;
    if (drag.to < drag.from && j >= drag.to && j < drag.from) return slot;
    return 0;
  };
  // The number a row would have if dropped now.
  const position = (j: number) => {
    if (!drag) return j;
    if (j === drag.from) return drag.to;
    const o = offset(j);
    return o < 0 ? j - 1 : o > 0 ? j + 1 : j;
  };
  const set = (i: number, patch: Partial<RouteStopIn>) => setStops((p) => p.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const city = String(f.get("city"));
    const [lng, lat] = CITY_COORDS[city]!;
    newKeys.current += 1;
    setStops((p) => [
      ...p,
      { key: `new-${newKeys.current}`, name: `${String(f.get("name")).trim() || "Stop"} · ${city}`, city, lat, lng, window_start: String(f.get("from")), window_end: String(f.get("to")), service_minutes: 15, address: "", notes: "" },
    ]);
    e.currentTarget.reset();
  };
  const save = () =>
    start(async () => {
      const r = await replaceStopsAction(
        plan.id,
        stops.map((s) => {
          const out: RouteStopIn & { key?: string } = { ...s };
          delete out.key;
          return out;
        }),
      );
      if (!r.ok) return setError(r.error);
      toast("Stops saved", "ETAs were recalculated.");
      onClose();
    });
  return (
    <Dialog title={`Edit stops · ${plan.code}`} onClose={onClose} wide>
      {error && <Notice tone="bad">{error}</Notice>}
      <p className="mb-2 text-[12px] text-muted">Drag a stop by its handle to change the order, or focus the handle and use the arrow keys.</p>
      <ol ref={list} className={clsx("relative max-h-[380px] space-y-2 overflow-y-auto", dragKey && "select-none")} aria-label="Stops in order">
        {stops.map((s, i) => (
          <li
            key={s.key}
            ref={(el) => {
              if (el) rows.current.set(s.key, el);
              else rows.current.delete(s.key);
            }}
            style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}
            className={clsx(
              "flex items-center gap-2 rounded-xl bg-panel px-2 py-2 text-[13px]",
              // Only the rows making room animate; the grabbed row tracks the pointer exactly.
              drag && dragKey !== s.key && "transition-transform duration-150 ease-out",
              dragKey === s.key && "relative z-10 bg-white shadow-pop ring-2 ring-brand",
            )}
          >
            <button
              type="button"
              onPointerDown={(e) => startDrag(e, s.key)}
              onPointerMove={dragMove}
              onPointerUp={endDrag}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                  e.preventDefault();
                  moveTo(i, e.key === "ArrowUp" ? i - 1 : i + 1);
                }
              }}
              className={clsx("touch-none rounded-md p-1 text-muted hover:bg-white hover:text-ink", dragKey === s.key ? "cursor-grabbing" : "cursor-grab")}
              aria-label={`Reorder ${s.name}, position ${i + 1} of ${stops.length}`}
              title="Drag to reorder"
            >
              <GripVertical size={16} />
            </button>
            <span className="num w-6 text-center font-semibold">{position(i) + 1}</span>
            <span className="min-w-0 flex-1 truncate">{s.name}</span>
            <input type="time" aria-label="Window opens" value={s.window_start} onChange={(e) => set(i, { window_start: e.target.value })} className="h-9 rounded-lg border border-line bg-white px-2" />
            <span className="text-muted">–</span>
            <input type="time" aria-label="Window closes" value={s.window_end} onChange={(e) => set(i, { window_end: e.target.value })} className="h-9 rounded-lg border border-line bg-white px-2" />
            <input type="number" min={0} max={480} aria-label="Service minutes" title="Minutes on site" value={s.service_minutes ?? 15} onChange={(e) => set(i, { service_minutes: Number(e.target.value) })} className="h-9 w-16 rounded-lg border border-line bg-white px-2 text-right" />
            <button onClick={() => setStops((p) => p.filter((_, j) => j !== i))} className="rounded-full p-1.5 text-muted hover:bg-white hover:text-bad" aria-label={`Remove ${s.name}`}>
              <Trash2 size={15} />
            </button>
          </li>
        ))}
        {stops.length === 0 && <li className="text-[13px] text-muted">No stops.</li>}
      </ol>
      <form onSubmit={add} className="mt-4 grid grid-cols-[1fr_1fr_110px_110px_auto] items-end gap-2">
        <Field label="Customer or place">
          <input name="name" required maxLength={100} className={inputClass} />
        </Field>
        <Field label="City">
          <select name="city" className={inputClass}>
            {cities.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input name="from" type="time" required defaultValue="09:00" className={inputClass} />
        </Field>
        <Field label="To">
          <input name="to" type="time" required defaultValue="12:00" className={inputClass} />
        </Field>
        <Button type="submit">
          <Plus size={15} /> Add
        </Button>
      </form>
      <p className="mt-2 text-[12px] text-muted">New stops are placed at the city centre until street addresses are geocoded.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={pending} onClick={save}>
          {pending ? "Saving…" : "Save stops"}
        </Button>
      </div>
    </Dialog>
  );
}

export function NewRouteButton({ drivers, vehicles, defaultDate, quiet = false }: { drivers: Option[]; vehicles: Option[]; defaultDate: string; quiet?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const depot = DEPOTS.find((d) => d.name === f.get("depot"))!;
    start(async () => {
      const r = await createPlanAction({
        name: String(f.get("name")),
        plan_date: String(f.get("date")),
        depart_time: String(f.get("depart")),
        depot,
        driver_id: String(f.get("driver")) || null,
        vehicle_id: String(f.get("vehicle")) || null,
        stops: [],
      });
      if (!r.ok) return setError(r.error);
      toast(`${r.plan.code} created`, "Add its stops next.");
      setOpen(false);
      router.push(`/routes?plan=${r.plan.id}&range=week`);
    });
  };
  return (
    <>
      <Button variant={quiet ? "outline" : "primary"} onClick={() => setOpen(true)} className={quiet ? "!h-10 !px-4 !text-[12px]" : undefined}>
        <Plus size={17} /> New route
      </Button>
      {open && (
        <Dialog title="New route" onClose={() => setOpen(false)}>
          <form onSubmit={submit} className="grid grid-cols-2 gap-4">
            {error && (
              <div className="col-span-2">
                <Notice tone="bad">{error}</Notice>
              </div>
            )}
            <Field label="Name" className="col-span-2 block">
              <input name="name" required maxLength={120} placeholder="e.g. East Bay loop" className={inputClass} />
            </Field>
            <Field label="Date">
              <input name="date" type="date" required defaultValue={defaultDate} className={inputClass} />
            </Field>
            <Field label="Departs">
              <input name="depart" type="time" required defaultValue="07:00" className={inputClass} />
            </Field>
            <Field label="Depot" className="col-span-2 block">
              <select name="depot" className={inputClass}>
                {DEPOTS.map((d) => (
                  <option key={d.name}>{d.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Driver">
              <select name="driver" className={inputClass}>
                <option value="">Unassigned</option>
                {drivers.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Vehicle">
              <select name="vehicle" className={inputClass}>
                <option value="">None</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="col-span-2 flex justify-end gap-2">
              <Button type="button" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={pending}>
                {pending ? "Creating…" : "Create route"}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}

/** A select that reads as plain text (the driver card), with a small chevron. */
function InlineSelect({ label, value, onChange, options, empty, className }: { label: string; value: string; onChange: (v: string) => void; options: Option[]; empty: string; className?: string }) {
  return (
    <span className="relative inline-flex max-w-full items-center">
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={clsx(
          "max-w-full cursor-pointer truncate rounded-md bg-transparent pr-4 [appearance:none] [field-sizing:content] hover:text-brand focus-visible:outline-2 focus-visible:outline-brand",
          className,
        )}
      >
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown size={12} strokeWidth={2.5} className="pointer-events-none absolute right-0 text-muted" />
    </span>
  );
}

const sign = (n: number) => (n < 0 ? "−" : n > 0 ? "+" : "±");

export function RoutePlanner({
  plan,
  plans,
  dayLabel,
  applyLabel,
  suggestion,
  sameOrder,
  currentRoad,
  proposedRoad,
  agentRoad,
  drivers,
  vehicles,
  canManage,
  isToday,
  nowMinutes,
}: {
  plan: RoutePlan;
  plans: PlanChoice[];
  dayLabel: string;
  applyLabel: string;
  /** The Route agent's open "resequence_route" suggestion for this plan. */
  suggestion: Suggestion | null;
  /** The suggestion proposes the same order as `plan.proposed`. */
  sameOrder: boolean;
  currentRoad: Path;
  proposedRoad: Path | null;
  /** The Route agent's suggested order on the roads, when there's no proposal yet. */
  agentRoad: Path | null;
  drivers: Option[];
  vehicles: Option[];
  canManage: boolean;
  isToday: boolean;
  nowMinutes: number;
}) {
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<"current" | "proposed">(plan.proposed ? "proposed" : "current");
  const [pending, start] = useTransition();
  const run = (fn: () => ReturnType<typeof optimizeAction>, done: (p: RoutePlan) => string) =>
    start(async () => {
      const r = await fn();
      if (!r.ok) return toast("Couldn't do that", r.error);
      toast(done(r.plan));
      if (r.plan.proposed) setView("proposed");
    });
  const stops = view === "proposed" && plan.proposed ? plan.proposed : plan.current;
  const cur = plan.current_metrics;
  const opt = plan.proposed_metrics;
  const agentMatch = sameOrder && suggestion ? suggestion : null;

  const apply = () =>
    start(async () => {
      if (agentMatch) {
        const r = await approveSuggestionAction(agentMatch.id);
        return toast(r.ok ? `${plan.code} reordered` : "Couldn't do that", r.ok ? undefined : r.error);
      }
      const r = await applyAction(plan.id);
      toast(r.ok ? `${r.plan.code} reordered` : "Couldn't do that", r.ok ? undefined : r.error);
    });
  const keep = () =>
    start(async () => {
      const r = await keepCurrentAction(plan.id);
      if (!r.ok) return toast("Couldn't do that", r.error);
      // The agent proposed this same order: close its suggestion too.
      if (agentMatch) await dismissSuggestionAction(agentMatch.id, "Kept the current order in the route planner");
      toast("Kept the current order");
      setView("current");
    });
  const approveSuggestion = (s: Suggestion) =>
    start(async () => {
      const r = await approveSuggestionAction(s.id);
      toast(r.ok ? `${plan.code} reordered` : "Couldn't do that", r.ok ? undefined : r.error);
    });

  const points: MapPoint[] = [
    { lng: plan.depot_lng, lat: plan.depot_lat, kind: "depot", layer: "stops" },
    ...stops.map((s) => ({
      lng: s.lng,
      lat: s.lat,
      label: String(s.position),
      kind: "stop" as const,
      tone: s.late_minutes > 0 ? ("bad" as const) : s.moved ? ("brand" as const) : ("dark" as const),
      layer: s.late_minutes > 0 ? "alerts" : "stops",
    })),
  ];
  // Where the truck should be now (today's plan, between departure and return), by schedule.
  const startMin = Number(plan.depart_time.slice(0, 2)) * 60 + Number(plan.depart_time.slice(3));
  const endMin = Number(cur.finish.slice(0, 2)) * 60 + Number(cur.finish.slice(3));
  if (isToday && nowMinutes > startMin && nowMinutes < endMin && currentRoad.length > 1) {
    const [lng, lat] = alongPath(currentRoad, (nowMinutes - startMin) / (endMin - startMin));
    points.push({ lng, lat, kind: "vehicle", layer: "vehicles" });
  }
  const lines: MapLine[] = [{ coords: currentRoad, color: "#8a8a94", width: 3, dashed: true, layer: "routes" }];
  if (proposedRoad ?? agentRoad) lines.push({ coords: (proposedRoad ?? agentRoad)!, color: "#5b3cf2", width: 4, layer: "proposal" });

  const pct = (a: number, b: number) => (a ? `${sign(b - a)}${Math.abs(((b - a) / a) * 100).toFixed(1)}%` : "—");
  const better = (a: number, b: number, lowerIsBetter = true) => (a === b ? null : lowerIsBetter ? b < a : b > a);
  const late = stops.filter((s) => s.late_minutes > 0).length;
  const lateNow = new Map(plan.current.map((s) => [s.id, s.late_minutes]));

  const menu = [
    ...(canManage ? [{ label: "Edit stops", icon: <ListOrdered size={15} />, onSelect: () => setEditing(true) }] : []),
    { label: "Export manifest", icon: <Download size={15} />, href: `/api/route-plans/${plan.id}/manifest` },
    ...(canManage && plan.status !== "dispatched" && plan.stops > 0
      ? [{ label: "Dispatch route", icon: <Send size={15} />, disabled: pending, onSelect: () => run(() => updatePlanAction(plan.id, { status: "dispatched" }), () => "Route dispatched") }]
      : []),
  ];

  const legendBtn = (v: "current" | "proposed") => clsx("flex h-6 items-center gap-1.5 rounded-full px-2 hover:bg-panel", view === v && "bg-panel font-medium");
  const darkBtn = "flex h-[34px] items-center gap-1.5 rounded-full bg-ink px-3.5 text-[12px] font-medium text-white hover:bg-ink-2 disabled:opacity-50";
  const outlineBtn = "flex h-[34px] items-center rounded-full border border-line-strong bg-white px-3.5 text-[12px] font-medium hover:bg-panel disabled:opacity-50";
  const ghostBtn = "flex h-[34px] items-center rounded-full px-3 text-[12px] font-medium text-ink-2 hover:bg-panel disabled:opacity-50";

  return (
    <div className="grid gap-5 xl:h-[calc(100dvh-152px)] xl:min-h-[640px] xl:grid-cols-[380px_minmax(0,1fr)]">
      {/* Route, driver and stops */}
      <section aria-label={`${plan.code} stops`} className="flex min-h-0 flex-col rounded-3xl bg-panel px-5 pt-5 pb-3 max-xl:max-h-[820px]">
        <div className="flex flex-col gap-3 pb-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <PlanSwitcher current={plan.id} plans={plans} />
              <p className="num truncate text-[12px] leading-4 text-muted">
                {dayLabel} · {plan.stops} stop{plan.stops === 1 ? "" : "s"} · departs {hm(plan.depart_time)}
              </p>
            </div>
            <div className="-mt-1 -mr-1.5 flex shrink-0 items-center gap-1">
              {plan.status !== "scheduled" && (
                <Pill tone={plan.status === "dispatched" ? "brand" : plan.status === "completed" ? "ok" : "neutral"} className="!py-0.5 capitalize">
                  {plan.status}
                </Pill>
              )}
              <MoreMenu items={menu} label={`More actions for ${plan.code}`} />
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-3xl bg-white p-3">
            <Avatar name={plan.driver?.label ?? "?"} size={38} />
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1 leading-4">
              {canManage ? (
                <>
                  <InlineSelect
                    label="Driver"
                    value={plan.driver?.id ?? ""}
                    onChange={(v) => run(() => updatePlanAction(plan.id, { driver_id: v || null }), () => "Driver updated")}
                    options={drivers}
                    empty="No driver"
                    className="text-[13px] font-medium"
                  />
                  <InlineSelect
                    label="Vehicle"
                    value={plan.vehicle?.id ?? ""}
                    onChange={(v) => run(() => updatePlanAction(plan.id, { vehicle_id: v || null }), () => "Vehicle updated")}
                    options={vehicles}
                    empty="No vehicle"
                    className="text-[12px] text-muted"
                  />
                </>
              ) : (
                <>
                  <p className="truncate text-[13px] font-medium">{plan.driver?.label ?? "No driver"}</p>
                  <p className="truncate text-[12px] text-muted">{plan.vehicle ? `${plan.vehicle.label} · ${plan.vehicle.detail}` : "No vehicle"}</p>
                </>
              )}
            </div>
          </div>
        </div>

        <ol className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:none]" aria-label={view === "proposed" ? "Optimized stop order" : "Stop order"}>
          {stops.map((s) => {
            // In the optimized order: this stop is late in the current order but not in this one.
            const fixed = view === "proposed" && s.late_minutes === 0 && (lateNow.get(s.id) ?? 0) > 0;
            const tone = s.late_minutes > 0 ? "bad" : s.moved || fixed ? "brand" : null;
            return (
              <li key={s.id} className="flex items-center gap-3 border-t border-line pt-[7px] pb-2">
                <span
                  className={clsx(
                    "num flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-medium text-white",
                    tone === "bad" ? "bg-bad" : tone === "brand" ? "bg-brand" : "bg-ink",
                  )}
                >
                  {s.position}
                </span>
                <CompanyMark name={s.name} size={24} />
                <div className="flex min-w-0 flex-1 flex-col gap-1 leading-4">
                  <p className="truncate text-[13px] font-medium">{s.name}</p>
                  <p className={clsx("num truncate text-[12px]", tone === "bad" ? "text-bad" : tone === "brand" ? "text-brand" : "text-muted")}>
                    <span title={`Window ${win(s.window_start, s.window_end)}`}>Window {shortWin(s.window_start, s.window_end)}</span>
                    {s.late_minutes > 0 && ` · ${s.late_minutes} min late`}
                    {s.moved > 0 && ` · Moved up ${s.moved}`}
                    {s.moved < 0 && ` · Moved down ${-s.moved}`}
                    {fixed && " · Was late · fixed"}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end text-[12px] leading-4">
                  <span className="num font-medium">{hm(s.eta)}</span>
                  <span className="text-muted">ETA</span>
                </div>
              </li>
            );
          })}
          {plan.stops === 0 ? (
            <li className="border-t border-line py-4 text-[13px] text-muted">
              No stops yet.{" "}
              {canManage && (
                <button onClick={() => setEditing(true)} className="font-medium text-brand hover:underline">
                  Add stops
                </button>
              )}
            </li>
          ) : (
            <li className="flex items-center gap-3 border-t border-line py-3 text-[13px]">
              <Warehouse size={16} className="mx-1 shrink-0 text-ink-2" />
              <span className="min-w-0 flex-1 truncate text-ink-2">Return to {plan.depot_name}</span>
              <span className="num text-[12px] font-medium">{hm(view === "proposed" && opt ? opt.finish : cur.finish)}</span>
            </li>
          )}
        </ol>
      </section>

      {/* Map with the optimization card */}
      <section aria-label="Route map" className="relative isolate min-h-[620px] overflow-hidden rounded-3xl bg-panel xl:min-h-0">
        <MapView
          className="absolute inset-0"
          points={points}
          lines={lines}
          controlsVariant="square"
          padding={{ top: 80, bottom: 80, left: 70, right: 500 }}
          layers={[
            { key: "routes", label: "Current route" },
            { key: "proposal", label: agentRoad ? "Route agent order" : "Optimized route", unavailable: proposedRoad || agentRoad ? undefined : "Run Optimize first" },
            { key: "stops", label: "Warehouses and stops" },
            { key: "vehicles", label: "Vehicle", unavailable: isToday ? undefined : "Shown on the day of the route" },
            { key: "alerts", label: "Late stops" },
            { key: "traffic", label: "Traffic", unavailable: "No live traffic source connected" },
          ]}
        />
        <div className="absolute top-4 left-4 flex flex-wrap items-center gap-1 rounded-full bg-white p-1 text-[12px] shadow-card">
          {plan.proposed ? (
            <>
              <button type="button" onClick={() => setView("current")} aria-pressed={view === "current"} title="Show the current order" className={legendBtn("current")}>
                <span className="w-4 border-t-2 border-dotted border-[#8a8a94]" /> Current plan · {cur.distance_mi} mi
              </button>
              <button type="button" onClick={() => setView("proposed")} aria-pressed={view === "proposed"} title="Show the optimized order" className={clsx(legendBtn("proposed"), "text-brand")}>
                <span className="w-4 border-t-2 border-brand" /> {agentMatch ? "AI optimized" : "Optimized"} · {opt?.distance_mi} mi
              </button>
            </>
          ) : (
            <>
              <span className="flex h-6 items-center gap-1.5 px-2">
                <span className="w-4 border-t-2 border-dotted border-[#8a8a94]" /> Current plan · {cur.distance_mi} mi
              </span>
              {agentRoad && (
                <span className="flex h-6 items-center gap-1.5 px-2 text-brand" title="The Route agent's suggested order. Compare orders shows its numbers.">
                  <span className="w-4 border-t-2 border-brand" /> Route agent order
                </span>
              )}
            </>
          )}
          {!plan.road_times && <span className="px-2 text-warn">Straight-line estimates (routing engine offline)</span>}
        </div>

        <section aria-label="Route optimization" className="absolute right-4 bottom-4 z-[1] flex w-[420px] max-w-[calc(100%-32px)] flex-col gap-4 rounded-3xl bg-white p-5 shadow-pop">
          {opt ? (
            <>
              <header className="flex items-center gap-3">
                <AgentOrb size={32} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 className="truncate text-[15px] leading-5 font-medium">A better route is available</h3>
                  <p className="eyebrow !text-brand">{agentMatch ? `Route agent${agentMatch.impact ? ` · ${agentMatch.impact}` : ""}` : "Optimizer · best order found"}</p>
                </div>
              </header>
              <table className="w-full">
                <thead>
                  <tr className="eyebrow">
                    <th className="pb-2 text-left font-normal">Metric</th>
                    <th className="pb-2 text-right font-normal">Current</th>
                    <th className="pb-2 text-right font-normal !text-brand">Optimized</th>
                    <th className="pb-2 text-right font-normal">Change</th>
                  </tr>
                </thead>
                <tbody>
                  <Metric label="Distance" cur={`${cur.distance_mi} mi`} opt={`${opt.distance_mi} mi`} change={pct(cur.distance_mi, opt.distance_mi)} good={better(cur.distance_mi, opt.distance_mi)} />
                  <Metric label="Drive time" cur={mins(cur.drive_minutes)} opt={mins(opt.drive_minutes)} change={`${sign(opt.drive_minutes - cur.drive_minutes)}${Math.abs(opt.drive_minutes - cur.drive_minutes)} min`} good={better(cur.drive_minutes, opt.drive_minutes)} />
                  <Metric label="Fuel cost" cur={`$${cur.fuel_cost.toFixed(2)}`} opt={`$${opt.fuel_cost.toFixed(2)}`} change={`${sign(opt.fuel_cost - cur.fuel_cost)}$${Math.abs(opt.fuel_cost - cur.fuel_cost).toFixed(2)}`} good={better(cur.fuel_cost, opt.fuel_cost)} />
                  <Metric label="Stops in window" cur={`${cur.in_window} of ${cur.stops}`} opt={`${opt.in_window} of ${opt.stops}`} change={`${sign(opt.in_window - cur.in_window)}${Math.abs(opt.in_window - cur.in_window)}`} good={better(cur.in_window, opt.in_window, false)} />
                  <Metric label="CO₂" cur={`${cur.co2_kg} kg`} opt={`${opt.co2_kg} kg`} change={pct(cur.co2_kg, opt.co2_kg)} good={better(cur.co2_kg, opt.co2_kg)} />
                </tbody>
              </table>
              {(plan.reason || agentMatch?.body) && (
                <p className="flex items-start gap-2 rounded-2xl bg-brand-50 p-3 text-[12px] leading-4 text-[#55565c]">
                  <Info size={15} className="mt-px shrink-0 fill-brand text-white" /> <span className="line-clamp-4">{plan.reason || agentMatch?.body}</span>
                </p>
              )}
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" disabled={pending} onClick={apply} className={darkBtn}>
                    <Check size={15} /> {pending ? "Working…" : applyLabel}
                  </button>
                  <button type="button" onClick={() => setEditing(true)} className={outlineBtn}>
                    Edit stops
                  </button>
                  <button type="button" disabled={pending} onClick={keep} className={ghostBtn}>
                    Keep current
                  </button>
                </div>
              )}
            </>
          ) : suggestion ? (
            <>
              <header className="flex items-center gap-3">
                <AgentOrb size={32} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 className="text-[15px] leading-5 font-medium">{suggestion.title}</h3>
                  <p className="eyebrow !text-brand">Route agent{suggestion.impact ? ` · ${suggestion.impact}` : ""}</p>
                </div>
              </header>
              <CurrentSummary cur={cur} />
              {suggestion.body && (
                <p className="flex items-start gap-2 rounded-2xl bg-brand-50 p-3 text-[12px] leading-4 text-[#55565c]">
                  <Info size={15} className="mt-px shrink-0 fill-brand text-white" /> <span className="line-clamp-5">{suggestion.body}</span>
                </p>
              )}
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" disabled={pending} onClick={() => approveSuggestion(suggestion)} className={darkBtn}>
                    <Check size={15} /> {pending ? "Working…" : applyLabel}
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => run(() => optimizeAction(plan.id), (p) => (p.proposed ? "Comparison ready" : "This order is already the best found"))}
                    className={outlineBtn}
                  >
                    Compare orders
                  </button>
                  <DismissButton id={suggestion.id} className={ghostBtn} />
                </div>
              )}
            </>
          ) : (
            <>
              <header className="flex items-center gap-3">
                <AgentOrb size={32} />
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <h3 className="text-[15px] leading-5 font-medium">{plan.stops > 1 ? "Route summary" : "Add stops to plan this route"}</h3>
                  <p className="eyebrow">{late ? `${late} stop${late === 1 ? "" : "s"} outside the window` : plan.stops > 1 ? "No better order proposed" : "Current plan"}</p>
                </div>
              </header>
              <CurrentSummary cur={cur} />
              {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                  {plan.stops > 1 && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => run(() => optimizeAction(plan.id), (p) => (p.proposed ? "Found a better order" : "This order is already the best found"))}
                      className={clsx(darkBtn, "!bg-brand hover:!bg-brand-600")}
                    >
                      <Sparkles size={15} /> {pending ? "Optimizing…" : "Optimize stop order"}
                    </button>
                  )}
                  <button type="button" onClick={() => setEditing(true)} className={outlineBtn}>
                    {plan.stops > 1 ? "Edit stops" : (
                      <>
                        <Plus size={15} className="mr-1" /> Add stops
                      </>
                    )}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </section>

      {editing && <EditStops plan={plan} onClose={() => setEditing(false)} />}
    </div>
  );
}

/** The current plan's numbers, as a compact four-up row. */
function CurrentSummary({ cur }: { cur: RoutePlan["current_metrics"] }) {
  const cells: [string, string, boolean][] = [
    ["Distance", `${cur.distance_mi} mi`, false],
    ["Drive time", mins(cur.drive_minutes), false],
    ["Fuel", `$${cur.fuel_cost.toFixed(2)}`, false],
    ["In window", `${cur.in_window} of ${cur.stops}`, cur.in_window < cur.stops],
  ];
  return (
    <dl className="grid grid-cols-4 gap-3 border-t border-line pt-3">
      {cells.map(([k, v, bad]) => (
        <div key={k} className="flex flex-col gap-1">
          <dt className="eyebrow">{k}</dt>
          <dd className={clsx("num text-[15px] leading-5 font-light tracking-[-0.01em]", bad && "text-bad")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
