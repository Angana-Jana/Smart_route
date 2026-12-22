const homeInput = document.getElementById("home");
const destinationInput = document.getElementById("destination");
const locateBtn = document.getElementById("locateBtn");
const distanceInput = document.getElementById("distanceKm");
const findBtn = document.getElementById("findBtn");
const swapBtn = document.getElementById("swapBtn");
const clearBtn = document.getElementById("clearBtn");
const message = document.getElementById("message");
const fareSummary = document.getElementById("fareSummary");
const routesBox = document.getElementById("routesBox");
const routesList = document.getElementById("routesList");
const stopsSummary = document.getElementById("stopsSummary");
const vehicleButtons = document.querySelectorAll(".vehicle-btn");
const filterButtons = document.querySelectorAll(".filter-btn");

const FARE_RATES = {
  driving: { base: 40, perKm: 12, label: "Car / Bike" },
  cab: { base: 50, perKm: 18, label: "Cab / Auto" },
  bus: { base: 10, perKm: 2, label: "Bus" },
  walking: { base: 0, perKm: 0, label: "Walking" }
};

let selectedVehicle = "driving";
let selectedProfile = "driving";
let selectedFilter = "all";
let routePolylines = [];
let poiMarkers = [];
let currentRoutes = [];
let activeRouteIndex = 0;
let lastDistanceKm = 0;

const map = L.map("map").setView([22.5726, 88.3639], 12);
L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
  {
    attribution: "Tiles &copy; Esri"
  }
).addTo(map);

function setMsg(text) {
  message.textContent = text;
}

function updateFare(km, syncInput = true) {
  const safeKm = Math.max(0, Number(km) || 0);
  if (syncInput && distanceInput) {
    distanceInput.value = safeKm > 0 ? safeKm.toFixed(1) : "";
  }

  const rate = FARE_RATES[selectedVehicle] || FARE_RATES.driving;
  if (selectedVehicle === "walking" || safeKm === 0) {
    fareSummary.textContent = `Est. fare (${rate.label}): ₹0`;
    return;
  }
  const fare = Math.round(rate.base + safeKm * rate.perKm);
  fareSummary.textContent = `Est. fare (${rate.label}, ${safeKm.toFixed(1)} km): ₹${fare}`;
}

async function geocode(place) {
  const queries = [place, `${place}, Kolkata, India`];
  for (const q of queries) {
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
        { headers: { Accept: "application/json" } }
      );
      if (!res.ok) continue;
      const data = await res.json();
      if (data.length) {
        return { lat: parseFloat(data[0].lat), lon: parseFloat(data[0].lon) };
      }
    } catch (_) {}
  }

  try {
    const res = await fetch(`https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(place)}`);
    const data = await res.json();
    const feat = data?.features?.[0];
    if (feat?.geometry?.coordinates) {
      return { lat: feat.geometry.coordinates[1], lon: feat.geometry.coordinates[0] };
    }
  } catch (_) {}
  return null;
}

function clearMapLayers() {
  routePolylines.forEach((p) => map.removeLayer(p));
  routePolylines = [];
  poiMarkers.forEach((m) => map.removeLayer(m));
  poiMarkers = [];
}

function classifyElement(tags) {
  if (tags.amenity === "atm") return "atm";
  if (tags.amenity === "bank") return "bank";
  if (tags.amenity === "pharmacy") return "pharmacy";
  if (tags.amenity === "fuel") return "fuel";
  if (["restaurant", "fast_food", "cafe"].includes(tags.amenity)) return "food";
  return null;
}

function buildPolyString(coords, step = 12) {
  const sampled = [];
  for (let i = 0; i < coords.length; i += step) {
    sampled.push(`${coords[i][1].toFixed(5)} ${coords[i][0].toFixed(5)}`);
  }
  const last = coords[coords.length - 1];
  sampled.push(`${last[1].toFixed(5)} ${last[0].toFixed(5)}`);
  return sampled.join(" ");
}

async function loadCorridorPOIs(coords) {
  poiMarkers.forEach((m) => map.removeLayer(m));
  poiMarkers = [];

  const poly = buildPolyString(coords, 14);
  const query = `
    [out:json][timeout:20];
    (
      node["amenity"~"atm|bank|pharmacy|fuel|restaurant|fast_food|cafe"](poly:"${poly}");
    );
    out center 120;
  `;

  try {
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      body: query
    });
    if (!res.ok) throw new Error("Overpass error");
    const data = await res.json();
    const elements = data.elements || [];

    const counts = { atm: 0, bank: 0, food: 0, pharmacy: 0, fuel: 0 };
    const filtered = [];

    elements.forEach((el) => {
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (lat == null || lon == null) return;
      const tags = el.tags || {};
      const type = classifyElement(tags);
      if (!type) return;
      counts[type] += 1;

      if (selectedFilter === "all" || selectedFilter === type) {
        filtered.push({
          lat,
          lon,
          type,
          name: tags.name || type.toUpperCase()
        });
      }
    });

    const colorMap = {
      atm: "#0ea5e9",
      bank: "#1d4ed8",
      food: "#f59e0b",
      pharmacy: "#10b981",
      fuel: "#ef4444"
    };

    filtered.forEach((item) => {
      const marker = L.circleMarker([item.lat, item.lon], {
        radius: 6,
        color: "#fff",
        weight: 1.5,
        fillColor: colorMap[item.type] || "#1769aa",
        fillOpacity: 0.95
      })
        .bindPopup(`<strong>${item.name}</strong><br>Type: ${item.type}`)
        .addTo(map);
      poiMarkers.push(marker);
    });

    stopsSummary.style.display = "block";
    stopsSummary.textContent =
      `Along this route — ATM: ${counts.atm}, Bank: ${counts.bank}, Food/Cafe: ${counts.food}, Medical: ${counts.pharmacy}, Fuel: ${counts.fuel} (showing ${filtered.length} pins)`;
  } catch {
    stopsSummary.style.display = "block";
    stopsSummary.textContent = "Could not load corridor stops right now (Overpass busy). Try again.";
  }
}

function selectRouteAt(indexToSelect) {
  activeRouteIndex = indexToSelect;
  routePolylines.forEach((p) => map.removeLayer(p));
  routePolylines = [];

  const bounds = L.latLngBounds();

  currentRoutes.forEach((r, idx) => {
    const latlngs = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    latlngs.forEach((ll) => bounds.extend(ll));

    const isActive = idx === activeRouteIndex;
    const line = L.polyline(latlngs, {
      color: isActive ? "#1769aa" : "#94a3b8",
      weight: isActive ? 6 : 4,
      opacity: isActive ? 0.95 : 0.65,
      dashArray: isActive ? null : "6 6"
    }).addTo(map);
    routePolylines.push(line);
  });

  if (bounds.isValid()) {
    map.fitBounds(bounds, { padding: [24, 24] });
  }

  routesList.innerHTML = "";
  currentRoutes.forEach((r, idx) => {
    const km = r.distance / 1000;
    const min = Math.round(r.duration / 60);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `route-item ${idx === activeRouteIndex ? "active" : ""}`;
    btn.textContent = `Route ${idx + 1}: ${km.toFixed(1)} km · ~${min} min`;
    btn.addEventListener("click", () => selectRouteAt(idx));
    routesList.appendChild(btn);
  });

  const chosen = currentRoutes[activeRouteIndex];
  if (chosen) {
    lastDistanceKm = chosen.distance / 1000;
    updateFare(lastDistanceKm, true);
    loadCorridorPOIs(chosen.geometry.coordinates);
  }
}

async function handleFind() {
  const homeText = homeInput.value.trim();
  const destText = destinationInput.value.trim();
  if (!homeText || !destText) {
    setMsg("Please enter both starting point and destination.");
    return;
  }

  setMsg("Finding locations and possible routes...");
  const [origin, dest] = await Promise.all([geocode(homeText), geocode(destText)]);
  if (!origin || !dest) {
    setMsg("Could not find one of the locations.");
    return;
  }

  const osrmProfile = selectedProfile === "walking" ? "foot" : "driving";
  const url = `https://router.project-osrm.org/route/v1/${osrmProfile}/${origin.lon},${origin.lat};${dest.lon},${dest.lat}?alternatives=true&overview=full&geometries=geojson`;

  const res = await fetch(url);
  const data = await res.json();
  if (!data.routes?.length) {
    setMsg("No route found.");
    return;
  }

  clearMapLayers();
  currentRoutes = data.routes;
  routesBox.style.display = "block";
  selectRouteAt(0);
  setMsg(`Found ${currentRoutes.length} possible route(s). Corridor stops are pinned on the map.`);
}

locateBtn.addEventListener("click", () => {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition((pos) => {
    homeInput.value = `${pos.coords.latitude.toFixed(5)}, ${pos.coords.longitude.toFixed(5)}`;
  });
});

if (distanceInput) {
  distanceInput.addEventListener("input", () => {
    lastDistanceKm = Math.max(0, Number(distanceInput.value) || 0);
    updateFare(lastDistanceKm, false);
  });
}

vehicleButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    vehicleButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    selectedVehicle = btn.dataset.vehicle;
    selectedProfile = btn.dataset.profile;
    updateFare(lastDistanceKm, false);
    if (currentRoutes.length) handleFind();
  });
});

filterButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    filterButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    selectedFilter = btn.dataset.filter;
    const chosen = currentRoutes[activeRouteIndex];
    if (chosen) loadCorridorPOIs(chosen.geometry.coordinates);
  });
});

swapBtn.addEventListener("click", () => {
  const tmp = homeInput.value;
  homeInput.value = destinationInput.value;
  destinationInput.value = tmp;
  if (homeInput.value.trim() && destinationInput.value.trim()) handleFind();
});

clearBtn.addEventListener("click", () => {
  homeInput.value = "";
  destinationInput.value = "";
  currentRoutes = [];
  lastDistanceKm = 0;
  routesBox.style.display = "none";
  stopsSummary.style.display = "none";
  clearMapLayers();
  updateFare(0, true);
  setMsg("Cleared.");
});

findBtn.addEventListener("click", handleFind);
updateFare(0, false);