document.addEventListener("DOMContentLoaded", () => {
  const CORRIDOR_RADIUS_KM = 2;

  const mapEl = document.getElementById("map");
  if (!mapEl || typeof L === "undefined") return;

  const map = L.map("map", {
    center: [22.5726, 88.3639],
    zoom: 12,
    maxZoom: 18
  });

  const osmTiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);

  const topoFallback = L.tileLayer("https://tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "&copy; OpenTopoMap contributors"
  });

  let osmTileErrors = 0;
  osmTiles.on("tileerror", () => {
    osmTileErrors += 1;
    if (osmTileErrors >= 8 && !map.hasLayer(topoFallback)) {
      topoFallback.addTo(map);
    }
  });

  const routeLayer = L.layerGroup().addTo(map);
  const stopsLayer = L.layerGroup().addTo(map);

  const pickEl = (ids) => {
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) return el;
    }
    return null;
  };

  const homeInput = pickEl(["home", "startInput", "origin", "fromInput", "source"]);
  const destInput = pickEl(["destination", "destInput", "toInput", "target"]);
  const findBtn = pickEl(["findBtn", "findRoutesBtn", "searchBtn", "routeBtn"]);
  const swapBtn = pickEl(["swapBtn", "swap"]);
  const clearBtn = pickEl(["clearBtn", "clear"]);
  const locateBtn = pickEl(["locateBtn", "detectLocationBtn", "geoBtn", "currentLocationBtn"]);
  const distanceEl = pickEl(["distanceKm", "distanceText", "distance"]);
  const fareEl = pickEl(["fareSummary", "fareText", "fare"]);
  const statusEl = pickEl(["message", "statusText", "status"]);
  const routesBox = pickEl(["possibleRoutes", "routeOptions", "routesList"]);
  const summaryEl = pickEl(["stopsSummary", "pinsSummary", "filterSummary"]);

  const OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.nchc.org.tw/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter"
  ];

  const FARE_RATES = {
    driving: { base: 40, perKm: 12, profile: "driving" },
    car: { base: 40, perKm: 12, profile: "driving" },
    bike: { base: 20, perKm: 6, profile: "driving" },
    cab: { base: 50, perKm: 18, profile: "driving" },
    auto: { base: 30, perKm: 10, profile: "driving" },
    bus: { base: 10, perKm: 2.5, profile: "driving" },
    walking: { base: 0, perKm: 0, profile: "walking" }
  };

  let currentVehicle = "driving";
  let currentRoutes = [];
  let currentStops = [];
  let activeFilter = "all";
  let currentMarker = null;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function getVehicleConfig() {
    const activeBtn = document.querySelector(".vehicle-btn.active, [data-vehicle].active");
    const v = (activeBtn?.dataset?.vehicle || currentVehicle || "driving").toLowerCase();
    currentVehicle = FARE_RATES[v] ? v : "driving";
    return FARE_RATES[currentVehicle];
  }

  function updateFare(km) {
    const cfg = getVehicleConfig();
    const fare = currentVehicle === "walking" ? 0 : Math.round(cfg.base + km * cfg.perKm);
    if (distanceEl) {
      if (distanceEl.tagName === "INPUT") distanceEl.value = `${km.toFixed(1)} km`;
      else distanceEl.textContent = `${km.toFixed(1)} km`;
    }
    if (fareEl) fareEl.textContent = `₹${fare}`;
  }

  function parseCoords(text) {
    const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (!m) return null;
    const lat = parseFloat(m[1]);
    const lon = parseFloat(m[2]);
    if (Number.isNaN(lat) || Number.isNaN(lon)) return null;
    return { lat, lon, label: text.trim() };
  }

  async function geocodePlace(query) {
    const direct = parseCoords(query);
    if (direct) return direct;

    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    const data = await res.json();
    if (!Array.isArray(data) || !data[0]) {
      throw new Error(`Location not found: ${query}`);
    }
    return {
      lat: parseFloat(data[0].lat),
      lon: parseFloat(data[0].lon),
      label: data[0].display_name
    };
  }

  async function reverseGeocode(lat, lon) {
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      const data = await res.json();
      return data?.display_name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    } catch {
      return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    }
  }

  async function fetchOsrmRoutes(profile, start, end) {
    const baseUrl =
      `https://router.project-osrm.org/route/v1/${profile}/` +
      `${start.lon},${start.lat};${end.lon},${end.lat}` +
      `?overview=full&geometries=geojson&alternatives=true&steps=false`;

    const res = await fetch(baseUrl);
    const data = await res.json();
    const routes = Array.isArray(data.routes) ? data.routes : [];

    if (routes.length === 1 && routes[0]?.geometry?.coordinates?.length > 12) {
      const coords = routes[0].geometry.coordinates;
      const mid = coords[Math.floor(coords.length / 2)];
      const detours = [
        [mid[0] - 0.015, mid[1] + 0.012],
        [mid[0] + 0.015, mid[1] - 0.012]
      ];

      for (const [altLon, altLat] of detours) {
        try {
          const altUrl =
            `https://router.project-osrm.org/route/v1/${profile}/` +
            `${start.lon},${start.lat};${altLon},${altLat};${end.lon},${end.lat}` +
            `?overview=full&geometries=geojson&steps=false`;
          const altRes = await fetch(altUrl);
          const altData = await altRes.json();
          const altRoute = altData?.routes?.[0];
          if (altRoute && Array.isArray(altRoute.geometry?.coordinates)) {
            routes.push({ ...altRoute, isApproxAlt: true });
            break;
          }
        } catch {
          // Next detour
        }
      }
    }
    return routes;
  }

  function buildBboxFromCoords(coords, padDeg = 0.018) {
    let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
    for (const [lon, lat] of coords) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    return `${minLat - padDeg},${minLon - padDeg},${maxLat + padDeg},${maxLon + padDeg}`;
  }

  function classifyPoi(tags = {}) {
    const amenity = tags.amenity || "";
    const shop = tags.shop || "";
    if (amenity === "pharmacy" || shop === "chemist" || shop === "pharmacy") return "pharmacy";
    if (amenity === "hospital" || amenity === "clinic") return "hospital";
    if (amenity === "restaurant" || amenity === "fast_food") return "restaurant";
    if (amenity === "cafe") return "cafe";
    if (amenity === "atm") return "atm";
    if (amenity === "bank") return "bank";
    if (amenity === "fuel") return "fuel";
    return null;
  }

  async function fetchStopsOverpass(bbox) {
    const query = `
      [out:json][timeout:12];
      (
        node["amenity"~"pharmacy|hospital|clinic|restaurant|fast_food|cafe|atm|bank|fuel"](${bbox});
        way["amenity"~"pharmacy|hospital|clinic|restaurant|fast_food|cafe|atm|bank|fuel"](${bbox});
      );
      out center 120;
    `;

    for (const endpoint of OVERPASS_MIRRORS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8500);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body: query,
          signal: controller.signal
        });
        clearTimeout(timer);
        const text = await res.text();
        if (!res.ok) continue;
        const trimmed = text.trim();
        if (trimmed.startsWith("<") || trimmed.startsWith("#")) continue;
        const json = JSON.parse(trimmed);
        return { elements: json.elements || [], source: "Overpass" };
      } catch {
        clearTimeout(timer);
      }
    }
    return { elements: [], source: "fallback" };
  }

  async function fetchStopsNominatimFallback(centerLat, centerLon) {
    const categories = [
      { q: "pharmacy", type: "pharmacy" },
      { q: "hospital", type: "hospital" },
      { q: "restaurant", type: "restaurant" },
      { q: "cafe", type: "cafe" },
      { q: "atm", type: "atm" },
      { q: "bank", type: "bank" },
      { q: "fuel", type: "fuel" }
    ];
    const delta = 0.025;
    const viewbox = `${centerLon - delta},${centerLat + delta},${centerLon + delta},${centerLat - delta}`;
    const results = [];

    for (const cat of categories) {
      try {
        const url =
          `https://nominatim.openstreetmap.org/search?format=json&limit=10&bounded=1&viewbox=${viewbox}` +
          `&q=${encodeURIComponent(cat.q)}`;
        const res = await fetch(url, { headers: { Accept: "application/json" } });
        const rows = await res.json();
        if (Array.isArray(rows)) {
          for (const r of rows) {
            results.push({
              id: `${cat.type}-${r.place_id}`,
              type: cat.type,
              name: r.display_name.split(",")[0] || cat.q,
              lat: parseFloat(r.lat),
              lon: parseFloat(r.lon)
            });
          }
        }
      } catch {
        // Ignore single category error
      }
    }
    return results;
  }

  function renderStops(filter = activeFilter) {
    activeFilter = filter;
    stopsLayer.clearLayers();

    const colors = {
      pharmacy: "#2563eb",
      hospital: "#dc2626",
      restaurant: "#ea580c",
      cafe: "#7c3aed",
      atm: "#0891b2",
      bank: "#1d4ed8",
      fuel: "#b91c1c"
    };

    const visible =
      filter === "all"
        ? currentStops
        : currentStops.filter((s) => {
            if (filter === "medical") return s.type === "pharmacy" || s.type === "hospital";
            if (filter === "food") return s.type === "restaurant" || s.type === "cafe";
            return s.type === filter;
          });

    for (const s of visible) {
      L.circleMarker([s.lat, s.lon], {
        radius: 6,
        color: "#ffffff",
        weight: 1.5,
        fillColor: colors[s.type] || "#334155",
        fillOpacity: 0.92
      })
        .bindPopup(`<strong>${s.name}</strong><br>${s.type.toUpperCase()}`)
        .addTo(stopsLayer);
    }

    const counts = currentStops.reduce((acc, s) => {
      acc[s.type] = (acc[s.type] || 0) + 1;
      return acc;
    }, {});

    if (summaryEl) {
      summaryEl.textContent =
        `Showing ${visible.length} pins (${filter.toUpperCase()}) — ` +
        `${counts.pharmacy || 0} Pharmacy · ${counts.hospital || 0} Hospital · ` +
        `${counts.restaurant || 0} Restaurant · ${counts.cafe || 0} Cafe · ` +
        `${counts.atm || 0} ATM · ${counts.bank || 0} Bank · ${counts.fuel || 0} Fuel`;
    }
  }

  async function selectRoute(index, start, end) {
    const route = currentRoutes[index];
    if (!route) return;

    routeLayer.clearLayers();
    const latLngs = route.geometry.coordinates.map(([lon, lat]) => [lat, lon]);

    L.polyline(latLngs, {
      color: route.isApproxAlt ? "#64748b" : "#1769aa",
      weight: 5,
      dashArray: route.isApproxAlt ? "8 6" : null
    }).addTo(routeLayer);

    L.marker([start.lat, start.lon]).bindPopup("Start (A)").addTo(routeLayer);
    L.marker([end.lat, end.lon]).bindPopup("Destination (B)").addTo(routeLayer);

    map.fitBounds(L.latLngBounds(latLngs), { padding: [30, 30] });

    const km = (route.distance || 0) / 1000;
    const min = Math.round((route.duration || 0) / 60);
    updateFare(km);

    const bbox = buildBboxFromCoords(route.geometry.coordinates);
    const overpassRes = await fetchStopsOverpass(bbox);

    if (overpassRes.elements.length > 0) {
      const seen = new Set();
      currentStops = overpassRes.elements
        .map((el) => {
          const type = classifyPoi(el.tags);
          const lat = el.lat ?? el.center?.lat;
          const lon = el.lon ?? el.center?.lon;
          if (!type || typeof lat !== "number" || typeof lon !== "number") return null;
          const key = `${type}-${lat.toFixed(4)}-${lon.toFixed(4)}`;
          if (seen.has(key)) return null;
          seen.add(key);
          return { id: el.id, type, name: el.tags?.name || type, lat, lon };
        })
        .filter(Boolean);

      renderStops(activeFilter);
      setStatus(`Route ${index + 1} (${km.toFixed(1)} km, ~${min} min) — ${currentStops.length} stops (Overpass).`);
    } else {
      const mid = latLngs[Math.floor(latLngs.length / 2)] || [start.lat, start.lon];
      currentStops = await fetchStopsNominatimFallback(mid[0], mid[1]);
      renderStops(activeFilter);
      setStatus(`Route ${index + 1} (${km.toFixed(1)} km, ~${min} min) — ${currentStops.length} stops within ${CORRIDOR_RADIUS_KM} km (OSM fallback).`);
    }
  }

  function renderRouteButtons(start, end) {
    if (!routesBox) return;
    routesBox.innerHTML = "";

    currentRoutes.forEach((r, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "route-option-btn";
      const km = ((r.distance || 0) / 1000).toFixed(1);
      const min = Math.round((r.duration || 0) / 60);
      btn.textContent = r.isApproxAlt
        ? `Route ${idx + 1} (Detour): ${km} km · ~${min} min`
        : `Route ${idx + 1}: ${km} km · ~${min} min`;
      btn.addEventListener("click", () => selectRoute(idx, start, end));
      routesBox.appendChild(btn);
    });
  }

  async function runSearch() {
    const homeVal = homeInput?.value?.trim();
    const destVal = destInput?.value?.trim();
    if (!homeVal || !destVal) {
      setStatus("Please enter both starting point and destination.");
      return;
    }

    try {
      setStatus("Finding routes and corridor stops...");
      const cfg = getVehicleConfig();
      const [start, end] = await Promise.all([geocodePlace(homeVal), geocodePlace(destVal)]);
      currentRoutes = await fetchOsrmRoutes(cfg.profile, start, end);

      if (!currentRoutes.length) {
        setStatus("No route found.");
        return;
      }

      renderRouteButtons(start, end);
      await selectRoute(0, start, end);
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    }
  }

  function detectCurrentLocation() {
    if (!navigator.geolocation) {
      setStatus("Geolocation is not supported in this browser. Type your starting point.");
      return;
    }

    setStatus("Detecting current location...");
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lon = pos.coords.longitude;
        if (homeInput) homeInput.value = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;

        if (currentMarker) map.removeLayer(currentMarker);
        currentMarker = L.circleMarker([lat, lon], {
          radius: 8,
          color: "#ffffff",
          weight: 2,
          fillColor: "#16a34a",
          fillOpacity: 1
        }).bindPopup("Your current location").addTo(map);
        map.setView([lat, lon], 14);

        const placeName = await reverseGeocode(lat, lon);
        if (homeInput) homeInput.value = placeName;
        setStatus(`Location detected: ${placeName}`);
      },
      (err) => {
        if (err.code === 1) {
          setStatus("Location permission blocked. Allow Location in browser site settings or type manually.");
        } else if (err.code === 3) {
          setStatus("Location request timed out. Try again or type starting point.");
        } else {
          setStatus("Could not detect location. Type starting point manually.");
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  }

  document.querySelectorAll(".vehicle-btn, [data-vehicle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".vehicle-btn, [data-vehicle]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentVehicle = (btn.dataset.vehicle || "driving").toLowerCase();
      if (homeInput?.value?.trim() && destInput?.value?.trim()) runSearch();
    });
  });

  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-filter]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      renderStops((btn.dataset.filter || "all").toLowerCase());
    });
  });

  if (findBtn) findBtn.addEventListener("click", runSearch);

  if (swapBtn) {
    swapBtn.addEventListener("click", () => {
      if (!homeInput || !destInput) return;
      const tmp = homeInput.value;
      homeInput.value = destInput.value;
      destInput.value = tmp;
      if (homeInput.value.trim() && destInput.value.trim()) runSearch();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (homeInput) homeInput.value = "";
      if (destInput) destInput.value = "";
      routeLayer.clearLayers();
      stopsLayer.clearLayers();
      if (currentMarker) {
        map.removeLayer(currentMarker);
        currentMarker = null;
      }
      currentRoutes = [];
      currentStops = [];
      if (routesBox) routesBox.innerHTML = "";
      if (summaryEl) summaryEl.textContent = "";
      setStatus("Cleared.");
    });
  }

  if (locateBtn) {
    locateBtn.addEventListener("click", detectCurrentLocation);
  }

  // Optional auto-detect on load (safe fail)
  detectCurrentLocation();
});
