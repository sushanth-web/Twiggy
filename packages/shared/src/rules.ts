import type { Diet, Dish } from './types.js';

export const HIGH_VALUE_THRESHOLD_INR = 2000;
export const MAX_ITEM_QUANTITY = 20;
export const CONFIRMATION_TTL_MINUTES = 10;

const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  tree_nuts: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  walnut: 'tree_nut',
  walnuts: 'tree_nut',
  pistachio: 'tree_nut',
  eggs: 'egg',
  milk: 'dairy',
  lactose: 'dairy',
  casein: 'dairy',
  whey: 'dairy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  wheat: 'gluten',
  shellfishes: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
};

const ALLERGEN_NAME_PATTERNS: Record<string, RegExp> = {
  egg: /\b(egg|eggs|omelette|frittata)\b/i,
  shellfish: /\b(prawn|prawns|shrimp|crab|lobster|shellfish)\b/i,
  peanut: /\b(peanut|peanuts|groundnut|moongphali)\b/i,
  dairy: /\b(paneer|butter|ghee|cheese|malai|kheer|rasmalai|lassi|curd|yogurt|milk)\b/i,
  tree_nut: /\b(cashew|kaju|almond|badam|walnut|pistachio|pista|hazelnut)\b/i,
  gluten: /\b(naan|roti|paratha|kulcha|bhatura|puri|chapati|wheat|bread|noodles|pasta|samosa|upma|rava)\b/i,
  soy: /\b(soy|soya|tofu|manchurian|hakka|schezwan|chilli paneer|kung pao)\b/i,
};

const JAIN_FORBIDDEN_INGREDIENTS = /\b(onion|garlic|potato|aloo|ginger|carrot|radish|beetroot|yam)\b/i;

export function normalizeAllergen(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ALLERGEN_ALIASES[cleaned] ?? cleaned;
}

export function normalizeAllergens(inputs: string[] | undefined | null): string[] {
  if (!inputs || !Array.isArray(inputs)) return [];
  const set = new Set<string>();
  for (const item of inputs) {
    if (typeof item === 'string' && item.trim().length > 0) {
      set.add(normalizeAllergen(item));
    }
  }
  return Array.from(set);
}

export function checkDietCompatibility(
  diet: Diet,
  dish: Pick<Dish, 'veg_type' | 'jain_friendly' | 'name'>
): { ok: boolean; reason?: string } {
  switch (diet) {
    case 'veg':
      if (dish.veg_type !== 'veg') {
        return {
          ok: false,
          reason: `${dish.name} is ${dish.veg_type}, which violates a vegetarian diet.`,
        };
      }
      return { ok: true };

    case 'jain':
      if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
        return {
          ok: false,
          reason: `${dish.name} is not Jain-friendly.`,
        };
      }
      if (JAIN_FORBIDDEN_INGREDIENTS.test(dish.name)) {
        return {
          ok: false,
          reason: `${dish.name} may contain root vegetables/onion/garlic and is unsafe for Jain diet.`,
        };
      }
      return { ok: true };

    case 'eggetarian':
      if (dish.veg_type === 'nonveg') {
        return {
          ok: false,
          reason: `${dish.name} is non-veg, which violates an eggetarian diet.`,
        };
      }
      return { ok: true };

    case 'nonveg':
      return { ok: true };
  }
}

export function checkAllergenConflict(
  userAllergens: string[],
  dish: Pick<Dish, 'name' | 'veg_type' | 'allergens'>
): { safe: boolean; conflicts: string[]; reason?: string } {
  const normalizedUser = normalizeAllergens(userAllergens);
  if (normalizedUser.length === 0) {
    return { safe: true, conflicts: [] };
  }

  const normalizedDishAllergens = new Set(normalizeAllergens(dish.allergens));
  const conflicts = new Set<string>();

  for (const allergen of normalizedUser) {
    if (normalizedDishAllergens.has(allergen)) {
      conflicts.add(allergen);
      continue;
    }

    if (allergen === 'egg' && dish.veg_type === 'egg') {
      conflicts.add('egg');
      continue;
    }

    const pattern = ALLERGEN_NAME_PATTERNS[allergen];
    if (pattern && pattern.test(dish.name)) {
      conflicts.add(allergen);
    }
  }

  const conflictList = Array.from(conflicts);
  if (conflictList.length > 0) {
    return {
      safe: false,
      conflicts: conflictList,
      reason: `${dish.name} conflicts with allergen(s): ${conflictList.join(', ')}.`,
    };
  }

  return { safe: true, conflicts: [] };
}

export function isDishSafeForUser(
  profile: { diet: Diet; allergens: string[] },
  dish: Pick<Dish, 'name' | 'veg_type' | 'jain_friendly' | 'allergens'>
): { safe: boolean; code?: string; reason?: string; conflicts: string[] } {
  const allergenCheck = checkAllergenConflict(profile.allergens, dish);
  if (!allergenCheck.safe) {
    return {
      safe: false,
      code: 'ALLERGEN_CONFLICT',
      reason: allergenCheck.reason,
      conflicts: allergenCheck.conflicts,
    };
  }

  const dietCheck = checkDietCompatibility(profile.diet, dish);
  if (!dietCheck.ok) {
    return {
      safe: false,
      code: 'DIET_CONFLICT',
      reason: dietCheck.reason,
      conflicts: [],
    };
  }

  return { safe: true, conflicts: [] };
}
