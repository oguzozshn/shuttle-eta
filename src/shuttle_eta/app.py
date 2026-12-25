"""HTTP API and static frontend."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import AwareDatetime, BaseModel, Field, model_validator

from . import telegram
from .config import Settings
from .estimator import Stop, estimate_arrival
from .storage import Storage
from .travel import GoogleRoutesProvider, StubProvider, TravelTimeError, TravelTimeProvider

STATIC_DIR = Path(__file__).parent / "static"


class StopIn(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)


class TripIn(BaseModel):
    departure: AwareDatetime
    scheduled_pickup: AwareDatetime
    stops: list[StopIn] = Field(min_length=2, max_length=40)
    my_stop_index: int = Field(ge=1)

    @model_validator(mode="after")
    def _index_in_range(self):
        if self.my_stop_index >= len(self.stops):
            raise ValueError("my_stop_index is outside the stop list")
        return self


def make_provider(settings: Settings) -> TravelTimeProvider:
    if settings.travel_provider == "stub":
        return StubProvider()
    return GoogleRoutesProvider(settings.google_maps_api_key)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    storage = Storage(settings.database_path)
    app = FastAPI(title="Shuttle ETA")

    def load_trip(trip_id: int) -> dict:
        trip = storage.get_trip(trip_id)
        if trip is None:
            raise HTTPException(404, "Trip not found")
        return trip

    def notify_if_needed(trip: dict, estimate) -> str:
        if not (settings.telegram_bot_token and settings.telegram_chat_id):
            return "disabled"
        previous = trip["last_notified"]
        threshold = timedelta(minutes=settings.notify_shift_minutes)
        if previous and abs(estimate.best_guess - previous) < threshold:
            return "unchanged"
        text = telegram.format_message(
            estimate, trip["scheduled_pickup"], previous, settings.timezone
        )
        try:
            telegram.send_message(settings.telegram_bot_token, settings.telegram_chat_id, text)
        except telegram.TelegramError as exc:
            # The estimate is still useful on screen; the next recalculation tries again.
            return f"failed: {exc}"
        storage.set_notified(trip["id"], estimate.best_guess)
        return "sent"

    @app.post("/api/trips", status_code=201)
    def create_trip(body: TripIn) -> dict:
        stops = [Stop(s.lat, s.lng) for s in body.stops]
        trip_id = storage.create_trip(
            body.departure, body.scheduled_pickup, stops, body.my_stop_index
        )
        return {"id": trip_id}

    @app.post("/api/trips/{trip_id}/estimate")
    def estimate(trip_id: int) -> dict:
        """Calculate or recalculate, and notify if this is new or has shifted enough."""
        trip = load_trip(trip_id)
        if trip["actual_arrival"]:
            raise HTTPException(409, "The shuttle has already arrived")
        try:
            result = estimate_arrival(
                trip["stops"],
                trip["departure"],
                trip["my_stop_index"],
                timedelta(seconds=settings.dwell_seconds),
                make_provider(settings),
            )
        except TravelTimeError as exc:
            raise HTTPException(502, str(exc)) from exc
        storage.add_estimate(trip_id, settings.travel_provider, result)
        return {
            "optimistic": result.optimistic,
            "best_guess": result.best_guess,
            "pessimistic": result.pessimistic,
            "provider": settings.travel_provider,
            "notification": notify_if_needed(trip, result),
        }

    @app.post("/api/trips/{trip_id}/arrived")
    def arrived(trip_id: int) -> dict:
        """Record the real arrival. The first tap wins, so a double tap changes nothing."""
        trip = load_trip(trip_id)
        actual = trip["actual_arrival"]
        if actual is None:
            actual = datetime.now(UTC)
            storage.set_arrived(trip_id, actual)
        return {"actual_arrival": actual}

    @app.get("/api/history")
    def history() -> list[dict]:
        return storage.history()

    app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")
    return app
