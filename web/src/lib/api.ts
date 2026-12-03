import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import type { components } from "./api-types";
import { getAccessToken, type Tokens } from "./session";

type S = components["schemas"];
export type Shipment = S["ShipmentOut"];
export type ShipmentPage = S["ShipmentPage"];
export type ShipmentCounts = S["ShipmentCounts"];
export type ShipmentStatus = Shipment["status"];
export type RiskLevel = Shipment["risk_level"];
export type Customer = S["CustomerOut"];
export type CustomerPage = S["CustomerPage"];
export type CustomerIn = S["CustomerIn"];
export type CustomerPatch = S["CustomerPatch"];
export type CustomerContact = S["ContactOut"];
export type CustomerContactIn = S["ContactIn"];
export type CustomerContactPatch = S["CustomerContactPatch"];
export type CustomerSite = S["CustomerLocationOut"];
export type CustomerSiteIn = S["CustomerLocationIn"];
export type CustomerContract = S["CustomerContractOut"];
export type CustomerContractIn = S["CustomerContractIn"];
export type CustomerOnTime = S["CustomerOnTimeOut"];
export type CustomerImportPreview = S["CustomerImportPreviewOut"];
export type CustomerImportResult = S["CustomerImportOut"];
export type CustomerImportTarget = S["CustomerImportColumn"]["target"];
export type CustomerWeeklyReport = S["CustomerWeeklyReportOut"];
export type DashboardSummary = S["DashboardSummary"];
export type DashboardHome = S["DashboardHome"];
export type HomeFeatured = S["Featured"];
export type HomeBrief = S["Brief"];
export type HomeRoadLoad = S["RoadLoad"];
export type HomeComplianceItem = S["ComplianceItem"];
export type HomeDayOnTime = S["DayOnTime"];
export type SearchResults = S["SearchOut"];
export type SearchHit = S["SearchHit"];
export type ShipmentCreate = S["ShipmentCreate"];
export type Me = S["MeOut"];
export type Role = S["MeOut"]["role"];
export type OrgDetail = S["OrgDetailOut"];
export type Member = S["MemberOut"];
export type Invitation = S["InvitationOut"];
export type SessionInfo = S["SessionOut"];
export type AuthEvent = S["AuthEventOut"];
export type InvitePreview = S["InvitePreviewOut"];
export type MfaChallenge = S["MfaChallengeOut"];
export type TwoFactorStatus = S["TwoFactorStatusOut"];
export type Rates = S["RatesOut"];
export type Quote = S["ShipmentQuoteOut"];
export type CarrierAccount = S["CarrierAccountOut"];
export type CarrierAccounts = S["CarrierAccountsOut"];
export type CarrierAccountIn = S["CarrierAccountIn"];
export type ShipmentCustoms = S["ShipmentCustomsOut"];
export type CustomsIn = S["CustomsIn"];
export type SalesChannel = S["SalesChannelOut"];
export type SalesChannels = S["SalesChannelsOut"];
export type SalesChannelIn = S["SalesChannelIn"];
export type ChannelSync = S["ChannelSyncOut"];
export type ChannelPlatform = SalesChannel["platform"];
export type Order = S["OrderOut"];
export type OrderPage = S["OrderPage"];
export type OrderStatus = Order["status"];
export type CreateShipmentFromOrder = S["CreateShipmentIn"];
export type ReturnRequest = S["ReturnOut"];
export type ReturnPage = S["ReturnPage"];
export type ReturnStatus = ReturnRequest["status"];
export type ReturnReason = ReturnRequest["reason"];
export type ShipmentReturns = S["ShipmentReturnsOut"];
export type StaffReturnIn = S["StaffReturnIn"];
export type ReturnLookup = S["LookupOut"];
export type PublicReturnIn = S["PublicReturnIn"];
export type Driver = S["DriverOut"];
export type DriverDetail = S["DriverDetail"];
export type DriverPage = S["DriverPage"];
export type DriverIn = S["DriverIn"];
export type DriverPatch = S["DriverPatch"];
export type DriverCheck = S["CheckOut"];
export type DriverCheckIn = S["CheckIn"];
export type Vehicle = S["VehicleOut"];
export type VehicleDetail = S["VehicleDetail"];
export type VehiclePage = S["VehiclePage"];
export type VehicleIn = S["VehicleIn"];
export type VehiclePatch = S["VehiclePatch"];
export type ServiceRecord = S["ServiceOut"];
export type ServiceIn = S["ServiceIn"];
export type FuelEntry = S["FuelOut"];
export type FuelIn = S["FuelIn"];
export type ServiceSchedule = S["ServiceSchedule"];
export type RoutePlanSummary = S["PlanSummary"];
export type RoutePlan = S["PlanOut"];
export type RoutePlanIn = S["PlanIn"];
export type RouteStopIn = S["app__modules__routeplans__api__StopIn"];
export type ExceptionsPage = S["ExceptionsOut"];
export type ExceptionItem = S["ExceptionOut"];
export type ResolvedException = S["ResolvedOut"];
export type ExceptionRules = S["RulesOut"];
export type AccountBrief = S["AccountBrief"];
export type FeedbackSummary = S["FeedbackSummary"];
export type ApiKey = S["ApiKeyOut"];
export type WarehouseT = S["WarehouseOut"];
export type AddressCheckT = S["AddressCheckOut"];
export type RiskReasonsT = S["RiskReasonsOut"];
export type DeviceT = S["DeviceOut"];
export type ReportedT = S["ReportOut"];
export type BookingRequestT = S["BookingRequestOut"];
export type BookingRequestPageT = S["BookingRequestPage"];
export type PortalUserT = S["PortalUserOut"];
export type DeviceCreatedT = S["DeviceCreated"];
export type SensorAlertSettingsT = S["AlertSettings"];
export type SensorRecordT = S["SensorRecordOut"];
export type PredictionModelsT = S["ModelsOut"];
export type PredictionModelT = S["ModelOut"];
export type TrainT = S["TrainOut"];
export type BinT = S["BinOut"];
export type ProductImportPreviewT = S["ProductImportPreviewOut"];
export type ProductImportResultT = S["ProductImportOut"];
export type ProductImportSummaryT = S["ProductImportSummary"];
export type ProductImportUndoT = S["ProductImportUndoOut"];
export type ProductImportTarget = S["ProductImportColumn"]["target"];
export type ProductImportSettings = {
  customer_id: string | null;
  warehouse_id: string | null;
  bin_id: string | null;
  create_bins: boolean;
  set_stock: boolean;
};
export type ProductT = S["ProductOut"];
export type ProductPageT = S["ProductPage"];
export type ProductInT = S["ProductIn"];
export type MovementT = S["MovementOut"];
export type MovementPageT = S["MovementPage"];
export type InventorySummaryT = S["InventorySummary"];
export type PickListT = S["PickListOut"];
export type ScanT = S["ScanOut"];
export type CountT = S["CountOut"];
export type CountDoneT = S["CountDone"];
export type ChannelStockPageT = S["ChannelStockPage"];
export type StockSyncT = S["StockSyncOut"];
export type ApiKeyCreated = S["ApiKeyCreated"];
export type ApiRequestLog = S["ApiRequestPage"];
export type ApiRequestEntry = S["ApiRequestOut"];
export type ApiRequestFilter = { key_id?: string; outcome?: "all" | "errors"; request_id?: string; before?: string; limit?: number };
export type WebhookEndpoint = S["EndpointOut"];
export type WebhookEndpointCreated = S["EndpointCreated"];
export type WebhookDelivery = S["DeliveryOut"];
export type WebhookTopic = S["TopicOut"];
export type TelematicsProvider = "samsara" | "motive";
export type ShippingRule = S["ShippingRuleOut"];
export type ReportSchedule = S["ReportScheduleOut"];
export type ReportScheduleIn = S["ReportScheduleIn"];
export type ReportScheduleFields = S["ReportScheduleFields"];
export type ReportOptions = S["ReportOptionsOut"];
export type ReportPreview = S["ReportPreviewOut"];
export type ShippingRuleIn = S["ShippingRuleIn"];
export type ShippingRuleCatalog = S["ShippingRuleCatalogOut"];
export type ShippingRulePreview = S["ShippingRulePreviewOut"];
export type ShippingRuleCondition = S["ShippingRuleConditionIn"];
export type ShippingRuleAction = S["ShippingRuleActionIn"];
export type TelematicsConnection = S["ConnectionOut"];
export type TelematicsLive = S["LiveOut"];
export type VehicleLive = S["VehicleLive"];
export type DriverLive = S["DriverLive"];
export type AnalystInsight = S["InsightOut"];
export type ExceptionRule = S["RuleOut"];
export type ExceptionRuleIn = S["RuleIn"];
export type Analytics = S["AnalyticsOut"];
export type DispatchTimeline = S["DispatchTimeline"];
export type TimelineBlock = S["TimelineBlock"];
export type DocumentsPage = S["DocumentsOut"];
export type DocumentItem = S["DocumentOut"];
export type DocumentIn = S["DocumentIn"];
export type AISettings = S["AISettingsOut"];
export type AISettingsIn = S["AISettingsIn"];
export type AITest = S["TestOut"];
export type AgentsPage = S["AgentsOut"];
export type AgentInfo = S["AgentOut"];
export type Suggestion = S["SuggestionOut"];
export type SuggestionsPage = S["SuggestionsOut"];
export type AgentRun = S["RunOut"];
export type AgentsOverview = S["OverviewOut"];
export type AgentCard = S["AgentCardOut"];
export type AgentCapability = S["CapabilityOut"];
export type AgentDetail = S["AgentDetailOut"];
export type AgentSettingsIn = S["AgentSettingsIn"];
export type AgentGuardrail = S["GuardrailOut"];
export type AgentDryRun = S["DryRunOut"];
export type AgentActivity = S["ActivityOut"];
export type AgentActivityItem = S["ActivityItemOut"];
export type AutonomyLevel = S["LevelOut"]["id"];
export type AIPolicy = S["PolicyOut"];
export type AIPolicyIn = S["PolicyIn"];
export type BulkApprove = S["BulkApproveOut"];
export type Company = S["CompanyOut"];
export type CompanyProfileIn = S["ProfileFields"];
export type CompanyLocation = S["LocationOut"];
export type LocationIn = S["LocationIn"];
export type NotificationPrefs = S["NotificationPrefsOut"];
export type NotificationPrefsIn = S["NotificationPrefsIn"];
export type Billing = S["BillingOut"];
export type BillingDetails = S["BillingDetails"];
export type Wallet = S["WalletOut"];
export type WalletEntry = S["WalletEntryOut"];
export type CreditConfirm = S["CreditConfirmOut"];
export type LabelCredit = S["LabelCreditOut"];
export type AuditPage = S["AuditOut"];
export type AuditItem = S["AuditItem"];
export type InboxCounts = S["InboxCounts"];
export type Conversation = S["ConversationOut"];
export type ConversationPage = S["ConversationPage"];
export type ConversationDetail = S["ConversationDetail"];
export type InboxMessage = S["MessageOut"];
export type ConversationIn = S["ConversationIn"];
export type MessageTemplate = S["TemplateOut"];
export type MessageTemplateIn = S["TemplateIn"];
export type RenderedTemplate = S["RenderOut"];
export type RenderIn = S["RenderIn"];
export type ReplyDraft = S["DraftOut"];
export type AIDraft = S["AIDraftOut"];

export const API_URL = process.env.API_URL ?? "http://localhost:8000";

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** Machine-readable code from `{"error": {"code": ...}}`, e.g. "mfa_required". */
    public code?: string,
  ) {
    super(message);
  }
}

type Options = RequestInit & { auth?: boolean };

/** Pass the browser's user agent and address through, so the API's device list and
 *  sign-in history show the real device rather than this Next.js server. */
async function forwardedHeaders(): Promise<Record<string, string>> {
  try {
    const h = await headers();
    const out: Record<string, string> = {};
    const ua = h.get("user-agent");
    const ip = h.get("x-forwarded-for") ?? h.get("x-real-ip");
    if (ua) out["User-Agent"] = ua;
    if (ip) out["X-Forwarded-For"] = ip;
    return out;
  } catch {
    return {}; // outside a request (build time)
  }
}

async function request<T>(path: string, { auth = true, ...init }: Options = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(await forwardedHeaders()) };
  if (auth) {
    const token = await getAccessToken();
    if (!token) redirect("/login");
    headers.Authorization = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
      cache: "no-store",
    });
  } catch {
    throw new ApiError(`Cannot reach the API at ${API_URL}. Is the backend running?`, 0);
  }
  // The session ended (signed out elsewhere, removed from the workspace): back to sign-in.
  if (auth && res.status === 401) redirect("/login?ended=1");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    // The workspace requires two-factor and this person hasn't set it up yet.
    if (auth && res.status === 403 && body?.error?.code === "two_factor_required") {
      redirect("/settings/security/two-factor?required=1");
    }
    const message =
      body?.error?.message ??
      (Array.isArray(body?.detail)
        ? body.detail.map((d: { msg: string }) => d.msg.replace(/^Value error, /, "")).join("; ")
        : body?.detail) ??
      res.statusText;
    throw new ApiError(message, res.status, body?.error?.code);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const json = (method: string, body?: unknown, extra?: Options): Options => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
  ...extra,
});

/** Current user, workspace and role. Deduplicated within one render. */
export const getMe = cache(() => request<Me>("/v1/auth/me"));

export const api = {
  dashboard: () => request<DashboardSummary>("/v1/dashboard/summary"),
  dashboardHome: (tz: string) => request<DashboardHome>(`/v1/dashboard/home?${new URLSearchParams({ tz })}`),
  /** Global search (command palette): up to `limit` best matches per group, plus counts. */
  search: (q: string, limit = 5, tz = "UTC") => request<SearchResults>(`/v1/search?${new URLSearchParams({ q, limit: String(limit), tz })}`),
  shipments: (
    params: {
      view?: string;
      q?: string;
      customer_id?: string;
      driver_id?: string;
      unassigned?: boolean;
      risk?: string;
      lane?: string;
      day?: string;
      tz?: string;
      sort?: string;
      order?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<ShipmentPage>(`/v1/shipments?${qs}`);
  },
  shipmentLanes: () => request<{ origin: string; destination: string; shipments: number }[]>("/v1/shipments/lanes"),
  shipment: (id: string) => request<Shipment>(`/v1/shipments/${id}`),
  shipmentRates: (id: string) => request<Rates>(`/v1/shipments/${id}/rates`, json("POST")),
  buyLabel: (
    id: string,
    body: { carrier_account_id: string | null; carrier: string; service_code: string },
    idempotencyKey: string,
  ) => request<Shipment>(`/v1/shipments/${id}/label`, json("POST", body, { headers: { "Idempotency-Key": idempotencyKey } })),
  voidLabel: (id: string) => request<Shipment>(`/v1/shipments/${id}/label/void`, json("POST")),
  refreshTracking: (id: string) => request<Shipment>(`/v1/shipments/${id}/tracking/refresh`, json("POST")),
  shipmentCustoms: (id: string) => request<ShipmentCustoms>(`/v1/shipments/${id}/customs`),
  saveCustoms: (id: string, body: CustomsIn) => request<ShipmentCustoms>(`/v1/shipments/${id}/customs`, json("PUT", body)),

  // Carrier accounts
  carrierAccounts: () => request<CarrierAccounts>("/v1/carrier-accounts"),
  connectCarrier: (body: CarrierAccountIn) => request<CarrierAccount>("/v1/carrier-accounts", json("POST", body)),
  testCarrier: (id: string) => request<CarrierAccount>(`/v1/carrier-accounts/${id}/test`, json("POST")),
  disconnectCarrier: (id: string) => request<void>(`/v1/carrier-accounts/${id}`, json("DELETE")),
  // Predictions (delivery-time models, quote scoring, address checks)
  predictionModels: () => request<PredictionModelsT>("/v1/predictions/models"),
  trainPredictions: () => request<TrainT>("/v1/predictions/train", json("POST")),
  updatePredictionSettings: (lateCost: string | null) => request<PredictionModelsT>("/v1/predictions/settings", json("PUT", { late_cost: lateCost })),
  shipmentAddressCheck: (id: string) => request<AddressCheckT>(`/v1/shipments/${id}/address-check`),
  shipmentRiskReasons: (id: string) => request<RiskReasonsT>(`/v1/shipments/${id}/risk-reasons`),
  shipmentSensors: (id: string) => request<SensorRecordT>(`/v1/shipments/${id}/sensors`),
  setTemperatureRange: (id: string, body: { min_c: string | null; max_c: string | null }) =>
    request<SensorRecordT>(`/v1/shipments/${id}/temperature-range`, json("PUT", body)),
  devices: (includeRetired = false) => request<DeviceT[]>(`/v1/iot/devices${includeRetired ? "?include_retired=true" : ""}`),
  createDevice: (body: { name: string; serial: string; model: string }) => request<DeviceCreatedT>("/v1/iot/devices", json("POST", body)),
  assignDevice: (id: string, shipmentId: string | null) => request<DeviceT>(`/v1/iot/devices/${id}/shipment`, json("PUT", { shipment_id: shipmentId })),
  rotateDeviceKey: (id: string) => request<DeviceCreatedT>(`/v1/iot/devices/${id}/rotate-key`, json("POST")),
  retireDevice: (id: string) => request<DeviceT>(`/v1/iot/devices/${id}`, json("DELETE")),
  sensorAlerts: () => request<SensorAlertSettingsT>("/v1/iot/devices/alert-settings"),
  setSensorAlerts: (body: SensorAlertSettingsT) => request<SensorAlertSettingsT>("/v1/iot/devices/alert-settings", json("PUT", body)),

  // Warehouse
  warehouses: () => request<WarehouseT[]>("/v1/warehouses"),
  createWarehouse: (body: { location_id: string; code: string; count_every_days?: number }) =>
    request<WarehouseT>("/v1/warehouses", json("POST", body)),
  updateWarehouse: (id: string, body: { count_every_days: number }) => request<WarehouseT>(`/v1/warehouses/${id}`, json("PATCH", body)),
  bins: (warehouseId: string) => request<BinT[]>(`/v1/warehouses/${warehouseId}/bins`),
  previewProductImport: (body: { filename: string; data_base64: string; mapping?: Record<string, ProductImportTarget> } & ProductImportSettings) =>
    request<ProductImportPreviewT>("/v1/products/import/preview", json("POST", body)),
  importProducts: (body: { filename: string; data_base64: string; mapping: Record<string, ProductImportTarget> } & ProductImportSettings) =>
    request<ProductImportResultT>("/v1/products/import", json("POST", body)),
  productImports: () => request<ProductImportSummaryT[]>("/v1/products/imports"),
  undoProductImport: (id: string) => request<ProductImportUndoT>(`/v1/products/imports/${id}/undo`, json("POST")),
  addBins: (warehouseId: string, body: { codes?: string[]; prefix?: string; start?: number; end?: number; zone?: string }) =>
    request<BinT[]>(`/v1/warehouses/${warehouseId}/bins`, json("POST", body)),
  products: (p: { customer_id?: string; q?: string; low_stock?: boolean; limit?: number; offset?: number } = {}) =>
    request<ProductPageT>(
      `/v1/products?${new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v)]))}`,
    ),
  product: (id: string) => request<ProductT>(`/v1/products/${id}`),
  setKitComponents: (id: string, components: { product_id: string; quantity: number }[]) =>
    request<ProductT>(`/v1/products/${id}/components`, json("PUT", { components })),
  createProduct: (body: ProductInT) => request<ProductT>("/v1/products", json("POST", body)),
  updateProduct: (id: string, body: Partial<ProductInT> & { is_active?: boolean }) => request<ProductT>(`/v1/products/${id}`, json("PATCH", body)),
  inventorySummary: (customerId?: string) =>
    request<InventorySummaryT>(`/v1/inventory/summary${customerId ? `?customer_id=${customerId}` : ""}`),
  movements: (p: { product_id?: string; customer_id?: string; kind?: string; limit?: number } = {}) =>
    request<MovementPageT>(
      `/v1/inventory/movements?${new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`,
    ),
  receiveStock: (body: { reference: string; lines: { product_id: string; bin_id: string; quantity: number }[] }) =>
    request<{ units: number }>("/v1/inventory/receive", json("POST", body)),
  adjustStock: (body: { product_id: string; bin_id: string; quantity: number; reason: string }) =>
    request<MovementT>("/v1/inventory/adjust", json("POST", body)),
  transferStock: (body: { product_id: string; from_bin_id: string; to_bin_id: string; quantity: number }) =>
    request<MovementT[]>("/v1/inventory/transfer", json("POST", body)),
  pickLists: (status = "active") => request<PickListT[]>(`/v1/pick-lists?status=${status}`),
  pickList: (id: string) => request<PickListT>(`/v1/pick-lists/${id}`),
  createPickList: (body: { order_id: string; warehouse_id: string }) => request<PickListT>("/v1/pick-lists", json("POST", body)),
  scanPick: (id: string, code: string) => request<ScanT>(`/v1/pick-lists/${id}/scan`, json("POST", { code })),
  setPicked: (id: string, lineId: string, picked: number) => request<PickListT>(`/v1/pick-lists/${id}/lines/${lineId}`, json("PUT", { picked })),
  completePick: (id: string) => request<PickListT>(`/v1/pick-lists/${id}/complete`, json("POST")),
  packPick: (id: string, body: { weight_lb: number; length_in?: number; width_in?: number; height_in?: number }) =>
    request<PickListT>(`/v1/pick-lists/${id}/pack`, json("POST", body)),
  cancelPick: (id: string) => request<PickListT>(`/v1/pick-lists/${id}/cancel`, json("POST")),
  cycleCounts: () => request<CountT[]>("/v1/cycle-counts"),
  cycleCount: (id: string) => request<CountT>(`/v1/cycle-counts/${id}`),
  startCount: (body: { warehouse_id: string; bin_ids?: string[] }) => request<CountT>("/v1/cycle-counts", json("POST", body)),
  recordCount: (id: string, body: { bin_id: string; product_id?: string; code?: string; counted: number; reason?: string }) =>
    request<CountT>(`/v1/cycle-counts/${id}/lines`, json("POST", body)),
  completeCount: (id: string) => request<CountDoneT>(`/v1/cycle-counts/${id}/complete`, json("POST")),
  cancelCount: (id: string) => request<CountT>(`/v1/cycle-counts/${id}/cancel`, json("POST")),
  channelStock: (id: string) => request<ChannelStockPageT>(`/v1/sales-channels/${id}/stock`),
  setStockSync: (id: string, on: boolean) => request<ChannelStockPageT>(`/v1/sales-channels/${id}/stock`, json("PATCH", { sync_stock: on })),
  syncStockNow: (id: string) => request<StockSyncT>(`/v1/sales-channels/${id}/stock/sync`, json("POST")),

  // Sales channels (Shopify, WooCommerce, Magento) and their orders
  salesChannels: () => request<SalesChannels>("/v1/sales-channels"),
  connectChannel: (body: SalesChannelIn) => request<SalesChannel>("/v1/sales-channels", json("POST", body)),
  syncChannel: (id: string) => request<ChannelSync>(`/v1/sales-channels/${id}/sync`, json("POST")),
  disconnectChannel: (id: string) => request<void>(`/v1/sales-channels/${id}`, json("DELETE")),
  orders: (params: { status?: string; q?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<OrderPage>(`/v1/orders?${qs}`);
  },
  shipOrder: (id: string, body: CreateShipmentFromOrder) =>
    request<{ shipment_id: string; order: Order }>(`/v1/orders/${id}/shipment`, json("POST", body)),
  retryOrderFulfillment: (id: string) => request<Order>(`/v1/orders/${id}/fulfillment/retry`, json("POST")),
  /** Road geometry through each path's [lng, lat] waypoints (null: no route, draw straight). */
  routes: (paths: [number, number][][]) => request<S["RoutesOut"]>("/v1/routes", json("POST", { paths })),
  // Fleet
  drivers: (params: { status?: string; q?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
    return request<DriverPage>(`/v1/drivers?${qs}`);
  },
  driver: (id: string) => request<DriverDetail>(`/v1/drivers/${id}`),
  createDriver: (body: DriverIn) => request<Driver>("/v1/drivers", json("POST", body)),
  updateDriver: (id: string, body: DriverPatch) => request<Driver>(`/v1/drivers/${id}`, json("PATCH", body)),
  removeDriver: (id: string) => request<void>(`/v1/drivers/${id}`, json("DELETE")),
  uploadDriverPhoto: (id: string, body: S["VehiclePhotoIn"]) => request<S["VehiclePhotoOut"]>(`/v1/drivers/${id}/photo`, json("PUT", body)),
  deleteDriverPhoto: (id: string) => request<S["VehiclePhotoOut"]>(`/v1/drivers/${id}/photo`, json("DELETE")),
  setDriverCheck: (id: string, key: string, body: DriverCheckIn) => request<Driver>(`/v1/drivers/${id}/checks/${key}`, json("PUT", body)),
  vehicles: (params: { q?: string; status?: string; service_due?: boolean; low_fuel?: boolean; kind?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v)]));
    return request<VehiclePage>(`/v1/vehicles?${qs}`);
  },
  vehicle: (id: string) => request<VehicleDetail>(`/v1/vehicles/${id}`),
  vehicleService: (id: string) => request<ServiceRecord[]>(`/v1/vehicles/${id}/service`),
  scheduleService: (id: string, body: ServiceIn) => request<S["ScheduledOut"]>(`/v1/vehicles/${id}/service`, json("POST", body)),
  updateService: (id: string, recordId: string, body: S["ServicePatch"]) =>
    request<ServiceRecord>(`/v1/vehicles/${id}/service/${recordId}`, json("PATCH", body)),
  completeService: (id: string, recordId: string, body: S["ServiceCompleteIn"]) =>
    request<ServiceRecord>(`/v1/vehicles/${id}/service/${recordId}/complete`, json("POST", body)),
  cancelService: (id: string, recordId: string) => request<ServiceRecord>(`/v1/vehicles/${id}/service/${recordId}/cancel`, json("POST")),
  deleteService: (id: string, recordId: string) => request<void>(`/v1/vehicles/${id}/service/${recordId}`, json("DELETE")),
  addFuel: (id: string, body: FuelIn) => request<FuelEntry>(`/v1/vehicles/${id}/fuel`, json("POST", body)),
  deleteFuel: (id: string, fuelId: string) => request<void>(`/v1/vehicles/${id}/fuel/${fuelId}`, json("DELETE")),
  setVehicleDriver: (id: string, driverId: string | null) =>
    request<S["VehicleDriverOut"]>(`/v1/vehicles/${id}/driver`, json("PUT", { driver_id: driverId })),
  serviceSchedule: () => request<ServiceSchedule>("/v1/vehicle-service"),
  createVehicle: (body: VehicleIn) => request<Vehicle>("/v1/vehicles", json("POST", body)),
  updateVehicle: (id: string, body: VehiclePatch) => request<Vehicle>(`/v1/vehicles/${id}`, json("PATCH", body)),
  removeVehicle: (id: string) => request<void>(`/v1/vehicles/${id}`, json("DELETE")),
  uploadVehiclePhoto: (id: string, body: S["VehiclePhotoIn"]) => request<S["VehiclePhotoOut"]>(`/v1/vehicles/${id}/photo`, json("PUT", body)),
  deleteVehiclePhoto: (id: string) => request<S["VehiclePhotoOut"]>(`/v1/vehicles/${id}/photo`, json("DELETE")),
  assignShipment: (id: string, body: { driver_id: string | null; vehicle_id?: string | null; use_driver_vehicle?: boolean }) =>
    request<Shipment>(`/v1/shipments/${id}/assignment`, json("PUT", body)),
  // Route plans
  routePlans: (from: string, to: string) => request<RoutePlanSummary[]>(`/v1/route-plans?from=${from}&to=${to}`),
  routePlan: (id: string) => request<RoutePlan>(`/v1/route-plans/${id}`),
  createRoutePlan: (body: RoutePlanIn) => request<RoutePlan>("/v1/route-plans", json("POST", body)),
  updateRoutePlan: (id: string, body: S["PlanPatch"]) => request<RoutePlan>(`/v1/route-plans/${id}`, json("PATCH", body)),
  replaceRouteStops: (id: string, stops: RouteStopIn[]) => request<RoutePlan>(`/v1/route-plans/${id}/stops`, json("PUT", { stops })),
  optimizeRoutePlan: (id: string) => request<RoutePlan>(`/v1/route-plans/${id}/optimize`, json("POST")),
  applyRoutePlan: (id: string) => request<RoutePlan>(`/v1/route-plans/${id}/apply`, json("POST")),
  dismissRoutePlan: (id: string) => request<RoutePlan>(`/v1/route-plans/${id}/dismiss`, json("POST")),
  // Insights and documents
  logException: (body: S["ReportIn"]) => request<S["ReportOut"]>("/v1/exceptions/reported", json("POST", body)),
  bookingRequests: (p: { status?: string; customer_id?: string; limit?: number; offset?: number } = {}) =>
    request<BookingRequestPageT>(
      `/v1/booking-requests?${new URLSearchParams(Object.entries(p).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])))}`,
    ),
  bookBookingRequest: (id: string) => request<BookingRequestT>(`/v1/booking-requests/${id}/book`, json("POST")),
  declineBookingRequest: (id: string, note: string) => request<BookingRequestT>(`/v1/booking-requests/${id}/decline`, json("POST", { note })),
  reportedExceptions: (shipmentId: string, status: "open" | "resolved" | "all" = "open") =>
    request<ReportedT[]>(`/v1/exceptions/reported?${new URLSearchParams({ shipment_id: shipmentId, status })}`),
  resolveReportedException: (id: string) => request<void>(`/v1/exceptions/reported/${id}/resolve`, json("POST", {})),
  exceptionRules: () => request<ExceptionRules>("/v1/exception-rules"),
  saveExceptionRules: (rules: ExceptionRuleIn[]) => request<ExceptionRules>("/v1/exception-rules", json("PUT", { rules })),
  exceptions: (params: { severity?: string; tz?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
    return request<ExceptionsPage>(`/v1/exceptions${qs.size ? `?${qs}` : ""}`);
  },
  analytics: (days: number) => request<Analytics>(`/v1/analytics?days=${days}`),
  analystInsight: (days: number) => request<AnalystInsight>(`/v1/analytics/insight?days=${days}`),
  askAnalyst: (question: string, days: number, shipmentId?: string | null, tz?: string) =>
    request<AnalystInsight>("/v1/analytics/ask", json("POST", { question, days, shipment_id: shipmentId ?? null, tz: tz ?? "UTC" })),
  dispatchTimeline: (tz: string, day?: string) =>
    request<DispatchTimeline>(`/v1/dispatch/timeline?${new URLSearchParams({ tz, ...(day ? { day } : {}) })}`),
  documents: (params: { kind?: string; shipment_id?: string; driver_id?: string; vehicle_id?: string; customer_id?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
    return request<DocumentsPage>(`/v1/documents?${qs}`);
  },
  uploadDocument: (body: DocumentIn) => request<DocumentItem>("/v1/documents", json("POST", body)),
  requestDocument: (body: S["DocumentRequestIn"]) => request<S["DocumentRequestOut"]>("/v1/documents/request", json("POST", body)),
  updateDocument: (id: string, body: S["DocumentPatch"]) => request<void>(`/v1/documents/${id}`, json("PATCH", body)),
  deleteDocument: (id: string) => request<void>(`/v1/documents/${id}`, json("DELETE")),
  // AI agents
  aiSettings: () => request<AISettings>("/v1/ai/settings"),
  saveAiSettings: (body: AISettingsIn) => request<AISettings>("/v1/ai/settings", json("PUT", body)),
  testAiSettings: (body: S["TestIn"]) => request<AITest>("/v1/ai/settings/test", json("POST", body)),
  agents: () => request<AgentsPage>("/v1/agents"),
  suggestions: (params: { agent?: string; status?: "open" | "resolved" | "all"; actionable?: boolean; limit?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return request<SuggestionsPage>(`/v1/agents/suggestions?${qs}`);
  },
  runAgents: (agent?: string) => request<AgentRun>(`/v1/agents/run${agent ? `?agent=${agent}` : ""}`, json("POST")),
  approveSuggestion: (id: string, body?: { subject?: string; body?: string }) =>
    request<Suggestion>(`/v1/agents/suggestions/${id}/approve`, json("POST", body ?? {})),
  dismissSuggestion: (id: string, reason?: string) =>
    request<Suggestion>(`/v1/agents/suggestions/${id}/dismiss`, json("POST", { reason: reason ?? "" })),
  approveAll: (ids: string[]) => request<BulkApprove>("/v1/agents/suggestions/approve-all", json("POST", { ids })),
  agentsOverview: (tz: string) => request<AgentsOverview>(`/v1/agents/overview?${new URLSearchParams({ tz })}`),
  pauseAgents: (paused: boolean) => request<S["PauseOut"]>("/v1/agents/pause", json("POST", { paused })),
  agentDetail: (agent: string, tz: string) => request<AgentDetail>(`/v1/agents/${agent}?${new URLSearchParams({ tz })}`),
  saveAgent: (agent: string, body: AgentSettingsIn, tz: string) =>
    request<AgentDetail>(`/v1/agents/${agent}?${new URLSearchParams({ tz })}`, json("PUT", body)),
  testRunAgent: (agent: string) => request<AgentDryRun>(`/v1/agents/${agent}/test-run`, json("POST")),
  agentActivity: (params: { days?: number; agent?: string; decision?: string; q?: string; limit?: number; offset?: number; tz?: string }) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<AgentActivity>(`/v1/agents/activity?${qs}`);
  },
  aiPolicy: () => request<AIPolicy>("/v1/ai/policy"),
  saveAiPolicy: (body: AIPolicyIn) => request<AIPolicy>("/v1/ai/policy", json("PUT", body)),
  // Company settings
  company: () => request<Company>("/v1/company"),
  saveCompany: (body: CompanyProfileIn) => request<Company>("/v1/company", json("PUT", body)),
  uploadLogo: (body: { filename: string; content_type: string; data_base64: string }) =>
    request<Company>("/v1/company/logo", json("PUT", body)),
  removeLogo: () => request<Company>("/v1/company/logo", json("DELETE")),
  addLocation: (body: LocationIn) => request<Company>("/v1/company/locations", json("POST", body)),
  updateLocation: (id: string, body: LocationIn) => request<Company>(`/v1/company/locations/${id}`, json("PUT", body)),
  removeLocation: (id: string) => request<Company>(`/v1/company/locations/${id}`, json("DELETE")),
  notificationPrefs: () => request<NotificationPrefs>("/v1/notifications/preferences"),
  saveNotificationPrefs: (body: NotificationPrefsIn) =>
    request<NotificationPrefs>("/v1/notifications/preferences", json("PUT", body)),
  resetNotificationPrefs: () => request<NotificationPrefs>("/v1/notifications/preferences/reset", json("POST")),
  testNotification: () => request<void>("/v1/notifications/test", json("POST")),
  billing: () => request<Billing>("/v1/billing"),
  saveBillingDetails: (body: BillingDetails) => request<BillingDetails>("/v1/billing/details", json("PUT", body)),
  wallet: () => request<Wallet>("/v1/billing/wallet"),
  updateWallet: (low_balance_alert: string) => request<Wallet>("/v1/billing/wallet", json("PATCH", { low_balance_alert })),
  startCreditCheckout: (amount: string) => request<{ url: string }>("/v1/billing/credit/checkout", json("POST", { amount })),
  confirmCredit: (session_id: string) => request<CreditConfirm>("/v1/billing/credit/confirm", json("POST", { session_id })),
  audit: (params: { days?: number; actor?: string; category?: string; q?: string; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<AuditPage>(`/v1/audit?${qs}`);
  },
  // Returns
  returns: (params: { status?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") qs.set(k, String(v));
    return request<ReturnPage>(`/v1/returns?${qs}`);
  },
  shipmentReturns: (id: string) => request<ShipmentReturns>(`/v1/shipments/${id}/returns`),
  createReturn: (id: string, body: StaffReturnIn) =>
    request<ReturnRequest>(`/v1/shipments/${id}/returns`, json("POST", body)),
  approveReturn: (id: string) => request<ReturnRequest>(`/v1/returns/${id}/approve`, json("POST")),
  rejectReturn: (id: string, note: string) => request<ReturnRequest>(`/v1/returns/${id}/reject`, json("POST", { note })),
  receiveReturn: (id: string) => request<ReturnRequest>(`/v1/returns/${id}/received`, json("POST")),
  emailReturnLabel: (id: string) => request<ReturnRequest>(`/v1/returns/${id}/email-label`, json("POST")),
  // Public return page (no sign-in)
  lookupReturn: (body: { tracking_number: string; postal_code: string }) =>
    request<ReturnLookup>("/v1/public/returns/lookup", json("POST", body, { auth: false })),
  requestReturn: (body: PublicReturnIn) =>
    request<{ number: string; status: ReturnStatus }>("/v1/public/returns", json("POST", body, { auth: false })),
  createShipment: (body: ShipmentCreate, idempotencyKey: string) =>
    request<Shipment>("/v1/shipments", json("POST", body, { headers: { "Idempotency-Key": idempotencyKey } })),
  customers: (limit = 50, offset = 0) => request<CustomerPage>(`/v1/customers?limit=${limit}&offset=${offset}`),
  customer: (id: string) => request<Customer>(`/v1/customers/${id}`),
  customerBrief: (id: string) => request<AccountBrief>(`/v1/customers/${id}/brief`),
  portalUsers: (customerId: string) => request<PortalUserT[]>(`/v1/customers/${customerId}/portal-users`),
  invitePortalUser: (customerId: string, body: { email: string; name: string }) =>
    request<PortalUserT>(`/v1/customers/${customerId}/portal-users`, json("POST", body)),
  removePortalUser: (customerId: string, id: string) => request<PortalUserT>(`/v1/customers/${customerId}/portal-users/${id}`, json("DELETE")),
  apiKeys: () => request<ApiKey[]>("/v1/api-keys"),
  createApiKey: (body: { name: string; access: "read" | "write"; mode: "live" | "test" }) => request<ApiKeyCreated>("/v1/api-keys", json("POST", body)),
  revokeApiKey: (id: string) => request<void>(`/v1/api-keys/${id}`, json("DELETE")),
  updateApiKey: (id: string, body: { api_version: string }) => request<ApiKey>(`/v1/api-keys/${id}`, json("PATCH", body)),
  apiRequestLog: (f: ApiRequestFilter = {}) =>
    request<ApiRequestLog>(
      `/v1/api-keys/requests?${new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`,
    ),
  webhooks: () => request<WebhookEndpoint[]>("/v1/webhooks"),
  webhookTopics: () => request<WebhookTopic[]>("/v1/webhooks/topics"),
  createWebhook: (body: { url: string; description: string; events: string[] }) => request<WebhookEndpointCreated>("/v1/webhooks", json("POST", body)),
  updateWebhook: (id: string, body: { url?: string; description?: string; events?: string[]; active?: boolean }) =>
    request<WebhookEndpoint>(`/v1/webhooks/${id}`, json("PATCH", body)),
  deleteWebhook: (id: string) => request<void>(`/v1/webhooks/${id}`, json("DELETE")),
  rotateWebhookSecret: (id: string) => request<WebhookEndpointCreated>(`/v1/webhooks/${id}/rotate-secret`, json("POST")),
  testWebhook: (id: string) => request<WebhookDelivery>(`/v1/webhooks/${id}/test`, json("POST")),
  webhookDeliveries: (id: string) => request<WebhookDelivery[]>(`/v1/webhooks/${id}/deliveries`),
  retryWebhookDelivery: (id: string) => request<WebhookDelivery>(`/v1/webhooks/deliveries/${id}/retry`, json("POST")),
  reportOptions: () => request<ReportOptions>("/v1/reports/options"),
  reportPreview: (body: Partial<ReportScheduleFields>) => request<ReportPreview>("/v1/reports/preview", json("POST", body)),
  reportSchedules: () => request<ReportSchedule[]>("/v1/reports/scheduled"),
  scheduleReport: (body: ReportScheduleIn) => request<ReportSchedule>("/v1/reports/scheduled", json("POST", body)),
  updateReportSchedule: (id: string, body: Partial<ReportScheduleIn> & { active?: boolean }) =>
    request<ReportSchedule>(`/v1/reports/scheduled/${id}`, json("PATCH", body)),
  deleteReportSchedule: (id: string) => request<void>(`/v1/reports/scheduled/${id}`, json("DELETE")),
  sendReportNow: (id: string) => request<{ sent: number }>(`/v1/reports/scheduled/${id}/send`, json("POST")),
  shippingRules: () => request<ShippingRule[]>("/v1/shipping-rules"),
  shippingRuleCatalog: () => request<ShippingRuleCatalog>("/v1/shipping-rules/catalog"),
  createShippingRule: (body: ShippingRuleIn) => request<ShippingRule>("/v1/shipping-rules", json("POST", body)),
  updateShippingRule: (id: string, body: Partial<ShippingRuleIn>) => request<ShippingRule>(`/v1/shipping-rules/${id}`, json("PATCH", body)),
  deleteShippingRule: (id: string) => request<void>(`/v1/shipping-rules/${id}`, json("DELETE")),
  reorderShippingRules: (ids: string[]) => request<ShippingRule[]>("/v1/shipping-rules/reorder", json("POST", { ids })),
  previewShippingRules: (shipmentId: string) => request<ShippingRulePreview>("/v1/shipping-rules/preview", json("POST", { shipment_id: shipmentId })),
  telematicsConnections: () => request<TelematicsConnection[]>("/v1/telematics/connections"),
  connectTelematics: (provider: TelematicsProvider, body: { token: string; region?: "us" | "eu" | "ca" }) =>
    request<TelematicsConnection>(`/v1/telematics/connections/${provider}`, json("PUT", body)),
  syncTelematics: (provider: TelematicsProvider) => request<TelematicsConnection>(`/v1/telematics/connections/${provider}/sync`, json("POST")),
  disconnectTelematics: (provider: TelematicsProvider) => request<void>(`/v1/telematics/connections/${provider}`, json("DELETE")),
  telematicsLive: () => request<TelematicsLive>("/v1/telematics/live"),
  feedbackSummary: (params: { days?: number; customer_id?: string; driver_id?: string } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return request<FeedbackSummary>(`/v1/feedback/summary?${qs}`);
  },
  createCustomer: (body: S["CustomerIn"]) => request<Customer>("/v1/customers", json("POST", body)),
  emailCustomer: (id: string, body: { contact_id?: string | null; subject?: string; body: string }) =>
    request<{ to: string; name: string }>(`/v1/customers/${id}/email`, json("POST", body)),
  customerList: (params: { q?: string; status?: string; sort?: string; order?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<CustomerPage>(`/v1/customers?${qs}`);
  },
  updateCustomer: (id: string, body: CustomerPatch) => request<Customer>(`/v1/customers/${id}`, json("PATCH", body)),
  addCustomerContact: (id: string, body: CustomerContactIn) => request<Customer>(`/v1/customers/${id}/contacts`, json("POST", body)),
  updateCustomerContact: (id: string, contactId: string, body: CustomerContactPatch) =>
    request<Customer>(`/v1/customers/${id}/contacts/${contactId}`, json("PATCH", body)),
  removeCustomerContact: (id: string, contactId: string) => request<Customer>(`/v1/customers/${id}/contacts/${contactId}`, json("DELETE")),
  addCustomerSite: (id: string, body: CustomerSiteIn) => request<Customer>(`/v1/customers/${id}/locations`, json("POST", body)),
  updateCustomerSite: (id: string, siteId: string, body: CustomerSiteIn) =>
    request<Customer>(`/v1/customers/${id}/locations/${siteId}`, json("PUT", body)),
  removeCustomerSite: (id: string, siteId: string) => request<Customer>(`/v1/customers/${id}/locations/${siteId}`, json("DELETE")),
  addCustomerContract: (id: string, body: CustomerContractIn) => request<Customer>(`/v1/customers/${id}/contracts`, json("POST", body)),
  updateCustomerContract: (id: string, contractId: string, body: CustomerContractIn) =>
    request<Customer>(`/v1/customers/${id}/contracts/${contractId}`, json("PUT", body)),
  removeCustomerContract: (id: string, contractId: string) =>
    request<Customer>(`/v1/customers/${id}/contracts/${contractId}`, json("DELETE")),
  customerOnTime: (id: string, days: 30 | 90 | 365) => request<CustomerOnTime>(`/v1/customers/${id}/on-time?days=${days}`),
  customerTestReport: (id: string) => request<CustomerWeeklyReport>(`/v1/customers/${id}/weekly-report/test`, json("POST")),
  previewCustomerImport: (body: { filename: string; data_base64: string; mapping?: Record<string, CustomerImportTarget> | null }) =>
    request<CustomerImportPreview>("/v1/customers/import/preview", json("POST", body)),
  importCustomers: (body: { filename: string; data_base64: string; mapping: Record<string, CustomerImportTarget> }) =>
    request<CustomerImportResult>("/v1/customers/import", json("POST", body)),
  // Communication (inbox)
  conversations: (params: { kind?: string; q?: string; status?: string; unread?: boolean; customer_id?: string; driver_id?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<ConversationPage>(`/v1/inbox/conversations?${qs}`);
  },
  inboxCounts: () => request<InboxCounts>("/v1/inbox/counts"),
  conversation: (id: string, markRead = false) =>
    request<ConversationDetail>(`/v1/inbox/conversations/${id}${markRead ? "?mark_read=true" : ""}`),
  createConversation: (body: ConversationIn) => request<ConversationDetail>("/v1/inbox/conversations", json("POST", body)),
  replyConversation: (id: string, body: { body: string; subject?: string; template_id?: string | null }) =>
    request<ConversationDetail>(`/v1/inbox/conversations/${id}/reply`, json("POST", body)),
  noteConversation: (id: string, body: string) =>
    request<ConversationDetail>(`/v1/inbox/conversations/${id}/notes`, json("POST", { body })),
  updateConversation: (id: string, body: { unread?: boolean; status?: "open" | "archived" }) =>
    request<Conversation>(`/v1/inbox/conversations/${id}`, json("PATCH", body)),
  draftReply: (id: string, tone: "professional" | "concise" | "reassuring") =>
    request<ReplyDraft>(`/v1/inbox/conversations/${id}/draft`, json("POST", { tone })),
  draftNewMessage: (body: S["NewDraftIn"]) => request<ReplyDraft>("/v1/inbox/draft", json("POST", body)),
  aiDrafts: () => request<{ items: AIDraft[] }>("/v1/inbox/ai-drafts"),
  messageTemplates: () => request<MessageTemplate[]>("/v1/inbox/templates"),
  createMessageTemplate: (body: MessageTemplateIn) => request<MessageTemplate>("/v1/inbox/templates", json("POST", body)),
  updateMessageTemplate: (id: string, body: MessageTemplateIn) =>
    request<MessageTemplate>(`/v1/inbox/templates/${id}`, json("PUT", body)),
  deleteMessageTemplate: (id: string) => request<void>(`/v1/inbox/templates/${id}`, json("DELETE")),
  renderTemplate: (body: RenderIn) => request<RenderedTemplate>("/v1/inbox/templates/render", json("POST", body)),

  // Organization admin
  org: () => request<OrgDetail>("/v1/org"),
  renameOrg: (name: string) => request<unknown>("/v1/org", json("PATCH", { name })),
  members: () => request<Member[]>("/v1/org/members"),
  changeRole: (userId: string, role: Role) => request<void>(`/v1/org/members/${userId}`, json("PATCH", { role })),
  removeMember: (userId: string) => request<void>(`/v1/org/members/${userId}`, json("DELETE")),
  invitations: () => request<Invitation[]>("/v1/org/invitations"),
  invite: (email: string, role: Role) => request<Invitation>("/v1/org/invitations", json("POST", { email, role })),
  revokeInvitation: (id: string) => request<void>(`/v1/org/invitations/${id}`, json("DELETE")),
  events: () => request<AuthEvent[]>("/v1/org/events"),
  sessions: () => request<SessionInfo[]>("/v1/auth/sessions"),
  revokeSession: (id: string) => request<void>(`/v1/auth/sessions/${id}`, json("DELETE")),
  revokeOtherSessions: () => request<{ revoked: number }>("/v1/auth/sessions/revoke-others", json("POST")),
  switchWorkspace: (tenantId: string) => request<Tokens>("/v1/auth/switch", json("POST", { tenant_id: tenantId })),
  setRequireTwoFactor: (required: boolean) => request<unknown>("/v1/org", json("PATCH", { require_two_factor: required })),
  setRequirePortalTwoFactor: (required: boolean) => request<unknown>("/v1/org", json("PATCH", { require_portal_two_factor: required })),

  // Two-factor (the signed-in person's own account)
  twoFactor: () => request<TwoFactorStatus>("/v1/auth/two-factor"),
  twoFactorSetup: () => request<{ secret: string; otpauth_uri: string }>("/v1/auth/two-factor/setup", json("POST")),
  twoFactorEnable: (code: string) =>
    request<{ recovery_codes: string[] }>("/v1/auth/two-factor/enable", json("POST", { code })),
  twoFactorDisable: (password: string, code: string) =>
    request<void>("/v1/auth/two-factor/disable", json("POST", { password, code })),
  twoFactorRecoveryCodes: (code: string) =>
    request<{ recovery_codes: string[] }>("/v1/auth/two-factor/recovery-codes", json("POST", { code })),
};

/** Endpoints used before sign-in: no access token is sent. */
export const authApi = {
  /** Tokens, or a challenge when the account has two-factor on (then call loginVerify). */
  login: (email: string, password: string) =>
    request<Tokens | MfaChallenge>("/v1/auth/login", json("POST", { email, password }, { auth: false })),
  loginVerify: (mfaToken: string, code: string) =>
    request<Tokens>("/v1/auth/login/verify", json("POST", { mfa_token: mfaToken, code }, { auth: false })),
  signup: (body: { name: string; email: string; password: string; company_name: string }) =>
    request<Tokens>("/v1/auth/signup", json("POST", body, { auth: false })),
  logout: (refreshToken: string) =>
    request<void>("/v1/auth/logout", json("POST", { refresh_token: refreshToken }, { auth: false })),
  forgot: (email: string) => request<unknown>("/v1/auth/password/forgot", json("POST", { email }, { auth: false })),
  reset: (token: string, password: string) =>
    request<void>("/v1/auth/password/reset", json("POST", { token, password }, { auth: false })),
  previewInvite: (token: string) =>
    request<InvitePreview>(`/v1/auth/invitations/${encodeURIComponent(token)}`, { auth: false }),
  acceptInvite: (token: string, password: string, name?: string, code?: string) =>
    request<Tokens>("/v1/auth/invitations/accept", json("POST", { token, password, name, code }, { auth: false })),
  /** Local demo only: the seeded accounts (one per role); 404 where demo sign-in is off. */
  demoAccounts: () =>
    request<{ company: string; accounts: { email: string; name: string; role: string }[] }>("/v1/auth/demo-accounts", {
      auth: false,
    }),
  demoLogin: (email: string) =>
    request<Tokens | MfaChallenge>("/v1/auth/demo-login", json("POST", { email }, { auth: false })),
  devMailbox: () =>
    request<{ to: string; subject: string; text: string; link: string | null; sent_at: string }[]>("/v1/dev/mailbox", {
      auth: false,
    }),
};
