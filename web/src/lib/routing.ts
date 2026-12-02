import "server-only";

import { api, ApiError } from "./api";

type Path = [number, number][];

/** The routing API takes at most this many paths per request. */
const BATCH = 50;

/**
 * Road routes for map lines: each path's waypoints are replaced by the road geometry through
 * them. A path without a route (routing off, engine still starting, no road found) stays as
 * straight lines between its waypoints, so maps always draw something.
 *
 * Identical paths (many loads share a lane) are routed once, and the rest are sent in batches
 * the API accepts, so a map with many loads still gets real roads.
 */
export async function roadPaths(paths: Path[]): Promise<Path[]> {
  if (paths.length === 0) return [];
  const key = (p: Path) => p.map(([lng, lat]) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(";");
  const unique = new Map<string, Path>();
  for (const p of paths) unique.set(key(p), p);
  const distinct = [...unique.values()];
  const batches: Path[][] = [];
  for (let i = 0; i < distinct.length; i += BATCH) batches.push(distinct.slice(i, i + BATCH));

  const routed = new Map<string, Path>();
  const results = await Promise.all(
    batches.map(async (batch) => {
      try {
        return { batch, routes: (await api.routes(batch)).routes };
      } catch (e) {
        if (e instanceof ApiError) return { batch, routes: [] };
        throw e; // e.g. a redirect to sign-in
      }
    }),
  );
  for (const { batch, routes } of results) {
    batch.forEach((p, i) => {
      const coords = routes[i]?.coords as Path | undefined;
      if (coords) routed.set(key(p), coords);
    });
  }
  return paths.map((p) => routed.get(key(p)) ?? p);
}
