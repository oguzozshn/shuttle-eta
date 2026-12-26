"""SQLite storage: one row per trip, one row per estimate. Times are stored as UTC ISO strings."""

import json
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

from .estimator import Estimate, Stop

SCHEMA = """
CREATE TABLE IF NOT EXISTS trips (
    id INTEGER PRIMARY KEY,
    departure TEXT NOT NULL,
    scheduled_pickup TEXT NOT NULL,
    stops TEXT NOT NULL,
    my_stop_index INTEGER NOT NULL,
    last_notified TEXT,
    actual_arrival TEXT
);
CREATE TABLE IF NOT EXISTS estimates (
    id INTEGER PRIMARY KEY,
    trip_id INTEGER NOT NULL REFERENCES trips(id),
    created_at TEXT NOT NULL,
    provider TEXT NOT NULL,
    optimistic TEXT NOT NULL,
    best_guess TEXT NOT NULL,
    pessimistic TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routes (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    stops TEXT NOT NULL,
    my_stop_index INTEGER,
    departure_time TEXT,
    pickup_time TEXT
);
"""


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


class Storage:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._path = path
        with self._connect() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self._path)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def create_trip(
        self, departure: datetime, scheduled: datetime, stops: Sequence[Stop], my_stop_index: int
    ) -> int:
        with self._connect() as db:
            cursor = db.execute(
                "INSERT INTO trips (departure, scheduled_pickup, stops, my_stop_index)"
                " VALUES (?, ?, ?, ?)",
                (
                    _iso(departure),
                    _iso(scheduled),
                    json.dumps([[s.lat, s.lng] for s in stops]),
                    my_stop_index,
                ),
            )
            return cursor.lastrowid

    def get_trip(self, trip_id: int) -> dict | None:
        with self._connect() as db:
            row = db.execute("SELECT * FROM trips WHERE id = ?", (trip_id,)).fetchone()
        if row is None:
            return None
        trip = dict(row)
        trip["stops"] = [Stop(lat, lng) for lat, lng in json.loads(trip["stops"])]
        for key in ("departure", "scheduled_pickup", "last_notified", "actual_arrival"):
            trip[key] = datetime.fromisoformat(trip[key]) if trip[key] else None
        return trip

    def add_estimate(self, trip_id: int, provider: str, estimate: Estimate) -> None:
        with self._connect() as db:
            db.execute(
                "INSERT INTO estimates"
                " (trip_id, created_at, provider, optimistic, best_guess, pessimistic)"
                " VALUES (?, ?, ?, ?, ?, ?)",
                (
                    trip_id,
                    _iso(datetime.now(UTC)),
                    provider,
                    _iso(estimate.optimistic),
                    _iso(estimate.best_guess),
                    _iso(estimate.pessimistic),
                ),
            )

    def set_notified(self, trip_id: int, value: datetime) -> None:
        with self._connect() as db:
            db.execute("UPDATE trips SET last_notified = ? WHERE id = ?", (_iso(value), trip_id))

    def set_arrived(self, trip_id: int, value: datetime) -> None:
        with self._connect() as db:
            db.execute("UPDATE trips SET actual_arrival = ? WHERE id = ?", (_iso(value), trip_id))

    def save_route(
        self,
        name: str,
        stops: Sequence[Stop],
        my_stop_index: int | None,
        departure_time: str | None,
        pickup_time: str | None,
    ) -> int:
        """Save a reusable route. A route with the same name is replaced and keeps its id."""
        with self._connect() as db:
            db.execute(
                "INSERT INTO routes (name, stops, my_stop_index, departure_time, pickup_time)"
                " VALUES (?, ?, ?, ?, ?)"
                " ON CONFLICT (name) DO UPDATE SET stops = excluded.stops,"
                " my_stop_index = excluded.my_stop_index,"
                " departure_time = excluded.departure_time, pickup_time = excluded.pickup_time",
                (
                    name,
                    json.dumps([[s.lat, s.lng] for s in stops]),
                    my_stop_index,
                    departure_time,
                    pickup_time,
                ),
            )
            return db.execute("SELECT id FROM routes WHERE name = ?", (name,)).fetchone()["id"]

    def routes(self) -> list[dict]:
        with self._connect() as db:
            rows = db.execute("SELECT * FROM routes ORDER BY name").fetchall()
        return [
            dict(row)
            | {"stops": [{"lat": lat, "lng": lng} for lat, lng in json.loads(row["stops"])]}
            for row in rows
        ]

    def delete_route(self, route_id: int) -> bool:
        with self._connect() as db:
            return db.execute("DELETE FROM routes WHERE id = ?", (route_id,)).rowcount > 0

    def history(self) -> list[dict]:
        """Finished trips with the last estimate made before the shuttle arrived."""
        with self._connect() as db:
            rows = db.execute(
                """
                SELECT t.id, t.scheduled_pickup, t.actual_arrival, e.provider, e.best_guess
                FROM trips t JOIN estimates e ON e.id = (
                    SELECT MAX(id) FROM estimates
                    WHERE trip_id = t.id AND created_at <= t.actual_arrival
                )
                ORDER BY t.actual_arrival DESC
                """
            ).fetchall()
        result = []
        for row in rows:
            actual = datetime.fromisoformat(row["actual_arrival"])

            def error(key: str, row=row, actual=actual) -> float:
                """Minutes the shuttle came after the given time (negative: before it)."""
                delta = actual - datetime.fromisoformat(row[key])
                return round(delta.total_seconds() / 60, 1)

            result.append(
                dict(row)
                | {
                    "estimate_error_minutes": error("best_guess"),
                    "schedule_error_minutes": error("scheduled_pickup"),
                }
            )
        return result
