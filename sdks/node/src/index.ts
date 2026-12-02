/**
 * Lanewise API client for Node.js 20+.
 *
 *   import { Lanewise } from "@lanewise/sdk";
 *
 *   const lanewise = new Lanewise(); // LANEWISE_KEY and LANEWISE_BASE_URL from the environment
 *   const page = await lanewise.shipments.listShipments({ limit: 5 });
 */
import { Client, type ClientOptions } from "./client.js";
import { resources } from "./resources.js";

type Resources = ReturnType<typeof resources>;

// The resources (shipments, fleet, ...) are added as properties in the constructor.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface Lanewise extends Resources {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Lanewise extends Client {
  constructor(options: ClientOptions = {}) {
    super(options);
    Object.assign(this, resources(this));
  }
}

export default Lanewise;
export { Client, DEFAULT_BASE_URL, type ClientOptions, type RequestOptions } from "./client.js";
export * from "./errors.js";
export * as webhooks from "./webhooks.js";
export type { components, operations } from "./schema.js";
export { VERSION } from "./version.js";
export { API_VERSION } from "./apiVersion.js";
