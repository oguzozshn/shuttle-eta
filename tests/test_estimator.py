from datetime import UTC, datetime, timedelta

import pytest

from shuttle_eta.estimator import Stop, TrafficModel, chain_arrival

START = datetime(2030, 1, 7, 6, 0, tzinfo=UTC)
STOPS = [Stop(41.0, 29.0), Stop(41.01, 29.0), Stop(41.02, 29.0), Stop(41.03, 29.0)]


class TenMinuteLegs:
    def __init__(self):
        self.departures = []

    def travel_time(self, origin, destination, departure, model):
        self.departures.append(departure)
        return timedelta(minutes=10)


def test_each_leg_starts_after_previous_arrival_and_dwell():
    provider = TenMinuteLegs()
    arrival = chain_arrival(
        STOPS, START, 2, timedelta(minutes=1), provider, TrafficModel.BEST_GUESS
    )
    # 10 min drive + 1 min dwell + 10 min drive; no dwell at the rider's own stop,
    # and the leg after it is never requested.
    assert arrival == START + timedelta(minutes=21)
    assert provider.departures == [START, START + timedelta(minutes=11)]


@pytest.mark.parametrize("index", [0, 4, -1])
def test_rejects_invalid_stop_index(index):
    with pytest.raises(ValueError):
        chain_arrival(
            STOPS, START, index, timedelta(0), TenMinuteLegs(), TrafficModel.BEST_GUESS
        )
