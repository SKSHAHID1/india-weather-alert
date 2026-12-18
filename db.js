const mongoose = require('mongoose');

async function connectDB() {
  try {
    const mongoUri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/india_weather_alert';
    await mongoose.connect(mongoUri);
    console.log('Connected to MongoDB');
  } catch (err) {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1);
  }
}

// 1. Live & Simulated Disaster Alerts
const alertSchema = new mongoose.Schema({
  source: { type: String, required: true },
  type: { type: String, required: true },
  severity: { type: String, required: true },
  title: { type: String, required: true },
  location: { type: String, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  radiusKm: { type: Number, required: true },
  description: { type: String, required: true },
  updatedAt: { type: Date, default: Date.now }
});

// 2. Registered Users
const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, unique: true, required: true },
  passwordHash: { type: String, required: true },
  role: { type: String, default: 'user' },
  homeLat: Number,
  homeLng: Number
});

// 3. Crowdsourced Incident Reports
const communityReportSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  type: { type: String, required: true },
  description: { type: String, required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  status: { type: String, default: 'pending' },
  createdAt: { type: Date, default: Date.now }
});

const Alert = mongoose.model('Alert', alertSchema);
const User = mongoose.model('User', userSchema);
const CommunityReport = mongoose.model('CommunityReport', communityReportSchema);

module.exports = { connectDB, Alert, User, CommunityReport };