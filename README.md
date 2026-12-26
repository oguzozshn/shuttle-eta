# Shuttle ETA

Predicts when a company shuttle will really reach your stop, using traffic data, and tells you on Telegram before you leave home.

> **Status:** early skeleton. The main flow is in place. Automatic recalculation is not built yet (see [Roadmap](#roadmap)).

## The problem

The shuttle service sends a pickup time for your stop, but the shuttle never arrives at that time.

- Every stop on the route has its own scheduled time. The shuttle waits about one minute at each stop and then leaves. It waits for no one.
- The route changes every day.
- The shuttle app shows the route but cannot share or export it, so a screenshot is the only way to get it out.
- The map in the app shows stops as plain dots, without names or addresses.

## How it works

1. **Load the screenshot.** Open the web app on your computer and choose the morning's route screenshot. It appears side by side with a map, and the app marks the stops it finds on it.
2. **Place the stops.** Click two places you recognize on the screenshot and on the map, far apart from each other. The app then puts all stops on the map. Check their order, and drag any pin that is off. You can also click each stop on the map by hand and mark which one is yours. Search for a street, optionally within a district or neighborhood, to move the map there. Save the route under a name to load it again on another day.
3. **Calculate.** Starting from the departure time, the app chains the legs stop by stop. Each leg uses the traffic expected at the moment the shuttle should start it, and each stop in between adds about one minute.
4. **Get the message.** The estimate is sent to you on Telegram. If you recalculate, you are notified again only when the time has shifted enough (3 minutes by default).
5. **Tap "Arrived".** This records the real arrival time, so after a few weeks you can compare the estimate and the official schedule with what really happened.

```
arrival at my stop = departure time
                   + travel time of every leg up to my stop
                   + dwell time at every stop in between
```

The calculation runs three times, with Google's optimistic, best-guess and pessimistic traffic models. The best guess is the headline and the other two give the range.

## Getting started

You need Python 3.11 or newer.

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
cp .env.example .env             # Windows: copy .env.example .env
python -m shuttle_eta
```

Then open <http://127.0.0.1:8000>.

To try it without an API key, set `TRAVEL_PROVIDER=stub` in `.env`. The times are then made up from straight-line distance and are only good for testing.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `TRAVEL_PROVIDER` | `google` | `google` or `stub` |
| `GOOGLE_MAPS_API_KEY` | | Key with the Routes API enabled |
| `TELEGRAM_BOT_TOKEN` | | Token of your bot; leave empty to turn notifications off |
| `TELEGRAM_CHAT_ID` | | Chat that receives the messages |
| `TIMEZONE` | `Europe/Istanbul` | Zone for times in Telegram messages |
| `DWELL_SECONDS` | `60` | Wait at each stop |
| `NOTIFY_SHIFT_MINUTES` | `3` | Smallest change that triggers another message |
| `DATABASE_PATH` | `data/shuttle.db` | SQLite file |

An existing Telegram bot can be reused. This app only sends messages and never reads updates, so it does not interfere with another program using the same bot.

**API usage:** each calculation makes 3 requests per leg up to your stop. A stop reached after 8 legs costs 24 requests per calculation. Check current Google Routes pricing and set a quota on your key.

## Project layout

```
src/shuttle_eta/
  app.py         HTTP API
  estimator.py   Leg chaining
  travel.py      Travel-time providers (Google Routes, offline stub)
  telegram.py    Notifications
  storage.py     SQLite: trips, estimates, real arrivals, saved routes
  config.py      Settings from the environment
  static/        Browser frontend (Leaflet and OpenStreetMap)
tests/
```

Run the checks with `ruff check .`, `pytest` and `node --test tests/detect.test.cjs` (Node 20 or newer).

### Stop detection

`static/detect.js` runs in the browser and expects the light map of the shuttle app: gray dots for the stops before yours, black dots from your stop onwards. It cannot find a stop that an icon hides completely, such as the drop-off under the office icon. That does not affect the estimate, which only uses the stops up to yours.

## Privacy

- The screenshot stays in your browser and is not saved.
- Stops, saved routes and trip history are stored in `data/` on your computer. `data/` and `.env` are ignored by git.
- Stop coordinates are sent to Google to get travel times, and map tiles are loaded from OpenStreetMap.
- Street searches, together with the visible map area, are sent to OpenStreetMap's Nominatim service.
- The app has no login, so it listens on `127.0.0.1` only.

## Roadmap

- [x] Screenshot next to a map, with stops placed by hand
- [x] Leg-by-leg estimate with traffic and dwell time
- [x] Telegram message, repeated when the time shifts
- [x] "Arrived" button and accuracy history
- [ ] Restore the current trip after a page reload
- [ ] Recalculate automatically a few times before pickup
- [ ] "Arrived" button that works from the phone at the stop
- [ ] Yandex as a second travel-time source for Istanbul, compared against Google
- [x] Detect the dots on the screenshot automatically
- [ ] Use the recorded arrivals to correct dwell time and systematic error

## Open questions

- **Arrived button on the phone.** The app runs on a computer at home, but the tap happens at the stop. A button inside the Telegram message is the natural fit. It requires reading updates from the bot, which needs coordination if another program already does that.
- **Map and Google terms.** Google restricts showing some of its content together with a non-Google map. Check the current terms before using this beyond personal experiments, or switch the map to Google Maps.
- **Departure time.** The estimate assumes the shuttle leaves its first stop on time. If it often leaves late, that delay carries through to every stop.
