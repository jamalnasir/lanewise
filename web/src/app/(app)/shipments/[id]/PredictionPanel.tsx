import clsx from "clsx";
import { AlertTriangle, BrainCircuit, CheckCircle2, History, MapPinned, Siren } from "lucide-react";

import { Panel } from "@/components/ui";
import type { AddressCheckT, RiskReasonsT, Shipment } from "@/lib/api";
import { fmtDateWith } from "@/lib/format";

const FIELD: Record<string, string> = { city: "City", region: "State", postal_code: "ZIP", line1: "Street" };

/**
 * What the company's own history says about this shipment: the predicted delivery and chance
 * of lateness (once its models are active), and anything doubtful about the delivery address.
 */
export function PredictionPanel({ s, check, why, tz }: { s: Shipment; check: AddressCheckT | null; why: RiskReasonsT | null; tz: string }) {
  const p = s.late_probability != null ? Number(s.late_probability) : null;
  const reasons = why?.reasons ?? [];
  const hasPrediction = s.predicted_delivery_at || p !== null || reasons.length > 0;
  if (!hasPrediction && !check?.findings.length) return null;
  return (
    <Panel className="space-y-4 p-5">
      {hasPrediction && (
        <div>
          <p className="eyebrow flex items-center gap-2">
            <BrainCircuit size={13} /> Predicted from your history
          </p>
          {s.predicted_delivery_at && (
            <p className="mt-2 text-[13px]">
              Arrives about{" "}
              <span className="font-medium">
                {fmtDateWith(s.predicted_delivery_at, tz, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
              </span>
            </p>
          )}
          {p !== null && (
            <div className="mt-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-muted">Chance of arriving after the window</span>
                <span className={clsx("num font-medium", p >= 0.6 ? "text-bad" : p >= 0.3 ? "text-warn" : "text-ok")}>{Math.round(p * 100)}%</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-panel-2">
                <div
                  className={clsx("h-full rounded-full", p >= 0.6 ? "bg-bad" : p >= 0.3 ? "bg-warn" : "bg-ok")}
                  style={{ width: `${Math.max(3, p * 100)}%` }}
                />
              </div>
            </div>
          )}
          {reasons.length > 0 && (
            <div className="mt-3">
              <p className="text-[12px] font-medium text-ink-2">Why it&apos;s at risk</p>
              <ul className="mt-1.5 space-y-1.5">
                {reasons.map((r) => (
                  <li key={r.text} className="flex gap-2 text-[12.5px] leading-snug">
                    {r.kind === "now" ? (
                      <Siren size={14} className="mt-0.5 shrink-0 text-bad" />
                    ) : (
                      <History size={14} className="mt-0.5 shrink-0 text-warn" />
                    )}
                    <span>{r.text}</span>
                  </li>
                ))}
              </ul>
              {reasons.some((r) => r.kind === "history") && (
                <p className="mt-1.5 text-[11.5px] text-muted">
                  From your {why?.deliveries.toLocaleString("en-US")} past deliveries: loads like this one that ran late more often than usual.
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {check && (
        <div className={clsx(hasPrediction && "border-t border-line pt-4")}>
          <p className="eyebrow flex items-center gap-2">
            <MapPinned size={13} /> Delivery address
          </p>
          {check.findings.length === 0 ? (
            <p className="mt-2 flex items-center gap-1.5 text-[12.5px] text-ok">
              <CheckCircle2 size={14} /> Nothing unusual
              {check.delivered_here > 0 && ` · delivered here ${check.delivered_here} time${check.delivered_here === 1 ? "" : "s"}`}
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {check.findings.map((f) => (
                <li
                  key={f.code}
                  className={clsx("rounded-xl px-3 py-2 text-[12.5px]", f.severity === "bad" ? "bg-bad-bg text-bad" : "bg-warn-bg text-ink-2")}
                >
                  <span className="flex gap-2">
                    <AlertTriangle size={14} className={clsx("mt-0.5 shrink-0", f.severity === "bad" ? "text-bad" : "text-warn")} />
                    <span>
                      {f.message}
                      {Object.keys(f.suggestion).length > 0 && (
                        <span className="mt-0.5 block font-medium">
                          Suggest:{" "}
                          {Object.entries(f.suggestion)
                            .map(([k, v]) => `${FIELD[k] ?? k} ${v}`)
                            .join(", ")}
                        </span>
                      )}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  );
}
