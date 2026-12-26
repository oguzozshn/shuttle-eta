const $ = (id) => document.getElementById(id);

// --- State: pins in route order, the rider's own pin, and the saved trip ---
let pins = [];
let mine = null;
let tripId = null;

const map = L.map("map").setView([41.03, 29.0], 11); // Istanbul
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: "&copy; OpenStreetMap contributors",
}).addTo(map);

// --- Screenshot: find the stops on it, then match two places to put them on the map ---
// The screenshot stays in the browser; it is not uploaded to the server.
let shot = null; // Detected stops and the image size, both in detection pixels.
let matching = null; // While matching: finished pairs and the place waiting for its map click.
const anchorLayer = L.layerGroup().addTo(map);

$("file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (!file) return;
  stopMatching();
  shot = null;
  $("shot-marks").replaceChildren();
  if ($("image").src) URL.revokeObjectURL($("image").src);
  $("image").src = URL.createObjectURL(file);
  $("shot-frame").hidden = false;
  $("shot-status").textContent = "Looking for stops…";
});

$("image").addEventListener("error", () => {
  $("shot-frame").hidden = true;
  $("shot-status").textContent = "This file cannot be shown. Choose a PNG or JPG screenshot.";
});

$("image").addEventListener("load", async () => {
  const source = $("image").src;
  await new Promise((resolve) => setTimeout(resolve, 50)); // Show the image before the slow part.
  if ($("image").src !== source) return;
  const canvas = document.createElement("canvas");
  canvas.width = DETECT_WIDTH;
  canvas.height = Math.round(($("image").naturalHeight * DETECT_WIDTH) / $("image").naturalWidth);
  const context = canvas.getContext("2d");
  context.drawImage($("image"), 0, 0, canvas.width, canvas.height);
  shot = {
    ...detectStops(context.getImageData(0, 0, canvas.width, canvas.height)),
    width: canvas.width,
    height: canvas.height,
  };
  if (shot.stops.length < 2) {
    $("shot-status").textContent = "No route found. Place the stops by clicking the map.";
    return;
  }
  startMatching(`Found ${shot.stops.length} stops.`);
});

function startMatching(message) {
  matching = { pairs: [], pending: null };
  anchorLayer.clearLayers();
  $("by-hand").hidden = false;
  for (const id of ["shot-frame", "map"]) $(id).classList.add("matching");
  $("shot-status").textContent =
    `${message} Click a place you recognize on the screenshot, such as a junction.`;
  renderShotMarks();
}

function stopMatching() {
  matching = null;
  anchorLayer.clearLayers();
  $("by-hand").hidden = true;
  for (const id of ["shot-frame", "map"]) $(id).classList.remove("matching");
}

$("by-hand").addEventListener("click", () => {
  stopMatching();
  renderShotMarks();
  $("shot-status").textContent = "Place the stops by clicking the map.";
});

$("shot-frame").addEventListener("click", (event) => {
  if (!matching) return;
  const box = $("image").getBoundingClientRect();
  const place = {
    x: ((event.clientX - box.left) / box.width) * shot.width,
    y: ((event.clientY - box.top) / box.height) * shot.height,
  };
  const [first] = matching.pairs;
  if (first && Math.hypot(place.x - first.shot.x, place.y - first.shot.y) < shot.width / 3) {
    $("shot-status").textContent = "Too close to the first place. Click one farther away.";
    return;
  }
  matching.pending = place;
  $("shot-status").textContent = "Now click the same place on the map. Zoom in to be exact.";
  renderShotMarks();
});

function matchOnMap(latlng) {
  if (!matching.pending) {
    $("shot-status").textContent = "Click the place on the screenshot first.";
    return;
  }
  matching.pairs.push({ shot: matching.pending, world: map.project(latlng, 0) });
  matching.pending = null;
  L.circleMarker(latlng, { radius: 7, color: "#e07a00" }).addTo(anchorLayer);
  if (matching.pairs.length < 2) {
    $("shot-status").textContent = "Now click a second place on the screenshot, far from the first.";
    return;
  }
  const toWorld = alignScreenshot(matching.pairs);
  if (!toWorld) {
    startMatching("The two places do not line up. Try again.");
    return;
  }
  if (pins.length && !confirm("Replace the stops on the map?")) {
    startMatching("Kept the stops on the map.");
    return;
  }
  replaceStops(
    shot.stops.map((stop) => {
      const world = toWorld(stop);
      return map.unproject([world.x, world.y], 0);
    }),
    shot.mine
  );
  stopMatching();
  renderShotMarks();
  $("shot-status").textContent = shot.mine === null
    ? "Stops placed. Check their order and mark your own stop."
    : "Stops placed. Check their order and your own stop (red), and drag any pin that is off.";
}

function renderShotMarks() {
  const mark = (place, text, className) => {
    const span = Object.assign(document.createElement("span"), { textContent: text, className });
    span.style.left = `${(place.x / shot.width) * 100}%`;
    span.style.top = `${(place.y / shot.height) * 100}%`;
    return span;
  };
  const anchors = matching ? [...matching.pairs.map((pair) => pair.shot), matching.pending] : [];
  $("shot-marks").replaceChildren(
    ...shot.stops.map((stop, i) => mark(stop, String(i + 1), i === shot.mine ? "mine" : "")),
    ...anchors.filter(Boolean).map((place, i) => mark(place, "AB"[i], "anchor"))
  );
}

function addPin(latlng) {
  const pin = L.marker(latlng, { draggable: true }).addTo(map);
  pin.on("dragend", routeChanged);
  pins.push(pin);
}

function replaceStops(latlngs, mineIndex) {
  for (const pin of pins) pin.remove();
  pins = [];
  latlngs.forEach(addPin);
  mine = mineIndex === null ? null : pins[mineIndex];
  routeChanged();
  map.fitBounds(L.latLngBounds(latlngs), { padding: [30, 30], maxZoom: 17 });
}

map.on("click", (event) => {
  if (matching) {
    matchOnMap(event.latlng);
    return;
  }
  addPin(event.latlng);
  routeChanged();
});

for (const id of ["departure", "scheduled"]) $(id).addEventListener("change", routeChanged);

// Any edit makes the saved trip outdated, so the next calculation creates a new one.
function routeChanged() {
  tripId = null;
  $("arrived").disabled = true;
  $("calculate").textContent = "Calculate";
  $("result").textContent = "";
  if (!pins.includes(mine) || pins.indexOf(mine) === 0) mine = null;
  render();
}

function render() {
  $("stops").replaceChildren(
    ...pins.map((pin, i) => {
      pin.setIcon(
        L.divIcon({ className: `pin${pin === mine ? " mine" : ""}`, html: String(i + 1), iconSize: [26, 26] })
      );
      const item = document.createElement("li");
      if (i === 0) {
        item.append("Departure");
      } else {
        const label = document.createElement("label");
        const radio = Object.assign(document.createElement("input"), {
          type: "radio", name: "mine", checked: pin === mine,
        });
        radio.addEventListener("change", () => { mine = pin; routeChanged(); });
        label.append(radio, " My stop");
        item.append(label);
      }
      const remove = Object.assign(document.createElement("button"), { textContent: "Remove" });
      remove.addEventListener("click", () => {
        pin.remove();
        pins = pins.filter((other) => other !== pin);
        routeChanged();
      });
      if (i > 0) {
        const up = Object.assign(document.createElement("button"), {
          textContent: "↑", title: "Move earlier", ariaLabel: "Move earlier",
        });
        up.addEventListener("click", () => {
          [pins[i - 1], pins[i]] = [pins[i], pins[i - 1]];
          routeChanged();
        });
        item.append(up);
      }
      item.append(remove);
      return item;
    })
  );
}

// --- Street search: moves the map only, stops are still placed by clicking ---
// Nominatim allows at most one request per second and forbids search-as-you-type,
// so a search runs only on submit and the button stays disabled for a second.
$("search").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("query").value.trim();
  if (!query || $("search-button").disabled) return;
  $("search-button").disabled = true;
  $("search-results").replaceChildren();
  $("search-status").textContent = "Searching…";
  const cooldown = new Promise((resolve) => setTimeout(resolve, 1000));
  try {
    const params = new URLSearchParams({
      q: [query, $("area").value.trim()].filter(Boolean).join(", "),
      format: "jsonv2",
      limit: "5",
      viewbox: map.getBounds().toBBoxString(), // Prefer results near the visible area.
    });
    const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const places = await response.json();
    $("search-status").textContent = places.length ? "" : "Nothing found.";
    $("search-results").replaceChildren(...places.map(searchResult));
  } catch (error) {
    $("search-status").textContent = `Search failed: ${error.message}`;
  } finally {
    await cooldown;
    $("search-button").disabled = false;
  }
});

function searchResult(place) {
  const button = Object.assign(document.createElement("button"), {
    type: "button", textContent: place.display_name,
  });
  button.addEventListener("click", () => {
    const [south, north, west, east] = place.boundingbox.map(Number);
    map.fitBounds([[south, west], [north, east]], { maxZoom: 17 });
    $("search-results").replaceChildren();
  });
  const item = document.createElement("li");
  item.append(button);
  return item;
}

const stopList = () => pins.map((pin) => {
  const { lat, lng } = pin.getLatLng().wrap();
  return { lat, lng };
});

function todayAt(time) {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => null); // Also covers empty 204 responses.
  if (!response.ok) {
    throw new Error(typeof body?.detail === "string" ? body.detail : `Request failed (${response.status})`);
  }
  return body;
}

$("calculate").addEventListener("click", async () => {
  if (!$("departure").value || !$("scheduled").value || !mine) {
    $("result").textContent = "Fill in both times, place the stops and mark your own stop.";
    return;
  }
  $("calculate").disabled = true;
  $("result").textContent = "Calculating…";
  try {
    if (tripId === null) {
      const trip = await api("/api/trips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          departure: todayAt($("departure").value),
          scheduled_pickup: todayAt($("scheduled").value),
          stops: stopList(),
          my_stop_index: pins.indexOf(mine),
        }),
      });
      tripId = trip.id;
    }
    const estimate = await api(`/api/trips/${tripId}/estimate`, { method: "POST" });
    $("result").textContent = [
      `Around ${clock(estimate.best_guess)}`,
      `Range ${clock(estimate.optimistic)} to ${clock(estimate.pessimistic)}`,
      `Telegram: ${estimate.notification}`,
      estimate.provider === "stub" ? "Test data, not real traffic" : "",
    ].filter(Boolean).join("\n");
    $("calculate").textContent = "Recalculate";
    $("arrived").disabled = false;
  } catch (error) {
    $("result").textContent = error.message;
  } finally {
    $("calculate").disabled = false;
  }
});

$("arrived").addEventListener("click", async () => {
  try {
    const { actual_arrival } = await api(`/api/trips/${tripId}/arrived`, { method: "POST" });
    $("result").textContent = `Arrived at ${clock(actual_arrival)}`;
    $("arrived").disabled = true;
    await loadHistory();
  } catch (error) {
    $("result").textContent = error.message;
  }
});

// --- Saved routes: stops, the rider's own stop and both times, stored under a name ---
let savedRoutes = [];

const selectedRoute = () => savedRoutes.find((route) => route.id === Number($("routes").value));

async function loadRoutes(selectedId) {
  savedRoutes = await api("/api/routes");
  $("routes").replaceChildren(
    ...(savedRoutes.length
      ? savedRoutes.map((route) => new Option(route.name, route.id, false, route.id === selectedId))
      : [new Option("No saved routes", "")])
  );
  for (const id of ["routes", "load-route", "delete-route"]) $(id).disabled = !savedRoutes.length;
}

$("load-route").addEventListener("click", () => {
  const route = selectedRoute();
  if (!route) return;
  if (pins.length && !confirm("Replace the stops on the map?")) return;
  $("departure").value = route.departure_time ?? "";
  $("scheduled").value = route.pickup_time ?? "";
  $("route-name").value = route.name;
  $("route-status").textContent = "";
  replaceStops(route.stops, route.my_stop_index);
});

$("save-route").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = $("route-name").value.trim();
  if (!name || pins.length < 2) {
    $("route-status").textContent = "Enter a name and place at least two stops.";
    return;
  }
  if (savedRoutes.some((route) => route.name === name) && !confirm(`Replace the saved route "${name}"?`)) return;
  try {
    const { id } = await api("/api/routes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        stops: stopList(),
        my_stop_index: mine ? pins.indexOf(mine) : null,
        departure_time: $("departure").value || null,
        pickup_time: $("scheduled").value || null,
      }),
    });
    await loadRoutes(id);
    $("route-status").textContent = `Saved "${name}".`;
  } catch (error) {
    $("route-status").textContent = error.message;
  }
});

$("delete-route").addEventListener("click", async () => {
  const route = selectedRoute();
  if (!route || !confirm(`Delete the saved route "${route.name}"?`)) return;
  try {
    await api(`/api/routes/${route.id}`, { method: "DELETE" });
    await loadRoutes();
    $("route-status").textContent = `Deleted "${route.name}".`;
  } catch (error) {
    $("route-status").textContent = error.message;
  }
});

const signed = (minutes) => `${minutes > 0 ? "+" : ""}${minutes} min`;

async function loadHistory() {
  const trips = await api("/api/history");
  $("history").replaceChildren(
    ...trips.map((trip) => {
      const row = document.createElement("tr");
      for (const text of [
        new Date(trip.actual_arrival).toLocaleDateString() + (trip.provider === "stub" ? " (test)" : ""),
        signed(trip.estimate_error_minutes),
        signed(trip.schedule_error_minutes),
      ]) {
        row.append(Object.assign(document.createElement("td"), { textContent: text }));
      }
      return row;
    })
  );
}

loadRoutes().catch((error) => { $("route-status").textContent = error.message; });
loadHistory().catch((error) => { $("result").textContent = error.message; });
