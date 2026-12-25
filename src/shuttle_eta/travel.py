"""Travel-time providers. Add a new source (e.g. Yandex) by implementing TravelTimeProvider."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from math import asin, cos, radians, sin, sqrt
from typing import TYPE_CHECKING, Protocol

import httpx

if TYPE_CHECKING:
    from .estimator import Stop, TrafficModel


class TravelTimeError(RuntimeError):
    """The provider could not return a travel time."""


class TravelTimeProvider(Protocol):
    def travel_time(
        self, origin: Stop, destination: Stop, departure: datetime, model: TrafficModel
    ) -> timedelta: ...


class GoogleRoutesProvider:
    URL = "https://routes.googleapis.com/directions/v2:computeRoutes"

    def __init__(self, api_key: str, client: httpx.Client | None = None):
        if not api_key:
            raise TravelTimeError("GOOGLE_MAPS_API_KEY is not set")
        self._api_key = api_key
        self._client = client or httpx.Client(timeout=15)

    def travel_time(
        self, origin: Stop, destination: Stop, departure: datetime, model: TrafficModel
    ) -> timedelta:
        # The API rejects departure times in the past, which happens when recalculating
        # after the shuttle has left. Use current traffic for those legs.
        query_time = max(departure.astimezone(UTC), datetime.now(UTC) + timedelta(seconds=30))
        try:
            response = self._client.post(
                self.URL,
                headers={
                    "X-Goog-Api-Key": self._api_key,
                    "X-Goog-FieldMask": "routes.duration",
                },
                json={
                    "origin": _waypoint(origin),
                    "destination": _waypoint(destination),
                    "travelMode": "DRIVE",
                    # trafficModel is only accepted together with TRAFFIC_AWARE_OPTIMAL.
                    "routingPreference": "TRAFFIC_AWARE_OPTIMAL",
                    "trafficModel": model.value,
                    "departureTime": query_time.strftime("%Y-%m-%dT%H:%M:%SZ"),
                },
            )
        except httpx.HTTPError as exc:
            raise TravelTimeError(f"Google Routes request failed: {type(exc).__name__}") from exc
        if response.is_error:
            raise TravelTimeError(f"Google Routes returned HTTP {response.status_code}")
        try:
            # Durations look like "754s".
            return timedelta(seconds=float(response.json()["routes"][0]["duration"].rstrip("s")))
        except (KeyError, IndexError, ValueError) as exc:
            raise TravelTimeError("Google Routes found no route between two stops") from exc


class StubProvider:
    """Straight-line distance at a fixed city speed. For offline development only."""

    SPEED_KMH = {"OPTIMISTIC": 30, "BEST_GUESS": 22, "PESSIMISTIC": 15}

    def travel_time(
        self, origin: Stop, destination: Stop, departure: datetime, model: TrafficModel
    ) -> timedelta:
        return timedelta(hours=_distance_km(origin, destination) / self.SPEED_KMH[model.value])


def _waypoint(stop: Stop) -> dict:
    return {"location": {"latLng": {"latitude": stop.lat, "longitude": stop.lng}}}


def _distance_km(a: Stop, b: Stop) -> float:
    lat1, lng1, lat2, lng2 = map(radians, (a.lat, a.lng, b.lat, b.lng))
    h = sin((lat2 - lat1) / 2) ** 2 + cos(lat1) * cos(lat2) * sin((lng2 - lng1) / 2) ** 2
    return 2 * 6371 * asin(sqrt(h))
