import type { Recipe, RecipeExtraction, RecipeSource } from '../types/recipe';
import { shrinkImagesForUpload } from '../utils/shrinkImages';

const BASE = '/api';

/** An error from the API, with an optional machine-readable code (e.g. "instagram_blocked"). */
export class ApiError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** Called when the server says this browser is no longer signed in. */
let onLoginRequired: () => void = () => {};
export function setLoginRequiredHandler(handler: () => void) {
  onLoginRequired = handler;
}

async function req<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, options);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: 'Request failed' }));
    if (body.code === 'login_required') onLoginRequired();
    throw new ApiError(body.error || `Request failed (${res.status})`, body.code);
  }
  return res.json();
}

export const api = {
  auth: {
    status: () => req<{ required: boolean; signedIn: boolean }>('/auth'),
    login: (password: string) =>
      req<{ ok: true }>('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      }),
    logout: () => req<{ ok: true }>('/auth/logout', { method: 'POST' }),
  },
  recipes: {
    list: () => req<Recipe[]>('/recipes'),
    get: (id: string) => req<Recipe>(`/recipes/${id}`),
    create: (data: RecipeExtraction & { source: RecipeSource }) =>
      req<Recipe>('/recipes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<Recipe>) =>
      req<Recipe>(`/recipes/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      }),
    delete: (id: string) =>
      req<{ ok: true }>(`/recipes/${id}`, { method: 'DELETE' }),
  },
  extract: {
    fromUrl: (url: string) =>
      req<RecipeExtraction>('/extract/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      }),
    fromText: (text: string, sourceUrl?: string) =>
      req<RecipeExtraction>('/extract/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, sourceUrl }),
      }),
    fromImage: async (files: File | File[]) => {
      const list = await shrinkImagesForUpload(Array.isArray(files) ? files : [files]);
      const form = new FormData();
      for (const file of list) {
        form.append('images', file);
      }
      return req<RecipeExtraction>('/extract/image', { method: 'POST', body: form });
    },
  },
};
