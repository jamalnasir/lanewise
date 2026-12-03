"use client";

import { Boxes, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import { Dialog } from "@/components/fleet/DriverForm";
import { inputClass, Notice } from "@/components/forms";
import { toast } from "@/components/shell/Toaster";
import { Button } from "@/components/ui";
import type { ProductT } from "@/lib/api";

import { customerProductsAction, setKitAction } from "./actions";

type Part = { product_id: string; quantity: number };

/**
 * Make a product a kit (bundle) of the same customer's products, or change its parts. A kit has
 * no stock of its own: its availability is what the parts can make.
 */
export function KitButton({ product }: { product: ProductT }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title={product.is_kit ? "Kit contents" : "Make a kit"}
        aria-label={product.is_kit ? `Kit contents of ${product.sku}` : `Make ${product.sku} a kit`}
        onClick={() => setOpen(true)}
        className="rounded-full p-1.5 text-muted hover:bg-panel hover:text-ink"
      >
        <Boxes size={15} />
      </button>
      {open && <KitDialog product={product} onClose={() => setOpen(false)} />}
    </>
  );
}

function KitDialog({ product, onClose }: { product: ProductT; onClose: () => void }) {
  const [options, setOptions] = useState<ProductT[] | null>(null);
  const [parts, setParts] = useState<Part[]>(
    product.components.length
      ? product.components.map((c) => ({ product_id: c.product_id, quantity: c.quantity }))
      : [{ product_id: "", quantity: 1 }],
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    customerProductsAction(product.customer_id).then((r) => {
      if (!live) return;
      if (r.ok) setOptions(r.data.items.filter((p) => p.id !== product.id && !p.is_kit));
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [product.customer_id, product.id]);

  const save = (next: Part[]) =>
    start(async () => {
      const r = await setKitAction(product.id, next);
      if (!r.ok) return setError(r.error);
      toast(
        next.length ? `${product.sku} is a kit of ${next.length} part${next.length === 1 ? "" : "s"}` : `${product.sku} is a plain product again`,
      );
      onClose();
    });

  const filled = parts.filter((p) => p.product_id);
  const free = (id: string) => options?.find((o) => o.id === id)?.available;
  const canMake = filled.length > 0 ? Math.min(...filled.map((p) => Math.floor((free(p.product_id) ?? 0) / p.quantity))) : 0;

  return (
    <Dialog title={product.is_kit ? `Kit contents · ${product.sku}` : `Make ${product.sku} a kit`} onClose={onClose}>
      <div className="space-y-4 text-left">
        <p className="text-[13px] text-muted">
          A kit is sold as one SKU but made of other products. It has no stock of its own: store orders for {product.sku} reserve the parts, and pick
          lists and labels take the parts off the shelves.
        </p>
        {error && <Notice tone="bad">{error}</Notice>}
        {options === null ? (
          <p className="text-[13px] text-muted">Loading products…</p>
        ) : options.length === 0 ? (
          <p className="text-[13px] text-muted">{product.customer_name} has no other products to use as parts yet.</p>
        ) : (
          <ul className="space-y-2">
            {parts.map((p, i) => (
              <li key={i} className="flex items-center gap-2">
                <div className="w-20 shrink-0">
                  <input
                    type="number"
                    min={1}
                    max={1000}
                    value={p.quantity}
                    onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))}
                    aria-label="How many per kit"
                    className={`${inputClass} num text-center`}
                  />
                </div>
                <span className="shrink-0 text-[13px] text-muted">×</span>
                <div className="min-w-0 flex-1">
                  <select
                    value={p.product_id}
                    onChange={(e) => setParts(parts.map((x, j) => (j === i ? { ...x, product_id: e.target.value } : x)))}
                    aria-label="Part"
                    className={`${inputClass} truncate`}
                  >
                    <option value="">Choose a product…</option>
                    {options.map((o) => (
                      <option key={o.id} value={o.id} disabled={parts.some((x, j) => j !== i && x.product_id === o.id)}>
                        {o.sku} · {o.name} ({o.available} free)
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  aria-label="Remove this part"
                  onClick={() => setParts(parts.filter((_, j) => j !== i))}
                  className="shrink-0 rounded-full p-1.5 text-muted hover:bg-bad-bg hover:text-bad"
                >
                  <Trash2 size={15} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {options && options.length > 0 && (
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setParts([...parts, { product_id: "", quantity: 1 }])}
              className="flex items-center gap-1 text-[12.5px] font-medium text-brand hover:underline"
            >
              <Plus size={14} /> Add a part
            </button>
            {filled.length > 0 && (
              <span className="text-[12.5px] text-muted">
                The free stock makes {canMake} kit{canMake === 1 ? "" : "s"} now
              </span>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          {product.is_kit ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => confirm(`Make ${product.sku} a plain product? Its parts stay as they are.`) && save([])}
              className="text-[12.5px] font-medium text-muted hover:text-bad"
            >
              Stop being a kit
            </button>
          ) : (
            <span />
          )}
          <span className="flex gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={pending || filled.length === 0} onClick={() => save(filled)}>
              {pending ? "Saving…" : "Save kit"}
            </Button>
          </span>
        </div>
      </div>
    </Dialog>
  );
}
