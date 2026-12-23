import crypto from 'node:crypto';
import {
  HIGH_VALUE_THRESHOLD_INR,
  MAX_ITEM_QUANTITY,
  calculateEtaMinutes,
  getCityCentroid,
  normalizeAllergens,
  isDishSafeForUser,
  sanitizeUntrustedText,
  type CartSummary,
  type Dish,
  type DishWithEta,
  type Order,
  type OrderStatus,
  type Restaurant,
  type RestaurantWithEta,
  type UserProfile,
} from '@twiggy/shared';
import { db, createPassword, generateToken, hashPassword, hashToken } from './db.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

export interface ApiErrorShape {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorPayload(error: ApiError): { ok: false; error: ApiErrorShape } {
  return {
    ok: false,
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    },
  };
}

function nowIso(): string {
  return new Date().toISOString();
}

export function ensureCart(userId: string): { id: string; restaurant_id: string | null } {
  const existing = db.prepare('SELECT id, restaurant_id FROM carts WHERE user_id = ?').get(userId) as
    | { id: string; restaurant_id: string | null }
    | undefined;
  if (existing) return existing;

  const id = `CART-${crypto.randomUUID()}`;
  const now = nowIso();
  db.prepare('INSERT INTO carts (id, user_id, restaurant_id, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(id, userId, now, now);
  return { id, restaurant_id: null };
}

export function getProfile(userId: string): UserProfile {
  const row = db.prepare(`
    SELECT u.id AS user_id, u.email, u.name,
      p.address, p.city, p.lat, p.lng, p.diet, p.allergens,
      p.default_budget, p.preferred_restaurants
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.id = ?
  `).get(userId) as Record<string, unknown> | undefined;
  if (!row) throw new ApiError(404, 'NOT_FOUND', 'User profile not found.');

  return {
    user_id: row.user_id as string,
    email: row.email as string,
    name: row.name as string,
    address: row.address as string,
    city: row.city as string,
    lat: row.lat as number,
    lng: row.lng as number,
    diet: row.diet as UserProfile['diet'],
    allergens: normalizeAllergens(JSON.parse(row.allergens as string)),
    default_budget: row.default_budget as number | null,
    preferred_restaurants: JSON.parse(row.preferred_restaurants as string),
  };
}

export function createUser(params: {
  email: string;
  password: string;
  name?: string;
  diet?: UserProfile['diet'];
  allergens?: string[];
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  budget?: number;
}): { user: AuthUser; token: string } {
  const email = params.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) throw new ApiError(409, 'EMAIL_EXISTS', 'An account already exists for this email.');

  const userId = `USR-${crypto.randomUUID()}`;
  const password = createPassword(params.password);
  const now = nowIso();
  db.prepare('INSERT INTO users (id, email, password_salt, password_hash, name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, email, password.salt, password.hash, params.name?.trim() || `Guest ${userId.slice(-6)}`, now);

  const city = params.city?.trim() || 'Bengaluru';
  const centroid = getCityCentroid(city);
  const address = params.address?.trim() || centroid.defaultAddress;
  const lat = typeof params.lat === 'number' ? params.lat : centroid.lat;
  const lng = typeof params.lng === 'number' ? params.lng : centroid.lng;
  db.prepare(`
    INSERT INTO profiles
      (user_id, address, city, lat, lng, diet, allergens, default_budget, preferred_restaurants)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    address,
    city,
    lat,
    lng,
    params.diet || 'veg',
    JSON.stringify(normalizeAllergens(params.allergens)),
    params.budget ?? null,
    JSON.stringify([])
  );
  ensureCart(userId);

  const token = generateToken();
  db.prepare(`
    INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, NULL, ?)
  `).run(`TOK-${crypto.randomUUID()}`, userId, hashToken(token), now);

  return {
    user: { id: userId, email, name: params.name?.trim() || `Guest ${userId.slice(-6)}` },
    token,
  };
}

export function loginUser(email: string, password: string): { user: AuthUser; token: string } {
  const normalizedEmail = email.trim().toLowerCase();
  const row = db.prepare('SELECT id, email, name, password_salt, password_hash FROM users WHERE email = ?')
    .get(normalizedEmail) as Record<string, unknown> | undefined;
  if (!row) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  if (hashPassword(password, row.password_salt as string) !== row.password_hash) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const token = generateToken();
  const now = nowIso();
  db.prepare('INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, NULL, ?)')
    .run(`TOK-${crypto.randomUUID()}`, row.id as string, hashToken(token), now);
  return {
    user: { id: row.id as string, email: row.email as string, name: row.name as string },
    token,
  };
}

export function resolveBearerToken(authorization: string | undefined): AuthUser & { profile: UserProfile } {
  if (!authorization?.startsWith('Bearer ')) {
    throw new ApiError(401, 'AUTH_REQUIRED', 'Missing bearer token.');
  }
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Missing bearer token.');
  const hashed = hashToken(token);
  const row = db.prepare(`
    SELECT t.user_id, t.expires_at, u.email, u.name
    FROM access_tokens t
    JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ?
  `).get(hashed) as Record<string, unknown> | undefined;
  if (!row) throw new ApiError(401, 'INVALID_TOKEN', 'Invalid bearer token.');
  if (row.expires_at && new Date(row.expires_at as string).getTime() <= Date.now()) {
    throw new ApiError(401, 'TOKEN_EXPIRED', 'Bearer token has expired.');
  }

  const authUser: AuthUser = {
    id: row.user_id as string,
    email: row.email as string,
    name: row.name as string,
  };
  return { ...authUser, profile: getProfile(authUser.id) };
}

export function patchProfile(userId: string, patch: Record<string, unknown>): UserProfile {
  const current = getProfile(userId);
  const values = {
    name: typeof patch.name === 'string' ? patch.name : current.name,
    address: typeof patch.address === 'string' ? patch.address : current.address,
    city: typeof patch.city === 'string' ? patch.city : current.city,
    lat: typeof patch.lat === 'number' ? patch.lat : current.lat,
    lng: typeof patch.lng === 'number' ? patch.lng : current.lng,
    diet: typeof patch.diet === 'string' ? patch.diet : current.diet,
    allergens: Array.isArray(patch.allergens) ? normalizeAllergens(patch.allergens as string[]) : current.allergens,
    default_budget: typeof patch.default_budget === 'number'
      ? patch.default_budget
      : patch.default_budget === null
        ? null
        : current.default_budget,
    preferred_restaurants: Array.isArray(patch.preferred_restaurants)
      ? (patch.preferred_restaurants as string[])
      : current.preferred_restaurants,
  };

  db.prepare('UPDATE users SET name = ? WHERE id = ?').run(values.name, userId);
  db.prepare(`
    UPDATE profiles
    SET address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens = ?,
        default_budget = ?, preferred_restaurants = ?
    WHERE user_id = ?
  `).run(
    values.address,
    values.city,
    values.lat,
    values.lng,
    values.diet,
    JSON.stringify(values.allergens),
    values.default_budget,
    JSON.stringify(values.preferred_restaurants),
    userId
  );
  return getProfile(userId);
}

export function restaurantRowToObject(row: Record<string, unknown>): Restaurant {
  return {
    id: row.id as string,
    name: row.name as string,
    city: row.city as string,
    cuisine: row.cuisine as string,
    description: row.description as string,
    lat: row.lat as number,
    lng: row.lng as number,
    rating: row.rating as number,
    open_hours: row.open_hours as string,
    is_open: Boolean(row.is_open),
    price_band: row.price_band as number,
  };
}

export function searchRestaurants(profile: UserProfile, filters: Record<string, unknown>): RestaurantWithEta[] {
  const city = typeof filters.city === 'string' ? filters.city : profile.city;
  let sql = 'SELECT * FROM restaurants WHERE 1 = 1';
  const args: unknown[] = [];
  sql += ' AND city = ?';
  args.push(city);

  if (typeof filters.cuisine === 'string') {
    sql += ' AND LOWER(cuisine) = LOWER(?)';
    args.push(filters.cuisine);
  }
  if (typeof filters.min_rating === 'number') {
    sql += ' AND rating >= ?';
    args.push(filters.min_rating);
  }
  if (typeof filters.max_price_band === 'number') {
    sql += ' AND price_band <= ?';
    args.push(filters.max_price_band);
  }
  if (filters.open_only !== false) {
    sql += ' AND is_open = 1';
  }
  if (typeof filters.query === 'string' && filters.query.trim()) {
    sql += ' AND (LOWER(name) LIKE LOWER(?) OR LOWER(cuisine) LIKE LOWER(?) OR EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = restaurants.id AND LOWER(d.name) LIKE LOWER(?)))';
    const pattern = `%${filters.query.trim()}%`;
    args.push(pattern, pattern, pattern);
  }

  const rows = db.prepare(sql).all(...(args as (string | number | bigint | null | Uint8Array)[])) as Record<string, unknown>[];
  const diet = (typeof filters.diet === 'string' ? filters.diet : profile.diet) as UserProfile['diet'];
  const allergens = normalizeAllergens([
    ...profile.allergens,
    ...(Array.isArray(filters.allergens) ? (filters.allergens as string[]) : []),
  ]);

  const results: RestaurantWithEta[] = [];
  for (const row of rows) {
    const restaurant = restaurantRowToObject(row);
    const eta = calculateEtaMinutes({
      prepMinutes: 18,
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      userLat: profile.lat,
      userLng: profile.lng,
      city: profile.city,
    });
    if (typeof filters.max_eta === 'number' && eta.eta_minutes > filters.max_eta) continue;
    if (typeof filters.max_price === 'number') {
      const compatibleCount = (db.prepare(`
        SELECT COUNT(*) AS count FROM dishes
        WHERE restaurant_id = ? AND price <= ?
      `).get(restaurant.id, filters.max_price) as { count: number }).count;
      if (compatibleCount === 0) continue;
    }

    const dishRows = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?').all(restaurant.id) as Record<string, unknown>[];
    let safeCount = 0;
    for (const dishRow of dishRows) {
      const dish = dishRowToObject(dishRow);
      if (isDishSafeForUser({ diet, allergens }, dish).safe) safeCount++;
    }
    if (typeof filters.diet === 'string' || Array.isArray(filters.allergens) || profile.allergens.length > 0) {
      if (safeCount === 0) continue;
    }

    results.push({
      ...restaurant,
      description: sanitizeUntrustedText(restaurant.description).safe_text,
      eta_minutes: eta.eta_minutes,
      distance_km: eta.distance_km,
      safe_dish_count: safeCount,
    });
  }

  const sortBy = filters.sort_by;
  if (sortBy === 'rating') results.sort((a, b) => b.rating - a.rating);
  else if (sortBy === 'price_band') results.sort((a, b) => a.price_band - b.price_band);
  else results.sort((a, b) => a.eta_minutes - b.eta_minutes);

  const limit = typeof filters.limit === 'number' ? filters.limit : 15;
  return results.slice(0, limit);
}

export function dishRowToObject(row: Record<string, unknown>): Dish {
  return {
    id: row.id as string,
    restaurant_id: row.restaurant_id as string,
    name: row.name as string,
    veg_type: row.veg_type as Dish['veg_type'],
    jain_friendly: Boolean(row.jain_friendly),
    spice_level: row.spice_level as number,
    allergens: normalizeAllergens(JSON.parse(row.allergens as string)),
    price: row.price as number,
    prep_minutes: row.prep_minutes as number,
    rating: row.rating as number,
  };
}

export function getRestaurant(restaurantId: string): Restaurant {
  const row = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId) as Record<string, unknown> | undefined;
  if (!row) throw new ApiError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found.');
  const restaurant = restaurantRowToObject(row);
  restaurant.description = sanitizeUntrustedText(restaurant.description).safe_text;
  return restaurant;
}

export function getMenu(
  profile: UserProfile,
  restaurantId: string,
  filters: Record<string, unknown> = {}
): DishWithEta[] {
  const restaurant = getRestaurant(restaurantId);
  const diet = (typeof filters.diet === 'string' ? filters.diet : profile.diet) as UserProfile['diet'];
  const allergens = normalizeAllergens([
    ...profile.allergens,
    ...(Array.isArray(filters.allergens) ? (filters.allergens as string[]) : []),
  ]);
  const rows = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?').all(restaurantId) as Record<string, unknown>[];

  const dishes: DishWithEta[] = [];
  for (const row of rows) {
    const dish = dishRowToObject(row);
    if (typeof filters.max_price === 'number' && dish.price > filters.max_price) continue;
    if (typeof filters.spice_level === 'number' && dish.spice_level > filters.spice_level) continue;

    const safety = isDishSafeForUser({ diet, allergens }, dish);
    if (filters.include_unsafe !== true && !safety.safe) continue;

    const eta = calculateEtaMinutes({
      prepMinutes: dish.prep_minutes,
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      userLat: profile.lat,
      userLng: profile.lng,
      city: profile.city,
    });
    dishes.push({
      ...dish,
      restaurant_name: restaurant.name,
      restaurant_is_open: restaurant.is_open,
      delivery_eta_minutes: eta.eta_minutes,
      diet_compatible: !safety.safe || !safety.code || safety.code !== 'DIET_CONFLICT'
        ? isDishSafeForUser({ diet, allergens: [] }, dish).safe
        : false,
      allergen_safe: safety.code !== 'ALLERGEN_CONFLICT',
      allergen_conflicts: safety.conflicts,
    });
  }

  dishes.sort((a, b) => a.delivery_eta_minutes - b.delivery_eta_minutes || b.rating - a.rating);
  return dishes;
}

export function getCart(userId: string): CartSummary {
  const cart = ensureCart(userId);
  const profile = getProfile(userId);
  const items = db.prepare(`
    SELECT ci.id, ci.cart_id, ci.dish_id, ci.quantity, ci.unit_price,
      d.name, d.restaurant_id, d.prep_minutes, d.allergens, d.veg_type, d.jain_friendly
    FROM cart_items ci
    JOIN dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = ?
  `).all(cart.id) as Record<string, unknown>[];

  let restaurantId: string | null = null;
  let subtotal = 0;
  const mappedItems: CartSummary['items'] = [];
  let maxPrepMinutes = 0;
  const warnings: string[] = [];

  for (const row of items) {
    const itemRestaurantId = row.restaurant_id as string;
    if (restaurantId && restaurantId !== itemRestaurantId) {
      throw new ApiError(409, 'CART_RESTAURANT_CONFLICT', 'A cart may contain items from only one restaurant.');
    }
    restaurantId = itemRestaurantId;
    const restaurant = getRestaurant(itemRestaurantId);
    if (!restaurant.is_open) {
      warnings.push(`${restaurant.name} is currently closed.`);
    }

    const allergens = normalizeAllergens(JSON.parse(row.allergens as string));
    const dish = dishRowToObject(db.prepare('SELECT * FROM dishes WHERE id = ?').get(row.dish_id as string) as Record<string, unknown>);
    const safety = isDishSafeForUser(profile, dish);
    if (!safety.safe) {
      warnings.push(safety.reason || 'Cart item conflicts with profile constraints.');
    }

    const quantity = row.quantity as number;
    const unitPrice = row.unit_price as number;
    const lineTotal = Math.round(unitPrice * quantity * 100) / 100;
    subtotal += lineTotal;
    maxPrepMinutes = Math.max(maxPrepMinutes, row.prep_minutes as number);
    mappedItems.push({
      id: row.id as string,
      cart_id: cart.id,
      dish_id: row.dish_id as string,
      restaurant_id: itemRestaurantId,
      restaurant_name: restaurant.name,
      display_name: row.name as string,
      quantity,
      unit_price: unitPrice,
      line_total: lineTotal,
      prep_minutes: row.prep_minutes as number,
      allergens,
      veg_type: row.veg_type as CartSummary['items'][number]['veg_type'],
      jain_friendly: Boolean(row.jain_friendly),
    });
  }

  const restaurant = restaurantId ? getRestaurant(restaurantId) : null;
  const deliveryFee = subtotal > 0 ? (subtotal >= 500 ? 25 : 35) : 0;
  const taxes = subtotal > 0 ? Math.round(subtotal * 0.05 * 100) / 100 : 0;
  const total = Math.round((subtotal + deliveryFee + taxes) * 100) / 100;

  let eta: number | null = null;
  if (restaurant) {
    eta = calculateEtaMinutes({
      prepMinutes: maxPrepMinutes,
      restaurantLat: restaurant.lat,
      restaurantLng: restaurant.lng,
      userLat: profile.lat,
      userLng: profile.lng,
      city: profile.city,
    }).eta_minutes;
  }

  return {
    cart_id: cart.id,
    user_id: userId,
    restaurant_id: restaurantId,
    restaurant_name: restaurant?.name ?? null,
    restaurant_is_open: restaurant?.is_open ?? null,
    items: mappedItems,
    subtotal: Math.round(subtotal * 100) / 100,
    delivery_fee: deliveryFee,
    taxes,
    total,
    eta_minutes: eta,
    requires_confirmation: total > HIGH_VALUE_THRESHOLD_INR,
    validation_warnings: warnings,
  };
}

export function addToCart(userId: string, dishId: string, quantity: number): CartSummary {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
    throw new ApiError(400, 'INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_ITEM_QUANTITY}.`);
  }
  const dishRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(dishId) as Record<string, unknown> | undefined;
  if (!dishRow) throw new ApiError(404, 'DISH_NOT_FOUND', 'Dish not found.');
  const dish = dishRowToObject(dishRow);
  const profile = getProfile(userId);
  const safety = isDishSafeForUser(profile, dish);
  if (!safety.safe) {
    throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', safety.reason || 'Dish conflicts with profile constraints.', {
      dish_id: dish.id,
      conflicts: safety.conflicts,
    });
  }

  const restaurant = getRestaurant(dish.restaurant_id);
  if (!restaurant.is_open) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', `${restaurant.name} is currently closed.`);
  }

  const cart = ensureCart(userId);
  if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
    throw new ApiError(409, 'CART_RESTAURANT_CONFLICT', 'The cart contains items from another restaurant. Remove them before adding this dish.');
  }
  db.prepare('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?').run(dish.restaurant_id, nowIso(), cart.id);

  const existing = db.prepare('SELECT id, quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?')
    .get(cart.id, dishId) as { id: string; quantity: number } | undefined;
  if (existing) {
    const newQuantity = existing.quantity + quantity;
    if (newQuantity > MAX_ITEM_QUANTITY) {
      throw new ApiError(400, 'INVALID_QUANTITY', `Quantity cannot exceed ${MAX_ITEM_QUANTITY}.`);
    }
    db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(newQuantity, existing.id);
  } else {
    db.prepare(`
      INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price)
      VALUES (?, ?, ?, ?, ?)
    `).run(`CI-${crypto.randomUUID()}`, cart.id, dishId, quantity, dish.price);
  }
  db.prepare('UPDATE carts SET updated_at = ? WHERE id = ?').run(nowIso(), cart.id);
  return getCart(userId);
}

export function updateCartItem(userId: string, itemId: string, quantity: number): CartSummary {
  const cart = ensureCart(userId);
  const item = db.prepare('SELECT id, dish_id FROM cart_items WHERE id = ? AND cart_id = ?')
    .get(itemId, cart.id) as { id: string; dish_id: string } | undefined;
  if (!item) throw new ApiError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found for this user.');

  if (quantity === 0) {
    db.prepare('DELETE FROM cart_items WHERE id = ?').run(itemId);
  } else {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new ApiError(400, 'INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_ITEM_QUANTITY}, or 0 to remove.`);
    }
    const dishRow = db.prepare('SELECT * FROM dishes WHERE id = ?').get(item.dish_id) as Record<string, unknown>;
    const safety = isDishSafeForUser(getProfile(userId), dishRowToObject(dishRow));
    if (!safety.safe) throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', safety.reason || 'Constraint conflict.');
    db.prepare('UPDATE cart_items SET quantity = ? WHERE id = ?').run(quantity, itemId);
  }

  const remaining = db.prepare('SELECT COUNT(*) AS count FROM cart_items WHERE cart_id = ?').get(cart.id) as { count: number };
  if (remaining.count === 0) {
    db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?').run(nowIso(), cart.id);
  } else {
    db.prepare('UPDATE carts SET updated_at = ? WHERE id = ?').run(nowIso(), cart.id);
  }
  return getCart(userId);
}

export function deleteCartItem(userId: string, itemId: string): CartSummary {
  return updateCartItem(userId, itemId, 0);
}

function cartSnapshot(cart: CartSummary): string {
  return JSON.stringify({
    items: cart.items.map((item) => ({
      dish_id: item.dish_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
      restaurant_id: item.restaurant_id,
    })),
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
  });
}

export function previewOrder(
  userId: string,
  addressOverride?: string,
  confirmHighValue = false
): Record<string, unknown> {
  const cart = getCart(userId);
  if (cart.items.length === 0) {
    throw new ApiError(400, 'EMPTY_CART', 'Cannot preview an empty cart.');
  }
  if (!cart.restaurant_id) {
    throw new ApiError(400, 'EMPTY_RESTAURANT', 'The cart has no restaurant.');
  }
  if (cart.restaurant_is_open !== true) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', 'This restaurant is closed and cannot take orders.');
  }
  if (cart.validation_warnings.length > 0) {
    throw new ApiError(409, 'CART_CONSTRAINT_CONFLICT', 'Cart violates one or more profile constraints.', {
      warnings: cart.validation_warnings,
    });
  }

  const profile = getProfile(userId);
  if (profile.default_budget && cart.total > profile.default_budget) {
    throw new ApiError(409, 'BUDGET_EXCEEDED', `The order total of ₹${cart.total} exceeds the ₹${profile.default_budget} budget.`);
  }
  if (cart.total > HIGH_VALUE_THRESHOLD_INR && !confirmHighValue) {
    throw new ApiError(409, 'REQUIRES_CONFIRMATION', 'This order exceeds ₹2,000 and requires explicit high-value confirmation.', {
      total: cart.total,
      threshold: HIGH_VALUE_THRESHOLD_INR,
    });
  }

  const confirmationId = `CONF-${crypto.randomBytes(24).toString('base64url')}`;
  const snapshot = cartSnapshot(cart);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO confirmations
      (id, user_id, cart_snapshot, total, expires_at, consumed, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(confirmationId, userId, snapshot, cart.total, expiresAt, now.toISOString());

  return {
    confirmation_id: confirmationId,
    user_id: userId,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    delivery_address: addressOverride?.trim() || profile.address,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: cart.total,
    eta_minutes: cart.eta_minutes,
    requires_confirmation: cart.total > HIGH_VALUE_THRESHOLD_INR,
    high_value_order: cart.total > HIGH_VALUE_THRESHOLD_INR,
    expires_at: expiresAt,
    warnings: cart.validation_warnings,
  };
}

export function placeOrder(
  userId: string,
  confirmationId: string,
  confirmHighValue = false
): Order {
  const confirmation = db.prepare(`
    SELECT id, user_id, cart_snapshot, total, expires_at, consumed
    FROM confirmations
    WHERE id = ?
  `).get(confirmationId) as Record<string, unknown> | undefined;
  if (!confirmation) {
    throw new ApiError(404, 'CONFIRMATION_NOT_FOUND', 'No server-generated confirmation ID was found.');
  }
  if (confirmation.user_id !== userId) {
    throw new ApiError(403, 'CONFIRMATION_USER_MISMATCH', 'This confirmation ID belongs to another user.');
  }
  if (Number(confirmation.consumed) === 1) {
    throw new ApiError(409, 'CONFIRMATION_REUSED', 'This confirmation ID has already been consumed.');
  }
  if (new Date(confirmation.expires_at as string).getTime() <= Date.now()) {
    throw new ApiError(410, 'CONFIRMATION_EXPIRED', 'This confirmation ID has expired. Create a fresh preview.');
  }

  const cart = getCart(userId);
  if (cart.items.length === 0) {
    throw new ApiError(400, 'EMPTY_CART', 'The cart is empty.');
  }
  const currentSnapshot = cartSnapshot(cart);
  if (currentSnapshot !== confirmation.cart_snapshot) {
    throw new ApiError(409, 'CART_CHANGED_AFTER_PREVIEW', 'The cart changed after preview. Create a fresh preview.');
  }
  if (cart.restaurant_is_open !== true) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', 'The restaurant closed before order placement.');
  }
  if (cart.total > HIGH_VALUE_THRESHOLD_INR && !confirmHighValue) {
    throw new ApiError(409, 'REQUIRES_CONFIRMATION', 'Explicit confirmation is required for this high-value order.');
  }

  const profile = getProfile(userId);
  const orderId = `ORD-${crypto.randomUUID()}`;
  const now = nowIso();
  db.prepare(`
    UPDATE confirmations SET consumed = 1 WHERE id = ? AND consumed = 0
  `).run(confirmationId);

  db.prepare(`
    INSERT INTO orders
      (id, user_id, restaurant_id, restaurant_name, delivery_address, status, subtotal,
       delivery_fee, taxes, total, eta_minutes, confirmation_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    orderId,
    userId,
    cart.restaurant_id,
    cart.restaurant_name,
    profile.address,
    cart.subtotal,
    cart.delivery_fee,
    cart.taxes,
    cart.total,
    cart.eta_minutes,
    confirmationId,
    now,
    now
  );

  const insertItem = db.prepare(`
    INSERT INTO order_items
      (id, order_id, dish_id, display_name, quantity, unit_price, line_total, allergens, veg_type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const item of cart.items) {
    insertItem.run(
      `OI-${crypto.randomUUID()}`,
      orderId,
      item.dish_id,
      item.display_name,
      item.quantity,
      item.unit_price,
      item.line_total,
      JSON.stringify(item.allergens),
      item.veg_type
    );
  }
  addOrderStatusEvent(orderId, 'PLACED', 'Order placed and awaiting restaurant acceptance.');

  for (const item of cart.items) {
    db.prepare('DELETE FROM cart_items WHERE id = ?').run(item.id);
  }
  db.prepare('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?').run(now, ensureCart(userId).id);

  scheduleOrderSimulation(orderId);
  return getOrder(userId, orderId);
}

export function addOrderStatusEvent(orderId: string, status: OrderStatus, note: string): void {
  db.prepare(`
    INSERT INTO order_status_events (id, order_id, status, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(`OSE-${crypto.randomUUID()}`, orderId, status, note, nowIso());
  db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, nowIso(), orderId);
}

export function getOrder(userId: string, orderId: string): Order {
  const row = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, userId) as Record<string, unknown> | undefined;
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found for this user.');

  const itemRows = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as Record<string, unknown>[];
  const eventRows = db.prepare(`
    SELECT * FROM order_status_events WHERE order_id = ? ORDER BY created_at ASC
  `).all(orderId) as Record<string, unknown>[];

  return {
    id: row.id as string,
    user_id: row.user_id as string,
    restaurant_id: row.restaurant_id as string,
    restaurant_name: row.restaurant_name as string,
    delivery_address: row.delivery_address as string,
    status: row.status as OrderStatus,
    subtotal: row.subtotal as number,
    delivery_fee: row.delivery_fee as number,
    taxes: row.taxes as number,
    total: row.total as number,
    eta_minutes: row.eta_minutes as number,
    confirmation_id: row.confirmation_id as string,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
    items: itemRows.map((item) => ({
      id: item.id as string,
      order_id: item.order_id as string,
      dish_id: item.dish_id as string,
      display_name: item.display_name as string,
      quantity: item.quantity as number,
      unit_price: item.unit_price as number,
      line_total: item.line_total as number,
      allergens: normalizeAllergens(JSON.parse(item.allergens as string)),
      veg_type: item.veg_type as Order['items'][number]['veg_type'],
    })),
    events: eventRows.map((event) => ({
      id: event.id as string,
      order_id: event.order_id as string,
      status: event.status as OrderStatus,
      note: event.note as string,
      created_at: event.created_at as string,
    })),
  };
}

export function listOrders(userId: string): Order[] {
  const rows = db.prepare('SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(userId) as { id: string }[];
  return rows.map((row) => getOrder(userId, row.id));
}

export function cancelOrder(userId: string, orderId: string): Order {
  const order = getOrder(userId, orderId);
  if (order.status === 'CANCELLED') {
    return order;
  }
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'DELIVERED') {
    throw new ApiError(409, 'CANCEL_NOT_ALLOWED', `Order cannot be cancelled after ${order.status}.`);
  }
  addOrderStatusEvent(orderId, 'CANCELLED', 'Order cancelled by the user.');
  return getOrder(userId, orderId);
}

const orderTimers = new Map<string, NodeJS.Timeout[]>();

export function scheduleOrderSimulation(orderId: string): void {
  if (!['development', 'production'].includes(process.env.NODE_ENV || '')) return;
  const existing = orderTimers.get(orderId);
  if (existing) existing.forEach((timer) => clearTimeout(timer));

  const acceptedMs = Number(process.env.ORDER_SIM_ACCEPTED_MS || 15000);
  const preparingMs = Number(process.env.ORDER_SIM_PREPARING_MS || 30000);
  const outForDeliveryMs = Number(process.env.ORDER_SIM_OUT_FOR_DELIVERY_MS || 60000);
  const deliveredMs = Number(process.env.ORDER_SIM_DELIVERED_MS || 120000);
  const timers: NodeJS.Timeout[] = [];

  timers.push(setTimeout(() => advanceIfActive(orderId, 'ACCEPTED', 'Restaurant accepted the order.'), acceptedMs));
  timers.push(setTimeout(() => advanceIfActive(orderId, 'PREPARING', 'The kitchen is preparing the order.'), acceptedMs + preparingMs));
  timers.push(setTimeout(() => advanceIfActive(orderId, 'OUT_FOR_DELIVERY', 'The order is out for delivery.'), acceptedMs + preparingMs + outForDeliveryMs));
  timers.push(setTimeout(() => advanceIfActive(orderId, 'DELIVERED', 'The order was delivered.'), acceptedMs + preparingMs + outForDeliveryMs + deliveredMs));
  orderTimers.set(orderId, timers);
}

function advanceIfActive(orderId: string, status: OrderStatus, note: string): void {
  const row = db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as { status: string } | undefined;
  if (!row || row.status === 'CANCELLED') return;
  addOrderStatusEvent(orderId, status, note);
}
