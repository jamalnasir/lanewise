import type { Vehicle } from "@/lib/api";

type Shape = "tractor" | "box" | "van";

/** Pick a body from the load's equipment and the vehicle's kind ("Reefer 53'", "Box truck 26'", "Sprinter", "Day cab"…). */
function shapeOf(equipment: string, kind: string): { shape: Shape; sleeper: boolean; reefer: boolean } {
  const e = `${equipment} ${kind}`.toLowerCase();
  const shape: Shape = /sprinter|cargo van|step van/.test(e) ? "van" : /box|straight/.test(e) ? "box" : "tractor";
  return { shape, sleeper: /sleeper/.test(e), reefer: /reefer/.test(e) };
}

function Wheel({ x }: { x: number }) {
  return (
    <g>
      <circle cx={x} cy={122} r={12.5} fill="#1d1d22" />
      <circle cx={x} cy={122} r={6} fill="#c9c9cf" />
      <circle cx={x} cy={122} r={2.2} fill="#6c6c76" />
    </g>
  );
}

/** Tractor cab facing right; `left` is where its back wall starts. */
function Cab({ left, sleeper }: { left: number; sleeper: boolean }) {
  const back = sleeper ? left : left + 14;
  return (
    <g>
      {/* roof fairing */}
      <path d={`M${back} 46 L${back + 4} 34 L${left + 40} 34 L${left + 48} 46 Z`} fill="url(#lw-body)" stroke="#c9c9d0" />
      <path d={`M${back} 46 L${left + 50} 46 Q${left + 58} 46 ${left + 61} 56 L${left + 68} 88 L${left + 68} 112 L${back} 112 Z`} fill="url(#lw-body)" stroke="#c9c9d0" />
      {/* windshield and side window */}
      <path d={`M${left + 50} 52 L${left + 54} 52 Q${left + 57} 52 ${left + 58} 57 L${left + 63} 78 L${left + 50} 78 Z`} fill="#2f3440" />
      <rect x={left + 34} y={54} width={12} height={20} rx={2} fill="#2f3440" />
      {/* door seam, handle, step */}
      <path d={`M${left + 31} 52 L${left + 31} 106`} stroke="#c9c9d0" />
      <rect x={left + 36} y={82} width={7} height={2} rx={1} fill="#9a9aa3" />
      <rect x={left + 33} y={100} width={14} height={3} rx={1.5} fill="#9a9aa3" />
      {/* bumper, headlight, exhaust */}
      <rect x={left + 62} y={98} width={9} height={14} rx={2} fill="#3a3a42" />
      <rect x={left + 64} y={90} width={5} height={4} rx={1} fill="#f5d36b" />
      <rect x={back - 4} y={28} width={4} height={80} rx={2} fill="#a7a7b0" />
    </g>
  );
}

/** The vehicle's own uploaded photo, fitted into the same space as the drawing. */
export function VehiclePhoto({ id, version, label, className }: { id: string; version: string; label: string; className?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by our own route with the session cookie
    <img
      src={`/api/vehicles/${id}/photo?v=${version}`}
      alt={`Photo of ${label}`}
      className={className ?? "h-full w-full rounded-xl object-contain"}
      draggable={false}
    />
  );
}

/**
 * A clean side-view illustration of the vehicle class on this load. It is a drawing, not a
 * photo: we hold no vehicle images, and nothing here encodes live state.
 */
export function TruckArt({ equipment, vehicle }: { equipment: string; vehicle?: Pick<Vehicle, "kind"> & Partial<Pick<Vehicle, "id" | "code" | "has_photo" | "photo_version">> }) {
  if (vehicle?.id && vehicle.has_photo) return <VehiclePhoto id={vehicle.id} version={vehicle.photo_version ?? ""} label={vehicle.code ?? "Vehicle"} />;
  const { shape, sleeper, reefer } = shapeOf(equipment, vehicle?.kind ?? "");
  return (
    <svg viewBox="0 0 300 146" className="h-full w-full" role="img" aria-label={`Illustration: ${equipment || vehicle?.kind || "truck"}`}>
      <defs>
        <linearGradient id="lw-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="1" stopColor="#dfdfe4" />
        </linearGradient>
        <linearGradient id="lw-side" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#e9e9ed" />
          <stop offset="0.5" stopColor="#fbfbfc" />
          <stop offset="1" stopColor="#f1f1f4" />
        </linearGradient>
      </defs>
      <ellipse cx={150} cy={134} rx={136} ry={6} fill="#0e0e12" opacity={0.08} />

      {shape === "tractor" && (
        <g>
          {/* 53' trailer */}
          <rect x={10} y={30} width={206} height={80} rx={3} fill="url(#lw-side)" stroke="#c9c9d0" />
          {[52, 94, 136, 178].map((x) => (
            <path key={x} d={`M${x} 32 L${x} 108`} stroke="#ececf0" />
          ))}
          <rect x={10} y={96} width={206} height={3} fill="#5b3cf2" opacity={0.85} />
          <rect x={10} y={108} width={206} height={6} rx={1} fill="#34343c" />
          <path d="M14 34 L14 106 M22 34 L22 106" stroke="#d6d6dc" />
          {reefer && <rect x={212} y={40} width={8} height={36} rx={2} fill="#c9c9cf" stroke="#b4b4bc" />}
          <rect x={186} y={114} width={4} height={14} fill="#6c6c76" />
          <rect x={206} y={108} width={84} height={8} rx={2} fill="#26262c" />
          <Cab left={222} sleeper={sleeper} />
          <Wheel x={34} />
          <Wheel x={62} />
          <Wheel x={232} />
          <Wheel x={274} />
        </g>
      )}

      {shape === "box" && (
        <g>
          <rect x={28} y={30} width={176} height={80} rx={3} fill="url(#lw-side)" stroke="#c9c9d0" />
          <path d="M32 34 L32 106 M40 34 L40 106" stroke="#d6d6dc" />
          <rect x={28} y={96} width={176} height={3} fill="#5b3cf2" opacity={0.85} />
          <rect x={28} y={108} width={176} height={6} rx={1} fill="#34343c" />
          <rect x={196} y={108} width={92} height={8} rx={2} fill="#26262c" />
          <Cab left={206} sleeper={false} />
          <Wheel x={70} />
          <Wheel x={98} />
          <Wheel x={258} />
        </g>
      )}

      {shape === "van" && (
        <g>
          <path d="M40 62 Q40 46 56 46 L196 46 Q210 46 220 58 L246 86 Q262 88 266 98 L266 114 L40 114 Z" fill="url(#lw-body)" stroke="#c9c9d0" />
          <path d="M204 56 Q210 56 216 63 L234 84 L204 84 Z" fill="#2f3440" />
          <path d="M200 52 L200 112" stroke="#c9c9d0" />
          <path d="M120 50 L120 112" stroke="#ececf0" />
          <rect x={40} y={100} width={226} height={3} fill="#5b3cf2" opacity={0.85} />
          <rect x={256} y={100} width={12} height={14} rx={2} fill="#3a3a42" />
          <rect x={258} y={92} width={6} height={4} rx={1} fill="#f5d36b" />
          <Wheel x={82} />
          <Wheel x={226} />
        </g>
      )}
    </svg>
  );
}
