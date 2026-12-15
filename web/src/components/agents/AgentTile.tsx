import clsx from "clsx";
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CalendarClock,
  ClipboardList,
  FileText,
  Fuel,
  Globe,
  Handshake,
  Inbox,
  Mail,
  MessageSquareText,
  Package,
  PackageMinus,
  PackageX,
  RefreshCw,
  Reply,
  Route,
  Send,
  ShoppingCart,
  Siren,
  Thermometer,
  Timer,
  TrendingDown,
  Truck,
  Undo2,
  Unplug,
  Wallet,
  Waypoints,
  WifiOff,
  Wrench,
  type LucideIcon,
} from "lucide-react";

const AGENT_GLYPH: Record<string, LucideIcon> = {
  dispatch: Send,
  customer: MessageSquareText,
  fleet: Truck,
  route: Route,
  exception: AlertTriangle,
  briefing: BarChart3,
  stock: Package,
  returns: Undo2,
  orders: ShoppingCart,
  coldchain: Thermometer,
  inbox: Inbox,
  account: Handshake,
  credit: Wallet,
  customs: Globe,
};
export const KIND_GLYPH: Record<string, LucideIcon> = {
  low_stock: PackageMinus,
  start_cycle_count: ClipboardList,
  stale_pick: Timer,
  review_return: Undo2,
  return_not_received: PackageX,
  unshipped_orders: ShoppingCart,
  retry_fulfillment: RefreshCw,
  store_sync_error: Unplug,
  temperature_excursion: Thermometer,
  cold_chain_email: Mail,
  sensor_issue: WifiOff,
  reply_message: Reply,
  contract_renewal: CalendarClock,
  account_at_risk: TrendingDown,
  low_credit: Wallet,
  customs_missing: Globe,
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
