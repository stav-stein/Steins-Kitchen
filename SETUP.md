# Stein's Kitchen — Setup Guide

## Prerequisites
- Node.js 18+
- An Anthropic API key (get one at https://console.anthropic.com)

## 1. Install dependencies
```bash
npm run install:all
```

## 2. Add your API key
Edit the `.env` file in the root:
```
ANTHROPIC_API_KEY=sk-ant-...your-key-here...
PORT=3001
```

## 3. Start the app
```bash
npm run dev
```

This starts:
- **Backend** on http://localhost:3001 (Express + Claude AI)
- **Frontend** on http://localhost:5173 (React + Vite)

Open http://localhost:5173 in your browser.

---

## Storage (Supabase)

Without Supabase settings, recipes and images are saved on local disk in `server/data`
(fine for local development). In production they live in Supabase's free tier:

1. In the Supabase dashboard, open **SQL Editor → New query**, paste
   [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. This creates the
   `recipes` table and the public `recipe-images` bucket.
2. Set these environment variables on the server (and in `.env` locally if you want):
   - `SUPABASE_URL` — `https://<project-ref>.supabase.co`
   - `SUPABASE_SECRET_KEY` — Project Settings → API Keys → secret key (server only)
3. To copy existing recipes and images from `server/data` into Supabase, run once where
   that data lives:
   ```bash
   node server/scripts/migrate-to-supabase.js --dry-run
   node server/scripts/migrate-to-supabase.js
   ```
   It is safe to run again; recipes already in Supabase are skipped.

Free Supabase projects pause after about a week with no activity; open the project in
the dashboard to resume it.

---

## Features

### Add a Recipe
- **From URL** — paste any recipe link (food blogs, NYT Cooking, AllRecipes, Instagram, TikTok...)
- **From Image** — upload a photo of a cookbook page or recipe card
- **Manual** — type it in yourself

### Cookbook
- Search by title, ingredients, or tags
- Filter by Favorites or Recently Added
- Browse by category (Dinner, Breakfast, Desserts...)

### Recipe Detail
- Full ingredients & step-by-step instructions
- Mark as Cooked (tracks history)
- Share via native share sheet or copy to clipboard
- Edit or delete

### Hebrew / RTL Support
Click the **עב / EN** button in the top-right header to switch between English and Hebrew. The entire layout flips to RTL when in Hebrew mode.

---

## Folder Structure
```
├── server/          Express API (recipe storage + Claude extraction)
│   ├── routes/      API routes (/api/recipes, /api/extract)
│   ├── services/    Claude client + URL scraper
│   └── data/        recipes.json (local storage) + uploads/
└── client/          React + Vite frontend
    └── src/
        ├── pages/   Discover, Cookbook, AddRecipe, RecipeDetail
        ├── components/
        ├── store/   Zustand state
        ├── api/     Fetch wrappers
        └── i18n/    English + Hebrew translations
```
