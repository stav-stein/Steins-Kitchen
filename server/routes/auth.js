const express = require('express');
const {
  authMode,
  isSignedIn,
  startSession,
  endSession,
  checkPassword,
  MISCONFIGURED,
} = require('../services/auth');

const router = express.Router();

// Slows down password guessing. Counts are per server instance, so on Vercel this is
// only a first barrier; the long password is the real protection.
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const failures = new Map();

function recentFailures(ip) {
  const now = Date.now();
  for (const [key, entry] of failures) if (entry.resetAt <= now) failures.delete(key);
  return failures.get(ip)?.count || 0;
}

function recordFailure(ip) {
  const entry = failures.get(ip) || { count: 0, resetAt: Date.now() + WINDOW_MS };
  entry.count += 1;
  failures.set(ip, entry);
}

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

// GET /api/auth: is a login needed, and is this browser signed in?
router.get('/', (req, res) => {
  const mode = authMode();
  const signedIn = isSignedIn(req);
  if (signedIn && mode === 'on') startSession(res); // regular visitors stay signed in
  res.json({ required: mode !== 'off', signedIn });
});

// POST /api/auth/login
router.post('/login', (req, res) => {
  if (authMode() === 'misconfigured') return res.status(503).json(MISCONFIGURED);
  if (authMode() === 'off') return res.json({ ok: true });

  // Vercel sets x-real-ip itself, so a visitor can't fake it there.
  const ip = (process.env.VERCEL && req.headers['x-real-ip']) || req.ip;
  if (recentFailures(ip) >= MAX_FAILURES) {
    return res
      .status(429)
      .json({ code: 'too_many_attempts', error: 'Too many attempts. Try again in 15 minutes.' });
  }
  if (!checkPassword(req.body?.password ?? '')) {
    recordFailure(ip);
    return res.status(401).json({ code: 'wrong_password', error: 'Wrong password.' });
  }
  failures.delete(ip);
  startSession(res);
  return res.json({ ok: true });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  endSession(res);
  res.json({ ok: true });
});

module.exports = router;
