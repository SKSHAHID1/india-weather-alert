// 1. Initialize map centered on India (Dark Mode enabled by default)
const map = L.map('map').setView([22.5937, 78.9629], 5);
document.getElementById('map').classList.add('dark-map-tiles');

const baseTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '&copy; OpenStreetMap contributors | Weather data by <a href="https://www.rainviewer.com/" target="_blank">RainViewer</a>'
}).addTo(map);

// Layer groups for toggling
const alertsLayer = L.layerGroup().addTo(map);
const layerControl = L.control.layers(null, { 'Disaster Alerts': alertsLayer }, { collapsed: false }).addTo(map);
// 1b. Temperature heat map (grid readings from /api/weather-grid)
const GRID_STEP = 3; // degrees between grid points, must match server.js
function tempColor(temp) {
  const stops = [[59, 130, 246], [34, 197, 94], [250, 204, 21], [239, 68, 68]]; // blue → green → yellow → red
  const t = Math.min(1, Math.max(0, (temp - 10) / 35));
  const seg = t * (stops.length - 1);
  const i = Math.min(Math.floor(seg), stops.length - 2);
  const f = seg - i;
  return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
}

const WeatherHeat = L.Layer.extend({
  initialize() { this._points = []; },
  onAdd(map) {
    this._map = map;
    this._canvas = L.DomUtil.create('canvas');
    map.getPanes().overlayPane.appendChild(this._canvas);
    map.on('move zoom resize', this._draw, this);
    this._draw();
  },
  onRemove(map) {
    this._canvas.remove();
    map.off('move zoom resize', this._draw, this);
  },
  setPoints(points) { this._points = points; this._draw(); },
  _draw() {
    const map = this._map, c = this._canvas, size = map.getSize();
    c.width = size.x;
    c.height = size.y;
    L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    if (!this._points.length) return;

    // Blob radius = on-screen size of one grid cell (adapts to zoom)
    const a = map.latLngToContainerPoint([0, 0]), b = map.latLngToContainerPoint([GRID_STEP, 0]);
    const r = Math.abs(a.y - b.y) * 1.2;

    ctx.globalAlpha = 0.5;
    this._points.forEach((pt) => {
      const { x, y } = map.latLngToContainerPoint([pt.lat, pt.lng]);
      const [R, G, B] = tempColor(pt.temp);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(${R},${G},${B},1)`);
      g.addColorStop(1, `rgba(${R},${G},${B},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    });
  }
});

const weatherHeat = new WeatherHeat();
layerControl.addOverlay(weatherHeat, 'Weather Heat Map (Temp)');
weatherHeat.addTo(map);

async function loadWeatherHeat() {
  try {
    const res = await fetch('/api/weather-grid');
    weatherHeat.setPoints(await res.json());
  } catch (err) {
    console.error('Weather heat map failed:', err);
  }
}
loadWeatherHeat();
setInterval(loadWeatherHeat, 15 * 60 * 1000);

// Toggle Dark / Light Map tiles
const themeBtn = document.getElementById('theme-toggle');
themeBtn.addEventListener('click', () => {
  const mapEl = document.getElementById('map');
  mapEl.classList.toggle('dark-map-tiles');
  themeBtn.textContent = mapEl.classList.contains('dark-map-tiles') ? 'Light Map' : 'Dark Map';
});

// 2. Load Live Rain Radar from RainViewer API (free, no key needed)
async function loadRainRadar() {
  try {
    const res = await fetch('https://api.rainviewer.com/public/weather-maps.json');
    const data = await res.json();
    const pastFrames = data.radar && data.radar.past;

    if (pastFrames && pastFrames.length > 0) {
      const latestFrame = pastFrames[pastFrames.length - 1];
      const radarUrl = `${data.host}${latestFrame.path}/256/{z}/{x}/{y}/2/1_1.png`;

      const rainLayer = L.tileLayer(radarUrl, {
        opacity: 0.6,
        maxNativeZoom: 7,
        maxZoom: 18
      });

      rainLayer.addTo(map);
      layerControl.addOverlay(rainLayer, 'Live Rain Radar');
    }
  } catch (err) {
    console.error('RainViewer load failed:', err);
  }
}

function getColor(severity) {
  if (severity === 'Red') return '#ef4444';    // Danger
  if (severity === 'Yellow') return '#eab308'; // Slight Warning
  return '#22c55e';                            // Normal (Green)
}

function hazardKind(type = '') {
  const t = type.toLowerCase();
  if (/normal|advisory|monitor/.test(t)) return null;        // not a disaster: no map overlay
  if (t.includes('fire')) return 'fire';
  if (t.includes('heat')) return 'heat';
  if (t.includes('cyclone') || t.includes('storm') || t.includes('wind')) return 'storm';
  if (t.includes('rain') || t.includes('flood')) return 'rain';
  return 'glow';                                              // earthquake and other disasters
}

function hazardIcon(kind, color) {
  const icons = {
    rain: '<div class="wx wx-rain"><div class="cloud"></div><i></i><i></i><i></i><i></i></div>',
    storm: '<div class="wx wx-storm"><div class="cloud"></div><em></em><span></span><span></span></div>',
    fire: '<div class="wx wx-fire"><em></em><em></em><em></em></div>',
    heat: '<div class="wx wx-heat"><div class="sun"></div><b></b><b></b><b></b></div>',
    glow: `<div class="wx wx-glow" style="--c:${color}"></div>`
  };
  return icons[kind];
}

// 3. Render alerts from MongoDB (Open-Meteo + GDACS + Admin Drills)
function renderAlerts(alerts) {
  const listEl = document.getElementById('alert-list');
  listEl.innerHTML = '';
  alertsLayer.clearLayers();

  alerts.forEach((alert) => {
    const color = getColor(alert.severity);
    const kind = hazardKind(alert.type);
    const popupHtml = `
      <strong>${alert.title}</strong><br/>
      <b>Source:</b> ${alert.source}<br/>
      <b>Type:</b> ${alert.type} (${alert.severity})<br/>
      <b>Area:</b> ${alert.location}<br/>
      <p style="margin-top:5px;">${alert.description}</p>
    `;

    let marker = null;
    if (kind) {
      marker = L.marker([alert.lat, alert.lng], {
        icon: L.divIcon({
          className: '',
          html: hazardIcon(kind, color),
          iconSize: [90, 90],
          iconAnchor: [45, 45]
        })
      }).addTo(alertsLayer).bindPopup(popupHtml);
    }

    const card = document.createElement('div');
    card.className = 'alert-card';
    card.innerHTML = `
      <div class="d-flex justify-content-between align-items-center mb-1">
        <strong>${alert.type}</strong>
        <span class="badge" style="background:${color}; color:#000;">${alert.severity}</span>
      </div>
      <div class="small text-light">${alert.location}</div>
      <div class="small text-secondary mt-1">${alert.description}</div>
    `;

    card.addEventListener('click', () => {
      map.setView([alert.lat, alert.lng], 7);
      if (marker) marker.openPopup();
      else L.popup().setLatLng([alert.lat, alert.lng]).setContent(popupHtml).openOn(map);
    });

    listEl.appendChild(card);
  });
}
async function loadAlerts() {
  try {
    const res = await fetch('/api/alerts');
    const alerts = await res.json();
    localStorage.setItem('cached_alerts', JSON.stringify(alerts));
    renderAlerts(alerts);
  } catch (err) {
    const saved = localStorage.getItem('cached_alerts');
    if (saved) renderAlerts(JSON.parse(saved));
  }
}

loadRainRadar();
loadAlerts();
// 4. Helper: Fetch live weather for ANY coordinates and show popup on map
async function showLiveWeatherPopup(lat, lng, label) {
  const popup = L.popup()
    .setLatLng([lat, lng])
    .setContent(`<strong>${label}</strong><br/>Fetching live weather...`)
    .openOn(map);

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,wind_speed_10m,rain,relative_humidity_2m`;
    const res = await fetch(url);
    const data = await res.json();

    if (!data.current) {
      popup.setContent(`<strong>${label}</strong><br/>Weather data unavailable.`);
      return;
    }

    const { temperature_2m, wind_speed_10m, rain, relative_humidity_2m } = data.current;

    popup.setContent(`
      <strong>${label}</strong><br/>
      <b>Temp:</b> ${temperature_2m}°C<br/>
      <b>Wind:</b> ${wind_speed_10m} km/h<br/>
      <b>Rain:</b> ${rain} mm<br/>
      <b>Humidity:</b> ${relative_humidity_2m}%<br/>
      <small class="text-muted">Coords: ${lat.toFixed(3)}, ${lng.toFixed(3)}</small>
    `);
  } catch (err) {
    popup.setContent(`<strong>${label}</strong><br/>Offline or failed to fetch weather.`);
  }
}

// 5. Click anywhere on the map to get live weather at that exact spot
map.on('click', (e) => {
  const { lat, lng } = e.latlng;
  showLiveWeatherPopup(lat, lng, 'Selected Location');
});

// 6. Search any Indian city using Open-Meteo Geocoding API
document.getElementById('city-search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = document.getElementById('city-search-input').value.trim();
  const statusEl = document.getElementById('search-status');
  if (!query) return;

  statusEl.textContent = 'Searching...';

  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&countryCode=IN`
    );
    const data = await res.json();

    if (!data.results || data.results.length === 0) {
      statusEl.textContent = `No Indian city found for "${query}".`;
      return;
    }

    const place = data.results[0];
    const label = place.admin1 ? `${place.name}, ${place.admin1}` : place.name;

    statusEl.textContent = '';
    map.setView([place.latitude, place.longitude], 9);
    showLiveWeatherPopup(place.latitude, place.longitude, label);
  } catch (err) {
    statusEl.textContent = 'Search failed (check internet connection).';
  }
});
// 7. Trip Planning tab (weather + disaster alerts + local Gemma advice)
const tripBtn = document.getElementById('trip-tab-btn');
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

tripBtn.addEventListener('click', () => {
  const showTrip = document.getElementById('trip-view').classList.contains('d-none');
  document.getElementById('map').classList.toggle('d-none', showTrip);
  document.getElementById('trip-view').classList.toggle('d-none', !showTrip);
  tripBtn.textContent = showTrip ? 'Map View' : 'Trip Planning';
  if (!showTrip) map.invalidateSize();
});

document.getElementById('trip-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    destination: document.getElementById('trip-destination').value.trim(),
    from: document.getElementById('trip-from').value,
    to: document.getElementById('trip-to').value
  };
  const statusEl = document.getElementById('trip-status');
  document.getElementById('trip-result').innerHTML = '';

  if (body.to < body.from) {
    statusEl.textContent = 'The "To" date must be after the "From" date.';
    return;
  }

  statusEl.textContent = 'Fetching weather and alerts, then asking Gemma... (this can take a minute)';

  try {
    const res = await fetch('/api/trip-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    statusEl.textContent = '';
    renderTrip(data);
  } catch (err) {
    statusEl.textContent = err.message || 'Trip planning failed.';
  }
});

function renderTrip(d) {
  const rows = d.forecast.map((f) => `
    <tr><td>${esc(f.date)}</td><td>${f.tmax}°C / ${f.tmin}°C</td><td>${f.rain} mm</td><td>${f.wind} km/h</td></tr>`).join('');

  const forecastHtml = d.forecast.length
    ? `<table class="table table-dark table-sm trip-result"><thead><tr><th>Date</th><th>Max / Min</th><th>Rain</th><th>Max wind</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<div class="small text-secondary">${esc(d.forecastNote || 'No forecast available.')}</div>`;

  const alertsHtml = d.alerts.length
    ? d.alerts.map((a) => `
        <div class="alert-card" style="cursor:default">
          <strong>${esc(a.type)}</strong>
          <span class="badge" style="background:${getColor(a.severity)};color:#000">${esc(a.severity)}</span>
          <div class="small text-secondary">${esc(a.location)} | ${esc(a.description)}</div>
        </div>`).join('')
    : `<div class="small text-success">No active disaster alerts within 250 km of ${esc(d.place)}.</div>`;

  document.getElementById('trip-result').innerHTML = `
    <h5 class="mb-2">${esc(d.place)}</h5>
    <h6 class="text-uppercase text-secondary mt-3">Daily Forecast</h6>
    ${forecastHtml}
    <h6 class="text-uppercase text-secondary mt-3">Disaster Alerts Nearby</h6>
    ${alertsHtml}
    <h6 class="text-uppercase text-secondary mt-3">Gemma Trip Plan</h6>
    <div class="p-3 rounded" style="background:#0f172a;border:1px solid #334155;white-space:pre-wrap">${esc(d.advice || d.aiError)}</div>
  `;
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('Service worker registration failed:', err);
    });
  });
}