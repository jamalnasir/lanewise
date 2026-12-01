import "server-only";

import { api, ApiError } from "./api";

type Path = [number, number][];

/**
 * Road routes for map lines: each path's waypoints are replaced by the road geometry through
 * them. A path without a route (routing off, engine still starting, no road found) stays as
 * straight lines between its waypoints, so maps always draw something.
 */
export async function roadPaths(paths: Path[]): Promise<Path[]> {
  if (paths.length === 0) return [];
  try {
    const { routes } = await api.routes(paths);
    return paths.map((p, i) => (routes[i]?.coords as Path | undefined) ?? p);
  } catch (e) {
    if (e instanceof ApiError) return paths;
    throw e; // e.g. a redirect to sign-in
  }
}
