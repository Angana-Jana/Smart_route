document.addEventListener("DOMContentLoaded", () => {
  const CORRIDOR_RADIUS_KM = 2.0;

  const map = L.map("map", {
    center: [22.5726, 88.3639],
    zoom: 12,
    maxZoom: 19
  });

  // Direct OpenStreetMap Tile Layer (No API Key Required)
  const osmTiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  });

  const openTopoFallback = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "&copy; OpenTopoMap contributors"
  });

  let tileErrorCount = 0;
  let activeTileLayer = osmTiles.addTo(map);

  activeTileLayer.on("tileerror", () => {
    tileErrorCount += 1;
    if (tileErrorCount >= 10 && activeTileLayer !== openTopoFallback) {
      map.removeLayer(activeTileLayer);
      activeTileLayer = openTopoFallback.addTo(map);
    }
  });

  // Dark / Light Theme Toggle with Organic Liquid Spread from Button
  const themeToggle = document.getElementById("themeToggle");
  const themeThumb = document.getElementById("themeThumb");
  const savedTheme = localStorage.getItem("smartroute-theme") || "light";

  // Create reusable liquid overlay element
  const liquidOverlay = document.createElement("div");
  liquidOverlay.className = "theme-liquid-overlay";
  document.body.appendChild(liquidOverlay);

  function setTheme(theme, animate = false) {
    if (animate && themeToggle) {
      const rect = themeToggle.parentElement.getBoundingClientRect();
      const tx = ((rect.left + rect.width / 2) / window.innerWidth) * 100;
      const ty = ((rect.top + rect.height / 2) / window.innerHeight) * 100;

      liquidOverlay.style.setProperty("--tx", `${tx}%`);
      liquidOverlay.style.setProperty("--ty", `${ty}%`);
      liquidOverlay.className = `theme-liquid-overlay ${theme === "dark" ? "to-dark" : "to-light"}`;

      // Force reflow to restart animation smoothly
      void liquidOverlay.offsetWidth;
      liquidOverlay.classList.add("animate");

      // Switch theme midway through the liquid wave
      setTimeout(() => {
        document.documentElement.setAttribute("data-theme", theme);
        if (themeThumb) themeThumb.textContent = theme === "dark" ? "🌙" : "☀️";
        localStorage.setItem("smartroute-theme", theme);
      }, 240);
    } else {
      document.documentElement.setAttribute("data-theme", theme);
      if (themeToggle) themeToggle.checked = theme === "dark";
      if (themeThumb) themeThumb.textContent = theme === "dark" ? "🌙" : "☀️";
      localStorage.setItem("smartroute-theme", theme);
    }
  }

  setTheme(savedTheme, false);

  if (themeToggle) {
    themeToggle.addEventListener("change", () => {
      setTheme(themeToggle.checked ? "dark" : "light", true);
    });
  }

  setTimeout(() => map.invalidateSize(), 200);
  window.addEventListener("resize", () => map.invalidateSize());

  const routeLayerGroup = L.layerGroup().addTo(map);
  const poiLayerGroup = L.layerGroup().addTo(map);
  const poiCache = new Map();

  let startMarker = null;
  let endMarker = null;
  let routesData = [];
  let activeRouteIndex = 0;
  let currentPois = [];
  let activeFilters = new Set(["all"]);

  const vehicleConfig = {
    car: { baseFare: 30, ratePerKm: 8.5, maxFare: Infinity, speedKmh: 30 },
    cab: { baseFare: 40, ratePerKm: 13.5, maxFare: Infinity, speedKmh: 26 },
    bus: { baseFare: 10, ratePerKm: 0.9, maxFare: 30, speedKmh: 18 },
    walk: { baseFare: 0, ratePerKm: 0, maxFare: 0, speedKmh: 4.8 }
  };
  let selectedVehicle = "car";

  const startInput = document.getElementById("startingPoint");
  const destInput = document.getElementById("destination");
  const distanceValue = document.getElementById("distanceValue");
  const timeValue = document.getElementById("timeValue");
  const fareValue = document.getElementById("fareValue");
  const statusMessage = document.getElementById("statusMessage");
  const routesBox = document.getElementById("routesBox");
  const routesList = document.getElementById("routesList");
  const stopsSummary = document.getElementById("stopsSummary");

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function sampleRouteCoords(coords, maxSamples = 140) {
    if (!Array.isArray(coords) || coords.length <= maxSamples) return coords || [];
    const step = Math.ceil(coords.length / maxSamples);
    const sampled = [];
    for (let i = 0; i < coords.length; i += step) {
      sampled.push(coords[i]);
    }
    const last = coords[coords.length - 1];
    if (sampled[sampled.length - 1] !== last) sampled.push(last);
    return sampled;
  }

  function distanceToRouteKm(lat, lon, sampledCoords) {
    let minDist = Infinity;
    for (const [rLon, rLat] of sampledCoords) {
      const d = haversineKm(lat, lon, rLat, rLon);
      if (d < minDist) minDist = d;
    }
    return minDist;
  }

  function calculateMetrics(distanceMeters) {
    const distKm = distanceMeters / 1000;
    const cfg = vehicleConfig[selectedVehicle] || vehicleConfig.car;
    const rawFare = selectedVehicle === "walk" ? 0 : cfg.baseFare + distKm * cfg.ratePerKm;
    const estFare = selectedVehicle === "walk" ? 0 : Math.round(Math.min(rawFare, cfg.maxFare));
    const estMinutes = Math.max(1, Math.round((distKm / cfg.speedKmh) * 60));
    return { distKm, estFare, estMinutes };
  }

  function formatMinutes(mins) {
    if (mins < 60) return `~${mins} min`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `~${h} hr ${m} min` : `~${h} hr`;
  }

  function createPinIcon(type, label) {
    return L.divIcon({
      className: "pin-wrap",
      html: `<div class="pin-badge pin-${type}"><span>${label}</span></div>`,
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
        icon: createPinIcon("start", "A"),
        zIndexOffset: 900
      })
        .addTo(map)
        .bindPopup(`<strong>Starting Point (A)</strong><br>${startLabel}`);
    }

    if (destCoord) {
      endMarker = L.marker([destCoord.lat, destCoord.lon], {
        icon: createPinIcon("end", "B"),
        zIndexOffset: 950
      })
        .addTo(map)
        .bindPopup(`<strong>Destination (B)</strong><br>${destLabel}`);
    }
  }

  function resetStats() {
    distanceValue.textContent = "Auto-filled";
    timeValue.textContent = "--";
    fareValue.textContent = "\u20B90";
  }

  async function safeFetchJson(url, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const text = (await res.text()).trim();
      if (!text || text.startsWith("<")) return null;
      return JSON.parse(text);
    } catch {
      clearTimeout(timer);
      return null;
    }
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
    const data = await safeFetchJson(url, { headers: { Accept: "application/json" } }, 9000);
    if (!Array.isArray(data) || !data.length) {
      throw new Error(`Location not found: ${query}`);
    }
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
    const data = await safeFetchJson(url, {}, 10000);
    if (!data || data.code !== "Ok" || !data.routes?.length) {
      throw new Error("Could not calculate routes.");
    }
    return data.routes;
  }

  function classifyPoi(tags = {}) {
    if (tags.amenity === "pharmacy") {
      return { category: "medical", icon: "\uD83D\uDC8A", subType: "Pharmacy", color: "#0ea5e9" };
    }
    if (tags.amenity === "hospital" || tags.amenity === "clinic" || tags.amenity === "doctors") {
      return { category: "medical", icon: "\uD83C\uDFE5", subType: "Hospital", color: "#e11d48" };
    }
    if (tags.amenity === "cafe") {
      return { category: "food", icon: "\u2615", subType: "Cafe", color: "#8b5cf6" };
    }
    if (tags.amenity === "restaurant" || tags.amenity === "fast_food") {
      return { category: "food", icon: "\uD83C\uDF7D\uFE0F", subType: "Restaurant", color: "#f97316" };
    }
    if (tags.amenity === "atm") {
      return { category: "atm", icon: "\uD83C\uDFE7", subType: "ATM", color: "#0d9488" };
    }
    if (tags.amenity === "bank") {
      return { category: "bank", icon: "\uD83C\uDFE6", subType: "Bank", color: "#1d4ed8" };
    }
    if (tags.amenity === "fuel") {
      return { category: "fuel", icon: "\u26FD", subType: "Fuel", color: "#d97706" };
    }
    if (tags.highway === "bus_stop" || tags.public_transport === "stop_position" || tags.railway === "station") {
      return { category: "halt", icon: "\uD83D\uDE8F", subType: "Halting", color: "#6366f1" };
    }
    return null;
  }

  function buildBboxFromCoords(coords, padDeg = 0.022) {
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const [lon, lat] of coords) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    return [minLat - padDeg, minLon - padDeg, maxLat + padDeg, maxLon + padDeg];
  }

  async function fetchFromOverpassGet(bbox) {
    const [s, w, n, e] = bbox;
    const query =
      `[out:json][timeout:10];(` +
      `node["amenity"~"pharmacy|hospital|clinic|doctors|restaurant|cafe|fast_food|atm|bank|fuel"](${s},${w},${n},${e});` +
      `node["highway"="bus_stop"](${s},${w},${n},${e});` +
      `);out body;`;

    const mirrors = [
      "https://overpass-api.de/api/interpreter",
      "https://overpass.kumi.systems/api/interpreter",
      "https://overpass.private.coffee/api/interpreter"
    ];

    for (const base of mirrors) {
      const data = await safeFetchJson(`${base}?data=${encodeURIComponent(query)}`, {}, 7500);
      if (data && Array.isArray(data.elements) && data.elements.length > 0) {
        return data.elements;
      }
    }
    return null;
  }

  async function fetchFromNominatimAlongRoute(sampledRoute) {
    if (!sampledRoute.length) return [];
    const checkpoints = [
      sampledRoute[0],
      sampledRoute[Math.floor(sampledRoute.length * 0.35)],
      sampledRoute[Math.floor(sampledRoute.length * 0.7)],
      sampledRoute[sampledRoute.length - 1]
    ];
    const queries = [
      { q: "pharmacy", tags: { amenity: "pharmacy" } },
      { q: "hospital", tags: { amenity: "hospital" } },
      { q: "restaurant", tags: { amenity: "restaurant" } },
      { q: "cafe", tags: { amenity: "cafe" } },
      { q: "atm", tags: { amenity: "atm" } },
      { q: "bank", tags: { amenity: "bank" } },
      { q: "petrol pump", tags: { amenity: "fuel" } },
      { q: "bus stop", tags: { highway: "bus_stop" } }
    ];

    const results = [];
    const seen = new Set();

    for (const pt of checkpoints) {
      if (!pt) continue;
      const [lon, lat] = pt;
      const pad = 0.022;
      const viewbox = `${lon - pad},${lat + pad},${lon + pad},${lat - pad}`;
      for (const item of queries) {
        const url =
          `https://nominatim.openstreetmap.org/search?format=json&limit=5&bounded=1` +
          `&viewbox=${viewbox}&q=${encodeURIComponent(item.q)}`;
        const rows = await safeFetchJson(url, { headers: { Accept: "application/json" } }, 6000);
        if (!Array.isArray(rows)) continue;
        for (const r of rows) {
          const rLat = parseFloat(r.lat);
          const rLon = parseFloat(r.lon);
          if (!Number.isFinite(rLat) || !Number.isFinite(rLon)) continue;
          const distKm = distanceToRouteKm(rLat, rLon, sampledRoute);
          if (distKm > CORRIDOR_RADIUS_KM) continue;
          const info = classifyPoi(item.tags);
          if (!info) continue;
          const name = (r.display_name || item.q).split(",")[0].trim();
          const key = `${info.subType}-${name.toLowerCase()}-${rLat.toFixed(3)}-${rLon.toFixed(3)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({ id: r.place_id || key, lat: rLat, lon: rLon, name, distKm, ...info });
        }
      }
    }
    return results;
  }

  async function fetchCorridorPois(coords) {
    const bbox = buildBboxFromCoords(coords, 0.022);
    const cacheKey = bbox.map((v) => v.toFixed(3)).join(",");
    if (poiCache.has(cacheKey)) {
      return { pois: poiCache.get(cacheKey), source: "cache" };
    }

    const sampledRoute = sampleRouteCoords(coords);
    const elements = await fetchFromOverpassGet(bbox);

    let results = [];
    let source = "Overpass";

    if (elements) {
      const seen = new Set();
      for (const el of elements) {
        const info = classifyPoi(el.tags);
        if (!info) continue;
        const lat = el.lat ?? el.center?.lat;
        const lon = el.lon ?? el.center?.lon;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const distKm = distanceToRouteKm(lat, lon, sampledRoute);
        if (distKm > CORRIDOR_RADIUS_KM) continue;
        const name = el.tags?.name || info.subType;
        const key = `${info.subType}-${name.toLowerCase()}-${lat.toFixed(3)}-${lon.toFixed(3)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({ id: el.id, lat, lon, name, distKm, ...info });
      }
    } else {
      source = "OSM Search fallback";
      results = await fetchFromNominatimAlongRoute(sampledRoute);
    }

    poiCache.set(cacheKey, results);
    return { pois: results, source };
  }

  function syncFilterButtons() {
    document.querySelectorAll("#filterGroup .filter-btn").forEach((btn) => {
      btn.classList.toggle("active", activeFilters.has(btn.dataset.filter));
    });
  }

  function renderPoiMarkers() {
    poiLayerGroup.clearLayers();

    const filtered = activeFilters.has("all")
      ? currentPois
      : currentPois.filter((p) => activeFilters.has(p.category));

    const counts = {
      pharmacy: currentPois.filter((p) => p.subType === "Pharmacy").length,
      hospital: currentPois.filter((p) => p.subType === "Hospital").length,
      restaurant: currentPois.filter((p) => p.subType === "Restaurant").length,
      cafe: currentPois.filter((p) => p.subType === "Cafe").length,
      atm: currentPois.filter((p) => p.category === "atm").length,
      bank: currentPois.filter((p) => p.category === "bank").length,
      fuel: currentPois.filter((p) => p.category === "fuel").length,
      halt: currentPois.filter((p) => p.category === "halt").length
    };

    const filterText = activeFilters.has("all")
      ? "ALL"
      : Array.from(activeFilters).map((f) => f.toUpperCase()).join(" + ");

    stopsSummary.style.display = "block";
    stopsSummary.innerHTML =
      `<span class="summary-lead">Showing <strong>${filtered.length}</strong> pins (${filterText})</span>` +
      `<span class="summary-chips">` +
      `<span class="summary-item cat-pharmacy">\uD83D\uDC8A ${counts.pharmacy} Pharmacy</span>` +
      `<span class="summary-item cat-hospital">\uD83C\uDFE5 ${counts.hospital} Hospital</span>` +
      `<span class="summary-item cat-restaurant">\uD83C\uDF7D\uFE0F ${counts.restaurant} Restaurant</span>` +
      `<span class="summary-item cat-cafe">\u2615 ${counts.cafe} Cafe</span>` +
      `<span class="summary-item cat-atm">\uD83C\uDFE7 ${counts.atm} ATM</span>` +
      `<span class="summary-item cat-bank">\uD83C\uDFE6 ${counts.bank} Bank</span>` +
      `<span class="summary-item cat-fuel">\u26FD ${counts.fuel} Fuel</span>` +
      `<span class="summary-item cat-halt">\uD83D\uDE8F ${counts.halt} Halting</span>` +
      `</span>`;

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
        `Type: <strong>${poi.subType}</strong> &middot; ~${poi.distKm.toFixed(2)} km from route`
      );
      marker.addTo(poiLayerGroup);
    }
  }

  function renderRoutesAndSelect(index) {
    activeRouteIndex = index;
    routeLayerGroup.clearLayers();
    routesList.innerHTML = "";

    routesData.forEach((route, idx) => {
      const metrics = calculateMetrics(route.distance);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `route-pill glass-btn liquid-btn ${idx === index ? "active" : ""}`;
      btn.innerHTML = `<span class="btn-label">Route ${idx + 1}: ${metrics.distKm.toFixed(1)} km &middot; ${formatMinutes(metrics.estMinutes)}</span>`;
      btn.addEventListener("click", () => selectRoute(idx));
      routesList.appendChild(btn);
    });

    routesData.forEach((route, idx) => {
      const latLngs = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
      const isSelected = idx === index;
      L.polyline(latLngs, {
        color: isSelected ? "#2563eb" : "#94a3b8",
        weight: isSelected ? 6 : 4,
        opacity: isSelected ? 0.92 : 0.55,
        dashArray: isSelected ? null : "6 6"
      }).addTo(routeLayerGroup);
    });

    const activeRoute = routesData[index];
    const metrics = calculateMetrics(activeRoute.distance);
    distanceValue.textContent = `${metrics.distKm.toFixed(1)} km`;
    timeValue.textContent = formatMinutes(metrics.estMinutes);
    fareValue.textContent =
      selectedVehicle === "bus" ? `~\u20B9${metrics.estFare} (approx)` : `\u20B9${metrics.estFare}`;

    const activeLatLngs = activeRoute.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
    map.fitBounds(L.latLngBounds(activeLatLngs), { padding: [32, 32] });
  }

  async function selectRoute(index) {
    if (!routesData[index]) return;
    renderRoutesAndSelect(index);
    statusMessage.textContent = `Scanning stops within ${CORRIDOR_RADIUS_KM} km of Route ${index + 1}...`;
    try {
      const { pois, source } = await fetchCorridorPois(routesData[index].geometry.coordinates);
      currentPois = pois;
      renderPoiMarkers();
      statusMessage.textContent =
        `Route ${index + 1} loaded with ${currentPois.length} stops within ${CORRIDOR_RADIUS_KM} km (${source}).`;
    } catch {
      currentPois = [];
      renderPoiMarkers();
      statusMessage.textContent = `Route ${index + 1} drawn. Nearby stops service is busy right now.`;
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
    activeFilters = new Set(["all"]);
    syncFilterButtons();
    routeLayerGroup.clearLayers();
    poiLayerGroup.clearLayers();
    if (startMarker) map.removeLayer(startMarker);
    if (endMarker) map.removeLayer(endMarker);
    routesBox.style.display = "none";
    stopsSummary.style.display = "none";
    resetStats();
    statusMessage.textContent = "Cleared. Enter starting point and destination.";
  });

  document.querySelectorAll("#vehicleGroup .chip-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#vehicleGroup .chip-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      selectedVehicle = btn.dataset.vehicle || "car";
      if (routesData.length > 0) {
        renderRoutesAndSelect(activeRouteIndex);
      }
    });
  });

  document.querySelectorAll("#filterGroup .filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.filter;
      if (key === "all") {
        activeFilters = new Set(["all"]);
      } else {
        activeFilters.delete("all");
        if (activeFilters.has(key)) {
          activeFilters.delete(key);
        } else {
          activeFilters.add(key);
        }
        if (activeFilters.size === 0) activeFilters.add("all");
      }
      syncFilterButtons();
      renderPoiMarkers();
    });
  });
});
