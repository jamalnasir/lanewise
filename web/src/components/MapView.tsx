"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import clsx from "clsx";
import { LngLatBounds, Map as MapLibre, Marker, setWorkerUrl } from "maplibre-gl";
import { Layers, Locate, Maximize2, Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";

// Served from public/ (copied by scripts/copy-maplibre-worker.mjs on npm install).
setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

export type MapPoint = {
  lng: number;
  lat: number;
  label?: string;
  kind?: "stop" | "depot" | "vehicle" | "alert" | "dot";
  tone?: "dark" | "brand" | "warn" | "bad" | "muted";
  /** A key from `layers`: hidden while that layer is switched off. */
  layer?: string;
  /** Optional label card beside the marker (e.g. the selected load). */
  callout?: { title: string; note?: string; tone?: "bad" | "warn" | "muted" };
};

export type MapLine = {
  coords: [number, number][];
  color: string;
  width?: number;
  dashed?: boolean;
  layer?: string;
};

/** Switchable map layers, shown in the Layers panel. `unavailable` greys the switch out. */
export type MapLayer = { key: string; label: string; defaultOn?: boolean; unavailable?: string };

// Free CARTO basemaps with attribution: a label-quiet light style and a standard one. Swap for
// a paid provider (MapTiler, AWS Location Service) before production traffic.
const STYLES = {
  muted: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json",
  standard: "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json",
} as const;
type StyleKey = keyof typeof STYLES;

const toneColor = { dark: "#0e0e12", brand: "#5b3cf2", warn: "#f59e0b", bad: "#d92d20", muted: "#a1a1a8" };

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const calloutTone = { bad: "#d92d20", warn: "#b45309", muted: "#6c6c76" };

function markerEl(p: MapPoint) {
  const el = markerBody(p);
  if (!p.callout) return el;
  const c = p.callout;
  const wrap = document.createElement("div");
  wrap.appendChild(el);
  const card = document.createElement("div");
  card.style.cssText =
    "position:absolute;left:calc(100% + 8px);top:50%;transform:translateY(-50%);white-space:nowrap;background:#fff;border-radius:10px;padding:6px 10px;box-shadow:0 4px 12px -2px rgba(10,15,31,.12),0 1px 3px rgba(10,15,31,.06);font:500 12px/16px var(--font-geist-sans),sans-serif;color:#0e0e12;pointer-events:none";
  card.innerHTML = `<div>${esc(c.title)}</div>${c.note ? `<div style="font-weight:400;color:${calloutTone[c.tone ?? "muted"]}">${esc(c.note)}</div>` : ""}`;
  wrap.appendChild(card);
  return wrap;
}

function markerBody(p: MapPoint) {
  const el = document.createElement("div");
  const color = toneColor[p.tone ?? "dark"];
  if (p.kind === "depot") {
    el.innerHTML = `<div style="width:40px;height:40px;border-radius:12px;background:#0e0e12;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff,0 6px 16px rgba(0,0,0,.25)"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21V9l9-6 9 6v12"/><path d="M9 21v-6h6v6"/></svg></div>`;
  } else if (p.kind === "vehicle") {
    el.innerHTML = `<div style="width:26px;height:26px;border-radius:999px;background:${color};display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4"><rect x="2" y="7" width="12" height="10" rx="1"/><path d="M14 10h4l3 3v4h-7"/></svg></div>`;
  } else if (p.kind === "alert") {
    el.innerHTML = `<div style="width:34px;height:34px;border-radius:999px;background:rgba(245,158,11,.22);display:flex;align-items:center;justify-content:center"><div style="width:20px;height:20px;border-radius:999px;background:#f59e0b;box-shadow:0 0 0 3px #fff"></div></div>`;
  } else if (p.kind === "dot") {
    el.innerHTML = `<div style="width:12px;height:12px;border-radius:999px;background:${color};box-shadow:0 0 0 3px #fff"></div>`;
  } else {
    el.innerHTML = `<div style="min-width:30px;height:30px;padding:0 6px;border-radius:999px;background:${color};color:#fff;font:600 13px var(--font-geist-sans),sans-serif;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 3px #fff">${p.label ?? ""}</div>`;
  }
  return el;
}

export function MapView({
  points = [],
  lines = [],
  className,
  padding = 60,
  controls = true,
  layers = [],
  controlsRight = 16,
  controlsVariant = "round",
}: {
  points?: MapPoint[];
  lines?: MapLine[];
  className?: string;
  padding?: number | { top: number; bottom: number; left: number; right: number };
  controls?: boolean;
  layers?: MapLayer[];
  /** Distance of the map controls from the right edge, in px (to clear an overlay panel). */
  controlsRight?: number;
  /** "square": compact 34px buttons in white cards, zoom grouped (the Tracking page). */
  controlsVariant?: "round" | "square";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibre | null>(null);
  const fitRef = useRef<() => void>(() => {});
  const [styleKey, setStyleKey] = useState<StyleKey>("muted");
  const [panel, setPanel] = useState(false);
  const [off, setOff] = useState<Set<string>>(() => new Set(layers.filter((l) => l.defaultOn === false || l.unavailable).map((l) => l.key)));
  const shownPoints = points.filter((p) => !p.layer || !off.has(p.layer));
  const shownLines = lines.filter((l) => !l.layer || !off.has(l.layer));

  useEffect(() => {
    if (!ref.current) return;
    const allPoints = points;
    const allLines = lines;
    const map = new MapLibre({
      container: ref.current,
      style: STYLES[styleKey],
      center: [-122.2, 37.9],
      zoom: 9,
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    const markers = shownPoints.map((p) => new Marker({ element: markerEl(p) }).setLngLat([p.lng, p.lat]).addTo(map));

    map.on("load", () => {
      shownLines.forEach((line, i) => {
        const id = `line-${i}`;
        map.addSource(id, {
          type: "geojson",
          data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: line.coords } },
        });
        map.addLayer({
          id,
          type: "line",
          source: id,
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": line.color,
            "line-width": line.width ?? 4,
            ...(line.dashed ? { "line-dasharray": [1, 1.6] } : {}),
          },
        });
      });
    });

    // Fit to everything (shown or not), so switching layers doesn't move the map.
    const all: [number, number][] = [...allPoints.map((p) => [p.lng, p.lat] as [number, number]), ...allLines.flatMap((l) => l.coords)];
    const fit = () => {
    if (all.length > 1) {
      const bounds = all.reduce((b, c) => b.extend(c), new LngLatBounds(all[0], all[0]));
      // Padding leaves room for overlay cards. On a narrow map it can exceed the map itself,
      // and then fitBounds gives up (the map stays zoomed out to the world), so scale it down
      // to leave at least 40% of each side for the route.
      const p = typeof padding === "number" ? { top: padding, bottom: padding, left: padding, right: padding } : padding;
      const { clientWidth: w, clientHeight: h } = map.getContainer();
      const sx = Math.min(1, (w * 0.6) / Math.max(p.left + p.right, 1));
      const sy = Math.min(1, (h * 0.6) / Math.max(p.top + p.bottom, 1));
      map.fitBounds(bounds, {
        padding: { top: p.top * sy, bottom: p.bottom * sy, left: p.left * sx, right: p.right * sx },
        duration: 0,
      });
    }
    };
    fit();
    fitRef.current = fit;

    return () => {
      markers.forEach((m) => m.remove());
      map.remove();
      mapRef.current = null;
    };
    // Map is rebuilt only when the serialized inputs, style or shown layers change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(points), JSON.stringify(lines), styleKey, [...off].sort().join(",")]);

  const square = controlsVariant === "square";
  const btn = square
    ? "flex h-[34px] w-[34px] items-center justify-center bg-white text-ink hover:bg-panel"
    : "flex h-10 w-10 items-center justify-center rounded-full bg-white text-ink shadow-card hover:bg-panel";
  const card = "flex flex-col overflow-hidden rounded-[10px] bg-white shadow-[0_4px_12px_-2px_rgba(10,15,31,0.06),0_1px_3px_rgba(10,15,31,0.04)]";
  const iconSize = square ? 15 : 17;
  const zoomIn = (
    <button className={btn} aria-label="Zoom in" onClick={() => mapRef.current?.zoomIn()}>
      <Plus size={square ? 16 : 18} />
    </button>
  );
  const zoomOut = (
    <button className={btn} aria-label="Zoom out" onClick={() => mapRef.current?.zoomOut()}>
      <Minus size={square ? 16 : 18} />
    </button>
  );
  const fitBtn = (
    <button className={btn} aria-label="Fit to view" title="Fit to view" onClick={() => fitRef.current()}>
      <Locate size={iconSize} />
    </button>
  );
  const layersBtn = (
    <button className={clsx(btn, panel && (square ? "bg-panel" : "ring-2 ring-brand"))} aria-label="Map layers" aria-expanded={panel} onClick={() => setPanel((p) => !p)}>
      <Layers size={iconSize} />
    </button>
  );
  const fullBtn = (
    <button className={btn} aria-label="Full screen" onClick={() => ref.current?.parentElement?.requestFullscreen()}>
      <Maximize2 size={square ? 15 : 16} />
    </button>
  );
  return (
    <div className={clsx("overflow-hidden", className ?? "relative")}>
      {/* Inline style: maplibre's own CSS sets .maplibregl-map { position: relative }. */}
      <div ref={ref} style={{ position: "absolute", inset: 0 }} />
      {controls &&
        (square ? (
          <div className="absolute top-4 flex flex-col gap-2" style={{ right: controlsRight }}>
            <div className={card}>
              {zoomIn}
              <span className="h-px bg-line" />
              {zoomOut}
            </div>
            <div className={card}>{fitBtn}</div>
            <div className={card}>{layersBtn}</div>
            <div className={card}>{fullBtn}</div>
          </div>
        ) : (
          <div className="absolute top-4 flex flex-col gap-2" style={{ right: controlsRight }}>
            {zoomIn}
            {zoomOut}
            <span className="h-1" />
            {fitBtn}
            {layersBtn}
            {fullBtn}
          </div>
        ))}
      {controls && panel && (
        <div className="absolute top-4 z-10 w-[250px] rounded-2xl bg-white p-4 shadow-pop" style={{ right: controlsRight + (square ? 42 : 48) }}>
          <p className="text-[14px] font-medium">Map layers</p>
          <p className="eyebrow mt-3">Map style</p>
          <div className="mt-1.5 flex rounded-full bg-panel p-1 text-[12.5px]">
            {(["muted", "standard"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setStyleKey(k)}
                aria-pressed={styleKey === k}
                className={clsx("flex-1 rounded-full py-1.5 capitalize", styleKey === k ? "bg-white font-medium shadow-card" : "text-muted")}
              >
                {k}
              </button>
            ))}
          </div>
          {layers.length > 0 && (
            <ul className="mt-3 space-y-2.5">
              {layers.map((l) => {
                const on = !off.has(l.key);
                return (
                  <li key={l.key} className="flex items-center justify-between gap-3 text-[13px]" title={l.unavailable}>
                    <span className={clsx(l.unavailable && "text-faint")}>
                      {l.label}
                      {l.unavailable && <span className="block text-[11px] leading-tight">{l.unavailable}</span>}
                    </span>
                    <button
                      role="switch"
                      aria-checked={on}
                      aria-label={l.label}
                      disabled={!!l.unavailable}
                      onClick={() =>
                        setOff((prev) => {
                          const next = new Set(prev);
                          if (next.has(l.key)) next.delete(l.key);
                          else next.add(l.key);
                          return next;
                        })
                      }
                      className={clsx("relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40", on ? "bg-brand" : "bg-line-strong")}
                    >
                      <span className={clsx("absolute top-1 h-4 w-4 rounded-full bg-white shadow transition-all", on ? "left-5" : "left-1")} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
