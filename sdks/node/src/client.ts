import { randomUUID } from "node:crypto";

import { API_VERSION } from "./apiVersion.js";
import { APIConnectionError, errorFor } from "./errors.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "http://localhost:8000";
const RETRY_STATUSES = new Set([502, 503, 504]);

export type ClientOptions = {
  /** Defaults to the LANEWISE_KEY environment variable. */
  apiKey?: string;
  /** Defaults to LANEWISE_BASE_URL, then http://localhost:8000. */
  baseUrl?: string;
  /** Per attempt; default 30 seconds. */
  timeoutMs?: number;
  /** Retries after the first attempt; default 2. */
  maxRetries?: number;
  /** The API version to ask for (Lanewise-Version). Defaults to the one this SDK was built for. */
  apiVersion?: string;
  /** A fetch implementation (tests, proxies). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** How to wait between retries (tests). */
  sleep?: (ms: number) => Promise<void>;
};

/** Per-call options, the last argument of every method. */
export type RequestOptions = {
  /** For label purchases: your own key, to make a retry of the whole operation safe. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
};

type Query = Record<string, unknown>;
export type RequestSpec = RequestOptions & {
  method: string;
  path: string;
  expect: "json" | "bytes" | "none";
  body?: unknown;
  query?: Query;
  idempotent?: boolean;
};

/**
 * Authentication, retries and response handling, shared by every resource.
 *
 * Retries: a 429 is always retried after Retry-After (the API refused it without doing
 * anything). Network errors and 502/503/504 are retried only when that can't repeat an action:
 * GET requests, and requests with an Idempotency-Key (label purchases get one automatically,
 * kept the same across retries).
 */
export class Client {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly apiVersion: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: ClientOptions = {}) {
    const key = options.apiKey ?? process.env.LANEWISE_KEY;
    if (!key) throw new Error("Pass apiKey or set LANEWISE_KEY (create a key in Settings › Developers)");
    this.apiKey = key;
    this.baseUrl = (options.baseUrl ?? process.env.LANEWISE_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? API_VERSION;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** True for a test key: only carrier sandboxes, no fees. */
  get testMode(): boolean {
    return this.apiKey.startsWith("lw_test_");
  }

  async request<T>(spec: RequestSpec): Promise<T> {
    const url = new URL(this.baseUrl + spec.path);
    for (const [k, v] of Object.entries(spec.query ?? {})) {
      if (v === undefined || v === null) continue;
      for (const item of Array.isArray(v) ? v : [v]) url.searchParams.append(k, String(item));
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      "User-Agent": `lanewise-node/${VERSION}`,
      "Lanewise-Version": this.apiVersion,
    };
    if (spec.body !== undefined) headers["Content-Type"] = "application/json";
    if (spec.idempotent) headers["Idempotency-Key"] = spec.idempotencyKey ?? randomUUID();
    const safe = spec.method === "GET" || spec.method === "HEAD" || Boolean(spec.idempotent);
    const maxRetries = spec.maxRetries ?? this.maxRetries;
    const body = spec.body === undefined ? undefined : JSON.stringify(spec.body);

    let res: Response;
    for (let attempt = 0; ; attempt++) {
      const timeout = AbortSignal.timeout(spec.timeoutMs ?? this.timeoutMs);
      const signal = spec.signal ? AbortSignal.any([spec.signal, timeout]) : timeout;
      try {
        res = await this.fetchImpl(url, { method: spec.method, headers, body, signal });
      } catch (err) {
        if (spec.signal?.aborted) throw err;
        if (safe && attempt < maxRetries) {
          await this.sleep(backoff(attempt));
          continue;
        }
        throw new APIConnectionError(`Couldn't reach ${this.baseUrl}: ${(err as Error).message}`, { cause: err });
      }
      const retry = res.status === 429 || (safe && RETRY_STATUSES.has(res.status));
      if (retry && attempt < maxRetries) {
        await res.body?.cancel();
        await this.sleep(retryAfter(res) ?? backoff(attempt));
        continue;
      }
      break;
    }
    if (res.status >= 400) throw await errorFor(res);
    if (spec.expect === "none") return undefined as T;
    if (spec.expect === "bytes") return (await res.arrayBuffer()) as T;
    return (await res.json()) as T;
  }
}

function retryAfter(res: Response): number | undefined {
  const s = Number(res.headers.get("Retry-After"));
  return Number.isFinite(s) && s >= 0 && res.headers.has("Retry-After") ? s * 1000 : undefined;
}

function backoff(attempt: number): number {
  return Math.min(8000, 500 * 2 ** attempt) * (0.75 + Math.random() / 2);
}
