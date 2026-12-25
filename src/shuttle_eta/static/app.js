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

// The screenshot stays in the browser; it is not uploaded to the server.
$("file").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (!file) return;
  if ($("image").src) URL.revokeObjectURL($("image").src);
  $("image").src = URL.createObjectURL(file);
  $("image").hidden = false;
  $("shot").querySelector("p").hidden = true;
});

map.on("click", (event) => {
  const pin = L.marker(event.latlng, { draggable: true }).addTo(map);
  pin.on("dragend", routeChanged);
  pins.push(pin);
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
      item.append(remove);
      return item;
    })
  );
}

function todayAt(time) {
  const [hours, minutes] = time.split(":").map(Number);
  const date = new Date();
  date.setHours(hours, minutes, 0, 0);
  return date.toISOString();
}

const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

async function api(path, options) {
  const response = await fetch(path, options);
  const body = await response.json().catch(() => null);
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
          stops: pins.map((pin) => { const { lat, lng } = pin.getLatLng().wrap(); return { lat, lng }; }),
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

loadHistory().catch((error) => { $("result").textContent = error.message; });
