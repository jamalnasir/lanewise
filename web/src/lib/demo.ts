/**
 * Demo content for features whose backend modules are not built yet
 * (agents, messaging, route planning, fleet telemetry). Each block names the module
 * that will own it. Shipments and customers come from the real API.
 */

export type Notice = {
  id: string;
  kind: "ai" | "dispatch" | "customer" | "fleet";
  source: string;
  text: string;
  at: string;
  needsApproval?: boolean;
  unread?: boolean;
};

// Owner: notifications + agents modules
export const notifications: Notice[] = [
  { id: "n1", kind: "ai", source: "AI Alert", text: "Route Agent wants to reroute the Sacramento load via I-680. Arrives 3:18 PM, inside the window.", at: "26m", needsApproval: true, unread: true },
  { id: "n2", kind: "ai", source: "AI Agent", text: "Exception Agent drafted a rebooking for the failed Davis delivery and a message to the receiver.", at: "7m", needsApproval: true, unread: true },
  { id: "n3", kind: "dispatch", source: "Dispatch", text: "Dispatch Agent proposes moving the Pleasanton load to Luis Herrera, saving 22 min.", at: "38m", needsApproval: true, unread: true },
  { id: "n4", kind: "customer", source: "Customer", text: "Laura Bennett replied: needs arrival before 3:30 PM.", at: "11:41" },
  { id: "n5", kind: "dispatch", source: "Dispatch", text: "Michael Ortiz delivered in San Jose. POD signed.", at: "10:12" },
  { id: "n6", kind: "ai", source: "AI Agent", text: "Customer Agent sent 38 routine ETA updates under policy C-2.", at: "9:20" },
  { id: "n7", kind: "fleet", source: "Fleet", text: "Fleet Agent booked 4 preventive services. V-077 reefer check due today.", at: "9:12" },
];

// Owner: agents module (operations brief)
export const operationsBrief = {
  confidence: 92,
  agents: 6,
  updated: "11:56",
  causes: [
    { n: 7, label: "Route delays on I-80 and I-580", weight: 1 },
    { n: 5, label: "Oakland DC dock backlog", weight: 0.72 },
    { n: 4, label: "Driver schedule conflicts", weight: 0.55 },
    { n: 2, label: "Missing delivery confirmations", weight: 0.28 },
  ],
  proposals: [
    { icon: "route", label: "Reroute 5 drivers", detail: "saves 2h 40m" },
    { icon: "users", label: "Reassign 3 shipments", detail: "clears conflicts" },
    { icon: "send", label: "Notify 4 customers", detail: "drafts ready" },
  ],
};

// Owner: agents module (dispatch recommendations)
export const dispatchActions = [
  { id: "a1", title: "Reroute via I-680", body: "Congestion on I-80 E near Vallejo, speed −24%. Window stays intact.", impact: "ETA −31 min" },
  { id: "a2", title: "Move Pleasanton load to Luis Herrera", body: "Elena has a dock appointment at 13:30 in Tracy that overlaps this drop.", impact: "Saves 22 min" },
  { id: "a3", title: "Assign Fremont load to Luis Herrera", body: "4.2 mi from Stockton DC with 7h 40m of drive time left.", impact: "Pickup on time" },
];

export const autoHandled = [
  { text: "Flagged 7 delays and opened exceptions", at: "10:38" },
  { text: "Drafted 4 customer ETA updates", at: "10:36" },
  { text: "Checked 212 ELD logs for hours conflicts", at: "10:30" },
];

// Owner: fleet + dispatch modules (driver timeline, hours 6:00–18:00)
export const driverTimeline = [
  { driver: "Marcus Reid", sub: "In transit", blocks: [{ from: 7.5, to: 9.7, label: "48117", tone: "muted" }, { from: 9.8, to: 15.8, label: "48291", tone: "brand" }], late: "+47m", next: { from: 16.2, to: 17.6, label: "48340" } },
  { driver: "Elena Vasquez", sub: "Delayed", blocks: [{ from: 7.2, to: 9.4, label: "49102", tone: "muted" }, { from: 10.1, to: 12.9, label: "49281", tone: "bad" }], suggestion: { from: 13.4, to: 15.2, label: "Reassign" } },
  { driver: "Luis Herrera", sub: "Available", available: true, blocks: [{ from: 8.0, to: 10.4, label: "48874", tone: "muted" }], suggestion: { from: 13.4, to: 15.2, label: "49281" } },
] as const;

// Owner: messaging module
export type Thread = {
  id: string;
  name: string;
  company: string;
  ref: string;
  preview: string;
  at: string;
  aiDraft?: boolean;
  channel: "Email" | "SMS" | "Portal" | "Call";
};

export const threads: Thread[] = [
  { id: "t1", name: "Tom Becker", company: "Cedar Home Goods", ref: "Failed delivery", preview: "AI draft waiting for approval: Hi Tom, our driver reached your Davis store…", at: "11:52 AM", aiDraft: true, channel: "Email" },
  { id: "t2", name: "Laura Bennett", company: "Harborline Retail", ref: "Sacramento load", preview: "Thanks. If it lands after 3:30 we would need to move it to tomorrow at 8 AM.", at: "11:41 AM", channel: "Email" },
  { id: "t3", name: "Kevin Walsh", company: "Northgate Supply", ref: "Booking", preview: "Can we add 6 pallets to Thursday's Stockton run?", at: "9:58 AM", channel: "Email" },
  { id: "t4", name: "Grace Okafor", company: "Bluewater Distribution", ref: "Reschedule", preview: "Please move our Benicia drop to tomorrow morning if possible.", at: "9:44 AM", channel: "Portal" },
  { id: "t5", name: "Priya Desai", company: "Vantage Commerce", ref: "POD", preview: "POD received, thank you for the quick turnaround!", at: "Yesterday", channel: "Email" },
  { id: "t6", name: "Chris Morgan", company: "Summit Fresh Foods", ref: "Cold chain", preview: "Could you share live reefer temps for our Walnut Creek loads?", at: "Yesterday", channel: "Call" },
  { id: "t7", name: "Elena Ruiz", company: "Meridian Health Supply", ref: "Invoice", preview: "Confirming the revised rate card for Q1.", at: "Nov 28", channel: "Email" },
];

export const conversation = [
  { from: "them", text: "Can you confirm the new arrival time for the Sacramento store? Our receiving team leaves the dock at 3:30.", at: "11:30 AM" },
  { from: "us", text: "Hi Laura, the load is tracking 3:49 PM because of I-80 congestion near Vallejo. We are checking a reroute and will confirm within 15 minutes.", at: "11:33 AM", meta: "Customer Agent · approved by Nadia" },
  { from: "event", text: "Route Agent proposed I-680 detour · new ETA 3:18 PM" },
  { from: "them", text: "Thanks. If it lands after 3:30 we would need to move it to tomorrow at 8 AM.", at: "11:41 AM" },
] as const;

// Owner: route planning module
export const routePlan = {
  id: "R-1042",
  name: "East Bay loop",
  driver: "Elena Vasquez",
  vehicle: "V-118 · Box truck 26' · 9h 40m available",
  departs: "7:00 AM",
  depot: { name: "Oakland DC", lng: -122.2711, lat: 37.8044 },
  stops: [
    { n: 1, customer: "Harborline", city: "Emeryville", lng: -122.2852, lat: 37.8313, window: "7:00–9:00", eta: "7:24 AM", note: "Moved up 1" },
    { n: 2, customer: "Vantage", city: "Berkeley", lng: -122.2727, lat: 37.8715, window: "7:30–10:00", eta: "7:52 AM" },
    { n: 3, customer: "Bluewater", city: "Richmond", lng: -122.3477, lat: 37.9358, window: "9:00–11:00", eta: "8:31 AM" },
    { n: 4, customer: "Golden Valley", city: "Pinole", lng: -122.2989, lat: 38.0044, window: "9:00–11:00", eta: "9:05 AM", note: "Moved up 1" },
    { n: 5, customer: "Cedar", city: "Hercules", lng: -122.2886, lat: 38.0171, window: "9:30–12:00", eta: "9:34 AM" },
    { n: 6, customer: "Northgate", city: "Vallejo", lng: -122.2566, lat: 38.1041, window: "10:00–12:00", eta: "10:12 AM" },
    { n: 7, customer: "Summit", city: "Benicia", lng: -122.1586, lat: 38.0494, window: "10:30–12:30", eta: "10:48 AM" },
    { n: 8, customer: "Meridian", city: "Martinez", lng: -122.1341, lat: 38.0194, window: "11:00–1:00", eta: "11:26 AM", note: "Was late · fixed" },
    { n: 9, customer: "Harborline", city: "Concord", lng: -122.0311, lat: 37.978, window: "12:00–2:00", eta: "12:05 PM" },
    { n: 10, customer: "Vantage", city: "Walnut Creek", lng: -122.0652, lat: 37.9101, window: "12:30–2:30", eta: "12:44 PM" },
    { n: 11, customer: "Cedar", city: "Lafayette", lng: -122.118, lat: 37.8858, window: "1:00–3:00", eta: "1:18 PM" },
  ],
  // Current plan visits 4 and 5 in the other order and 8 after 9.
  currentOrder: [1, 2, 3, 5, 4, 6, 7, 9, 8, 10, 11],
  comparison: [
    { metric: "Distance", current: "86.0 mi", optimized: "79.8 mi", change: "−7.2%" },
    { metric: "Drive time", current: "6h 24m", optimized: "5h 58m", change: "−26 min" },
    { metric: "Fuel cost", current: "$96.40", optimized: "$89.10", change: "−$7.30" },
    { metric: "Stops in window", current: "9 of 11", optimized: "11 of 11", change: "+2" },
    { metric: "CO₂", current: "118 kg", optimized: "109 kg", change: "−7.6%" },
  ],
  reason:
    "Swapping Pinole and Hercules avoids the I-80 merge at 7:45 AM. Martinez before Concord keeps Meridian inside its 11:00 window.",
};

// Owner: analytics module (30-day on-time series)
export const onTimeSeries = [95.6, 95.1, 96.2, 95.4, 94.9, 95.8, 96.7, 96.1, 95.3, 94.6, 94.2, 95.0, 95.9, 96.4, 95.7, 95.2, 94.4, 93.9, 93.6, 94.3, 95.1, 95.6, 95.2, 94.7, 93.6, 94.1, 94.8, 95.4, 95.1, 94.9];

// Owner: crm + agents modules (account brief per customer)
export const accountBriefs: Record<string, { brief: string; chips: { label: string; tone: "neutral" | "warn" | "bad" | "ok" }[]; opportunity: string }> = {
  default: {
    brief: "Volume is up 18% in 30 days and on-time is 94.0%. Today's Sacramento delivery is at risk, and the primary contact prefers an email before 2 PM when an ETA moves.",
    chips: [
      { label: "94% on time", tone: "warn" },
      { label: "3 recent exceptions", tone: "bad" },
      { label: "+18% volume", tone: "ok" },
    ],
    opportunity: "Add dedicated capacity on Oakland to Sacramento, 42 loads in the last 30 days",
  },
};

export const customerInsights = [
  { kind: "Risk", tone: "warn", company: "Cedar Home Goods", text: "On-time fell to 91.4% after two store closures. Weekly SLA at risk.", cta: "Open account brief" },
  { kind: "Growth", tone: "ok", company: "Bluewater Distribution", text: "Volume up 18% in 30 days. Ready for a dedicated Concord lane.", cta: "Draft proposal" },
  { kind: "Service", tone: "brand", company: "Summit Fresh Foods", text: "Two reefer temperature questions this week. Share live temp tracking.", cta: "Send tracking link" },
] as const;
