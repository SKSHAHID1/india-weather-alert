require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const cron = require('node-cron');
const { connectDB, Alert } = require('./db');
const { getSachetAlerts, refreshSachet } = require('./sachet');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Indian cities to monitor in real time
// All 28 Indian State Capitals + Major Union Territories
const monitoredCities = [
  { name: 'Kolkata, West Bengal', lat: 22.5726, lng: 88.3639 },
  { name: 'Mumbai, Maharashtra', lat: 19.0760, lng: 72.8777 },
  { name: 'New Delhi, Delhi', lat: 28.6139, lng: 77.2090 },
  { name: 'Chennai, Tamil Nadu', lat: 13.0827, lng: 80.2707 },
  { name: 'Bengaluru, Karnataka', lat: 12.9716, lng: 77.5946 },
  { name: 'Hyderabad, Telangana', lat: 17.3850, lng: 78.4867 },
  { name: 'Bhubaneswar, Odisha', lat: 20.2961, lng: 85.8245 },
  { name: 'Guwahati, Assam', lat: 26.1445, lng: 91.7362 },
  { name: 'Patna, Bihar', lat: 25.5941, lng: 85.1376 },
  { name: 'Lucknow, Uttar Pradesh', lat: 26.8467, lng: 80.9462 },
  { name: 'Jaipur, Rajasthan', lat: 26.9124, lng: 75.7873 },
  { name: 'Gandhinagar, Gujarat', lat: 23.2156, lng: 72.6369 },
  { name: 'Bhopal, Madhya Pradesh', lat: 23.2599, lng: 77.4126 },
  { name: 'Chandigarh, Punjab & Haryana', lat: 30.7333, lng: 76.7794 },
  { name: 'Thiruvananthapuram, Kerala', lat: 8.5241, lng: 76.9366 },
  { name: 'Amaravati, Andhra Pradesh', lat: 16.5062, lng: 80.6480 },
  { name: 'Ranchi, Jharkhand', lat: 23.3441, lng: 85.3096 },
  { name: 'Raipur, Chhattisgarh', lat: 21.2514, lng: 81.6296 },
  { name: 'Dehradun, Uttarakhand', lat: 30.3165, lng: 78.0322 },
  { name: 'Shimla, Himachal Pradesh', lat: 31.1048, lng: 77.1734 },
  { name: 'Panaji, Goa', lat: 15.4909, lng: 73.8278 },
  { name: 'Srinagar, Jammu & Kashmir', lat: 34.0837, lng: 74.7973 },
  { name: 'Leh, Ladakh', lat: 34.1526, lng: 77.5771 },
  { name: 'Gangtok, Sikkim', lat: 27.3389, lng: 88.6065 },
  { name: 'Shillong, Meghalaya', lat: 25.5788, lng: 91.8933 },
  { name: 'Imphal, Manipur', lat: 24.8170, lng: 93.9368 },
  { name: 'Aizawl, Mizoram', lat: 23.7271, lng: 92.7176 },
  { name: 'Kohima, Nagaland', lat: 25.6751, lng: 94.1086 },
  { name: 'Agartala, Tripura', lat: 23.8315, lng: 91.2868 },
  { name: 'Itanagar, Arunachal Pradesh', lat: 27.0844, lng: 93.6053 },
  { name: 'Port Blair, Andaman & Nicobar', lat: 11.6234, lng: 92.7265 }
];

// Fetch live weather from Open-Meteo and store in MongoDB
async function fetchLiveWeatherAlerts() {
  console.log('Fetching live weather data from Open-Meteo...');

  try {
    const freshAlerts = [];

    for (const city of monitoredCities) {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lng}&current=temperature_2m,wind_speed_10m,rain`;
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Open-Meteo returned HTTP ${response.status}`);
      const data = await response.json();

      if (!data.current) continue;

      const temp = data.current.temperature_2m;
      const wind = data.current.wind_speed_10m;
      const rain = data.current.rain;

      let type = 'Normal Weather';
      let severity = 'Green';
      let title = `Normal: ${temp}°C`;
      let radiusKm = 35;

      // RED = Danger
      if (wind >= 60) {
        type = 'Cyclone / High Wind';
        severity = 'Red';
        title = `Danger: Severe Wind (${wind} km/h)`;
        radiusKm = 90;
      } else if (rain >= 15) {
        type = 'Heavy Storm / Flood Risk';
        severity = 'Red';
        title = `Danger: Heavy Rain (${rain} mm)`;
        radiusKm = 75;
      } else if (temp >= 42) {
        type = 'Extreme Heatwave';
        severity = 'Red';
        title = `Danger: Extreme Heat (${temp}°C)`;
        radiusKm = 70;
      }
      // YELLOW = Slight Warning
      else if (wind >= 30 || rain >= 3 || temp >= 36 || temp <= 8) {
        type = 'Weather Advisory';
        severity = 'Yellow';
        title = `Advisory: ${temp}°C | Wind ${wind} km/h`;
        radiusKm = 50;
      }

      freshAlerts.push({
        source: 'Open-Meteo',
        type,
        severity,
        title,
        location: city.name,
        lat: city.lat,
        lng: city.lng,
        radiusKm,
        description: `Temp: ${temp}°C | Wind: ${wind} km/h | Rain: ${rain} mm (Live Open-Meteo)`
      });
    }

    // Clear previous Open-Meteo entries and save fresh ones
    await Alert.deleteMany({ source: 'Open-Meteo' });
    await Alert.insertMany(freshAlerts);

    console.log('MongoDB updated with live Open-Meteo data.');
  } catch (err) {
    console.error('Error fetching Open-Meteo data:', err.message);
  }
}

// Fetch real-world cyclones, floods, earthquakes & wildfires from GDACS
async function fetchGDACSAlerts() {
  console.log('Fetching live disaster feed from GDACS...');

  try {
    const today = new Date();
    const past30Days = new Date();
    past30Days.setDate(today.getDate() - 30);

    const toDate = today.toISOString().split('T')[0];
    const fromDate = past30Days.toISOString().split('T')[0];

    const url = `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC;FL;EQ;WF&fromdate=${fromDate}&todate=${toDate}&alertlevel=red;orange;green`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`GDACS returned HTTP ${response.status}`);
    const data = await response.json();

    if (!data.features) return;

    const typeMap = {
      TC: 'Cyclone',
      FL: 'Flood',
      EQ: 'Earthquake',
      WF: 'Wildfire'
    };

    const gdacsAlerts = [];

    for (const feature of data.features) {
      if (!feature.geometry || !feature.geometry.coordinates) continue;

      const [lng, lat] = feature.geometry.coordinates;

      // Filter to India & surrounding South Asia bounding box
      if (lat < 5 || lat > 38 || lng < 65 || lng > 100) continue;

      const props = feature.properties;
      const alertLevel = props.alertlevel || 'Green';
      const severity = alertLevel === 'Red' ? 'Red' : alertLevel === 'Orange' ? 'Yellow' : 'Green';
      
      gdacsAlerts.push({
        source: 'GDACS',
        type: typeMap[props.eventtype] || 'Disaster',
        severity,
        title: props.name || `${typeMap[props.eventtype]} Alert`,
        location: props.country || 'India / South Asia Region',
        lat,
        lng,
        radiusKm: props.eventtype === 'TC' ? 150 : 75,
        description: `${props.description || 'Active GDACS event.'} (Source: GDACS)`
      });
    }

    await Alert.deleteMany({ source: 'GDACS' });
    if (gdacsAlerts.length > 0) {
      await Alert.insertMany(gdacsAlerts);
    }

    console.log(`GDACS synced: ${gdacsAlerts.length} regional events saved.`);
  } catch (err) {
    console.error('Error fetching GDACS data:', err.message);
  }
}
// Trigger a simulated disaster alert (Admin Drill Mode)
app.post('/api/alerts/drill', async (req, res) => {
  try {
    const { type, severity, title, location, lat, lng, radiusKm, description } = req.body;
    const latitude = Number(lat);
    const longitude = Number(lng);
    const radius = Number(radiusKm);

    if (!type || !severity || !title || !location || !description ||
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180 ||
      !Number.isFinite(radius) || radius <= 0) {
      return res.status(400).json({ error: 'Provide valid drill alert fields and coordinates.' });
    }

    const drillAlert = await Alert.create({
      source: 'Admin-Drill',
      type,
      severity,
      title,
      location,
      lat: latitude,
      lng: longitude,
      radiusKm: radius,
      description: `[SIMULATION] ${description}`
    });

    res.status(201).json(drillAlert);
  } catch (err) {
    res.status(400).json({ error: 'Failed to create drill alert' });
  }
});

// Clear all simulated drill alerts
app.delete('/api/alerts/drill', async (req, res) => {
  try {
    await Alert.deleteMany({ source: 'Admin-Drill' });
    res.json({ message: 'All drill alerts cleared' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to clear drill alerts' });
  }
});

// Endpoint: Read alerts from MongoDB
app.get('/api/alerts', async (req, res) => {
  try {
    const stored = await Alert.find().sort({ updatedAt: -1 }).lean();
    // SACHET alerts come from the cache, so this never waits on the NDMA site
    res.json([...getSachetAlerts(), ...stored]);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load alerts from database' });
  }
});

require('./trip')(app);

// Start MongoDB connection, fetch data, and start server once
connectDB().then(() => {
  fetchLiveWeatherAlerts();
  fetchGDACSAlerts();
  refreshSachet();

  cron.schedule('*/15 * * * *', () => {
    fetchLiveWeatherAlerts();
    fetchGDACSAlerts();
  });
  cron.schedule('*/10 * * * *', () => refreshSachet());

  const server = app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${PORT} is already in use. Set PORT to a free port and restart.`);
    } else {
      console.error('Server failed to start:', err.message);
    }
    process.exit(1);
  });
});