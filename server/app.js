// The Express app: API routes plus the built client. index.js runs it as a normal
// server (local, Docker); on Vercel it is the "api" service (see vercel.json).
const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');

const extractRoutes = require('./routes/extract');
const recipesRoutes = require('./routes/recipes');
const uploadRoutes = require('./routes/upload');
const authRoutes = require('./routes/auth');
const { requireLogin } = require('./services/auth');

const app = express();

const { getStore, UPLOADS_DIR } = require('./services/store');

app.use(cors());
app.use(express.json({ limit: '10mb' }));
// Images saved before the move to Supabase, and all images in local development.
if (fs.existsSync(UPLOADS_DIR)) app.use('/uploads', express.static(UPLOADS_DIR));

app.use('/api/auth', authRoutes);
app.use('/api/extract', requireLogin, extractRoutes);
app.use('/api/recipes', recipesRoutes);
app.use('/api/upload', requireLogin, uploadRoutes);

// Free Supabase projects pause after about a week without activity. A scheduled job
// (Vercel cron, see vercel.json) or the long-running server calls this once a day.
app.get('/api/heartbeat', async (req, res) => {
  try {
    const store = getStore();
    if (store.ping) await store.ping();
    res.json({ ok: true, storage: store.kind });
  } catch (err) {
    console.error('[heartbeat] Supabase check failed:', err.message);
    res.status(500).json({ ok: false, error: err.message });
  }
});

const clientDist = path.join(__dirname, '../client/dist');
const clientIndex = path.join(clientDist, 'index.html');
if (fs.existsSync(clientIndex)) {
  app.use(express.static(clientDist, { index: false }));
  app.get('*', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(clientIndex, (err) => next(err));
  });
}

module.exports = app;
