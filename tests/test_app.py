from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from shuttle_eta import telegram
from shuttle_eta.app import create_app
from shuttle_eta.config import Settings
from shuttle_eta.travel import StubProvider

TRIP = {
    "departure": "2030-01-07T07:00:00+03:00",
    "scheduled_pickup": "2030-01-07T07:20:00+03:00",
    "stops": [{"lat": 41.0, "lng": 29.0}, {"lat": 41.02, "lng": 29.0}, {"lat": 41.04, "lng": 29.0}],
    "my_stop_index": 2,
}


@pytest.fixture
def make_client(tmp_path):
    def make(**overrides):
        values = {
            "travel_provider": "stub",
            "google_maps_api_key": "",
            "telegram_bot_token": "",
            "telegram_chat_id": "",
            "database_path": tmp_path / "test.db",
        }
        return TestClient(create_app(Settings(_env_file=None, **(values | overrides))))

    return make


def test_full_trip(make_client):
    client = make_client()
    trip_id = client.post("/api/trips", json=TRIP).json()["id"]
    estimate = client.post(f"/api/trips/{trip_id}/estimate").json()
    assert estimate["optimistic"] < estimate["best_guess"] < estimate["pessimistic"]
    assert estimate["notification"] == "disabled"
    assert client.get("/api/history").json() == []

    first = client.post(f"/api/trips/{trip_id}/arrived").json()
    assert client.post(f"/api/trips/{trip_id}/arrived").json() == first
    assert client.post(f"/api/trips/{trip_id}/estimate").status_code == 409
    [entry] = client.get("/api/history").json()
    assert entry["id"] == trip_id


def test_notifies_again_only_after_a_real_shift(make_client, monkeypatch):
    sent = []
    delay = timedelta(0)
    original = StubProvider.travel_time
    monkeypatch.setattr(
        StubProvider, "travel_time", lambda self, *args: original(self, *args) + delay
    )
    monkeypatch.setattr(telegram, "send_message", lambda token, chat, text: sent.append(text))
    client = make_client(telegram_bot_token="t", telegram_chat_id="1")
    trip_id = client.post("/api/trips", json=TRIP).json()["id"]

    def notification():
        return client.post(f"/api/trips/{trip_id}/estimate").json()["notification"]

    assert notification() == "sent"
    assert notification() == "unchanged"
    delay = timedelta(minutes=5)
    assert notification() == "sent"
    assert "Official pickup time: 07:20" in sent[0]
    assert "Previous estimate" in sent[1]


def test_missing_google_key_is_reported(make_client):
    client = make_client(travel_provider="google")
    trip_id = client.post("/api/trips", json=TRIP).json()["id"]
    response = client.post(f"/api/trips/{trip_id}/estimate")
    assert response.status_code == 502
    assert "GOOGLE_MAPS_API_KEY" in response.json()["detail"]


@pytest.mark.parametrize("change", [{"my_stop_index": 3}, {"departure": "2030-01-07T07:00:00"}])
def test_rejects_bad_trips(make_client, change):
    assert make_client().post("/api/trips", json=TRIP | change).status_code == 422


ROUTE = {
    "name": " Morning ",
    "stops": TRIP["stops"],
    "my_stop_index": 2,
    "departure_time": "07:00",
    "pickup_time": "07:20",
}


def test_saved_routes(make_client):
    client = make_client()
    route_id = client.post("/api/routes", json=ROUTE).json()["id"]
    assert client.get("/api/routes").json() == [ROUTE | {"id": route_id, "name": "Morning"}]

    replacement = {"name": "Morning", "stops": TRIP["stops"][:2]}
    assert client.post("/api/routes", json=replacement).json()["id"] == route_id
    [saved] = make_client().get("/api/routes").json()  # A new app reads the same database.
    assert len(saved["stops"]) == 2
    assert saved["my_stop_index"] is None and saved["departure_time"] is None

    assert client.delete(f"/api/routes/{route_id}").status_code == 204
    assert client.delete(f"/api/routes/{route_id}").status_code == 404
    assert client.get("/api/routes").json() == []


@pytest.mark.parametrize(
    "change",
    [{"name": "  "}, {"my_stop_index": 3}, {"departure_time": "25:00"}, {"stops": []}],
)
def test_rejects_bad_routes(make_client, change):
    assert make_client().post("/api/routes", json=ROUTE | change).status_code == 422


def test_frontend_is_served(make_client):
    assert "Shuttle ETA" in make_client().get("/").text
