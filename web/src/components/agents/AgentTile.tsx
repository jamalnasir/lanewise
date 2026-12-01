import clsx from "clsx";
import { AlertTriangle, BarChart3, Bot, CalendarClock, FileText, Fuel, Mail, MessageSquareText, Route, Send, Siren, Truck, Waypoints, Wrench, type LucideIcon } from "lucide-react";

const AGENT_GLYPH: Record<string, LucideIcon> = { dispatch: Send, customer: MessageSquareText, fleet: Truck, route: Route, exception: AlertTriangle, briefing: BarChart3 };
const KIND_GLYPH: Record<string, LucideIcon> = {
  assign_driver: Send,
  email_customer: Mail,
  vehicle_in_shop: Wrench,
  driver_document: FileText,
  low_fuel: Fuel,
  briefing: BarChart3,
  daily_report: BarChart3,
  resequence_route: Waypoints,
  rebook_delivery: CalendarClock,
  escalate_exception: Siren,
};

/** The agent's glyph on a rounded tile: black on the cards, brand on the detail hero. */
export function AgentTile({ agent, size = 28, tone = "ink" }: { agent: string; size?: number; tone?: "ink" | "brand" }) {
  const Icon = AGENT_GLYPH[agent] ?? Bot;
  return (
    <span
      className={clsx("flex shrink-0 items-center justify-center text-white", tone === "brand" ? "bg-brand" : "bg-ink")}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.28) }}
    >
      <Icon size={Math.round(size * 0.52)} />
    </span>
  );
}

/** The glyph for one capability (suggestion kind), shown on its row. */
export function KindGlyph({ kind, size = 16 }: { kind: string; size?: number }) {
  const Icon = KIND_GLYPH[kind] ?? Bot;
  return <Icon size={size} className="shrink-0 text-ink-2" />;
}
