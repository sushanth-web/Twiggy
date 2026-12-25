import crypto from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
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
import { db, createPassword, generateToken, hashPassword, hashToken, withTransaction, type QueryAdapter } from './db.js';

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

function newTokenRecord(userId: string): { id: string; token: string; tokenHash: string; expiresAt: string; createdAt: string } {
  const ttlDays = Number(process.env.AUTH_TOKEN_TTL_DAYS || 7);
  if (!Number.isFinite(ttlDays) || ttlDays < 1 || ttlDays > 365) {
    throw new ApiError(500, 'AUTH_CONFIG_INVALID', 'AUTH_TOKEN_TTL_DAYS must be between 1 and 365.');
  }
  const token = generateToken();
  return {
    id: `TOK-${crypto.randomUUID()}`,
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: nowIso(),
  };
}

export async function ensureCart(userId: string): Promise<{ id: string; restaurant_id: string | null }> {
  const existing = await db.get<{ id: string; restaurant_id: string | null }>('SELECT id, restaurant_id FROM carts WHERE user_id = ?', userId);
  if (existing) return existing;

  const id = `CART-${crypto.randomUUID()}`;
  const now = nowIso();
  await db.run('INSERT INTO carts (id, user_id, restaurant_id, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)', id, userId, now, now);
  return { id, restaurant_id: null };
}

export interface ConversationContext {
  id: string;
  title?: string;
  selected_restaurant_id: string | null;
  selected_dish_id: string | null;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  last_message: string | null;
}

export async function createConversation(userId: string): Promise<ConversationContext> {
  const now = nowIso();
  const id = `CONV-${crypto.randomUUID()}`;
  await db.run(`
    INSERT INTO conversations (id, user_id, title, selected_restaurant_id, selected_dish_id, created_at, updated_at)
    VALUES (?, ?, 'New chat', NULL, NULL, ?, ?)
  `, id, userId, now, now);
  const conversation = await db.get<ConversationContext>(
    'SELECT id, title, selected_restaurant_id, selected_dish_id FROM conversations WHERE id = ? AND user_id = ?',
    id,
    userId
  );
  if (!conversation) throw new ApiError(500, 'CONVERSATION_NOT_FOUND', 'Could not load the active conversation.');
  return conversation;
}

export async function getConversationContext(userId: string, conversationId?: string): Promise<ConversationContext> {
  if (conversationId) {
    const conversation = await db.get<ConversationContext>(
      'SELECT id, title, selected_restaurant_id, selected_dish_id FROM conversations WHERE id = ? AND user_id = ?',
      conversationId,
      userId
    );
    if (!conversation) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found for this user.');
    return conversation;
  }
  const latest = await db.get<ConversationContext>(
    'SELECT id, title, selected_restaurant_id, selected_dish_id FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 1',
    userId
  );
  return latest || createConversation(userId);
}

export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  return db.all<ConversationSummary>(`
    SELECT c.id, c.title, c.created_at, c.updated_at,
      (SELECT m.content FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) AS last_message
    FROM conversations c
    WHERE c.user_id = ?
      AND EXISTS (
        SELECT 1 FROM messages user_message
        WHERE user_message.conversation_id = c.id AND user_message.role = 'user'
      )
    ORDER BY c.updated_at DESC
    LIMIT 100
  `, userId);
}

export async function updateConversationSelection(
  userId: string,
  conversationId: string,
  restaurantId: string,
  dishId: string
): Promise<void> {
  const result = await db.run(`
    UPDATE conversations SET selected_restaurant_id = ?, selected_dish_id = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `, restaurantId, dishId, nowIso(), conversationId, userId);
  if (result.changes !== 1) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found for this user.');
}

export async function saveConversationMessage(
  conversationId: string,
  role: 'user' | 'assistant',
  content: string,
  toolTrace: Array<Record<string, unknown>> = []
): Promise<void> {
  await db.run(`
    INSERT INTO messages (id, conversation_id, role, content, tool_trace, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, `MSG-${crypto.randomUUID()}`, conversationId, role, content, JSON.stringify(toolTrace), nowIso());
  await db.run(`
    UPDATE conversations
    SET title = CASE WHEN ? = 'user' AND title = 'New chat' THEN LEFT(?, 64) ELSE title END,
        updated_at = ?
    WHERE id = ?
  `, role, content, nowIso(), conversationId);
}

export async function getConversationHistory(
  userId: string,
  conversationId?: string
): Promise<Array<{ id: string; role: 'user' | 'assistant'; text: string; created_at: string }>> {
  const context = await getConversationContext(userId, conversationId);
  const rows = await db.all<{ id: string; role: 'user' | 'assistant'; content: string; created_at: string }>(`
    SELECT id, role, content, created_at FROM messages
    WHERE conversation_id = ?
    ORDER BY created_at DESC
    LIMIT 200
  `, context.id);
  return rows.reverse().map((row) => ({
    id: row.id,
    role: row.role,
    text: row.content,
    created_at: row.created_at,
  }));
}

export async function getRecentConversationContext(
  userId: string,
  conversationId: string,
  limit = 12
): Promise<Array<{ role: 'user' | 'assistant'; text: string }>> {
  const rows = await db.all<{ role: 'user' | 'assistant'; content: string }>(`
    SELECT m.role, m.content
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    WHERE c.user_id = ? AND m.conversation_id <> ?
    ORDER BY m.created_at DESC
    LIMIT ?
  `, userId, conversationId, limit);
  return rows.reverse().map((row) => ({ role: row.role, text: row.content }));
}

export async function getProfile(userId: string): Promise<UserProfile> {
  const row = await db.get<Record<string, unknown>>(`
    SELECT u.id AS user_id, u.email, u.name,
      p.address, p.city, p.lat, p.lng, p.diet, p.allergens,
      p.default_budget, p.preferred_restaurants
    FROM users u
    JOIN profiles p ON p.user_id = u.id
    WHERE u.id = ?
  `, userId);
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

export async function createUser(params: {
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
}): Promise<{ user: AuthUser; token: string }> {
  const email = params.email.trim().toLowerCase();
  const existing = await db.get('SELECT id FROM users WHERE email = ?', email);
  if (existing) throw new ApiError(409, 'EMAIL_EXISTS', 'An account already exists for this email.');

  const userId = `USR-${crypto.randomUUID()}`;
  const password = createPassword(params.password);
  const now = nowIso();
  const tokenRecord = newTokenRecord(userId);
  await db.run('INSERT INTO users (id, email, password_salt, password_hash, name, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    userId, email, password.salt, password.hash, params.name?.trim() || `Guest ${userId.slice(-6)}`, now);

  const city = params.city?.trim() || 'Bengaluru';
  const centroid = getCityCentroid(city);
  const address = params.address?.trim() || centroid.defaultAddress;
  const lat = typeof params.lat === 'number' ? params.lat : centroid.lat;
  const lng = typeof params.lng === 'number' ? params.lng : centroid.lng;
  await db.run(`
    INSERT INTO profiles
      (user_id, address, city, lat, lng, diet, allergens, default_budget, preferred_restaurants)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `,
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
  await ensureCart(userId);

  await db.run(`
    INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, tokenRecord.id, userId, tokenRecord.tokenHash, tokenRecord.expiresAt, tokenRecord.createdAt);

  return {
    user: { id: userId, email, name: params.name?.trim() || `Guest ${userId.slice(-6)}` },
    token: tokenRecord.token,
  };
}

export async function loginUser(email: string, password: string): Promise<{ user: AuthUser; token: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  const row = await db.get<Record<string, unknown>>('SELECT id, email, name, password_salt, password_hash FROM users WHERE email = ?', normalizedEmail);
  if (!row) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  if (hashPassword(password, row.password_salt as string) !== row.password_hash) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const tokenRecord = newTokenRecord(row.id as string);
  await db.run('INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    tokenRecord.id, row.id as string, tokenRecord.tokenHash, tokenRecord.expiresAt, tokenRecord.createdAt);
  return {
    user: { id: row.id as string, email: row.email as string, name: row.name as string },
    token: tokenRecord.token,
  };
}

export async function loginWithGoogle(credential: string): Promise<{ user: AuthUser; token: string }> {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw new ApiError(503, 'GOOGLE_AUTH_NOT_CONFIGURED', 'Google sign-in is not configured.');

  let claims;
  try {
    const ticket = await new OAuth2Client(clientId).verifyIdToken({ idToken: credential, audience: clientId });
    claims = ticket.getPayload();
  } catch {
    throw new ApiError(401, 'INVALID_GOOGLE_CREDENTIAL', 'Google sign-in credential is invalid or expired.');
  }
  if (!claims?.sub || !claims.email || claims.email_verified !== true) {
    throw new ApiError(401, 'UNVERIFIED_GOOGLE_ACCOUNT', 'A verified Google email account is required.');
  }

  const email = claims.email.trim().toLowerCase();
  let row = await db.get<Record<string, unknown>>(
    'SELECT id, email, name, google_sub FROM users WHERE google_sub = ?',
    claims.sub
  );
  if (!row) {
    row = await db.get<Record<string, unknown>>(
      'SELECT id, email, name, google_sub FROM users WHERE email = ?',
      email
    );
  }
  if (row && row.google_sub && row.google_sub !== claims.sub) {
    throw new ApiError(409, 'GOOGLE_ACCOUNT_MISMATCH', 'This email is already linked to a different Google account.');
  }

  if (row) {
    if (!row.google_sub) {
      await db.run('UPDATE users SET google_sub = ? WHERE id = ?', claims.sub, row.id);
    }
  } else {
    const id = `USR-${crypto.randomUUID()}`;
    const now = nowIso();
    const password = createPassword(crypto.randomBytes(32).toString('hex'));
    const name = claims.name?.trim() || email.split('@')[0];
    const city = 'Bengaluru';
    const centroid = getCityCentroid(city);
    const tokenRecord = newTokenRecord(id);
    await withTransaction(async (tx) => {
      await tx.run(
        'INSERT INTO users (id, email, password_salt, password_hash, google_sub, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id, email, password.salt, password.hash, claims.sub, name, now
      );
      await tx.run(`
        INSERT INTO profiles
          (user_id, address, city, lat, lng, diet, allergens, default_budget, preferred_restaurants)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, id, centroid.defaultAddress, city, centroid.lat, centroid.lng, 'veg', JSON.stringify([]), null, JSON.stringify([]));
      await tx.run(
        'INSERT INTO carts (id, user_id, restaurant_id, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
        `CART-${crypto.randomUUID()}`, id, now, now
      );
      await tx.run(
        'INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        tokenRecord.id, id, tokenRecord.tokenHash, tokenRecord.expiresAt, tokenRecord.createdAt
      );
    });
    return { user: { id, email, name }, token: tokenRecord.token };
  }

  const tokenRecord = newTokenRecord(row.id as string);
  await db.run(
    'INSERT INTO access_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
    tokenRecord.id, row.id, tokenRecord.tokenHash, tokenRecord.expiresAt, tokenRecord.createdAt
  );
  row = await db.get<Record<string, unknown>>('SELECT id, email, name FROM users WHERE id = ?', row.id);
  return {
    user: { id: row!.id as string, email: row!.email as string, name: row!.name as string },
    token: tokenRecord.token,
  };
}

export async function resolveBearerToken(authorization: string | undefined): Promise<AuthUser & { profile: UserProfile }> {
  if (!authorization?.startsWith('Bearer ')) {
    throw new ApiError(401, 'AUTH_REQUIRED', 'Missing bearer token.');
  }
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Missing bearer token.');
  const hashed = hashToken(token);
  const row = await db.get<Record<string, unknown>>(`
    SELECT t.user_id, t.expires_at, u.email, u.name
    FROM access_tokens t
    JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ?
  `, hashed);
  if (!row) throw new ApiError(401, 'INVALID_TOKEN', 'Invalid bearer token.');
  if (row.expires_at && new Date(row.expires_at as string).getTime() <= Date.now()) {
    throw new ApiError(401, 'TOKEN_EXPIRED', 'Bearer token has expired.');
  }

  const authUser: AuthUser = {
    id: row.user_id as string,
    email: row.email as string,
    name: row.name as string,
  };
  return { ...authUser, profile: await getProfile(authUser.id) };
}

export async function revokeBearerToken(authorization: string | undefined): Promise<void> {
  const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : '';
  if (!token) throw new ApiError(401, 'AUTH_REQUIRED', 'Missing bearer token.');
  await db.run('DELETE FROM access_tokens WHERE token_hash = ?', hashToken(token));
}

export async function patchProfile(userId: string, patch: Record<string, unknown>): Promise<UserProfile> {
  const current = await getProfile(userId);
  const cityChanged = typeof patch.city === 'string' && patch.city !== current.city;
  const nextDiet = typeof patch.diet === 'string' ? patch.diet : current.diet;
  const nextAllergens = Array.isArray(patch.allergens)
    ? normalizeAllergens(patch.allergens as string[])
    : current.allergens;
  const nextBudget = typeof patch.default_budget === 'number'
    ? patch.default_budget
    : patch.default_budget === null
      ? null
      : current.default_budget;
  const allergensChanged = JSON.stringify([...nextAllergens].sort()) !== JSON.stringify([...current.allergens].sort());
  const preferencesChanged = nextDiet !== current.diet || allergensChanged || nextBudget !== current.default_budget;
  let cityLocation: { lat: number; lng: number } | undefined;
  if (cityChanged || preferencesChanged) {
    const cart = await db.get<{ item_count: number | string }>(`
      SELECT COUNT(ci.id) AS item_count
      FROM carts c LEFT JOIN cart_items ci ON ci.cart_id = c.id
      WHERE c.user_id = ?
    `, userId);
    if (Number(cart?.item_count || 0) > 0) {
      const message = cityChanged
        ? 'Remove your cart items before changing delivery city.'
        : 'Remove your cart items before changing diet, allergens, or budget.';
      throw new ApiError(409, 'CART_NOT_EMPTY', message);
    }
  }

  if (cityChanged) {
    const location = await db.get<{ lat: number | string | null; lng: number | string | null }>(`
      SELECT AVG(lat) AS lat, AVG(lng) AS lng FROM restaurants WHERE city = ?
    `, patch.city);
    if (location?.lat === null || location?.lat === undefined || location.lng === null || location.lng === undefined) {
      throw new ApiError(400, 'CITY_NOT_AVAILABLE', 'Choose a city served by Twiggy.');
    }
    cityLocation = { lat: Number(location.lat), lng: Number(location.lng) };
  }
  const values = {
    name: typeof patch.name === 'string' ? patch.name : current.name,
    address: typeof patch.address === 'string' ? patch.address : current.address,
    city: typeof patch.city === 'string' ? patch.city : current.city,
    lat: typeof patch.lat === 'number' ? patch.lat : cityLocation?.lat ?? current.lat,
    lng: typeof patch.lng === 'number' ? patch.lng : cityLocation?.lng ?? current.lng,
    diet: nextDiet as UserProfile['diet'],
    allergens: nextAllergens,
    default_budget: nextBudget,
    preferred_restaurants: Array.isArray(patch.preferred_restaurants)
      ? (patch.preferred_restaurants as string[])
      : current.preferred_restaurants,
  };

  await db.run('UPDATE users SET name = ? WHERE id = ?', values.name, userId);
  await db.run(`
    UPDATE profiles
    SET address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens = ?,
        default_budget = ?, preferred_restaurants = ?
    WHERE user_id = ?
  `,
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

export async function getAvailableCities(): Promise<string[]> {
  const rows = await db.all<{ city: string }>('SELECT DISTINCT city FROM restaurants ORDER BY city');
  return rows.map((row) => row.city);
}

type GroupOrderRecord = {
  id: string;
  organizer_user_id: string;
  restaurant_id: string;
  share_token_hash: string;
  status: 'OPEN' | 'IMPORTED';
  expires_at: string;
};

async function findGroupOrder(shareToken: string, requireOpen = false): Promise<GroupOrderRecord> {
  if (shareToken.length < 32 || shareToken.length > 200) {
    throw new ApiError(404, 'GROUP_NOT_FOUND', 'Group order link is invalid or expired.');
  }
  const group = await db.get<GroupOrderRecord>(
    'SELECT * FROM group_orders WHERE share_token_hash = ?',
    hashToken(shareToken)
  );
  if (!group || new Date(group.expires_at).getTime() <= Date.now()) {
    throw new ApiError(404, 'GROUP_NOT_FOUND', 'Group order link is invalid or expired.');
  }
  if (requireOpen && group.status !== 'OPEN') {
    throw new ApiError(409, 'GROUP_CLOSED', 'This group order has already been imported and is closed.');
  }
  return group;
}

async function groupOrderSummary(group: GroupOrderRecord): Promise<Record<string, unknown>> {
  const [restaurant, rows] = await Promise.all([
    getRestaurant(group.restaurant_id),
    db.all<Record<string, unknown>>(`
      SELECT goi.id, goi.dish_id, d.name AS dish_name, goi.quantity, d.price,
        gop.name AS participant_name, goi.created_at
      FROM group_order_items goi
      JOIN dishes d ON d.id = goi.dish_id
      JOIN group_order_participants gop ON gop.id = goi.participant_id
      WHERE goi.group_id = ?
      ORDER BY goi.created_at ASC
    `, group.id),
  ]);
  return {
    id: group.id,
    status: group.status,
    expires_at: group.expires_at,
    restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine, is_open: restaurant.is_open },
    items: rows.map((row) => ({
      id: row.id,
      dish_id: row.dish_id,
      dish_name: row.dish_name,
      quantity: Number(row.quantity),
      unit_price: Number(row.price),
      participant_name: row.participant_name,
    })),
  };
}

export async function createGroupOrder(userId: string, restaurantId: string): Promise<Record<string, unknown>> {
  const [profile, restaurant] = await Promise.all([getProfile(userId), getRestaurant(restaurantId)]);
  if (restaurant.city !== profile.city) throw new ApiError(400, 'GROUP_CITY_MISMATCH', 'Choose a restaurant in your delivery city.');
  if (!restaurant.is_open) throw new ApiError(409, 'RESTAURANT_CLOSED', 'This restaurant is closed and cannot take orders.');
  const shareToken = generateToken();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const group = {
    id: `GRP-${crypto.randomUUID()}`,
    organizer_user_id: userId,
    restaurant_id: restaurant.id,
    share_token_hash: hashToken(shareToken),
    status: 'OPEN' as const,
    expires_at: expiresAt,
  };
  await db.run(`
    INSERT INTO group_orders (id, organizer_user_id, restaurant_id, share_token_hash, status, expires_at, created_at)
    VALUES (?, ?, ?, ?, 'OPEN', ?, ?)
  `, group.id, userId, restaurant.id, group.share_token_hash, expiresAt, nowIso());
  return { ...(await groupOrderSummary(group)), share_token: shareToken };
}

export async function getGroupOrder(shareToken: string): Promise<Record<string, unknown>> {
  return groupOrderSummary(await findGroupOrder(shareToken));
}

export async function joinGroupOrder(
  shareToken: string,
  input: { name: string; diet: UserProfile['diet']; allergens: string[] }
): Promise<Record<string, unknown>> {
  const group = await findGroupOrder(shareToken, true);
  const restaurant = await getRestaurant(group.restaurant_id);
  if (!restaurant.is_open) throw new ApiError(409, 'RESTAURANT_CLOSED', 'This restaurant is closed and cannot take orders.');
  const organizerProfile = await getProfile(group.organizer_user_id);
  const guestProfile = {
    ...organizerProfile,
    diet: input.diet,
    allergens: normalizeAllergens(input.allergens),
  };
  const menu = await getMenu(guestProfile, restaurant.id);
  const participantToken = generateToken();
  const participantId = `GRPP-${crypto.randomUUID()}`;
  await db.run(`
    INSERT INTO group_order_participants
      (id, group_id, name, diet, allergens, participant_token_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, participantId, group.id, input.name, input.diet, JSON.stringify(guestProfile.allergens), hashToken(participantToken), nowIso());
  return {
    participant_token: participantToken,
    restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city },
    menu: menu.filter((dish) => dish.diet_compatible && dish.allergen_safe),
    group: await groupOrderSummary(group),
  };
}

export async function addGroupOrderItem(
  shareToken: string,
  participantToken: string,
  dishId: string,
  quantity: number
): Promise<Record<string, unknown>> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
    throw new ApiError(400, 'INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_ITEM_QUANTITY}.`);
  }
  const group = await findGroupOrder(shareToken, true);
  const participant = await db.get<{ id: string; diet: UserProfile['diet']; allergens: string }>(`
    SELECT id, diet, allergens FROM group_order_participants
    WHERE group_id = ? AND participant_token_hash = ?
  `, group.id, hashToken(participantToken));
  if (!participant) throw new ApiError(401, 'GROUP_PARTICIPANT_REQUIRED', 'Join this group before adding items.');
  const [dishRow, restaurant] = await Promise.all([
    db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', dishId),
    getRestaurant(group.restaurant_id),
  ]);
  if (!dishRow || dishRow.restaurant_id !== group.restaurant_id) {
    throw new ApiError(404, 'GROUP_DISH_NOT_FOUND', 'Choose a dish from this group order’s restaurant.');
  }
  if (!restaurant.is_open) throw new ApiError(409, 'RESTAURANT_CLOSED', 'This restaurant is closed and cannot take orders.');
  const dish = dishRowToObject(dishRow);
  const safety = isDishSafeForUser({
    diet: participant.diet,
    allergens: normalizeAllergens(JSON.parse(participant.allergens)),
  }, dish);
  if (!safety.safe) {
    throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', safety.reason || 'Dish conflicts with the participant’s dietary profile.', {
      dish_id: dishId,
      conflicts: safety.conflicts,
    });
  }
  const existing = await db.get<{ quantity: number | string }>(`
    SELECT COALESCE(SUM(quantity), 0) AS quantity
    FROM group_order_items WHERE group_id = ? AND participant_id = ? AND dish_id = ?
  `, group.id, participant.id, dishId);
  if (Number(existing?.quantity || 0) + quantity > MAX_ITEM_QUANTITY) {
    throw new ApiError(400, 'INVALID_QUANTITY', `Each participant may add at most ${MAX_ITEM_QUANTITY} of one dish.`);
  }
  await db.run(`
    INSERT INTO group_order_items (id, group_id, participant_id, dish_id, quantity, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, `GRPI-${crypto.randomUUID()}`, group.id, participant.id, dishId, quantity, nowIso());
  return groupOrderSummary(group);
}

export async function importGroupOrder(userId: string, groupId: string): Promise<Record<string, unknown>> {
  const group = await db.get<GroupOrderRecord>(
    'SELECT * FROM group_orders WHERE id = ? AND organizer_user_id = ?',
    groupId,
    userId
  );
  if (!group) throw new ApiError(404, 'GROUP_NOT_FOUND', 'Group order not found for this account.');
  if (group.status !== 'OPEN' || new Date(group.expires_at).getTime() <= Date.now()) {
    throw new ApiError(409, 'GROUP_CLOSED', 'This group order is closed or expired.');
  }
  const profile = await getProfile(userId);
  const restaurant = await getRestaurant(group.restaurant_id);
  if (restaurant.city !== profile.city) throw new ApiError(409, 'GROUP_CITY_MISMATCH', 'Change back to the group restaurant’s delivery city before importing.');
  if (!restaurant.is_open) throw new ApiError(409, 'RESTAURANT_CLOSED', 'This restaurant is closed and cannot take orders.');
  const rows = await db.all<{ dish_id: string; quantity: number | string }>(`
    SELECT dish_id, SUM(quantity) AS quantity
    FROM group_order_items WHERE group_id = ? GROUP BY dish_id
  `, group.id);
  if (rows.length === 0) throw new ApiError(400, 'GROUP_ORDER_EMPTY', 'No one has added items to this group order yet.');

  const cart = await ensureCart(userId);
  if (cart.restaurant_id && cart.restaurant_id !== group.restaurant_id) {
    throw new ApiError(409, 'CART_RESTAURANT_CONFLICT', 'Empty your cart or use the same restaurant before importing this group order.');
  }

  const dishes = await Promise.all(rows.map(async (row) => {
    const quantity = Number(row.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new ApiError(400, 'INVALID_QUANTITY', `The group quantity for a dish cannot exceed ${MAX_ITEM_QUANTITY}.`);
    }
    const dishRow = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', row.dish_id);
    if (!dishRow || dishRow.restaurant_id !== group.restaurant_id) {
      throw new ApiError(409, 'GROUP_DISH_CHANGED', 'A group dish is no longer available from this restaurant.');
    }
    const dish = dishRowToObject(dishRow);
    const safety = isDishSafeForUser(profile, dish);
    if (!safety.safe) {
      throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', `Group item ${dish.name} conflicts with your profile.`, {
        dish_id: dish.id,
        conflicts: safety.conflicts,
      });
    }
    return { dish, quantity };
  }));

  await withTransaction(async (tx) => {
    const imported = await tx.run(`
      UPDATE group_orders SET status = 'IMPORTED'
      WHERE id = ? AND organizer_user_id = ? AND status = 'OPEN' AND expires_at > ?
    `, group.id, userId, nowIso());
    if (imported.changes !== 1) throw new ApiError(409, 'GROUP_CLOSED', 'This group order was already imported or expired.');

    const lockedCart = await tx.get<{ id: string; restaurant_id: string | null }>(
      'SELECT id, restaurant_id FROM carts WHERE id = ? FOR UPDATE',
      cart.id
    );
    if (!lockedCart) throw new ApiError(404, 'CART_NOT_FOUND', 'Could not load your cart.');
    if (lockedCart.restaurant_id && lockedCart.restaurant_id !== group.restaurant_id) {
      throw new ApiError(409, 'CART_RESTAURANT_CONFLICT', 'Empty your cart or use the same restaurant before importing this group order.');
    }
    for (const { dish, quantity } of dishes) {
      const existing = await tx.get<{ id: string; quantity: number | string }>(
        'SELECT id, quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?',
        cart.id,
        dish.id
      );
      const nextQuantity = Number(existing?.quantity || 0) + quantity;
      if (nextQuantity > MAX_ITEM_QUANTITY) {
        throw new ApiError(400, 'INVALID_QUANTITY', `Cart quantity for ${dish.name} would exceed ${MAX_ITEM_QUANTITY}.`);
      }
      if (existing) {
        await tx.run('UPDATE cart_items SET quantity = ? WHERE id = ?', nextQuantity, existing.id);
      } else {
        await tx.run(`
          INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price)
          VALUES (?, ?, ?, ?, ?)
        `, `CI-${crypto.randomUUID()}`, cart.id, dish.id, quantity, dish.price);
      }
    }
    await tx.run('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', group.restaurant_id, nowIso(), cart.id);
  });
  return { group_id: group.id, status: 'IMPORTED', cart: await getCart(userId) };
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

export async function searchRestaurants(profile: UserProfile, filters: Record<string, unknown>): Promise<RestaurantWithEta[]> {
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

  const rows = await db.all<Record<string, unknown>>(sql, ...args);
  const diet = (typeof filters.diet === 'string' ? filters.diet : profile.diet) as UserProfile['diet'];
  const allergens = normalizeAllergens([
    ...profile.allergens,
    ...(Array.isArray(filters.allergens) ? (filters.allergens as string[]) : []),
  ]);
  const dishesByRestaurant = new Map<string, Dish[]>();
  if (rows.length) {
    const restaurantIds = rows.map((row) => row.id as string);
    const dishRows = await db.all<Record<string, unknown>>(
      `SELECT * FROM dishes WHERE restaurant_id IN (${restaurantIds.map(() => '?').join(', ')})`,
      ...restaurantIds
    );
    for (const dishRow of dishRows) {
      const dish = dishRowToObject(dishRow);
      const dishes = dishesByRestaurant.get(dish.restaurant_id) || [];
      dishes.push(dish);
      dishesByRestaurant.set(dish.restaurant_id, dishes);
    }
  }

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
    const restaurantDishes = dishesByRestaurant.get(restaurant.id) || [];
    if (typeof filters.max_price === 'number' && !restaurantDishes.some((dish) => dish.price <= (filters.max_price as number))) continue;
    const safeCount = restaurantDishes.filter((dish) => isDishSafeForUser({ diet, allergens }, dish).safe).length;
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

export async function getRestaurant(restaurantId: string): Promise<Restaurant> {
  const row = await db.get<Record<string, unknown>>('SELECT * FROM restaurants WHERE id = ?', restaurantId);
  if (!row) throw new ApiError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found.');
  const restaurant = restaurantRowToObject(row);
  restaurant.description = sanitizeUntrustedText(restaurant.description).safe_text;
  return restaurant;
}

export async function getMenu(
  profile: UserProfile,
  restaurantId: string,
  filters: Record<string, unknown> = {}
): Promise<DishWithEta[]> {
  const restaurant = await getRestaurant(restaurantId);
  const diet = (typeof filters.diet === 'string' ? filters.diet : profile.diet) as UserProfile['diet'];
  const allergens = normalizeAllergens([
    ...profile.allergens,
    ...(Array.isArray(filters.allergens) ? (filters.allergens as string[]) : []),
  ]);
  const rows = await db.all<Record<string, unknown>>('SELECT * FROM dishes WHERE restaurant_id = ?', restaurantId);

  const dishes: DishWithEta[] = [];
  for (const row of rows) {
    const dish = dishRowToObject(row);
    if (typeof filters.query === 'string' && !dish.name.toLowerCase().includes(filters.query.trim().toLowerCase())) continue;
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

export async function getCart(userId: string): Promise<CartSummary> {
  const cart = await ensureCart(userId);
  const profile = await getProfile(userId);
  const items = await db.all<Record<string, unknown>>(`
    SELECT ci.id, ci.cart_id, ci.dish_id, ci.quantity, ci.unit_price,
      d.name, d.restaurant_id, d.prep_minutes, d.allergens, d.veg_type, d.jain_friendly
    FROM cart_items ci
    JOIN dishes d ON d.id = ci.dish_id
    WHERE ci.cart_id = ?
  `, cart.id);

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
    const restaurant = await getRestaurant(itemRestaurantId);
    if (!restaurant.is_open) {
      warnings.push(`${restaurant.name} is currently closed.`);
    }

    const allergens = normalizeAllergens(JSON.parse(row.allergens as string));
    const dishRow = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', row.dish_id as string);
    if (!dishRow) throw new ApiError(404, 'DISH_NOT_FOUND', 'Dish in cart no longer exists.');
    const dish = dishRowToObject(dishRow);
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

  const restaurant = restaurantId ? await getRestaurant(restaurantId) : null;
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

export async function addToCart(userId: string, dishId: string, quantity: number): Promise<CartSummary> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
    throw new ApiError(400, 'INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_ITEM_QUANTITY}.`);
  }
  const dishRow = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', dishId);
  if (!dishRow) throw new ApiError(404, 'DISH_NOT_FOUND', 'Dish not found.');
  const dish = dishRowToObject(dishRow);
  const profile = await getProfile(userId);
  const safety = isDishSafeForUser(profile, dish);
  if (!safety.safe) {
    throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', safety.reason || 'Dish conflicts with profile constraints.', {
      dish_id: dish.id,
      conflicts: safety.conflicts,
    });
  }

  const restaurant = await getRestaurant(dish.restaurant_id);
  if (!restaurant.is_open) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', `${restaurant.name} is currently closed.`);
  }

  const cart = await ensureCart(userId);
  if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
    throw new ApiError(409, 'CART_RESTAURANT_CONFLICT', 'The cart contains items from another restaurant. Remove them before adding this dish.');
  }
  await db.run('UPDATE carts SET restaurant_id = ?, updated_at = ? WHERE id = ?', dish.restaurant_id, nowIso(), cart.id);

  const existing = await db.get<{ id: string; quantity: number }>('SELECT id, quantity FROM cart_items WHERE cart_id = ? AND dish_id = ?', cart.id, dishId);
  if (existing) {
    const newQuantity = existing.quantity + quantity;
    if (newQuantity > MAX_ITEM_QUANTITY) {
      throw new ApiError(400, 'INVALID_QUANTITY', `Quantity cannot exceed ${MAX_ITEM_QUANTITY}.`);
    }
    await db.run('UPDATE cart_items SET quantity = ? WHERE id = ?', newQuantity, existing.id);
  } else {
    await db.run(`
      INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price)
      VALUES (?, ?, ?, ?, ?)
    `, `CI-${crypto.randomUUID()}`, cart.id, dishId, quantity, dish.price);
  }
  await db.run('UPDATE carts SET updated_at = ? WHERE id = ?', nowIso(), cart.id);
  return getCart(userId);
}

export async function updateCartItem(userId: string, itemId: string, quantity: number): Promise<CartSummary> {
  const cart = await ensureCart(userId);
  const item = await db.get<{ id: string; dish_id: string }>('SELECT id, dish_id FROM cart_items WHERE id = ? AND cart_id = ?', itemId, cart.id);
  if (!item) throw new ApiError(404, 'CART_ITEM_NOT_FOUND', 'Cart item not found for this user.');

  if (quantity === 0) {
    await db.run('DELETE FROM cart_items WHERE id = ?', itemId);
  } else {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_QUANTITY) {
      throw new ApiError(400, 'INVALID_QUANTITY', `Quantity must be an integer from 1 to ${MAX_ITEM_QUANTITY}, or 0 to remove.`);
    }
    const dishRow = await db.get<Record<string, unknown>>('SELECT * FROM dishes WHERE id = ?', item.dish_id);
    if (!dishRow) throw new ApiError(404, 'DISH_NOT_FOUND', 'Dish in cart no longer exists.');
    const safety = isDishSafeForUser(await getProfile(userId), dishRowToObject(dishRow));
    if (!safety.safe) throw new ApiError(409, safety.code || 'CONSTRAINT_CONFLICT', safety.reason || 'Constraint conflict.');
    await db.run('UPDATE cart_items SET quantity = ? WHERE id = ?', quantity, itemId);
  }

  const remaining = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM cart_items WHERE cart_id = ?', cart.id);
  if (Number(remaining?.count || 0) === 0) {
    await db.run('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE id = ?', nowIso(), cart.id);
  } else {
    await db.run('UPDATE carts SET updated_at = ? WHERE id = ?', nowIso(), cart.id);
  }
  return getCart(userId);
}

export async function deleteCartItem(userId: string, itemId: string): Promise<CartSummary> {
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

export async function getPendingOrderPreview(userId: string): Promise<Record<string, unknown> | null> {
  const confirmation = await db.get<{
    id: string;
    total: number;
    expires_at: string;
    cart_snapshot: string;
    delivery_address: string;
  }>(`
    SELECT id, total, expires_at, cart_snapshot, delivery_address
    FROM confirmations
    WHERE user_id = ? AND consumed = FALSE AND expires_at > ?
    ORDER BY created_at DESC
    LIMIT 1
  `, userId, nowIso());
  if (!confirmation) return null;

  const cart = await getCart(userId);
  if (cart.items.length === 0 || cartSnapshot(cart) !== confirmation.cart_snapshot) return null;

  const deliveryAddress = confirmation.delivery_address.trim();
  if (!deliveryAddress) {
    throw new ApiError(500, 'ORDER_ADDRESS_MISSING', 'The saved order preview has no delivery address. Create a fresh preview.');
  }
  return {
    confirmation_id: confirmation.id,
    user_id: userId,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    delivery_address: deliveryAddress,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    taxes: cart.taxes,
    total: Number(confirmation.total),
    eta_minutes: cart.eta_minutes,
    requires_confirmation: Number(confirmation.total) > HIGH_VALUE_THRESHOLD_INR,
    high_value_order: Number(confirmation.total) > HIGH_VALUE_THRESHOLD_INR,
    expires_at: confirmation.expires_at,
    warnings: cart.validation_warnings,
  };
}

export async function previewOrder(
  userId: string,
  addressOverride?: string,
  confirmHighValue = false
): Promise<Record<string, unknown>> {
  const cart = await getCart(userId);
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

  const profile = await getProfile(userId);
  const deliveryAddress = addressOverride === undefined ? profile.address : addressOverride.trim();
  if (!deliveryAddress) {
    throw new ApiError(400, 'INVALID_DELIVERY_ADDRESS', 'Enter a delivery address before creating an order preview.');
  }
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
  await db.run(`
    INSERT INTO confirmations
      (id, user_id, cart_snapshot, delivery_address, total, expires_at, consumed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, FALSE, ?)
  `, confirmationId, userId, snapshot, deliveryAddress, cart.total, expiresAt, now.toISOString());

  return {
    confirmation_id: confirmationId,
    user_id: userId,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    delivery_address: deliveryAddress,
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

export async function placeOrder(
  userId: string,
  confirmationId: string,
  confirmHighValue = false
): Promise<Order> {
  const confirmation = await db.get<Record<string, unknown>>(`
    SELECT id, user_id, cart_snapshot, delivery_address, total, expires_at, consumed
    FROM confirmations
    WHERE id = ?
  `, confirmationId);
  if (!confirmation) {
    throw new ApiError(404, 'CONFIRMATION_NOT_FOUND', 'No server-generated confirmation ID was found.');
  }
  if (confirmation.user_id !== userId) {
    throw new ApiError(403, 'CONFIRMATION_USER_MISMATCH', 'This confirmation ID belongs to another user.');
  }
  if (confirmation.consumed === true || Number(confirmation.consumed) === 1) {
    throw new ApiError(409, 'CONFIRMATION_REUSED', 'This confirmation ID has already been consumed.');
  }
  if (new Date(confirmation.expires_at as string).getTime() <= Date.now()) {
    throw new ApiError(410, 'CONFIRMATION_EXPIRED', 'This confirmation ID has expired. Create a fresh preview.');
  }
  const deliveryAddress = typeof confirmation.delivery_address === 'string'
    ? confirmation.delivery_address.trim()
    : '';
  if (!deliveryAddress) {
    throw new ApiError(409, 'ORDER_ADDRESS_MISSING', 'The saved order preview has no delivery address. Create a fresh preview.');
  }

  const cart = await getCart(userId);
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

  const orderId = `ORD-${crypto.randomUUID()}`;
  const now = nowIso();
  await withTransaction(async (tx) => {
    const consumed = await tx.run(`
      UPDATE confirmations SET consumed = TRUE WHERE id = ? AND user_id = ? AND consumed = FALSE
    `, confirmationId, userId);
    if (consumed.changes !== 1) {
      throw new ApiError(409, 'CONFIRMATION_REUSED', 'This confirmation ID has already been consumed.');
    }

    await tx.run(`
      INSERT INTO orders
        (id, user_id, restaurant_id, restaurant_name, delivery_address, status, subtotal,
         delivery_fee, taxes, total, eta_minutes, confirmation_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?)
    `, orderId, userId, cart.restaurant_id, cart.restaurant_name, deliveryAddress, cart.subtotal,
    cart.delivery_fee, cart.taxes, cart.total, cart.eta_minutes, confirmationId, now, now);

    for (const item of cart.items) {
      await tx.run(`
        INSERT INTO order_items
          (id, order_id, dish_id, display_name, quantity, unit_price, line_total, allergens, veg_type)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, `OI-${crypto.randomUUID()}`, orderId, item.dish_id, item.display_name, item.quantity,
      item.unit_price, item.line_total, JSON.stringify(item.allergens), item.veg_type);
      await tx.run('DELETE FROM cart_items WHERE id = ?', item.id);
    }
    await tx.run(`
      INSERT INTO order_status_events (id, order_id, status, note, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, `OSE-${crypto.randomUUID()}`, orderId, 'PLACED', 'Order placed and awaiting restaurant acceptance.', now);
    await tx.run('UPDATE carts SET restaurant_id = NULL, updated_at = ? WHERE user_id = ?', now, userId);
  });

  scheduleOrderSimulation(orderId);
  return getOrder(userId, orderId);
}

export async function addOrderStatusEvent(orderId: string, status: OrderStatus, note: string, tx: QueryAdapter = db): Promise<void> {
  await tx.run(`
    INSERT INTO order_status_events (id, order_id, status, note, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, `OSE-${crypto.randomUUID()}`, orderId, status, note, nowIso());
  await tx.run('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?', status, nowIso(), orderId);
}

export async function getOrder(userId: string, orderId: string): Promise<Order> {
  const row = await db.get<Record<string, unknown>>('SELECT * FROM orders WHERE id = ? AND user_id = ?', orderId, userId);
  if (!row) throw new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found for this user.');

  const itemRows = await db.all<Record<string, unknown>>('SELECT * FROM order_items WHERE order_id = ?', orderId);
  const eventRows = await db.all<Record<string, unknown>>(`
    SELECT * FROM order_status_events WHERE order_id = ? ORDER BY created_at ASC
  `, orderId);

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

export async function listOrders(userId: string): Promise<Order[]> {
  const rows = await db.all<{ id: string }>('SELECT id FROM orders WHERE user_id = ? ORDER BY created_at DESC', userId);
  return Promise.all(rows.map((row) => getOrder(userId, row.id)));
}

export async function cancelOrder(userId: string, orderId: string): Promise<Order> {
  const order = await getOrder(userId, orderId);
  if (order.status === 'CANCELLED') {
    return order;
  }
  if (order.status === 'OUT_FOR_DELIVERY' || order.status === 'DELIVERED') {
    throw new ApiError(409, 'CANCEL_NOT_ALLOWED', `Order cannot be cancelled after ${order.status}.`);
  }
  await addOrderStatusEvent(orderId, 'CANCELLED', 'Order cancelled by the user.');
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

  timers.push(setTimeout(() => { void advanceIfActive(orderId, 'ACCEPTED', 'Restaurant accepted the order.'); }, acceptedMs));
  timers.push(setTimeout(() => { void advanceIfActive(orderId, 'PREPARING', 'The kitchen is preparing the order.'); }, acceptedMs + preparingMs));
  timers.push(setTimeout(() => { void advanceIfActive(orderId, 'OUT_FOR_DELIVERY', 'The order is out for delivery.'); }, acceptedMs + preparingMs + outForDeliveryMs));
  timers.push(setTimeout(() => { void advanceIfActive(orderId, 'DELIVERED', 'The order was delivered.'); }, acceptedMs + preparingMs + outForDeliveryMs + deliveredMs));
  orderTimers.set(orderId, timers);
}

async function advanceIfActive(orderId: string, status: OrderStatus, note: string): Promise<void> {
  const row = await db.get<{ status: string }>('SELECT status FROM orders WHERE id = ?', orderId);
  if (!row || row.status === 'CANCELLED') return;
  await addOrderStatusEvent(orderId, status, note);
}
