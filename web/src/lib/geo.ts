/** City centroids for the demo region. Phase 1: geocoded by the addresses module. */
export const CITY_COORDS: Record<string, [number, number]> = {
  Oakland: [-122.2711, 37.8044],
  Sacramento: [-121.4944, 38.5816],
  Tracy: [-121.4252, 37.7397],
  Pleasanton: [-121.8747, 37.6624],
  Fremont: [-121.9886, 37.5485],
  Stockton: [-121.2908, 37.9577],
  Napa: [-122.2869, 38.2975],
  Benicia: [-122.1586, 38.0494],
  "San Francisco": [-122.4194, 37.7749],
  Antioch: [-121.8058, 38.0049],
  "Walnut Creek": [-122.0652, 37.9101],
  Davis: [-121.7405, 38.5449],
  "San Jose": [-121.8863, 37.3382],
  Vallejo: [-122.2566, 38.1041],
  Richmond: [-122.3477, 37.9358],
  Fairfield: [-122.0399, 38.2494],
};

export const coord = (city: string): [number, number] => CITY_COORDS[city] ?? [-122.2, 37.8];

/** Point a fraction of the way along a straight segment. */
export function along(a: [number, number], b: [number, number], t: number): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

const toRad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in km. */
export function distanceKm(a: [number, number], b: [number, number]): number {
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Point a fraction `t` (0..1) of the way along a path by distance, e.g. a truck on its route. */
export function alongPath(path: [number, number][], t: number): [number, number] {
  if (path.length < 2) return path[0] ?? [0, 0];
  const legs = path.slice(1).map((p, i) => distanceKm(path[i]!, p));
  let remaining = legs.reduce((sum, d) => sum + d, 0) * Math.min(Math.max(t, 0), 1);
  for (let i = 0; i < legs.length; i++) {
    if (remaining <= legs[i]! || i === legs.length - 1) {
      return along(path[i]!, path[i + 1]!, legs[i]! ? Math.min(remaining / legs[i]!, 1) : 0);
    }
    remaining -= legs[i]!;
  }
  return path[path.length - 1]!;
}
