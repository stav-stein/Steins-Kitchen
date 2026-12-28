const Anthropic = require('@anthropic-ai/sdk');

const apiKey = (process.env.ANTHROPIC_API_KEY || '').trim();
const client = new Anthropic({ apiKey });

const DEFAULT_EXTRACTION_MODEL = 'claude-haiku-5-5';

const EXTRACTION_MODEL =
  (process.env.ANTHROPIC_MODEL || '').trim() || DEFAULT_EXTRACTION_MODEL;

// Plenty of room for adaptive thinking plus a long recipe, while staying a
// non-streaming request well under the SDK's HTTP timeout.
const MAX_OUTPUT_TOKENS = 16000;

// Haiku 5.5 has a 1M-token context, so we can send a whole recipe page instead
// of cutting it off before the recipe card (long blog intros were a common cause
// of failed extractions). ~150k characters is roughly 40k tokens.
const MAX_SOURCE_CHARS = 150000;

function mapAnthropicError(err) {
  if (err instanceof Anthropic.AuthenticationError) {
    return new Error(
      'Anthropic API key is missing or invalid. Check ANTHROPIC_API_KEY and restart the server.'
    );
  }
  if (err instanceof Anthropic.NotFoundError) {
    return new Error(
      `Anthropic does not recognize the model "${EXTRACTION_MODEL}". Remove ANTHROPIC_MODEL to use the default (${DEFAULT_EXTRACTION_MODEL}), then restart the server.`
    );
  }
  if (err instanceof Anthropic.RateLimitError) {
    return new Error('Too many extraction requests right now. Wait a minute and try again.');
  }
  if (err instanceof Anthropic.InternalServerError || err instanceof Anthropic.APIConnectionError) {
    return new Error('Claude is temporarily unavailable. Please try again in a moment.');
  }
  if (err instanceof Anthropic.BadRequestError) {
    return new Error(`Claude rejected the request: ${err.message}`);
  }
  return err;
}

const SYSTEM_PROMPT = `You are a recipe extraction assistant for "Stein's Kitchen", a family recipe app.

Extract one complete, usable recipe from the provided content.

Rules:
- Extract ONLY information present in the source. Never invent steps or ingredients.
- Source pages often contain a long story, ads, comments and related recipes. Ignore all of that and use only the recipe itself (often in a "recipe card" near the end of the page).
- If structured recipe data (JSON-LD) is provided, prefer it, and use the page text only to fill gaps.
- Keep the recipe in its original language. Set language to "he" if the recipe is primarily in Hebrew, otherwise "en".
- difficulty: easy = simple, under 30 min; medium = some skill; hard = advanced techniques.
- For ingredients, split properly: "2 cups flour" -> quantity "2", unit "cups", name "flour". Use "" for a missing quantity or unit. Keep section headings (e.g. "For the sauce") out of the ingredient list; mention them in the ingredient note instead.
- Steps: one step per instruction, numbered from 1, without the leading number in the text. When a step uses an ingredient, refer to it by the same name as in the ingredient list (e.g. "olive oil", not "the oil"), so the app can show its amount.
- Times are in minutes; use 0 when the source does not say.
- servings: use the number the source gives. If it gives none, estimate a realistic number from the ingredient amounts and the kind of dish (this is the one value you may estimate). Never use 0.
- Tags: include category (breakfast/lunch/dinner/dessert/snack), dietary (vegan/vegetarian/gluten-free) when clearly true, cuisine, and key ingredients. Lowercase, in the recipe's language.
- Use "" for note and notes when there is nothing to add.
- If the content does not contain a recipe at all, set found to false and leave the other fields empty.`;

// Used when the model still answers 0 servings despite the prompt.
const DEFAULT_SERVINGS = 4;

const RECIPE_SCHEMA = {
  type: 'object',
  properties: {
    found: { type: 'boolean' },
    title: { type: 'string' },
    description: { type: 'string' },
    servings: { type: 'integer' },
    prepTimeMinutes: { type: 'integer' },
    cookTimeMinutes: { type: 'integer' },
    difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
    tags: { type: 'array', items: { type: 'string' } },
    ingredients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          quantity: { type: 'string' },
          unit: { type: 'string' },
          name: { type: 'string' },
          note: { type: 'string' },
        },
        required: ['quantity', 'unit', 'name', 'note'],
        additionalProperties: false,
      },
    },
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          order: { type: 'integer' },
          text: { type: 'string' },
        },
        required: ['order', 'text'],
        additionalProperties: false,
      },
    },
    notes: { type: 'string' },
    language: { type: 'string', enum: ['en', 'he'] },
  },
  required: [
    'found',
    'title',
    'description',
    'servings',
    'prepTimeMinutes',
    'cookTimeMinutes',
    'difficulty',
    'tags',
    'ingredients',
    'steps',
    'notes',
    'language',
  ],
  additionalProperties: false,
};

function normalizeImageInputs(imageInput) {
  if (!imageInput) return [];
  const raw = Array.isArray(imageInput) ? imageInput : [imageInput];
  return raw
    .filter(Boolean)
    .map((item) =>
      typeof item === 'string'
        ? { base64: item, mediaType: 'image/jpeg' }
        : { base64: item.base64, mediaType: item.mediaType || 'image/jpeg' }
    )
    .filter((item) => item.base64 && String(item.base64).length > 0);
}

// Turn the model's output into the shape the app stores (optional fields omitted when empty).
function toRecipe(data) {
  const ingredients = (data.ingredients || [])
    .filter((i) => i && String(i.name || '').trim())
    .map(({ note, ...rest }) => (String(note || '').trim() ? { ...rest, note } : rest));
  const steps = (data.steps || [])
    .filter((s) => s && String(s.text || '').trim())
    .map((s, idx) => ({ order: idx + 1, text: s.text }));
  const recipe = {
    title: data.title,
    description: data.description,
    servings: data.servings >= 1 ? data.servings : DEFAULT_SERVINGS,
    prepTimeMinutes: data.prepTimeMinutes,
    cookTimeMinutes: data.cookTimeMinutes,
    difficulty: data.difficulty,
    tags: data.tags || [],
    ingredients,
    steps,
    language: data.language,
  };
  if (String(data.notes || '').trim()) recipe.notes = data.notes;
  return recipe;
}

async function extractRecipe(textContent, imageInput = null) {
  const messages = [];
  const images = normalizeImageInputs(imageInput);

  if (images.length > 0) {
    const content = images.map((img) => ({
      type: 'image',
      source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
    }));
    const promptText =
      images.length > 1
        ? 'These images are parts of the same recipe (for example split screenshots or multiple pages). Extract one complete recipe by combining all visible information. Merge overlapping text; do not duplicate ingredients or steps.'
        : 'Please extract the recipe from this image.';
    content.push({ type: 'text', text: promptText });
    messages.push({ role: 'user', content });
  } else {
    const source = String(textContent || '').slice(0, MAX_SOURCE_CHARS);
    messages.push({
      role: 'user',
      content: `Please extract the recipe from this content:\n\n${source}`,
    });
  }

  let response;
  try {
    response = await client.messages.create({
      model: EXTRACTION_MODEL,
      max_tokens: MAX_OUTPUT_TOKENS,
      system: SYSTEM_PROMPT,
      messages,
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: RECIPE_SCHEMA },
      },
    });
  } catch (err) {
    throw mapAnthropicError(err);
  }

  if (response.stop_reason === 'refusal') {
    throw new Error('Claude declined to process this content. Try a different link or a screenshot.');
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('This recipe was too long to read in one go. Try a screenshot of just the recipe card.');
  }

  // Responses can start with thinking blocks, so find the text block by type.
  const textBlock = response.content.find((b) => b.type === 'text');
  if (!textBlock || !textBlock.text.trim()) {
    throw new Error('Claude returned an empty answer. Please try again.');
  }

  let data;
  try {
    data = JSON.parse(textBlock.text);
  } catch {
    throw new Error('Claude returned an unreadable answer. Please try again.');
  }

  if (!data.found || !(data.ingredients || []).length) {
    throw new Error(
      "Couldn't find a recipe in that content. If the page shows the recipe in your browser, try a screenshot instead."
    );
  }

  return toRecipe(data);
}

module.exports = { extractRecipe, EXTRACTION_MODEL };
