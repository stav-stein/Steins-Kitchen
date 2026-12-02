const cheerio = require('cheerio');

const CONTENT_SELECTORS = [
  '[itemtype*="schema.org/Recipe"]',
  '.tasty-recipes',
  '.wprm-recipe-container',
  '.recipe-card',
  '.recipe-content',
  '.recipe',
  'article',
  'main',
  '.post-content',
  '.entry-content',
  '.content',
];

function resolveToAbsolute(href, baseUrl) {
  if (!href || typeof href !== 'string') return null;
  const t = href.trim();
  if (!t || t.startsWith('data:')) return null;
  try {
    return new URL(t, baseUrl).href;
  } catch {
    return null;
  }
}

function isRecipeType(t) {
  const types = Array.isArray(t) ? t : [t];
  return types.some((x) => typeof x === 'string' && /(^|[:/])Recipe$/i.test(x.trim()));
}

// Search a parsed JSON-LD value (objects, arrays, @graph, mainEntity...) for a Recipe node.
function findRecipeNode(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const r = findRecipeNode(n, depth + 1);
      if (r) return r;
    }
    return null;
  }
  if (isRecipeType(node['@type'])) return node;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const r = findRecipeNode(node[key], depth + 1);
    if (r) return r;
  }
  return null;
}

function findJsonLdRecipe($) {
  let jsonLdRecipe = null;
  $('script[type="application/ld+json"]').each((_, el) => {
    if (jsonLdRecipe) return false;
    try {
      const raw = $(el).contents().text();
      if (!raw || !raw.trim()) return undefined;
      // Some sites leave raw newlines/tabs inside strings, which JSON.parse rejects.
      const data = JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '));
      jsonLdRecipe = findRecipeNode(data);
      if (jsonLdRecipe) return false;
    } catch {
      // Ignore malformed JSON-LD
    }
    return undefined;
  });
  return jsonLdRecipe;
}

// Keep only the fields that describe the recipe; reviews, ratings, videos etc. can be
// huge and used to push the instructions past the length limit.
const JSON_LD_RECIPE_FIELDS = [
  'name', 'headline', 'description', 'recipeYield', 'yield', 'prepTime', 'cookTime', 'totalTime',
  'recipeCategory', 'recipeCuisine', 'keywords', 'suitableForDiet', 'recipeIngredient',
  'ingredients', 'recipeInstructions', 'inLanguage', 'tool', 'supply',
];

function slimJsonLdRecipe(recipe) {
  const out = {};
  for (const key of JSON_LD_RECIPE_FIELDS) {
    if (recipe[key] != null && recipe[key] !== '') out[key] = recipe[key];
  }
  return out;
}

function hasUsableJsonLd(recipe) {
  const ingredients = recipe.recipeIngredient || recipe.ingredients;
  return Array.isArray(ingredients) && ingredients.length > 0 && recipe.recipeInstructions != null;
}

function pickContentImage($, pageUrl) {
  for (const selector of CONTENT_SELECTORS) {
    const img = $(`${selector} img`).first();
    const src = img.attr('src') || img.attr('data-src') || img.attr('data-lazy-src');
    const abs = resolveToAbsolute(src, pageUrl);
    if (abs) return abs;
  }
  const hero = $('article img, main img, .post-content img').first();
  const src = hero.attr('src') || hero.attr('data-src') || hero.attr('data-lazy-src');
  return resolveToAbsolute(src, pageUrl);
}

function walkImageField(node, pageUrl, list, seen) {
  if (!node) return;
  if (typeof node === 'string') {
    const abs = resolveToAbsolute(node, pageUrl);
    if (abs && /^https?:\/\//i.test(abs) && !seen.has(abs)) {
      seen.add(abs);
      list.push(abs);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const n of node) walkImageField(n, pageUrl, list, seen);
    return;
  }
  if (typeof node === 'object') {
    walkImageField(node.url, pageUrl, list, seen);
    walkImageField(node.contentUrl, pageUrl, list, seen);
  }
}

const MAX_PAGE_IMAGE_CANDIDATES = 14;

function collectRecipeImageCandidates(jsonLdRecipe, $, pageUrl) {
  const seen = new Set();
  const list = [];
  if (jsonLdRecipe?.image) {
    walkImageField(jsonLdRecipe.image, pageUrl, list, seen);
  }
  const og = $('meta[property="og:image"]').attr('content');
  walkImageField(og, pageUrl, list, seen);
  const ogUrl = $('meta[property="og:image:url"]').attr('content');
  walkImageField(ogUrl, pageUrl, list, seen);
  const tw =
    $('meta[name="twitter:image"]').attr('content') ||
    $('meta[name="twitter:image:src"]').attr('content');
  walkImageField(tw, pageUrl, list, seen);

  for (const selector of CONTENT_SELECTORS) {
    if (list.length >= MAX_PAGE_IMAGE_CANDIDATES) break;
    $(`${selector} img`).each((_, el) => {
      if (list.length >= MAX_PAGE_IMAGE_CANDIDATES) return false;
      const src = $(el).attr('src') || $(el).attr('data-src') || $(el).attr('data-lazy-src');
      walkImageField(src, pageUrl, list, seen);
      return undefined;
    });
  }

  return list.slice(0, MAX_PAGE_IMAGE_CANDIDATES);
}

const BLOCK_TAGS =
  'p, div, li, ul, ol, br, h1, h2, h3, h4, h5, h6, tr, td, th, section, article, blockquote, figcaption, dt, dd';

// cheerio's .text() glues adjacent elements together ("1 cup flour2 eggs"), so put a
// newline after every block element before reading the text.
function textWithLineBreaks($, el) {
  const clone = $(el).clone();
  clone.find(BLOCK_TAGS).each((_, node) => {
    $(node).append('\n');
  });
  return clone
    .text()
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MAX_PAGE_TEXT_CHARS = 120000;

function buildTextFromPage($, jsonLdRecipe) {
  const parts = [];

  const title =
    $('meta[property="og:title"]').attr('content') || $('title').first().text() || '';
  const description =
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') ||
    '';
  if (title.trim()) parts.push(`[Page title]\n${title.trim()}`);
  // Social posts (Instagram, Facebook, TikTok) often only expose the caption here.
  if (description.trim()) parts.push(`[Page description]\n${description.trim()}`);

  if (jsonLdRecipe) {
    parts.push(`[JSON-LD Recipe Data]\n${JSON.stringify(slimJsonLdRecipe(jsonLdRecipe), null, 1)}`);
  }

  $(
    'script, style, noscript, iframe, svg, nav, footer, aside, form, .ad, .ads, .advertisement, .sidebar, ' +
      '.comments, #comments, .comment-list, .social-share, .newsletter, .popup, .cookie-notice, ' +
      '.related-posts, .author-bio, [aria-label="advertisement"]'
  ).remove();

  let content = '';
  for (const selector of CONTENT_SELECTORS) {
    const el = $(selector).first();
    if (!el.length) continue;
    const text = textWithLineBreaks($, el);
    if (text.length > 300) {
      content = text;
      break;
    }
  }
  if (!content) content = textWithLineBreaks($, $('body'));

  // With good JSON-LD the page text only fills gaps, so a shorter slice is enough.
  const limit = jsonLdRecipe && hasUsableJsonLd(jsonLdRecipe) ? 20000 : MAX_PAGE_TEXT_CHARS;
  if (content) parts.push(`[Page text]\n${content.slice(0, limit)}`);

  return parts.join('\n\n');
}

// Decode using the page's declared charset (some Hebrew sites still use windows-1255).
async function readHtml(response) {
  const buf = Buffer.from(await response.arrayBuffer());
  const fromHeader = /charset=([^;]+)/i.exec(response.headers.get('content-type') || '');
  const head = buf.subarray(0, 4096).toString('latin1');
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head);
  const charset = ((fromHeader && fromHeader[1]) || (fromMeta && fromMeta[1]) || 'utf-8')
    .trim()
    .replace(/["']/g, '')
    .toLowerCase();
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return new TextDecoder('utf-8').decode(buf);
  }
}

const FETCH_TIMEOUT_MS = 20000;

async function extractFromUrl(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'he-IL,he;q=0.9,en-US;q=0.8,en;q=0.7',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    const name = err && typeof err === 'object' ? err.name : '';
    const cause =
      err && typeof err === 'object' && err.cause && typeof err.cause === 'object'
        ? err.cause.message || err.cause.code || ''
        : '';
    if (name === 'AbortError' || String(err.message || '').toLowerCase().includes('timeout')) {
      throw new Error(
        `Timed out loading the page (${Math.round(FETCH_TIMEOUT_MS / 1000)}s). Try again or use “From image” with a screenshot.`
      );
    }
    const detail = cause ? ` ${cause}` : '';
    throw new Error(
      `Could not load the URL.${detail} Check the link and your network, or use “From image” with a screenshot.`
    );
  }

  if ([401, 402, 403, 429, 503].includes(response.status)) {
    throw new Error(
      'That site blocked automated loading (common on some food sites and social links). Try another recipe URL, or use “From image” after opening the recipe in your browser.'
    );
  }

  if (!response.ok) {
    throw new Error(`Failed to fetch URL (HTTP ${response.status})`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('html') && !contentType.includes('xml')) {
    throw new Error(
      'That link is not a web page (it may be a PDF or an image). Save it and use “From image” instead.'
    );
  }

  const html = await readHtml(response);
  const $ = cheerio.load(html);

  const jsonLdRecipe = findJsonLdRecipe($);
  const imageCandidates = collectRecipeImageCandidates(jsonLdRecipe, $, url);
  const imageUrl = imageCandidates[0] || pickContentImage($, url) || null;

  // Read Instagram data before buildTextFromPage strips the scripts out of $.
  const instagramCaption = isInstagramUrl(url) ? instagramCaptionFromHtml(html, $) : null;

  const text = buildTextFromPage($, jsonLdRecipe);

  return { text, imageUrl, imageCandidates, instagramCaption, html };
}

async function extractTextFromUrl(url) {
  const { text } = await extractFromUrl(url);
  return text;
}

const INSTAGRAM_POST_PATH = /^\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([\w-]+)/i;

/**
 * For an Instagram post or reel link, the public "embed" page that sometimes includes
 * the full caption without a login. Returns null for any other link.
 */
function instagramEmbedUrl(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'instagram.com' && host !== 'instagr.am') return null;
  const match = INSTAGRAM_POST_PATH.exec(u.pathname);
  if (!match) return null;
  return `https://www.instagram.com/p/${match[1]}/embed/captioned/`;
}

// Undo one level of JSON string escaping (Instagram nests JSON inside JSON strings).
function unescapeOnce(str) {
  return str.replace(/\\(["\\/])/g, '$1');
}

const CAPTION_PATTERNS = [
  // GraphQL shape: "edge_media_to_caption":{"edges":[{"node":{"text":"..."}}]}
  /"edge_media_to_caption"\s*:\s*\{\s*"edges"\s*:\s*\[\s*\{\s*"node"\s*:\s*\{[^{}]*?"text"\s*:\s*("(?:[^"\\]|\\.)*")/,
  // API shape: "caption":{..."text":"..."}
  /"caption"\s*:\s*\{[^{}]*?"text"\s*:\s*("(?:[^"\\]|\\.)*")/,
  // Plain string: "caption":"..."
  /"caption"\s*:\s*("(?:[^"\\]|\\.){20,}")/,
];

/**
 * Find a post's caption in an Instagram page: the rendered caption block, or the JSON
 * data the page's scripts carry (sometimes escaped once or twice inside other strings).
 */
function instagramCaptionFromHtml(html, $) {
  if ($) {
    const block = $('.Caption').first().clone();
    block.find('.CaptionUsername, .CaptionComments').remove();
    const rendered = block.text().replace(/\s+\n/g, '\n').trim();
    if (rendered.length > 20) return rendered;
  }
  let variant = String(html || '');
  for (let level = 0; level < 3; level += 1) {
    for (const pattern of CAPTION_PATTERNS) {
      const match = pattern.exec(variant);
      if (!match) continue;
      try {
        const text = JSON.parse(match[1]).trim();
        if (text.length > 20) return text;
      } catch {
        // not valid at this escaping level; try the next
      }
    }
    variant = unescapeOnce(variant);
  }
  return null;
}

/** A short, safe summary of an Instagram page for the logs when no caption is found. */
function describeInstagramPage(html) {
  const h = String(html || '');
  const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(h) || [])[1] || '';
  return [
    `${h.length} chars`,
    `title="${title.trim().slice(0, 60)}"`,
    `Caption block: ${/class="Caption"/.test(h) ? 'yes' : 'no'}`,
    `caption data: ${/edge_media_to_caption|\\?"caption\\?"/.test(h) ? 'yes' : 'no'}`,
    `login wall: ${/loginForm|\/accounts\/login/i.test(h) ? 'yes' : 'no'}`,
  ].join(', ');
}

function isInstagramUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'instagr.am' || host === 'instagram.com' || host.endsWith('.instagram.com');
  } catch {
    return false;
  }
}

module.exports = {
  extractFromUrl,
  extractTextFromUrl,
  instagramEmbedUrl,
  isInstagramUrl,
  instagramCaptionFromHtml,
  describeInstagramPage,
};
