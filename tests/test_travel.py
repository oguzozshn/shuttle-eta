import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from shuttle_eta.estimator import Stop, TrafficModel
from shuttle_eta.travel import GoogleRoutesProvider, TravelTimeError

A, B = Stop(41.0, 29.0), Stop(41.1, 29.1)


def provider(handler):
    return GoogleRoutesProvider("key", httpx.Client(transport=httpx.MockTransport(handler)))


def test_google_request_and_response():
    seen = {}

    def handler(request):
        seen.update(json.loads(request.content))
        assert request.headers["X-Goog-FieldMask"] == "routes.duration"
        return httpx.Response(200, json={"routes": [{"duration": "754s"}]})

    departure = datetime(2099, 1, 5, 7, 0, tzinfo=UTC)
    result = provider(handler).travel_time(A, B, departure, TrafficModel.PESSIMISTIC)
    assert result == timedelta(seconds=754)
    assert seen["departureTime"] == "2099-01-05T07:00:00Z"
    assert seen["trafficModel"] == "PESSIMISTIC"
    assert seen["routingPreference"] == "TRAFFIC_AWARE_OPTIMAL"


def test_past_departure_uses_current_time():
    def handler(request):
        sent = datetime.fromisoformat(json.loads(request.content)["departureTime"])
        assert sent > datetime.now(UTC)
        return httpx.Response(200, json={"routes": [{"duration": "60s"}]})

    past = datetime(2020, 1, 1, tzinfo=UTC)
    provider(handler).travel_time(A, B, past, TrafficModel.BEST_GUESS)


@pytest.mark.parametrize("response", [httpx.Response(403), httpx.Response(200, json={})])
def test_failures_become_travel_time_errors(response):
    with pytest.raises(TravelTimeError):
        provider(lambda request: response).travel_time(
            A, B, datetime.now(UTC), TrafficModel.BEST_GUESS
        )
