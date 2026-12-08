// Recipe and image storage.
//
// With SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) set, recipes
// live in the Supabase `recipes` table and images in the public `recipe-images` bucket
// (see supabase/schema.sql). Without them, everything stays on local disk under
// server/data, which is handy for local development.

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const DATA_DIR = path.join(__dirname, '../data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const DATA_FILE = path.join(DATA_DIR, 'recipes.json');

const RECIPES_TABLE = 'recipes';
const IMAGES_BUCKET = 'recipe-images';

const IMAGE_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
};

function safeImageExt(originalName, mimeType) {
  const ext = path.extname(originalName || '').toLowerCase();
  if (IMAGE_TYPES[ext]) return ext;
  const fromMime = Object.entries(IMAGE_TYPES).find(([, type]) => type === mimeType);
  return fromMime ? fromMime[0] : '.jpg';
}

function newImageName(ext) {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}${ext}`;
}

// ---------------------------------------------------------------------------
// Local disk backend
// ---------------------------------------------------------------------------

function createLocalStore() {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });

  function readAll() {
    if (!fs.existsSync(DATA_FILE)) return [];
    try {
      return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch {
      return [];
    }
  }

  function writeAll(recipes) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(recipes, null, 2));
  }

  return {
    kind: 'local',
    async listRecipes() {
      return readAll();
    },
    async getRecipe(id) {
      return readAll().find((r) => r.id === id) || null;
    },
    async createRecipe(recipe) {
      const recipes = readAll();
      recipes.unshift(recipe);
      writeAll(recipes);
      return recipe;
    },
    async updateRecipe(id, patch) {
      const recipes = readAll();
      const idx = recipes.findIndex((r) => r.id === id);
      if (idx === -1) return null;
      recipes[idx] = { ...recipes[idx], ...patch, id };
      writeAll(recipes);
      return recipes[idx];
    },
    async deleteRecipe(id) {
      const recipes = readAll();
      const filtered = recipes.filter((r) => r.id !== id);
      if (filtered.length === recipes.length) return false;
      writeAll(filtered);
      return true;
    },
    async saveImage(buffer, { originalName, mimeType } = {}) {
      const filename = newImageName(safeImageExt(originalName, mimeType));
      fs.writeFileSync(path.join(UPLOADS_DIR, filename), buffer);
      return `/uploads/${filename}`;
    },
  };
}

// ---------------------------------------------------------------------------
// Supabase backend
// ---------------------------------------------------------------------------

// Rows are { id, created_at, data }, where data is the full recipe object. That keeps
// the recipe shape owned by the app, so adding a field never needs a database change.
function rowToRecipe(row) {
  return { ...row.data, id: row.id };
}

function createSupabaseStore(client) {
  const table = () => client.from(RECIPES_TABLE);

  function check(error, action) {
    if (error) {
      const err = new Error(`Database error while ${action}: ${error.message}`);
      err.cause = error;
      throw err;
    }
  }

  return {
    kind: 'supabase',
    // A tiny query that counts as project activity, so the free tier doesn't pause.
    async ping() {
      const { error } = await table().select('id').limit(1);
      check(error, 'checking the database');
    },
    async listRecipes() {
      const { data, error } = await table()
        .select('id, data')
        .order('created_at', { ascending: false });
      check(error, 'loading recipes');
      return data.map(rowToRecipe);
    },
    async getRecipe(id) {
      const { data, error } = await table().select('id, data').eq('id', id).maybeSingle();
      check(error, 'loading the recipe');
      return data ? rowToRecipe(data) : null;
    },
    async createRecipe(recipe) {
      const { error } = await table().insert({
        id: recipe.id,
        created_at: recipe.createdAt,
        data: recipe,
      });
      check(error, 'saving the recipe');
      return recipe;
    },
    async updateRecipe(id, patch) {
      const existing = await this.getRecipe(id);
      if (!existing) return null;
      const updated = { ...existing, ...patch, id };
      const { error } = await table().update({ data: updated }).eq('id', id);
      check(error, 'updating the recipe');
      return updated;
    },
    async deleteRecipe(id) {
      const { data, error } = await table().delete().eq('id', id).select('id');
      check(error, 'deleting the recipe');
      return data.length > 0;
    },
    async saveImage(buffer, { originalName, mimeType } = {}) {
      const ext = safeImageExt(originalName, mimeType);
      const objectPath = newImageName(ext);
      const { error } = await client.storage.from(IMAGES_BUCKET).upload(objectPath, buffer, {
        contentType: mimeType || IMAGE_TYPES[ext],
        cacheControl: '31536000',
        upsert: false,
      });
      check(error, 'uploading the image');
      return client.storage.from(IMAGES_BUCKET).getPublicUrl(objectPath).data.publicUrl;
    },
  };
}

function supabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return url && key ? { url, key } : null;
}

function createSupabaseClient({ url, key }) {
  const { createClient } = require('@supabase/supabase-js');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

let store;
function getStore() {
  if (!store) {
    const config = supabaseConfig();
    if (!config && process.env.VERCEL) {
      // Vercel's disk is read-only and wiped between requests, so recipes must live in Supabase.
      throw new Error('Storage is not set up: add SUPABASE_URL and SUPABASE_SECRET_KEY in Vercel.');
    }
    store = config ? createSupabaseStore(createSupabaseClient(config)) : createLocalStore();
  }
  return store;
}

module.exports = {
  getStore,
  createLocalStore,
  createSupabaseStore,
  createSupabaseClient,
  supabaseConfig,
  newRecipeId: uuidv4,
  safeImageExt,
  IMAGE_TYPES,
  IMAGES_BUCKET,
  RECIPES_TABLE,
  DATA_DIR,
  DATA_FILE,
  UPLOADS_DIR,
};
