import clsx from "clsx";

/** Carrier marks drawn as type (no third-party logo files), sized by the caller. */
export function CarrierMark({
  carrier,
  size = 44,
  className,
}: {
  carrier: string;
  size?: number;
  className?: string;
}) {
  const box = "flex shrink-0 items-center justify-center font-bold";
  const radius = size >= 40 ? "rounded-2xl" : "rounded-xl";
  if (carrier === "ups") {
    return (
      <span
        className={clsx(box, radius, "bg-[#351c15] text-[#ffb500]", className)}
        style={{ width: size, height: size, fontSize: size * 0.3 }}
        aria-hidden
      >
        UPS
      </span>
    );
  }
  if (carrier === "fedex") {
    return (
      <span
        className={clsx(box, radius, "bg-[#4d148c] tracking-[-0.04em] text-white", className)}
        style={{ width: size, height: size, fontSize: size * 0.26 }}
        aria-hidden
      >
        Fed<span className="text-[#ff6200]">Ex</span>
      </span>
    );
  }
  if (carrier === "usps") {
    return (
      <span
        className={clsx(box, radius, "bg-[#333366] tracking-[0.02em] text-white", className)}
        style={{ width: size, height: size, fontSize: size * 0.24 }}
        aria-hidden
      >
        USPS
      </span>
    );
  }
  if (carrier === "dhl") {
    return (
      <span
        className={clsx(box, radius, "bg-[#ffcc00] italic tracking-[-0.02em] text-[#d40511]", className)}
        style={{ width: size, height: size, fontSize: size * 0.3 }}
        aria-hidden
      >
        DHL
      </span>
    );
  }
  return (
    <span
      className={clsx(box, radius, "bg-panel-2 tracking-tight text-ink-2", className)}
      style={{ width: size, height: size, fontSize: size * 0.3 }}
      aria-hidden
    >
      {carrier.slice(0, 3).toUpperCase()}
    </span>
  );
}

/** The carrier's public tracking page, for real carriers only. */
export function carrierTrackingLink(carrier: string, tracking: string): { href: string; label: string } | null {
  const n = encodeURIComponent(tracking);
  if (carrier === "ups") return { href: `https://www.ups.com/track?tracknum=${n}`, label: "ups.com" };
  if (carrier === "fedex") return { href: `https://www.fedex.com/fedextrack/?trknbr=${n}`, label: "fedex.com" };
  if (carrier === "usps") return { href: `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`, label: "usps.com" };
  if (carrier === "dhl")
    return { href: `https://www.dhl.com/us-en/home/tracking/tracking-express.html?submit=1&tracking-id=${n}`, label: "dhl.com" };
  return null;
}
