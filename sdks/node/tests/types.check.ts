// Compile-only: `tsc -p tests/tsconfig.json` must pass. Proves the generated types are real.
import { Lanewise, NotFoundError, webhooks } from "../src/index.js";

const lanewise = new Lanewise({ apiKey: "lw_test_x" });

// The example on /developers#sdks and in README.md.
export async function readmeExample(shipmentId: string) {
  const page = await lanewise.shipments.listShipments({ limit: 5 });
  const { quotes } = await lanewise.shipments.shipmentRates(shipmentId);
  const quote = quotes.reduce((a, b) => (Number(b.amount) < Number(a.amount) ? b : a));
  const shipment = await lanewise.shipments.buyLabel(shipmentId, {
    carrier: quote.carrier,
    carrier_account_id: quote.carrier_account_id,
    service_code: quote.service_code,
  });
  try {
    await lanewise.shipments.getShipment("missing");
  } catch (err) {
    if (err instanceof NotFoundError) console.log(err.code, err.detail, err.requestId);
  }
  return { page, shipment };
}

export async function examples() {
  const shipment = await lanewise.shipments.buyLabel("id", { carrier: "ups", service_code: "03" });
  const tracking: string | null | undefined = shipment.tracking_number;
  const number: string = shipment.number;
  // @ts-expect-error service_code is required
  await lanewise.shipments.buyLabel("id", { carrier: "ups" });
  const page = await lanewise.shipments.listShipments({ limit: 5, unassigned: true });
  const total: number = page.total;
  // @ts-expect-error limit is a number
  await lanewise.shipments.listShipments({ limit: "5" });
  const pdf: ArrayBuffer = await lanewise.shipments.downloadLabel("id");
  await lanewise.routes.listPlans({ from: "2026-12-03" });
  // @ts-expect-error from is required
  await lanewise.routes.listPlans({});
  const nothing: void = await lanewise.inbox.deleteTemplate("t1");
  const err = new NotFoundError("x", 404, "not_found", "req", null);
  const ok: boolean = webhooks.verify("s", "t=1,v1=a", "{}");
  return { tracking, number, total, pdf, nothing, err, ok, test: lanewise.testMode };
}
