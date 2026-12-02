import clsx from "clsx";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

/* Building blocks shared by the Settings pages, sized to the reference:
   18px section title, 24px-radius cards on bg-panel with 20px padding,
   label/value rows split by hairlines, purple text links. */

export function SettingsHeader({ title, subtitle, badges }: { title: string; subtitle?: ReactNode; badges?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between xl:gap-6">
      <div className="min-w-0 flex-1">
        <h2 className="text-[18px] leading-6 font-medium tracking-[-0.01em]">{title}</h2>
        {subtitle && <p className="mt-1 text-[13px] text-muted">{subtitle}</p>}
      </div>
      {badges && <div className="flex shrink-0 flex-wrap items-center gap-2">{badges}</div>}
    </div>
  );
}

export function SettingsCard({
  title,
  subtitle,
  action,
  children,
  className,
  ...props
}: Omit<ComponentProps<"section">, "title"> & { title?: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <section className={clsx("flex min-w-0 flex-col gap-3 rounded-3xl bg-panel p-5", className)} {...props}>
      {(title || action) && (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h3 className="text-[15px] leading-5 font-medium">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-[12px] text-muted">{subtitle}</p>}
          </div>
          {action && <div className="flex shrink-0 items-center gap-3">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** A label on the left, its value on the right, with a hairline above. */
export function DefRow({
  label,
  hint,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx("flex min-h-[43px] items-center justify-between gap-4 border-t border-line py-1.5 text-[13px]", className)}>
      <div className="max-w-[60%] min-w-0 shrink-0 leading-tight">
        <p className={hint ? "font-medium text-ink" : "text-muted"}>{label}</p>
        {hint && <p className="mt-0.5 text-[12px] text-muted">{hint}</p>}
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-end gap-2 text-right">{children}</div>
    </div>
  );
}

const textLink = "inline-flex items-center gap-1 text-[12px] font-medium text-brand hover:underline disabled:opacity-50 disabled:no-underline";

export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={clsx(textLink, className)} {...props} />;
}

export function TextButton({ className, type = "button", ...props }: ComponentProps<"button">) {
  return <button type={type} className={clsx(textLink, className)} {...props} />;
}

/** Small purple switch (32×18), as on the reference. */
export function Switch({
  on,
  onChange,
  disabled,
  label,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={clsx(
        "relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45",
        on ? "bg-brand" : "bg-line-strong",
      )}
    >
      <span className={clsx("absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-all", on ? "left-4" : "left-0.5")} />
    </button>
  );
}

/** A white rounded tile holding an icon, used beside list rows. */
export function IconTile({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={clsx("flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white text-ink shadow-card", className)}>
      {children}
    </span>
  );
}

/** Inline field that reads as a value until hovered or focused (label/value rows that stay editable). */
export const inlineInput =
  "-mr-2 h-7 w-full min-w-0 rounded-lg bg-transparent px-2 text-right text-[13px] text-ink outline-none placeholder:text-faint enabled:hover:bg-white focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:cursor-default";

export const inlineSelect =
  "-mr-1 h-7 max-w-full min-w-0 cursor-pointer rounded-lg bg-transparent pr-1 pl-2 text-right text-[13px] text-ink outline-none enabled:hover:bg-white focus:bg-white focus:ring-2 focus:ring-brand-200 disabled:cursor-default";

/** Compact segmented control for a row's right side. */
export function MiniSegmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-7 rounded-full bg-white p-0.5 text-[12px] shadow-card">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={disabled}
          onClick={() => onChange(v)}
          className={clsx("rounded-full px-2.5 whitespace-nowrap", value === v ? "bg-ink font-medium text-white" : "text-ink-2 enabled:hover:bg-panel")}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/** The reference's bordered table: hairline frame, shaded header, 11px uppercase column labels. */
export const tableFrame = "overflow-hidden rounded-2xl border border-line bg-white";
export const theadRow = "eyebrow h-10 border-b border-line bg-panel text-left";
