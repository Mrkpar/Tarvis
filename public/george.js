
(() => {
  const API_BASE_URL = "https://raspberrypi.tail02e614.ts.net";
  const $ = (id) => document.getElementById(id);
  const view = $("george-view");
  const nav = $("george-nav-button");
  if (!view || !nav) return;

  const defaultConfig = () => ({
    schemaVersion: 1,
    enabled: false,
    home: { lat: null, lng: null, radiusM: 180 },
    zones: ["A", "B", "C"].map((id) => ({
      id, name: "Approach " + id, enabled: true, lat: null, lng: null, radiusM: 120
    }))
  });

  let config = defaultConfig();
  let map = null;
  let markers = {};
  let circles = {};
  let selectedPin = "home";
  let saving = false;

  async function api(path, options = {}) {
    const user = auth.currentUser;
    if (!user) throw new Error("Please sign in again.");
    const token = await user.getIdToken();
    const response = await fetch(API_BASE_URL + path, {
      ...options,
      headers: {
        Authorization: "Bearer " + token,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || ("HTTP " + response.status));
    return data;
  }

  function pointFor(id) {
    return id === "home" ? config.home : config.zones.find((zone) => zone.id === id);
  }

  function markerIcon(id) {
    const cls = id === "home" ? "home" : id.toLowerCase();
    const label = id === "home" ? "H" : id;
    return L.divIcon({
      className: "",
      html: '<div class="george-leaflet-marker ' + cls + '"><span>' + label + '</span></div>',
      iconSize: [28, 28],
      iconAnchor: [14, 28]
    });
  }

  function updatePin(id, latlng) {
    const point = pointFor(id);
    if (!point) return;
    point.lat = Number(latlng.lat.toFixed(6));
    point.lng = Number(latlng.lng.toFixed(6));
    renderPins();
    updatePinStatus();
  }

  function renderPins() {
    if (!map || !window.L) return;
    ["home", "A", "B", "C"].forEach((id) => {
      const point = pointFor(id);
      if (!point || point.lat == null || point.lng == null) {
        if (markers[id]) { map.removeLayer(markers[id]); delete markers[id]; }
        if (circles[id]) { map.removeLayer(circles[id]); delete circles[id]; }
        return;
      }
      const latlng = [point.lat, point.lng];
      if (!markers[id]) {
        markers[id] = L.marker(latlng, { draggable: true, icon: markerIcon(id) }).addTo(map);
        markers[id].on("dragend", (event) => updatePin(id, event.target.getLatLng()));
      } else {
        markers[id].setLatLng(latlng);
      }
      const color = id === "home" ? "#f4c95d" : id === "A" ? "#55c9e8" : id === "B" ? "#9b8cff" : "#77d69b";
      if (!circles[id]) circles[id] = L.circle(latlng, { radius: point.radiusM, color, weight: 2, fillOpacity: 0.08 }).addTo(map);
      else circles[id].setLatLng(latlng).setRadius(point.radiusM);
    });
  }

  function updatePinStatus() {
    const point = pointFor(selectedPin);
    const status = $("george-pin-status");
    if (!status) return;
    status.textContent = point && point.lat != null
      ? selectedPin + " set · " + point.lat.toFixed(5) + ", " + point.lng.toFixed(5)
      : "Tap the map to place " + (selectedPin === "home" ? "your home" : "approach " + selectedPin) + ".";
  }

  function choosePin(id) {
    selectedPin = id;
    document.querySelectorAll("[data-george-place]").forEach((button) => {
      button.classList.toggle("active", button.dataset.georgePlace === id);
    });
    updatePinStatus();
  }

  function initMap() {
    if (map || !window.L) return;
    map = L.map("george-map", { zoomControl: true }).setView([47.4979, 19.0402], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
    }).addTo(map);
    map.on("click", (event) => updatePin(selectedPin, event.latlng));
    renderPins();
    const home = config.home;
    if (home.lat != null) map.setView([home.lat, home.lng], 16);
    setTimeout(() => map.invalidateSize(), 100);
  }

  function renderRadiusControls() {
    const container = $("george-radius-controls");
    if (!container) return;
    const items = [{ id: "home", label: "Home boundary", point: config.home }]
      .concat(config.zones.map((zone) => ({ id: zone.id, label: "Approach " + zone.id, point: zone })));
    container.innerHTML = items.map(({ id, label, point }) => (
      '<div class="george-radius-row">' +
        '<label for="george-radius-' + id + '">' + label + ' radius</label>' +
        '<output id="george-radius-value-' + id + '">' + point.radiusM + ' m</output>' +
        '<input id="george-radius-' + id + '" type="range" min="30" max="600" step="10" value="' + point.radiusM + '" data-radius-id="' + id + '">' +
      '</div>'
    )).join("");
    container.querySelectorAll("[data-radius-id]").forEach((input) => {
      input.addEventListener("input", () => {
        const id = input.dataset.radiusId;
        const point = pointFor(id);
        point.radiusM = Number(input.value);
        $("george-radius-value-" + id).textContent = point.radiusM + " m";
        renderPins();
      });
    });
  }

  function renderDevices(devices) {
    const container = $("george-devices");
    if (!container) return;
    if (!devices.length) {
      container.innerHTML = '<div class="george-empty">No phones registered yet. Install TarvisPhone, sign in with a gate-enabled account and enable George on that device.</div>';
      return;
    }
    container.innerHTML = devices.map((device) => {
      const name = escapeHtml(device.deviceName || "Android device");
      const state = !device.enabled ? "DISABLED" : device.monitoringEnabled === false ? "PAUSED" : (device.armed ? "ARMED" : "REGISTERED");
      const disableAction = device.enabled
        ? '<button type="button" class="george-action-button" data-george-disable="' + escapeHtml(device.deviceId) + '">DISABLE</button>'
        : '<button type="button" class="george-action-button" data-george-enable="' + escapeHtml(device.deviceId) + '">ENABLE</button>';
      return '<div class="george-device"><div><strong>' + name + '</strong><small>' +
        (device.lastSeenAt ? "Last seen " + new Date(device.lastSeenAt).toLocaleString() : "Not yet active") +
        '</small></div><span class="george-device-state">' + state + '</span>' + disableAction + '</div>';
    }).join("");
  }

  async function disableDevice(deviceId) {
    if (!window.confirm("Disable this phone's George access?")) return;
    try {
      await api("/george/devices/" + encodeURIComponent(deviceId) + "/disable", { method: "POST" });
      await loadData();
    } catch (error) {
      $("george-message").textContent = error.message;
      $("george-message").classList.add("error");
    }
  }

  async function enableDevice(deviceId) {
    if (!window.confirm("Restore this phone's George access? The user will still need to enable monitoring on the phone.")) return;
    try {
      await api("/george/devices/" + encodeURIComponent(deviceId) + "/enable", { method: "POST" });
      await loadData();
    } catch (error) {
      $("george-message").textContent = error.message;
      $("george-message").classList.add("error");
    }
  }

  function renderEvents(events) {
    const container = $("george-events");
    if (!container) return;
    if (!events.length) {
      container.innerHTML = '<div class="george-empty">No arrival events recorded yet.</div>';
      return;
    }
    container.innerHTML = events.map((event) => (
      '<div class="george-event"><div><strong>Approach ' + escapeHtml(event.zoneId || "?") +
      '</strong><small>' + (event.createdAt ? new Date(event.createdAt).toLocaleString() : "Recently") +
      '</small></div><span>' + escapeHtml(String(event.outcome || "").replace(/_/g, " ").toUpperCase()) + '</span></div>'
    )).join("");
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[char]));
  }

  async function loadData() {
    try {
      const [configResult, deviceResult, eventResult] = await Promise.all([
        api("/george/config"),
        api("/george/devices"),
        api("/george/events")
      ]);
      config = { ...defaultConfig(), ...(configResult.config || {}) };
      config.home = { ...defaultConfig().home, ...(config.home || {}) };
      config.zones = ["A", "B", "C"].map((id) => {
        const zone = (config.zones || []).find((item) => item.id === id) || {};
        return { id, name: "Approach " + id, enabled: true, lat: null, lng: null, radiusM: 120, ...zone };
      });
      $("george-enabled").checked = config.enabled === true;
      $("george-enabled-label").textContent = config.enabled ? "Automatic opening enabled" : "Automatic opening disabled";
      $("george-status-pill").textContent = config.enabled ? "AUTOMATION ACTIVE" : "CONFIGURATION MODE";
      $("george-status-pill").classList.toggle("is-on", config.enabled);
      renderRadiusControls();
      if (!map) initMap(); else renderPins();
      if (map && config.home.lat != null) map.setView([config.home.lat, config.home.lng], 16);
      renderDevices(deviceResult.devices || []);
      renderEvents(eventResult.events || []);
      updatePinStatus();
      $("george-message").textContent = "Configuration loaded.";
      $("george-message").classList.remove("error");
    } catch (error) {
      $("george-message").textContent = error.message;
      $("george-message").classList.add("error");
    }
  }

  async function saveConfig() {
    if (saving) return;
    saving = true;
    const button = $("george-save");
    button.disabled = true;
    $("george-message").textContent = "Saving George configuration...";
    $("george-message").classList.remove("error");
    try {
      const result = await api("/george/config", {
        method: "PUT",
        body: JSON.stringify(config)
      });
      config = result.config;
      $("george-message").textContent = "George configuration saved. Automatic opening is " + (config.enabled ? "enabled." : "disabled.");
      $("george-enabled-label").textContent = config.enabled ? "Automatic opening enabled" : "Automatic opening disabled";
      $("george-status-pill").textContent = config.enabled ? "AUTOMATION ACTIVE" : "CONFIGURATION MODE";
      $("george-status-pill").classList.toggle("is-on", config.enabled);
      renderPins();
    } catch (error) {
      $("george-message").textContent = error.message;
      $("george-message").classList.add("error");
    } finally {
      saving = false;
      button.disabled = false;
    }
  }

  document.addEventListener("click", (event) => {
    const clickedNav = event.target.closest(".nav-button");
    if (clickedNav && clickedNav !== nav) {
      view.style.display = "none";
      nav.classList.remove("active");
    }
  });

  nav.addEventListener("click", () => {
    document.querySelector(".dashboard")?.style && (document.querySelector(".dashboard").style.display = "none");
    ["chat-view", "tarvis-log-view", "notes-view", "tasks-view", "settings-view"].forEach((id) => {
      const element = $(id);
      if (element) element.style.display = "none";
    });
    view.style.display = "block";
    document.querySelectorAll(".nav-button").forEach((button) => button.classList.remove("active"));
    nav.classList.add("active");
    initMap();
    setTimeout(() => map?.invalidateSize(), 120);
    loadData();
  });

  document.querySelectorAll("[data-george-place]").forEach((button) => {
    button.addEventListener("click", () => choosePin(button.dataset.georgePlace));
  });
  $("george-enabled").addEventListener("change", (event) => {
    config.enabled = event.target.checked;
    $("george-enabled-label").textContent = config.enabled ? "Automatic opening enabled (save to apply)" : "Automatic opening disabled (save to apply)";
  });
  $("george-save").addEventListener("click", saveConfig);
  $("george-devices").addEventListener("click", (event) => {
    const button = event.target.closest("[data-george-disable]");
    if (button) disableDevice(button.dataset.georgeDisable);
    const enableButton = event.target.closest("[data-george-enable]");
    if (enableButton) enableDevice(enableButton.dataset.georgeEnable);
  });
  $("george-refresh").addEventListener("click", loadData);
  choosePin("home");
})();
