const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const fs = require('fs');

const extractRoutes = require('./routes/extract');
const recipesRoutes = require('./routes/recipes');
const uploadRoutes = require('./routes/upload');

const app = express();

const portRaw = process.env.PORT;
const parsedPort =
  portRaw != null && String(portRaw).trim() !== '' ? parseInt(String(portRaw), 10) : NaN;
const PORT = Number.isFinite(parsedPort)
  ? parsedPort
  : process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME
    ? 8080
    : 3001;

const { getStore, UPLOADS_DIR } = require('./services/store');
const store = getStore();

app.use(cors());
app.use(express.json({ limit: '10mb' }));
// Images saved before the move to Supabase, and all images in local development.
if (fs.existsSync(UPLOADS_DIR)) app.use('/uploads', express.static(UPLOADS_DIR));

app.use('/api/extract', extractRoutes);
app.use('/api/recipes', recipesRoutes);
app.use('/api/upload', uploadRoutes);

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

// Free Supabase projects pause after about a week without activity. Touch the
// database once a day so the project stays awake while the server is running.
const HEARTBEAT_MS = 24 * 60 * 60 * 1000;
function startHeartbeat(s) {
  const beat = () =>
    s
      .ping()
      .then(() => console.log('[heartbeat] Supabase OK'))
      .catch((err) => console.error('[heartbeat] Supabase check failed:', err.message));
  beat();
  setInterval(beat, HEARTBEAT_MS).unref();
}

const host = process.env.HOST || '0.0.0.0';
const server = app.listen(PORT, host, () => {
  console.log(`🍳 Stein's Kitchen server running on http://${host}:${PORT}`);
  console.log(
    store.kind === 'supabase'
      ? '   Storage: Supabase'
      : '   Storage: local disk (server/data). Set SUPABASE_URL and SUPABASE_SECRET_KEY to use Supabase.'
  );
  if (store.kind === 'supabase') {
    const { migrateOnStartup } = require('./scripts/migrate-to-supabase');
    const { createSupabaseClient, supabaseConfig } = require('./services/store');
    migrateOnStartup({ client: createSupabaseClient(supabaseConfig()) }).catch((err) =>
      console.error('[migration] Failed:', err.message)
    );
    startHeartbeat(store);
  }
  require('./services/instagram').startYtDlpUpdates();
  if (!(process.env.ANTHROPIC_API_KEY || '').trim()) {
    console.warn('⚠️  ANTHROPIC_API_KEY is empty — URL/image recipe extraction will fail.');
  } else {
    const { EXTRACTION_MODEL } = require('./services/claudeClient');
    console.log(`   Extraction model: ${EXTRACTION_MODEL}${process.env.ANTHROPIC_MODEL?.trim() ? '' : ' (default)'}`);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `Port ${PORT} is already in use. Stop the other process (e.g. an old server) or set PORT to another value in .env.`
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});
