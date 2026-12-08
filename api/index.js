// Vercel entry point: every /api/* request (except /api/ytdlp) is rewritten here and
// handled by the same Express app the local server uses. See vercel.json.
module.exports = require('../server/app');
