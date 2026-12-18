const express = require('express');
const { getStore, newRecipeId } = require('../services/store');
const { requireLogin } = require('../services/auth');

const router = express.Router();

// Wrap async handlers so storage errors become a JSON 500 instead of a hung request.
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error(`${req.method} ${req.originalUrl} failed:`, err.message);
    res.status(500).json({ error: err.message || 'Something went wrong' });
  }
};

// GET /api/recipes
router.get(
  '/',
  requireLogin,
  handle(async (req, res) => {
    res.json(await getStore().listRecipes());
  })
);

// GET /api/recipes/:id — open to anyone with the link, so shared recipes work without
// a login. Everything else here needs one.
router.get(
  '/:id',
  handle(async (req, res) => {
    const recipe = await getStore().getRecipe(req.params.id);
    if (!recipe) return res.status(404).json({ error: 'Recipe not found' });
    res.json(recipe);
  })
);

// POST /api/recipes
router.post(
  '/',
  requireLogin,
  handle(async (req, res) => {
    const now = new Date().toISOString();
    const { imageCandidates: _drop, id: _id, ...body } = req.body || {};
    const recipe = {
      ...body,
      id: newRecipeId(),
      isFavorite: false,
      rating: null,
      lastCooked: null,
      createdAt: now,
      updatedAt: now,
    };
    res.status(201).json(await getStore().createRecipe(recipe));
  })
);

// PUT /api/recipes/:id
router.put(
  '/:id',
  requireLogin,
  handle(async (req, res) => {
    const { imageCandidates: _ic, id: _id, createdAt: _c, ...patch } = req.body || {};
    const updated = await getStore().updateRecipe(req.params.id, {
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    if (!updated) return res.status(404).json({ error: 'Recipe not found' });
    res.json(updated);
  })
);

// DELETE /api/recipes/:id
router.delete(
  '/:id',
  requireLogin,
  handle(async (req, res) => {
    const deleted = await getStore().deleteRecipe(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Recipe not found' });
    res.json({ ok: true });
  })
);

module.exports = router;
