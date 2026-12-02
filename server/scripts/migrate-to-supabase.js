#!/usr/bin/env node
// One-time copy of the recipes and images saved on disk (server/data) into Supabase.
//
//   node server/scripts/migrate-to-supabase.js            # copy everything
//   node server/scripts/migrate-to-supabase.js --dry-run  # only report what would happen
//
// Needs SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY), and
// supabase/schema.sql already run. Safe to run again: recipes already in Supabase are
// skipped, and images already uploaded are reused.

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const {
  createSupabaseClient,
  supabaseConfig,
  safeImageExt,
  IMAGE_TYPES,
  IMAGES_BUCKET,
  RECIPES_TABLE,
  DATA_FILE,
  UPLOADS_DIR,
} = require('../services/store');

async function migrate({ client, dataFile = DATA_FILE, uploadsDir = UPLOADS_DIR, dryRun = false, log = console.log }) {
  if (!fs.existsSync(dataFile)) {
    throw new Error(`No recipes file at ${dataFile}. Run this where the old data lives (e.g. on Railway).`);
  }
  const recipes = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  log(`Found ${recipes.length} recipe(s) in ${dataFile}`);

  const { data: existingRows, error: listError } = await client.from(RECIPES_TABLE).select('id');
  if (listError) {
    throw new Error(
      `Can't read the recipes table: ${listError.message}. Did you run supabase/schema.sql in the SQL editor?`
    );
  }
  const existing = new Set(existingRows.map((r) => r.id));

  const uploadedImages = new Map();
  async function moveImage(localUrl) {
    if (uploadedImages.has(localUrl)) return uploadedImages.get(localUrl);
    const filename = path.basename(localUrl);
    const filePath = path.join(uploadsDir, filename);
    if (!fs.existsSync(filePath)) {
      log(`  ! image file missing, keeping old link: ${localUrl}`);
      return localUrl;
    }
    const ext = safeImageExt(filename);
    if (!dryRun) {
      const { error } = await client.storage.from(IMAGES_BUCKET).upload(filename, fs.readFileSync(filePath), {
        contentType: IMAGE_TYPES[ext],
        cacheControl: '31536000',
        upsert: true,
      });
      if (error) throw new Error(`Uploading ${filename} failed: ${error.message}`);
    }
    const publicUrl = client.storage.from(IMAGES_BUCKET).getPublicUrl(filename).data.publicUrl;
    uploadedImages.set(localUrl, publicUrl);
    return publicUrl;
  }

  const summary = { copied: 0, skipped: 0, images: 0, failed: 0 };
  for (const recipe of recipes) {
    const label = recipe.title || recipe.id;
    if (!recipe.id) {
      log(`  ! skipping a recipe without an id: ${label}`);
      summary.failed += 1;
      continue;
    }
    if (existing.has(recipe.id)) {
      summary.skipped += 1;
      continue;
    }
    try {
      const copy = { ...recipe };
      if (typeof copy.imageUrl === 'string' && copy.imageUrl.startsWith('/uploads/')) {
        copy.imageUrl = await moveImage(copy.imageUrl);
        if (copy.imageUrl !== recipe.imageUrl) summary.images += 1;
      }
      if (!dryRun) {
        const { error } = await client.from(RECIPES_TABLE).insert({
          id: copy.id,
          created_at: copy.createdAt || new Date().toISOString(),
          data: copy,
        });
        if (error) throw new Error(error.message);
      }
      summary.copied += 1;
      log(`  ✓ ${label}`);
    } catch (err) {
      summary.failed += 1;
      log(`  ✗ ${label}: ${err.message}`);
    }
  }

  log(
    `${dryRun ? 'Dry run: would copy' : 'Copied'} ${summary.copied} recipe(s) and ${summary.images} image(s); ` +
      `${summary.skipped} already in Supabase; ${summary.failed} failed.`
  );
  return summary;
}

module.exports = { migrate };

if (require.main === module) {
  const config = supabaseConfig();
  if (!config) {
    console.error('Set SUPABASE_URL and SUPABASE_SECRET_KEY first.');
    process.exit(1);
  }
  migrate({ client: createSupabaseClient(config), dryRun: process.argv.includes('--dry-run') })
    .then((summary) => process.exit(summary.failed ? 1 : 0))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
