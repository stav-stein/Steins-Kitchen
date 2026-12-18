import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { useAuthStore } from '../store/useAuthStore';
import type { Recipe } from '../types/recipe';
import { useRecipeStore } from '../store/useRecipeStore';
import { RecipeDetail } from '../components/RecipeDetail';
import { Spinner } from '../components/ui/Spinner';

export function RecipeDetailPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { recipes, loadRecipes } = useRecipeStore();
  const { signedIn, checkFailed, check } = useAuthStore();
  const [sharedRecipe, setSharedRecipe] = useState<Recipe | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (signedIn === null) void check();
  }, [signedIn, check]);

  useEffect(() => {
    if (checkFailed) setLoading(false);
  }, [checkFailed]);

  // Family members load the whole cookbook; a visitor with a link loads only that recipe.
  useEffect(() => {
    if (signedIn === null || !id) return;
    let cancelled = false;
    const load = signedIn
      ? recipes.length === 0
        ? loadRecipes()
        : Promise.resolve()
      : api.recipes.get(id).then(r => {
          if (!cancelled) setSharedRecipe(r);
        });
    load
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn, id]);

  const recipe = signedIn ? recipes.find(r => r.id === id) : sharedRecipe;

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <Spinner />
      </div>
    );
  }

  if (!recipe) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 px-6 text-center">
        <p className="text-on-surface-variant text-lg">Recipe not found.</p>
        <button
          onClick={() => navigate('/')}
          className="text-primary font-medium hover:opacity-70"
        >
          {t('recipe.notFoundBack')}
        </button>
      </div>
    );
  }

  return <RecipeDetail recipe={recipe} readOnly={!signedIn} />;
}
