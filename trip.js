const { Alert } = require('./db');
const { getSachetAlerts } = require('./sachet');  

// ===== MODEL SETTINGS =====
// 'ollama' = your local Gemma, 'gemini' = Gemini API
const LLM_PROVIDER = process.env.LLM_PROVIDER || 'ollama';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://127.0.0.1:11434/api/generate';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'gemma4:e4b';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.0-flash';

const GRID_STEP = 3;

function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Sends a prompt to Gemma (Ollama) or Gemini and returns the text reply
async function askLLM(prompt) {
  if (LLM_PROVIDER === 'gemini') {
    if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not set');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || 'Gemini request failed');
    return j.candidates?.[0]?.content?.parts?.[0]?.text || null;
  }

  const r = await fetch(OLLAMA_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL, prompt, stream: false })
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Ollama request failed');
  return j.response || null;
}

// Cached temperature grid over India for the heat map
let gridCache = { at: 0, data: [] };

module.exports = function registerTripRoutes(app) {
  // Temperature grid for the heat map
  app.get('/api/weather-grid', async (req, res) => {
    try {
      if (Date.now() - gridCache.at > 30 * 60 * 1000) {
        const pts = [];
        for (let lat = 8; lat <= 35; lat += GRID_STEP) {
          for (let lng = 68; lng <= 95; lng += GRID_STEP) pts.push({ lat, lng });
        }
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${pts.map((p) => p.lat).join(',')}&longitude=${pts.map((p) => p.lng).join(',')}&current=temperature_2m`;
        const list = await (await fetch(url)).json();
        const arr = Array.isArray(list) ? list : [list];
        gridCache = {
          at: Date.now(),
          data: arr.map((d, i) => d.current && { lat: pts[i].lat, lng: pts[i].lng, temp: d.current.temperature_2m }).filter(Boolean)
        };
      }
      res.json(gridCache.data);
    } catch (err) {
      res.status(500).json({ error: 'Weather grid unavailable' });
    }
  });

  // Trip planning: forecast + nearby alerts + LLM advice
  app.post('/api/trip-plan', async (req, res) => {
    const { destination, from, to } = req.body || {};
    if (!destination || !from || !to || to < from) {
      return res.status(400).json({ error: 'Enter a destination and a valid from/to date.' });
    }

    try {
      // 1. Find the place (India only)
      const geo = await (await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(destination)}&count=1&countryCode=IN`)).json();
      if (!geo.results || geo.results.length === 0) {
        return res.status(404).json({ error: `No Indian place found for "${destination}".` });
      }
      const place = geo.results[0];
      const label = place.admin1 ? `${place.name}, ${place.admin1}` : place.name;

      // 2. Daily forecast for the trip dates
      const wx = await (await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&start_date=${from}&end_date=${to}&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,wind_speed_10m_max&timezone=Asia%2FKolkata`)).json();
      const d = wx.daily || {};
      const forecast = (d.time || []).map((date, i) => ({
        date,
        tmax: d.temperature_2m_max[i],
        tmin: d.temperature_2m_min[i],
        rain: d.precipitation_sum[i],
        wind: d.wind_speed_10m_max[i]
      }));

      // 3. Disaster alerts already stored in MongoDB, within 250 km
            const stored = await Alert.find().lean();
      const alerts = [...getSachetAlerts(), ...stored].filter(
        (a) => distanceKm(place.latitude, place.longitude, a.lat, a.lng) <= 250
      );

      // 4. Ask the LLM
      const prompt = `You are a travel safety assistant for India. Plan a trip to ${label} from ${from} to ${to}.
Daily weather forecast (JSON): ${JSON.stringify(forecast)}
Active disaster alerts within 250 km (JSON): ${JSON.stringify(alerts.map((a) => ({ type: a.type, severity: a.severity, location: a.location, description: a.description })))}
Use only this data. Give: 1) a short day-wise plan, 2) risk level (Low/Medium/High) with reason, 3) packing and safety tips, 4) emergency numbers 112 and 1078.
If there are no alerts or no forecast, say so.`;

      let advice = null;
      let aiError = null;
      try {
        advice = await askLLM(prompt);
      } catch (err) {
        aiError = `${LLM_PROVIDER === 'gemini' ? 'Gemini' : 'Gemma (Ollama)'} error: ${err.message}`;
      }

      res.json({
        place: label,
        forecast,
        forecastNote: wx.reason || null,
        alerts,
        advice,
        aiError
      });
    } catch (err) {
      res.status(500).json({ error: 'Trip planning failed: ' + err.message });
    }
  });
};