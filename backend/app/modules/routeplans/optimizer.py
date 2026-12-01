"""Stop ordering with delivery windows (a small vehicle-routing heuristic).

Works on a travel matrix (seconds and metres between the depot, node 0, and each stop). The cost
of an order is its drive time plus a heavy penalty for every minute a stop is reached after its
window closes, so the search first gets every stop into its window and then shortens the drive.
Arriving early means waiting until the window opens. Search: start from the better of the
current order and a by-window-start order, then 2-opt and single-stop moves until nothing
improves. Fine for a day route (up to a few dozen stops).
"""

from dataclasses import dataclass

LATE_PENALTY_PER_MIN = 600.0  # seconds of drive time a minute of lateness is worth
LATE_STOP_PENALTY = 3600.0


@dataclass(frozen=True)
class StopSpec:
    window_start: float  # minutes after midnight
    window_end: float
    service_minutes: float


@dataclass(frozen=True)
class Visit:
    arrive: float  # minutes after midnight
    late_minutes: float

    @property
    def in_window(self) -> bool:
        return self.late_minutes <= 0


@dataclass(frozen=True)
class Evaluation:
    order: tuple[int, ...]  # stop indexes (0-based into the stops list)
    visits: tuple[Visit, ...]  # in order
    drive_seconds: float
    distance_m: float
    finish: float  # back at the depot, minutes after midnight
    cost: float

    @property
    def in_window(self) -> int:
        return sum(v.in_window for v in self.visits)


def evaluate(
    order: list[int] | tuple[int, ...],
    stops: list[StopSpec],
    durations: list[list[float]],
    distances: list[list[float]],
    depart: float,
) -> Evaluation:
    t = depart
    prev = 0
    drive = dist = penalty = 0.0
    visits = []
    for i in order:
        node = i + 1
        drive += durations[prev][node]
        dist += distances[prev][node]
        t += durations[prev][node] / 60
        s = stops[i]
        t = max(t, s.window_start)
        late = max(0.0, t - s.window_end)
        if late > 0:
            penalty += LATE_STOP_PENALTY + late * LATE_PENALTY_PER_MIN
        visits.append(Visit(arrive=t, late_minutes=late))
        t += s.service_minutes
        prev = node
    drive += durations[prev][0]
    dist += distances[prev][0]
    t += durations[prev][0] / 60
    return Evaluation(tuple(order), tuple(visits), drive, dist, t, drive + penalty)


def optimize(
    current: list[int],
    stops: list[StopSpec],
    durations: list[list[float]],
    distances: list[list[float]],
    depart: float,
    max_rounds: int = 50,
) -> Evaluation:
    def ev(order):
        return evaluate(order, stops, durations, distances, depart)

    by_window = sorted(current, key=lambda i: (stops[i].window_start, stops[i].window_end))
    best = min((ev(current), ev(by_window)), key=lambda e: e.cost)
    n = len(current)
    for _ in range(max_rounds):
        improved = False
        order = list(best.order)
        # 2-opt: reverse a segment
        for i in range(n - 1):
            for j in range(i + 1, n):
                cand = order[:i] + order[i : j + 1][::-1] + order[j + 1 :]
                e = ev(cand)
                if e.cost < best.cost - 1e-6:
                    best, order, improved = e, cand, True
        # relocate: move one stop elsewhere
        for i in range(n):
            for j in range(n):
                if i == j:
                    continue
                cand = order[:i] + order[i + 1 :]
                cand.insert(j, order[i])
                e = ev(cand)
                if e.cost < best.cost - 1e-6:
                    best, order, improved = e, cand, True
        if not improved:
            break
    return best
