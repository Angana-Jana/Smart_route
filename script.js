document.addEventListener("DOMContentLoaded", () => {
  const map = L.map("map", {
    center: [22.5726, 88.3639],
    zoom: 12,
    maxZoom: 18
  });

  // Primary: OpenStreetMap (no API key required)
  const osmTiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  });

  // Fallback: OpenTopoMap (only if OSM fails repeatedly)
  const topoFallback = L.tileLayer("https://tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "&copy; OpenTopoMap contributors"
  });

  let osmTileErrors = 0;
  osmTiles.on("tileerror", () => {
    osmTileErrors += 1;
    if (osmTileErrors >= 8 && !map.hasLayer(topoFallback)) {
      map.removeLayer(osmTiles);
      topoFallback.addTo(map);
    }
  });
  osmTiles.addTo(map);

  setTimeout(() => map.invalidateSize(), 200);
  window.addEventListener("resize", () => map.invalidateSize());

  const routeLayerGroup = L.layerGroup().addTo(map);
  const poiLayerGroup = L.layerGroup().addTo(map);

  let startMarker = null;
  let endMarker = null;
  let routesData = [];
  let activeRouteIndex = 0;
  let currentPois = [];
  let activeFilter = "all";
  let selectedRate = 8;

  const startInput = document.getElementById("startingPoint");
  const destInput = document.getElementById("destination");
  const distanceValue = document.getElementById("distanceValue");
  const fareValue = document.getElementById("fareValue");
  const statusMessage = document.getElementById("statusMessage");
  const routesBox = document.getElementById("routesBox");
  const routesList = document.getElementById("routesList");
  const stopsSummary = document.getElementById("stopsSummary");

  function createPinIcon(type, label) {
    return L.divIcon({
      className: "",
      html: `<div class="pin-marker pin-${type}"><span>${label}</span></div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 30],
      popupAnchor: [0, -28]
    });
  }

  function setStartEndPins(startCoord, destCoord, startLabel = "Start", destLabel = "Destination") {
    if (startMarker) map.removeLayer(startMarker);
    if (endMarker) map.removeLayer(endMarker);

    if (startCoord) {
      startMarker = L.marker([startCoord.lat, startCoord.lon], {
        icon: createPinIcon("start", "A")
      })
        .addTo(map)
        .bindPopup(`<strong>🟢 Starting Point (A)</strong><br>${startLabel}`);
    }

    if (destCoord) {
      endMarker = L.marker([destCoord.lat, destCoord.lon], {
        icon: createPinIcon("end", "B")
      })
        .addTo(map)
        .bindPopup(`<strong>🔴 Destination (B)</strong><br>${destLabel}`);
    }
  }

  function updateFareDisplay(distanceKm) {
    if (!Number.isFinite(distanceKm) || distanceKm <= 0) {
      distanceValue.textContent = "Auto-filled from route";
      fareValue.textContent = "₹0";
      return;
    }
    distanceValue.textContent = `${distanceKm.toFixed(1)} km`;
    const fare = Math.round(distanceKm * selectedRate);
    fareValue.textContent = `₹${fare}`;
  }

  async function geocodePlace(query) {
    const coordMatch = query
      .trim()
      .match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (coordMatch) {
      return {
        lat: parseFloat(coordMatch[1]),
        lon: parseFloat(coordMatch[2]),
        label: `${coordMatch[1]}, ${coordMatch[2]}`
      };
    }

    const q = query.toLowerCase().includes("kolkata") ? query : `${query}, Kolkata`;
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`Geocoding error (${res.status})`);
    const data = await res.json();
    if (!data.length) throw new Error(`Location not found: ${query}`);

    return {
      lat: parseFloat(data[0].lat),
      lon: parseFloat(data[0].lon),
      label: data[0].display_name
    };
  }

  async function fetchOsrmRoutes(start, dest) {
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${start.lon},${start.lat};${dest.lon},${dest.lat}` +
      `?alternatives=true&overview=full&geometries=geojson`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.code !== "Ok" || !data.routes?.length) {
      throw new Error("Could not calculate routes.");
    }
    return data.routes;
  }

  function classifyPoi(tags = {}) {
    if (tags.amenity === "pharmacy") {
      return { category: "medical", icon: "💊", subType: "Pharmacy (Medicine Shop)", color: "#0ea5e9" };
    }
    if (tags.amenity === "hospital" || tags.amenity === "clinic" || tags.amenity === "doctors") {
      return { category: "medical", icon: "🏥", subType: "Hospital / Clinic", color: "#e11d48" };
    }
    if (tags.amenity === "cafe") {
      return { category: "food", icon: "☕", subType: "Cafe / Coffee Shop", color: "#8b5cf6" };
    }
    if (tags.amenity === "restaurant" || tags.amenity === "fast_food") {
      return { category: "food", icon: "🍽️", subType: "Restaurant", color: "#f97316" };
    }
    if (tags.amenity === "atm") {
      return { category: "atm", icon: "🏧", subType: "ATM", color: "#0f766e" };
    }
    if (tags.amenity === "bank") {
      return { category: "bank", icon: "🏦", subType: "Bank", color: "#1d4ed8" };
    }
    if (tags.amenity === "fuel") {
      return { category: "fuel", icon: "⛽", subType: "Fuel / Petrol Pump", color: "#ca8a04" };
    }
    return null;
  }

  function buildBboxFromCoords(coords, padDeg = 0.015) {
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const [lon, lat] of coords) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    return [minLat - padDeg, minLon - padDeg, maxLat + padDeg, maxLon + padDeg];
  }

  async function fetchCorridorPois(coords) {
    const [s, w, n, e] = buildBboxFromCoords(coords);
    const query = `
      [out:json][timeout:25];
      (
        node["amenity"~"pharmacy|hospital|clinic|doctors|restaurant|cafe|fast_food|atm|bank|fuel"](${s},${w},${n},${e});
      );
      out body;
    `;
    const res = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      body: query
    });
    if (!res.ok) throw new Error(`Overpass error (${res.status})`);
    const data = await res.json();

    const seen = new Set();
    const results = [];
    for (const el of data.elements || []) {
      const info = classifyPoi(el.tags);
      if (!info) continue;
      const name = el.tags?.name || info.subType;
      const key = `${info.subType}-${name.toLowerCase()}-${el.lat.toFixed(3)}-${el.lon.toFixed(3)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        id: el.id,
        lat: el.lat,
        lon: el.lon,
        name,
        ...info
      });
    }
    return results;
  }

  function renderPoiMarkers() {
    poiLayerGroup.clearLayers();

    const filtered =
      activeFilter === "all"
        ? currentPois
        : currentPois.filter((p) => p.category === activeFilter);

    const counts = {
      pharmacy: currentPois.filter((p) => p.subType.startsWith("Pharmacy")).length,
      hospital: currentPois.filter((p) => p.subType.startsWith("Hospital")).length,
      restaurant: currentPois.filter((p) => p.subType === "Restaurant").length,
      cafe: currentPois.filter((p) => p.subType.startsWith("Cafe")).length,
      atm: currentPois.filter((p) => p.category === "atm").length,
      bank: currentPois.filter((p) => p.category === "bank").length,
      fuel: currentPois.filter((p) => p.category === "fuel").length
    };

    stopsSummary.style.display = "block";
    stopsSummary.innerHTML =
      `Showing <strong>${filtered.length}</strong> pins (${activeFilter.toUpperCase()}) — ` +
      `💊 ${counts.pharmacy} Pharmacy · 🏥 ${counts.hospital} Hospital | ` +
      `🍽️ ${counts.restaurant} Restaurant · ☕ ${counts.cafe} Cafe | ` +
      `🏧 ${counts.atm} ATM · 🏦 ${counts.bank} Bank · ⛽ ${counts.fuel} Fuel`;

    for (const poi of filtered) {
      const marker = L.circleMarker([poi.lat, poi.lon], {
        radius: 7,
        color: "#ffffff",
        weight: 2,
        fillColor: poi.color,
        fillOpacity: 0.95
      });

      marker.bindPopup(
        `<strong>${poi.icon} ${poi.name}</strong><br>` +
        `Type: <strong>${poi.subType}</strong><br>` +
        `Group: ${poi.category.toUpperCase()}`
      );
      marker.addTo(poiLayerGroup);
    }
  }

  function renderRoutesAndSelect(index) {
    activeRouteIndex = index;
    routeLayerGroup.clearLayers();

    routesList.innerHTML = "";
    routesData.forEach((route, idx) => {
      const km = (route.distance / 1000).toFixed(1);
      const min = Math.round(route.duration / 60);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `route-pill ${idx === index ? "active" : ""}`;
      btn.textContent = `Route ${idx + 1}: ${km} km · ~${min} min`;
      btn.addEventListener("click", () => selectRoute(idx));
      routesList.appendChild(btn);
    });

    routesData.forEach((route, idx) => {
      const latLngs = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      const isSelected = idx === index;
      L.polyline(latLngs, {
        color: isSelected ? "#1d4ed8" : "#94a3b8",
        weight: isSelected ? 6 : 4,
        opacity: isSelected ? 0.92 : 0.55,
        dashArray: isSelected ? null : "6 6"
      }).addTo(routeLayerGroup);
    });

    const activeRoute = routesData[index];
    const activeLatLngs = activeRoute.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    map.fitBounds(L.latLngBounds(activeLatLngs), { padding: [36, 36] });
    updateFareDisplay(activeRoute.distance / 1000);
  }

  async function selectRoute(index) {
    renderRoutesAndSelect(index);
    statusMessage.textContent = `Scanning corridor stops for Route ${index + 1}...`;
    try {
      currentPois = await fetchCorridorPois(routesData[index].geometry.coordinates);
      renderPoiMarkers();
      statusMessage.textContent = `Route ${index + 1} loaded with ${currentPois.length} nearby stops.`;
    } catch (err) {
      statusMessage.textContent = `Route drawn, but stops failed to load: ${err.message}`;
    }
  }

  document.getElementById("findRouteBtn").addEventListener("click", async () => {
    const startText = startInput.value.trim();
    const destText = destInput.value.trim();
    if (!startText || !destText) {
      statusMessage.textContent = "Please enter both Starting point and Destination.";
      return;
    }

    try {
      statusMessage.textContent = "Geocoding locations & calculating routes...";
      const [startCoord, destCoord] = await Promise.all([
        geocodePlace(startText),
        geocodePlace(destText)
      ]);

      setStartEndPins(startCoord, destCoord, startCoord.label, destCoord.label);
      routesData = await fetchOsrmRoutes(startCoord, destCoord);
      routesBox.style.display = "block";
      await selectRoute(0);
    } catch (err) {
      statusMessage.textContent = err.message;
    }
  });

  document.getElementById("locateBtn").addEventListener("click", () => {
    if (!navigator.geolocation) {
      statusMessage.textContent = "Geolocation is not supported in this browser.";
      return;
    }
    statusMessage.textContent = "Detecting current location...";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(5);
        const lon = pos.coords.longitude.toFixed(5);
        startInput.value = `${lat}, ${lon}`;
        setStartEndPins({ lat: Number(lat), lon: Number(lon) }, null, "Current Location", "");
        map.setView([Number(lat), Number(lon)], 14);
        statusMessage.textContent = "Current location pinned as Starting point (A).";
      },
      () => {
        statusMessage.textContent = "Could not detect location. Type it manually.";
      }
    );
  });

  document.getElementById("swapBtn").addEventListener("click", () => {
    const temp = startInput.value;
    startInput.value = destInput.value;
    destInput.value = temp;
  });

  document.getElementById("clearBtn").addEventListener("click", () => {
    startInput.value = "";
    destInput.value = "";
    routesData = [];
    currentPois = [];
    routeLayerGroup.clearLayers();
    poiLayerGroup.clearLayers();
    if (startMarker) map.removeLayer(startMarker);
    if (endMarker) map.removeLayer(endMarker);
    routesBox.style.display = "none";
    stopsSummary.style.display = "none";
    updateFareDisplay(0);
    statusMessage.textContent = "Cleared. Enter starting point and destination.";
  });

  document.querySelectorAll("#vehicleGroup .chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#vehicleGroup .chip-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedRate = parseFloat(btn.dataset.rate || "0");
      if (routesData[activeRouteIndex]) {
        updateFareDisplay(routesData[activeRouteIndex].distance / 1000);
      }
    });
  });

  document.querySelectorAll("#filterGroup .filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#filterGroup .filter-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      activeFilter = btn.dataset.filter;
      renderPoiMarkers();
    });
  });
});
