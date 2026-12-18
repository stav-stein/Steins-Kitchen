// One shared family password protects the cookbook.
//
// Logging in sets a signed, HttpOnly cookie. Nothing is stored on the server, so this
// works on Vercel, where each request may reach a different instance.
// Changing APP_PASSWORD signs everyone out.

const crypto = require('crypto');

const COOKIE_NAME = 'sk_session';
const SESSION_DAYS = 90;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;
const MIN_PASSWORD_LENGTH = 12;

const password = () => (process.env.APP_PASSWORD || '').trim();

const isHosted = () =>
  Boolean(
    process.env.VERCEL ||
      process.env.RAILWAY_ENVIRONMENT ||
      process.env.FLY_APP_NAME ||
      process.env.NODE_ENV === 'production'
  );

// 'on': a login is needed. 'off': local development with no password set.
// 'misconfigured': a hosted server without a good password, which stays locked.
function authMode() {
  if (password().length >= MIN_PASSWORD_LENGTH) return 'on';
  if (!password() && !isHosted()) return 'off';
  return 'misconfigured';
}

// The database key is mixed in so that a stolen cookie can't be used to guess the password.
function signingKey() {
  const serverSecret =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.ANTHROPIC_API_KEY ||
    '';
  return crypto.createHmac('sha256', `steins-kitchen-session:${serverSecret}`).update(password()).digest();
}

const sign = (expires) =>
  crypto.createHmac('sha256', signingKey()).update(String(expires)).digest('base64url');

function safeEqual(a, b) {
  const hash = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

function readCookie(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE_NAME) return value.join('=');
  }
  return '';
}

function hasValidSession(req) {
  const [expires, signature] = readCookie(req).split('.');
  if (!/^\d+$/.test(expires || '') || !signature) return false;
  return safeEqual(signature, sign(expires)) && Number(expires) > Date.now();
}

const isSignedIn = (req) =>
  authMode() === 'off' || (authMode() === 'on' && hasValidSession(req));

const cookieOptions = () => ({ httpOnly: true, secure: isHosted(), sameSite: 'lax', path: '/' });

function startSession(res) {
  const expires = Date.now() + SESSION_MS;
  res.cookie(COOKIE_NAME, `${expires}.${sign(expires)}`, { ...cookieOptions(), maxAge: SESSION_MS });
}

const endSession = (res) => res.clearCookie(COOKIE_NAME, cookieOptions());

const MISCONFIGURED = {
  code: 'auth_not_configured',
  error: `The app is locked: set APP_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters) on the server.`,
};

function requireLogin(req, res, next) {
  if (authMode() === 'misconfigured') return res.status(503).json(MISCONFIGURED);
  if (!isSignedIn(req)) {
    return res.status(401).json({ code: 'login_required', error: 'Please sign in.' });
  }
  return next();
}

module.exports = {
  authMode,
  isSignedIn,
  requireLogin,
  startSession,
  endSession,
  checkPassword: (attempt) => safeEqual(String(attempt).trim(), password()),
  MISCONFIGURED,
};
