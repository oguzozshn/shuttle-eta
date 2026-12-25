"""Chain route legs into an arrival estimate. No I/O here except through the provider."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import StrEnum

from .travel import TravelTimeProvider


@dataclass(frozen=True)
class Stop:
    lat: float
    lng: float


class TrafficModel(StrEnum):
    OPTIMISTIC = "OPTIMISTIC"
    BEST_GUESS = "BEST_GUESS"
    PESSIMISTIC = "PESSIMISTIC"


@dataclass(frozen=True)
class Estimate:
    optimistic: datetime
    best_guess: datetime
    pessimistic: datetime


def chain_arrival(
    stops: Sequence[Stop],
    departure: datetime,
    my_stop_index: int,
    dwell: timedelta,
    provider: TravelTimeProvider,
    model: TrafficModel,
) -> datetime:
    """Return the arrival time at ``stops[my_stop_index]``.

    ``stops[0]`` is where the shuttle starts and ``departure`` is when it leaves there.
    Each leg is priced at the time the shuttle is expected to start it, so legs must be
    looked up in order. Dwell is added at the stops in between, not at the first stop
    (already included in ``departure``) nor at the rider's own stop.
    """
    if not 1 <= my_stop_index < len(stops):
        raise ValueError("my_stop_index must point to a stop after the first one")

    clock = departure
    for i in range(1, my_stop_index + 1):
        clock += provider.travel_time(stops[i - 1], stops[i], clock, model)
        if i < my_stop_index:
            clock += dwell
    return clock


def estimate_arrival(
    stops: Sequence[Stop],
    departure: datetime,
    my_stop_index: int,
    dwell: timedelta,
    provider: TravelTimeProvider,
) -> Estimate:
    results = [
        chain_arrival(stops, departure, my_stop_index, dwell, provider, model)
        for model in (TrafficModel.OPTIMISTIC, TrafficModel.BEST_GUESS, TrafficModel.PESSIMISTIC)
    ]
    return Estimate(*results)
