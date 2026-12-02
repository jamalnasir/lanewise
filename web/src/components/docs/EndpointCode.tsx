"use client";

import { CodeTabs } from "./CodeTabs";
import { endpointSamples, type EndpointLike, type Json } from "./endpointSamples";

/** One endpoint's sample in every language, built in the browser from its example body. */
export function EndpointCode({ endpoint, body, base }: { endpoint: EndpointLike; body: Json | null; base: string }) {
  return <CodeTabs samples={endpointSamples(endpoint, body, base)} scroll />;
}
