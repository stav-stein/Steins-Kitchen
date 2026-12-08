// Reading Instagram posts and reels.
//
// Instagram shows servers a login page, so a plain fetch of a post rarely works. This
// tries, in order:
//   1. The public embed page (fast, free; sometimes carries the caption).
//   2. yt-dlp (free; follows Instagram's changes, uses a browser-like connection).
//   3. Apify's Instagram scraper, only when APIFY_TOKEN is set (paid per post, has a
//      monthly free credit, works when Instagram blocks the server).
// Each step returns the caption and, when it has them, the author's own comments
// (creators often post the recipe as a comment).

const { execFile } = require('child_process');
const {
  extractFromUrl,
  instagramEmbedUrl,
  describeInstagramPage,
} = require('./urlExtractor');

const YTDLP_BIN = process.env.YTDLP_PATH || 'yt-dlp';
const YTDLP_TIMEOUT_MS = 60000;
const APIFY_TIMEOUT_MS = 120000;
const APIFY_ACTOR = 'apify~instagram-scraper';

const INSTAGRAM_POST_PATH = /^\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/i;

/** The canonical https://www.instagram.com/p/<code>/ link, without tracking params. */
function canonicalInstagramUrl(url) {
  try {
    const u = new URL(url);
    const match = INSTAGRAM_POST_PATH.exec(u.pathname);
    if (!match) return null;
    const kind = /\/(reel|reels)\//i.test(u.pathname) ? 'reel' : 'p';
    return `https://www.instagram.com/${kind}/${match[1]}/`;
  } catch {
    return null;
  }
}

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// ---------------------------------------------------------------------------
// 1. Embed page
// ---------------------------------------------------------------------------

async function fromEmbedPage(url) {
  const embedUrl = instagramEmbedUrl(url);
  if (!embedUrl) throw new Error('not a post link');
  const page = await extractFromUrl(embedUrl);
  if (!page.instagramCaption) {
    throw new Error(`no caption on embed page (${describeInstagramPage(page.html)})`);
  }
  return { caption: page.instagramCaption, comments: [], author: '' };
}

// ---------------------------------------------------------------------------
// 2. yt-dlp
// ---------------------------------------------------------------------------

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile(
      YTDLP_BIN,
      args,
      { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const reason =
            err.code === 'ENOENT'
              ? 'yt-dlp is not installed'
              : (cleanText(String(stderr || '')).split('\n').filter(Boolean).pop() || err.message).slice(0, 300);
          reject(new Error(reason));
        } else {
          resolve(stdout);
        }
      }
    );
  });
}

/** Pull caption and the author's comments out of yt-dlp's JSON (a post or a carousel). */
function postFromYtDlpInfo(info) {
  const entries = Array.isArray(info.entries) ? info.entries.filter(Boolean) : [];
  const caption =
    cleanText(info.description) ||
    entries.map((e) => cleanText(e.description)).find(Boolean) ||
    '';
  const author = cleanText(info.channel);
  const allComments = [
    ...(Array.isArray(info.comments) ? info.comments : []),
    ...entries.flatMap((e) => (Array.isArray(e.comments) ? e.comments : [])),
  ];
  const comments = allComments
    .filter((c) => c && cleanText(c.text) && author && c.author === author)
    .map((c) => cleanText(c.text));
  return { caption, comments: [...new Set(comments)], author };
}

/** Where the yt-dlp Python function lives when the app runs on Vercel. */
function ytDlpServiceUrl() {
  if (process.env.YTDLP_SERVICE_URL) return process.env.YTDLP_SERVICE_URL;
  if (!process.env.VERCEL) return null;
  // The production domain, not the per-deployment URL, which Vercel protects with a login.
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  return host ? `https://${host}/api/ytdlp` : null;
}

/** Shared with api/ytdlp.py: proves the request comes from this app's own server. */
function ytDlpInternalKey() {
  const secret = (process.env.ANTHROPIC_API_KEY || '').trim();
  return require('crypto').createHash('sha256').update(`steins-kitchen-ytdlp:${secret}`).digest('hex');
}

async function infoFromYtDlpService(serviceUrl, url) {
  const response = await fetch(serviceUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Internal-Key': ytDlpInternalKey() },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(YTDLP_TIMEOUT_MS),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `yt-dlp service HTTP ${response.status}`);
  return body;
}

async function fromYtDlp(url) {
  const serviceUrl = ytDlpServiceUrl();
  if (serviceUrl) {
    const post = postFromYtDlpInfo(await infoFromYtDlpService(serviceUrl, url));
    if (!post.caption && post.comments.length === 0) throw new Error('post has no caption');
    return post;
  }
  const stdout = await runYtDlp([
    '--dump-single-json',
    '--skip-download',
    '--ignore-no-formats-error',
    '--no-warnings',
    '--no-playlist',
    '--impersonate',
    'chrome',
    url,
  ]);
  const info = JSON.parse(stdout);
  const post = postFromYtDlpInfo(info);
  if (!post.caption && post.comments.length === 0) throw new Error('post has no caption');
  return post;
}

/**
 * Keep yt-dlp current: Instagram changes often and yt-dlp releases fixes within days.
 * Runs in the background; a failure only leaves the installed version in place.
 */
function updateYtDlpInBackground() {
  const pip = process.env.YTDLP_PIP;
  if (!pip) return;
  execFile(
    pip,
    ['install', '--quiet', '--upgrade', 'yt-dlp[default,curl-cffi]'],
    { timeout: 5 * 60 * 1000 },
    (err) => {
      if (err) console.log(`[yt-dlp] update failed: ${err.message.split('\n')[0]}`);
      else
        runYtDlp(['--version'])
          .then((v) => console.log(`[yt-dlp] version ${v.trim()}`))
          .catch(() => {});
    }
  );
}

function startYtDlpUpdates() {
  updateYtDlpInBackground();
  setInterval(updateYtDlpInBackground, 24 * 60 * 60 * 1000).unref();
}

// ---------------------------------------------------------------------------
// 3. Apify (optional)
// ---------------------------------------------------------------------------

async function fromApify(url) {
  const token = cleanText(process.env.APIFY_TOKEN);
  if (!token) throw new Error('APIFY_TOKEN not set');
  const endpoint = `https://api.apify.com/v2/acts/${APIFY_ACTOR}/run-sync-get-dataset-items`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      directUrls: [url],
      resultsType: 'posts',
      resultsLimit: 1,
      addParentData: false,
    }),
    signal: AbortSignal.timeout(APIFY_TIMEOUT_MS),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Apify HTTP ${response.status} ${body.slice(0, 200)}`);
  }
  const items = await response.json();
  const item = Array.isArray(items) ? items.find((i) => i && !i.error) : null;
  if (!item) {
    const err = Array.isArray(items) && items[0] && (items[0].errorDescription || items[0].error);
    throw new Error(err ? `Apify: ${err}` : 'Apify returned no post');
  }
  const author = cleanText(item.ownerUsername);
  const comments = (Array.isArray(item.latestComments) ? item.latestComments : [])
    .filter((c) => c && author && c.ownerUsername === author && cleanText(c.text))
    .map((c) => cleanText(c.text));
  const caption = cleanText(item.caption);
  if (!caption && comments.length === 0) throw new Error('Apify: post has no caption');
  return { caption, comments, author };
}

// ---------------------------------------------------------------------------

const STEPS = [
  ['embed page', fromEmbedPage],
  ['yt-dlp', fromYtDlp],
  ['Apify', fromApify],
];

/**
 * Read an Instagram post. Resolves to { caption, comments, author, via } or throws an
 * error listing why each step failed.
 */
async function readInstagramPost(url, { steps = STEPS, log = console.log } = {}) {
  const target = canonicalInstagramUrl(url) || url;
  const failures = [];
  for (const [name, step] of steps) {
    try {
      const post = await step(target);
      log(`Instagram post read via ${name}: ${post.caption.length} chars caption, ${post.comments.length} author comments`);
      return { ...post, via: name };
    } catch (err) {
      failures.push(`${name}: ${err.message}`);
    }
  }
  const error = new Error(`Couldn't read the Instagram post (${failures.join(' | ')})`);
  error.failures = failures;
  throw error;
}

/** The text handed to the recipe extractor. */
function instagramPostText(url, post) {
  const parts = [`Instagram post: ${url}`];
  if (post.author) parts.push(`[Author] @${post.author}`);
  if (post.caption) parts.push(`[Instagram caption]\n${post.caption}`);
  if (post.comments.length) {
    parts.push(`[Comments by the author]\n${post.comments.join('\n---\n')}`);
  }
  return parts.join('\n\n');
}

/** Non-Instagram links in a caption ("full recipe on my site"), most likely first. */
function linksInCaption(text) {
  const found = String(text || '').match(/https?:\/\/[^\s<>"')\]]+/gi) || [];
  return [...new Set(found)]
    .map((link) => link.replace(/[.,!?]+$/, ''))
    .filter((link) => {
      try {
        const host = new URL(link).hostname.toLowerCase();
        return !/(^|\.)(instagram\.com|instagr\.am|facebook\.com|tiktok\.com|youtube\.com|youtu\.be)$/.test(host);
      } catch {
        return false;
      }
    })
    .slice(0, 2);
}

module.exports = {
  readInstagramPost,
  instagramPostText,
  linksInCaption,
  canonicalInstagramUrl,
  postFromYtDlpInfo,
  startYtDlpUpdates,
  fromYtDlp,
  fromApify,
};
