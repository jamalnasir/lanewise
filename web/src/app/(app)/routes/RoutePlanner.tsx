"use client";

import clsx from "clsx";
import { Check, Download, GripVertical, Info, Plus, Sparkles, Trash2, Warehouse } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition, type FormEvent, type PointerEvent as ReactPointerEvent } from "react";

import { Dialog, Field } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { MapView, type MapLine, type MapPoint } from "@/components/MapView";
import { toast } from "@/components/shell/Toaster";
import { Avatar, Button, CompanyMark, Panel, Pill } from "@/components/ui";
import type { RoutePlan, RouteStopIn } from "@/lib/api";
import { hm } from "@/lib/clock";
import { CITY_COORDS, alongPath } from "@/lib/geo";

import { applyAction, createPlanAction, keepCurrentAction, optimizeAction, replaceStopsAction, updatePlanAction } from "./actions";

type Path = [number, number][];
type Option = { id: string; label: string; detail?: string };

const win = (a: string, b: string) => `${hm(a).replace(/ (AM|PM)$/, "")}–${hm(b)}`;
const mins = (m: number) => `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m`;

const DEPOTS = [
  { name: "Oakland DC", lat: 37.8044, lng: -122.2711 },
  { name: "Stockton DC", lat: 37.9577, lng: -121.2908 },
  { name: "Sacramento DC", lat: 38.5816, lng: -121.4944 },
];

function Metric({ label, cur, opt, better, unit }: { label: string; cur: string; opt: string; better: string; unit?: string }) {
  return (
    <tr className="border-t border-line text-[14px]">
      <td className="py-2.5">{label}</td>
      <td className="num py-2.5 text-right text-muted">{cur}</td>
      <td className="num py-2.5 text-right font-medium">{opt}</td>
      <td className="py-2.5 text-right">
        <span className={clsx("num rounded-full px-2 py-0.5 text-[12.5px]", better.startsWith("−") || better.startsWith("+") ? "bg-[#ecfccb] text-[#3f6212]" : "bg-panel text-muted")}>
          {better}
          {unit}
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
      <p className="mb-2 text-[13px] text-muted">Drag a stop by its handle to change the order, or focus the handle and use the arrow keys.</p>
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
              "flex items-center gap-2 rounded-xl bg-panel px-2 py-2 text-[14px]",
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
        {stops.length === 0 && <li className="text-[14px] text-muted">No stops.</li>}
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
      <p className="mt-2 text-[12.5px] text-muted">New stops are placed at the city centre until street addresses are geocoded.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={pending} onClick={save}>
          {pending ? "Saving…" : "Save stops"}
        </Button>
      </div>
    </Dialog>
  );
}

export function NewRouteButton({ drivers, vehicles, defaultDate }: { drivers: Option[]; vehicles: Option[]; defaultDate: string }) {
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
      <Button variant="primary" onClick={() => setOpen(true)}>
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

export function RoutePlanner({
  plan,
  currentRoad,
  proposedRoad,
  drivers,
  vehicles,
  canManage,
  isToday,
  nowMinutes,
}: {
  plan: RoutePlan;
  currentRoad: Path;
  proposedRoad: Path | null;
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
  if (proposedRoad) lines.push({ coords: proposedRoad, color: "#5b3cf2", width: 4, layer: "proposal" });

  const pctChange = (a: number, b: number) => (a ? `${b - a < 0 ? "−" : "+"}${Math.abs(((b - a) / a) * 100).toFixed(1)}%` : "—");

  return (
    <div className="grid grid-cols-[400px_1fr] gap-5">
      <Panel className="p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[19px] font-medium">
              {plan.code} · {plan.name}
            </p>
            <p className="text-[13.5px] text-muted">
              {plan.plan_date} · {plan.stops} stops · departs {hm(plan.depart_time)} · back {hm(cur.finish)}
            </p>
          </div>
          <Pill tone={plan.status === "dispatched" ? "brand" : plan.status === "completed" ? "ok" : "neutral"}>{plan.status}</Pill>
        </div>

        <div className="mt-4 space-y-2 rounded-2xl bg-white p-3.5 shadow-card">
          <div className="flex items-center gap-3">
            <Avatar name={plan.driver?.label ?? "?"} size={38} />
            {canManage ? (
              <div className="grid flex-1 grid-cols-2 gap-2">
                <select
                  aria-label="Driver"
                  value={plan.driver?.id ?? ""}
                  onChange={(e) => run(() => updatePlanAction(plan.id, { driver_id: e.target.value || null }), () => "Driver updated")}
                  className="h-9 rounded-lg border border-line bg-white px-2 text-[13.5px]"
                >
                  <option value="">No driver</option>
                  {drivers.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Vehicle"
                  value={plan.vehicle?.id ?? ""}
                  onChange={(e) => run(() => updatePlanAction(plan.id, { vehicle_id: e.target.value || null }), () => "Vehicle updated")}
                  className="h-9 rounded-lg border border-line bg-white px-2 text-[13.5px]"
                >
                  <option value="">No vehicle</option>
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="leading-tight">
                <p className="font-medium">{plan.driver?.label ?? "No driver"}</p>
                <p className="text-[13px] text-muted">{plan.vehicle ? `${plan.vehicle.label} · ${plan.vehicle.detail}` : "No vehicle"}</p>
              </div>
            )}
          </div>
        </div>

        {plan.proposed && (
          <div className="mt-4 flex rounded-full bg-panel p-1 text-[13.5px]">
            {(["current", "proposed"] as const).map((v) => (
              <button key={v} onClick={() => setView(v)} className={clsx("flex-1 rounded-full py-1.5", view === v ? "bg-white font-medium shadow-card" : "text-muted")}>
                {v === "current" ? "Current order" : "Optimized order"}
              </button>
            ))}
          </div>
        )}

        <ol className="mt-3 divide-y divide-line">
          {stops.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5">
              <span className={clsx("num flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold text-white", s.late_minutes > 0 ? "bg-bad" : s.moved ? "bg-brand" : "bg-ink")}>{s.position}</span>
              <CompanyMark name={s.name} size={28} />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="truncate text-[14.5px] font-medium">{s.name}</p>
                <p className={clsx("num truncate text-[12.5px]", s.late_minutes > 0 ? "text-bad" : s.moved ? "text-brand" : "text-muted")}>
                  Window {win(s.window_start, s.window_end)}
                  {s.late_minutes > 0 && ` · ${s.late_minutes} min late`}
                  {s.moved > 0 && ` · moved up ${s.moved}`}
                  {s.moved < 0 && ` · moved down ${-s.moved}`}
                </p>
              </div>
              <div className="text-right leading-tight">
                <p className="num text-[14.5px] font-medium">{hm(s.eta)}</p>
                <p className="text-[11.5px] text-muted">ETA</p>
              </div>
            </li>
          ))}
          <li className="flex items-center gap-3 py-2.5 text-[14.5px]">
            <Warehouse size={18} className="mx-1.5 text-ink-2" />
            <span className="flex-1">Return to {plan.depot_name}</span>
            <span className="num font-medium">{hm(view === "proposed" && opt ? opt.finish : cur.finish)}</span>
          </li>
        </ol>
        {plan.stops === 0 && <p className="py-4 text-[14px] text-muted">No stops yet.</p>}

        <div className="mt-4 flex flex-wrap gap-2">
          {canManage && (
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit stops
            </Button>
          )}
          <a href={`/api/route-plans/${plan.id}/manifest`} className="flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-4 text-[13.5px] font-medium hover:bg-panel">
            <Download size={15} /> Export manifest
          </a>
          {canManage && plan.status !== "dispatched" && plan.stops > 0 && (
            <Button size="sm" onClick={() => run(() => updatePlanAction(plan.id, { status: "dispatched" }), () => "Route dispatched")}>
              Dispatch route
            </Button>
          )}
        </div>
      </Panel>

      <Panel className="relative min-h-[760px] overflow-hidden">
        <MapView
          className="absolute inset-0"
          points={points}
          lines={lines}
          padding={{ top: 90, bottom: 90, left: 70, right: opt ? 460 : 90 }}
          layers={[
            { key: "routes", label: "Current route" },
            { key: "proposal", label: "Optimized route", unavailable: proposedRoad ? undefined : "Run Optimize first" },
            { key: "stops", label: "Warehouses and stops" },
            { key: "vehicles", label: "Vehicle", unavailable: isToday ? undefined : "Shown on the day of the route" },
            { key: "alerts", label: "Late stops" },
            { key: "traffic", label: "Traffic", unavailable: "No live traffic source connected" },
          ]}
        />
        <div className="absolute top-4 left-4 flex gap-4 rounded-full bg-white px-4 py-2 text-[13px] shadow-card">
          <span className="flex items-center gap-1.5">
            <span className="w-5 border-t-2 border-dashed border-[#8a8a94]" /> Current · {cur.distance_mi} mi
          </span>
          {opt && (
            <span className="flex items-center gap-1.5 text-brand">
              <span className="w-5 border-t-[3px] border-brand" /> Optimized · {opt.distance_mi} mi
            </span>
          )}
          {!plan.road_times && <span className="text-warn">Straight-line estimates (routing engine offline)</span>}
        </div>

        <div className="absolute right-4 bottom-4 w-[430px] rounded-3xl bg-white p-5 shadow-pop">
          {opt ? (
            <>
              <p className="flex items-center gap-2 text-[16px] font-medium">
                <Sparkles size={17} className="text-brand" /> A better order is available
              </p>
              <table className="mt-3 w-full">
                <thead>
                  <tr className="eyebrow">
                    <th className="pb-2 text-left font-medium">Metric</th>
                    <th className="pb-2 text-right font-medium">Current</th>
                    <th className="pb-2 text-right font-medium text-brand">Optimized</th>
                    <th className="pb-2 text-right font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  <Metric label="Distance" cur={`${cur.distance_mi} mi`} opt={`${opt.distance_mi} mi`} better={pctChange(cur.distance_mi, opt.distance_mi)} />
                  <Metric label="Drive time" cur={mins(cur.drive_minutes)} opt={mins(opt.drive_minutes)} better={`${opt.drive_minutes - cur.drive_minutes <= 0 ? "−" : "+"}${Math.abs(opt.drive_minutes - cur.drive_minutes)} min`} />
                  <Metric label="Fuel cost" cur={`$${cur.fuel_cost.toFixed(2)}`} opt={`$${opt.fuel_cost.toFixed(2)}`} better={`${opt.fuel_cost - cur.fuel_cost <= 0 ? "−" : "+"}$${Math.abs(opt.fuel_cost - cur.fuel_cost).toFixed(2)}`} />
                  <Metric label="Stops in window" cur={`${cur.in_window} of ${cur.stops}`} opt={`${opt.in_window} of ${opt.stops}`} better={`${opt.in_window - cur.in_window >= 0 ? "+" : "−"}${Math.abs(opt.in_window - cur.in_window)}`} />
                  <Metric label="CO₂" cur={`${cur.co2_kg} kg`} opt={`${opt.co2_kg} kg`} better={pctChange(cur.co2_kg, opt.co2_kg)} />
                </tbody>
              </table>
              {plan.reason && (
                <p className="mt-3 flex gap-2 rounded-2xl bg-brand-50 p-3 text-[13px] leading-snug text-ink-2">
                  <Info size={15} className="mt-0.5 shrink-0 text-brand" /> {plan.reason}
                </p>
              )}
              {canManage && (
                <div className="mt-3 flex gap-2">
                  <Button variant="dark" size="sm" disabled={pending} onClick={() => run(() => applyAction(plan.id), (p) => `${p.code} reordered`)}>
                    <Check size={15} /> Apply optimized order
                  </Button>
                  <Button variant="ghost" size="sm" disabled={pending} onClick={() => run(() => keepCurrentAction(plan.id), () => "Kept the current order")}>
                    Keep current
                  </Button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="text-[16px] font-medium">Route summary</p>
              <div className="mt-3 grid grid-cols-4 gap-3 text-[13px]">
                {[
                  ["Distance", `${cur.distance_mi} mi`],
                  ["Drive time", mins(cur.drive_minutes)],
                  ["Fuel", `$${cur.fuel_cost.toFixed(2)}`],
                  ["In window", `${cur.in_window}/${cur.stops}`],
                ].map(([k, v]) => (
                  <div key={k}>
                    <p className="eyebrow">{k}</p>
                    <p className={clsx("num mt-1 text-[16px] font-medium", k === "In window" && cur.in_window < cur.stops && "text-bad")}>{v}</p>
                  </div>
                ))}
              </div>
              {canManage && plan.stops > 1 && (
                <Button variant="primary" size="sm" className="mt-4" disabled={pending} onClick={() => run(() => optimizeAction(plan.id), (p) => (p.proposed ? "Found a better order" : "This order is already the best found"))}>
                  <Sparkles size={15} /> {pending ? "Optimizing…" : "Optimize stop order"}
                </Button>
              )}
            </>
          )}
        </div>
      </Panel>

      {editing && <EditStops plan={plan} onClose={() => setEditing(false)} />}
    </div>
  );
}
