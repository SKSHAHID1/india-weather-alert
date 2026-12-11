// SACHET (NDMA) disaster alerts: fetched in the background, cached, and
// normalised into the same shape as the other alerts on the map.
const SACHET_API = 'https://sachet.ndma.gov.in/cap_public_website/FetchAllAlertDetails';
const CACHE_MS = 10 * 60 * 1000;

let cache = { at: 0, data: [] };
let refreshing = null;
const geoCache = new Map();

// Escape text from an outside source so it is shown as plain text on the page
const clean = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// SACHET colours -> the three levels the map already uses
const levelFromColor = (color) => {
  const c = String(color || '').toLowerCase();
  if (c === 'red') return 'Red';
  if (c === 'orange' || c === 'yellow') return 'Yellow';
  return 'Green';
};

const isActive = (a) => {
  if (!a.effective_end_time) return true;
  const end = Date.parse(a.effective_end_time);
  return !Number.isFinite(end) || end > Date.now();
};

// Find coordinates for a place name, India only, cached (failed lookups are retried later)
async function geocode(name) {
  if (geoCache.has(name)) return geoCache.get(name);
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1&countryCode=IN`;
    const j = await (await fetch(url, { signal: AbortSignal.timeout(10000) })).json();
    const point = j.results?.length ? { lat: j.results[0].latitude, lng: j.results[0].longitude } : null;
    geoCache.set(name, point);
    return point;
  } catch {
    return null;
  }
}

// Try the first few place names in "area_description" until one is found
async function locate(areaDescription) {
  const parts = String(areaDescription || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const part of parts.slice(0, 3)) {
    const point = await geocode(part);
    if (point) return point;
  }
  return null;
}

async function refreshSachet() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const res = await fetch(SACHET_API, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) throw new Error(`SACHET returned HTTP ${res.status}`);
      const raw = await res.json();
      const list = Array.isArray(raw) ? raw : (raw.alerts || raw.data || []);

      const alerts = [];
      for (const a of list.filter(isActive)) {
        const point = await locate(a.area_description);
        if (!point) continue; // cannot place it on the map
        alerts.push({
          source: 'SACHET (NDMA)',
          type: clean(a.disaster_type || 'Disaster Alert'),
          severity: levelFromColor(a.severity_color),
          title: clean(`${a.disaster_type || 'Alert'}: ${a.severity || ''}`.trim()),
          location: clean(a.area_description || 'India'),
          lat: point.lat,
          lng: point.lng,
          radiusKm: 60,
          description: `${clean(a.warning_message || 'No warning message')} (Source: SACHET, NDMA)`
        });
      }

      cache = { at: Date.now(), data: alerts };
      console.log(`SACHET synced: ${alerts.length} of ${list.length} alerts placed on the map.`);
    } catch (err) {
      console.error('Error fetching SACHET data:', err.message);
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// Returns cached alerts immediately; starts a refresh if the cache is old
function getSachetAlerts() {
  if (Date.now() - cache.at > CACHE_MS) refreshSachet();
  return cache.data;
}

module.exports = { getSachetAlerts, refreshSachet };