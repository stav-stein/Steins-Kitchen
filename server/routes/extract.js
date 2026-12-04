const express = require('express');
const multer = require('multer');
const { extractRecipe } = require('../services/claudeClient');
const { getStore } = require('../services/store');
const { extractFromUrl, isInstagramUrl } = require('../services/urlExtractor');
const { readInstagramPost, instagramPostText, linksInCaption } = require('../services/instagram');

const router = express.Router();

const MAX_IMAGE_FILES = 15;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_IMAGE_FILES }, // 15MB per file
  fileFilter: (_, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error('Only image files are allowed'));
  },
});

// POST /api/extract/url
router.post('/url', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || !url.trim()) {
      return res.status(400).json({ error: 'URL is required' });
    }

    // Basic URL validation
    try { new URL(url); } catch {
      return res.status(400).json({ error: 'Invalid URL format' });
    }

    console.log(`Extracting from URL: ${url}`);
    let recipe;
    let imageUrl;
    let imageCandidates;
    if (isInstagramUrl(url)) {
      let post;
      try {
        post = await readInstagramPost(url);
      } catch (err) {
        console.log(`Instagram read failed: ${err.message}`);
        return res.status(422).json({
          code: 'instagram_blocked',
          error: "Couldn't open that Instagram post. A screenshot of the caption works instead.",
        });
      }
      try {
        recipe = await extractRecipe(instagramPostText(url, post));
      } catch (err) {
        // The caption may only point elsewhere ("full recipe on my site"): follow that link.
        const links = linksInCaption([post.caption, ...post.comments].join('\n'));
        if (links.length === 0) {
          console.log(`Instagram post has no recipe (via ${post.via}): ${err.message}`);
          return res.status(422).json({
            code: 'instagram_no_recipe',
            error:
              "That post's caption doesn't include the recipe (it may only be spoken in the video). A screenshot of the recipe works instead.",
          });
        }
        let lastError = err;
        for (const link of links) {
          try {
            console.log(`Instagram caption had no recipe; trying its link: ${link}`);
            const page = await extractFromUrl(link);
            recipe = await extractRecipe(
              `${instagramPostText(url, post)}\n\n[Linked recipe page: ${link}]\n${page.text}`
            );
            ({ imageUrl, imageCandidates } = page);
            break;
          } catch (linkErr) {
            lastError = linkErr;
          }
        }
        if (!recipe) throw lastError;
      }
      // Instagram image links expire, so don't offer them as a cover photo.
      if (!imageCandidates) imageCandidates = [];
    } else {
      const page = await extractFromUrl(url);
      recipe = await extractRecipe(`Source URL: ${url}\n\n${page.text}`);
      ({ imageUrl, imageCandidates } = page);
    }
    recipe.sourceUrl = url;
    const scraped = imageUrl && String(imageUrl).trim();
    const fromModel = recipe.imageUrl && String(recipe.imageUrl).trim();
    if (scraped && !fromModel) recipe.imageUrl = scraped;
    recipe.imageCandidates = Array.isArray(imageCandidates) ? imageCandidates : [];

    res.json(recipe);
  } catch (err) {
    console.error('URL extraction error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to extract recipe from URL' });
  }
});

const MAX_PASTED_TEXT_CHARS = 100000;

// POST /api/extract/text — recipe text pasted by the user (WhatsApp, email, notes, a blocked site)
router.post('/text', async (req, res) => {
  try {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (text.length < 20) {
      return res.status(400).json({ error: 'Paste the recipe text (at least a few lines).' });
    }
    if (text.length > MAX_PASTED_TEXT_CHARS) {
      return res.status(400).json({ error: 'That text is too long. Paste just the recipe part.' });
    }
    let sourceUrl = '';
    if (typeof req.body?.sourceUrl === 'string' && req.body.sourceUrl.trim()) {
      try {
        const u = new URL(req.body.sourceUrl.trim());
        if (u.protocol === 'http:' || u.protocol === 'https:') sourceUrl = u.href;
      } catch {
        // ignore an invalid source link; the text is what matters
      }
    }

    console.log(`Extracting from pasted text (${text.length} chars)`);
    const recipe = await extractRecipe(sourceUrl ? `Source URL: ${sourceUrl}\n\n${text}` : text);
    if (sourceUrl) recipe.sourceUrl = sourceUrl;
    res.json(recipe);
  } catch (err) {
    console.error('Text extraction error:', err.message);
    res.status(500).json({ error: err.message || 'Failed to extract recipe from text' });
  }
});

// POST /api/extract/image — field name "images" (multiple) or legacy "image" (single)
router.post(
  '/image',
  (req, res, next) => {
    upload.fields([
      { name: 'images', maxCount: MAX_IMAGE_FILES },
      { name: 'image', maxCount: 1 },
    ])(req, res, (err) => {
      if (err) return res.status(400).json({ error: err.message || 'Upload failed' });
      next();
    });
  },
  async (req, res) => {
    try {
      const fromMulti = req.files?.images || [];
      const fromLegacy = req.files?.image || [];
      const files = [...fromMulti, ...fromLegacy].filter(Boolean);
      if (files.length === 0) {
        return res.status(400).json({ error: 'At least one image file is required' });
      }

      const imagePayload = files.map((f) => ({
        base64: f.buffer.toString('base64'),
        mediaType: f.mimetype,
      }));

      console.log(
        `Extracting from ${files.length} image(s): ${files.map((f) => f.originalname).join(', ')}`
      );

      const recipe = await extractRecipe(null, imagePayload);

      const first = files[0];
      recipe.imageUrl = await getStore().saveImage(first.buffer, {
        originalName: first.originalname,
        mimeType: first.mimetype,
      });

      res.json(recipe);
    } catch (err) {
      console.error('Image extraction error:', err.message);
      res.status(500).json({ error: err.message || 'Failed to extract recipe from image' });
    }
  }
);

module.exports = router;
