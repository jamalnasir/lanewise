"""Rate shopping: fan out to every carrier in parallel, each with its own timeout.

A slow or failing carrier never blocks the others; its error is reported next to the quotes.
"""

import asyncio
from dataclasses import dataclass

from app.modules.carrier_gateway.base import CarrierAdapter, CarrierError, RateQuote, RateRequest


@dataclass(frozen=True)
class CarrierFailure:
    carrier: str
    reason: str


@dataclass(frozen=True)
class RateShopResult:
    quotes: list[RateQuote]
    failures: list[CarrierFailure]


async def _rate_one(
    adapter: CarrierAdapter, request: RateRequest, timeout_s: float
) -> list[RateQuote] | CarrierFailure:
    try:
        return await asyncio.wait_for(adapter.rate(request), timeout=timeout_s)
    except TimeoutError:
        return CarrierFailure(adapter.code, f"timed out after {timeout_s:.1f}s")
    except CarrierError as exc:
        return CarrierFailure(adapter.code, str(exc))


async def shop_rates(
    adapters: list[CarrierAdapter], request: RateRequest, timeout_s: float
) -> RateShopResult:
    results = await asyncio.gather(*(_rate_one(a, request, timeout_s) for a in adapters))
    quotes: list[RateQuote] = []
    failures: list[CarrierFailure] = []
    for result in results:
        if isinstance(result, CarrierFailure):
            failures.append(result)
        else:
            quotes.extend(result)
    quotes.sort(key=lambda q: (q.amount, q.transit_days))
    return RateShopResult(quotes=quotes, failures=failures)
