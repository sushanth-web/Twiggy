import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool, type PoolClient } from 'pg';
import type { Dish, Restaurant } from '@twiggy/shared';

const sourceDir = path.dirname(fileURLToPath(import.meta.url));
export const workspaceRoot = path.resolve(sourceDir, '../../../');
dotenv.config({ path: path.resolve(workspaceRoot, '.env') });

let pool: Pool | undefined;
let initialized = false;
let initialization: Promise<void> | undefined;

export interface QueryAdapter {
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<{ changes: number }>;
}

function pgSql(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`)
    .replace(/\bis_open\s*=\s*1\b/gi, 'is_open = TRUE')
    .replace(/\bis_open\s*=\s*0\b/gi, 'is_open = FALSE')
    .replace(/\bjain_friendly\s*=\s*1\b/gi, 'jain_friendly = TRUE')
    .replace(/\bjain_friendly\s*=\s*0\b/gi, 'jain_friendly = FALSE')
    .replace(/\bconsumed\s*=\s*1\b/gi, 'consumed = TRUE')
    .replace(/\bconsumed\s*=\s*0\b/gi, 'consumed = FALSE');
}

function adapter(client?: PoolClient): QueryAdapter {
  const connection = () => {
    if (!pool) throw new Error('Database is not initialized. Set DATABASE_URL and initialize the database first.');
    return client || pool;
  };
  return {
    async get<T>(sql: string, ...params: unknown[]) {
      const result = await connection().query(pgSql(sql), params);
      return result.rows[0] as T | undefined;
    },
    async all<T>(sql: string, ...params: unknown[]) {
      const result = await connection().query(pgSql(sql), params);
      return result.rows as T[];
    },
    async run(sql: string, ...params: unknown[]) {
      const result = await connection().query(pgSql(sql), params);
      return { changes: result.rowCount || 0 };
    },
  };
}

export const db: QueryAdapter = adapter();

export async function withTransaction<T>(operation: (tx: QueryAdapter) => Promise<T>): Promise<T> {
  if (!pool) throw new Error('Database is not initialized. Set DATABASE_URL and initialize the database first.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await operation(adapter(client));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const POSTGRES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL, google_sub TEXT, name TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    address TEXT NOT NULL, city TEXT NOT NULL, lat DOUBLE PRECISION, lng DOUBLE PRECISION,
    diet TEXT NOT NULL, allergens TEXT NOT NULL, default_budget DOUBLE PRECISION,
    preferred_restaurants TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS access_tokens (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL, expires_at TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_access_token_hash ON access_tokens(token_hash);
  CREATE TABLE IF NOT EXISTS restaurants (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL,
    description TEXT NOT NULL, lat DOUBLE PRECISION NOT NULL, lng DOUBLE PRECISION NOT NULL,
    rating DOUBLE PRECISION NOT NULL, open_hours TEXT NOT NULL, is_open BOOLEAN NOT NULL,
    price_band INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city);
  CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);
  CREATE INDEX IF NOT EXISTS idx_restaurants_rating ON restaurants(rating);
  CREATE INDEX IF NOT EXISTS idx_restaurants_open ON restaurants(is_open);
  CREATE TABLE IF NOT EXISTS dishes (
    id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name TEXT NOT NULL, veg_type TEXT NOT NULL, jain_friendly BOOLEAN NOT NULL,
    spice_level INTEGER NOT NULL, allergens TEXT NOT NULL, price DOUBLE PRECISION NOT NULL,
    prep_minutes INTEGER NOT NULL, rating DOUBLE PRECISION NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
  CREATE INDEX IF NOT EXISTS idx_dishes_veg_type ON dishes(veg_type);
  CREATE INDEX IF NOT EXISTS idx_dishes_jain ON dishes(jain_friendly);
  CREATE TABLE IF NOT EXISTS carts (
    id TEXT PRIMARY KEY, user_id TEXT UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT REFERENCES restaurants(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cart_items (
    id TEXT PRIMARY KEY, cart_id TEXT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id), quantity INTEGER NOT NULL, unit_price DOUBLE PRECISION NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_cart_items_cart ON cart_items(cart_id);
  CREATE INDEX IF NOT EXISTS idx_carts_user ON carts(user_id);
  CREATE TABLE IF NOT EXISTS confirmations (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cart_snapshot TEXT NOT NULL, delivery_address TEXT NOT NULL DEFAULT '',
    total DOUBLE PRECISION NOT NULL, expires_at TEXT NOT NULL,
    consumed BOOLEAN NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_confirmations_id_expiry ON confirmations(id, expires_at);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL, restaurant_name TEXT NOT NULL, delivery_address TEXT NOT NULL,
    status TEXT NOT NULL, subtotal DOUBLE PRECISION NOT NULL, delivery_fee DOUBLE PRECISION NOT NULL,
    taxes DOUBLE PRECISION NOT NULL, total DOUBLE PRECISION NOT NULL, eta_minutes INTEGER NOT NULL,
    confirmation_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL, display_name TEXT NOT NULL, quantity INTEGER NOT NULL,
    unit_price DOUBLE PRECISION NOT NULL, line_total DOUBLE PRECISION NOT NULL,
    allergens TEXT NOT NULL, veg_type TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS order_status_events (
    id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status TEXT NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT 'New chat',
    selected_restaurant_id TEXT, selected_dish_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL, content TEXT NOT NULL, tool_trace TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS preference_signals (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS group_orders (
    id TEXT PRIMARY KEY, organizer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id), share_token_hash TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_group_orders_owner ON group_orders(organizer_user_id, created_at);
  CREATE TABLE IF NOT EXISTS group_order_participants (
    id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
    name TEXT NOT NULL, diet TEXT NOT NULL, allergens TEXT NOT NULL,
    participant_token_hash TEXT UNIQUE NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_group_participants_group ON group_order_participants(group_id);
  CREATE TABLE IF NOT EXISTS group_order_items (
    id TEXT PRIMARY KEY, group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
    participant_id TEXT NOT NULL REFERENCES group_order_participants(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id), quantity INTEGER NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_group_items_group ON group_order_items(group_id);
  CREATE TABLE IF NOT EXISTS eval_intents (
    id INTEGER PRIMARY KEY, profile_json TEXT NOT NULL, intent_text TEXT NOT NULL, expected_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dataset_source_files (
    name TEXT PRIMARY KEY, sha256 TEXT NOT NULL, record_count INTEGER, parity_validated BOOLEAN NOT NULL,
    loaded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dataset_metadata (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
  );
`;

export function initializeDatabase(): Promise<void> {
  if (initialized) return Promise.resolve();
  if (initialization) return initialization;

  initialization = (async () => {
    const connectionString = process.env.NODE_ENV === 'test'
      ? process.env.TEST_DATABASE_URL
      : process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(process.env.NODE_ENV === 'test'
        ? 'TEST_DATABASE_URL is required; refusing to run integration tests against the application database.'
        : 'DATABASE_URL is required. Configure a Neon PostgreSQL connection string.');
    }

    pool = new Pool({
      connectionString,
      ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: true },
      max: Number(process.env.DATABASE_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    await pool.query('SELECT 1');
    for (const statement of POSTGRES_SCHEMA.split(';').map((part) => part.trim()).filter(Boolean)) {
      await pool.query(statement);
    }
    await pool.query("ALTER TABLE confirmations ADD COLUMN IF NOT EXISTS delivery_address TEXT NOT NULL DEFAULT ''");
    await pool.query(`
      UPDATE confirmations AS confirmation
      SET delivery_address = profile.address
      FROM profiles AS profile
      WHERE confirmation.user_id = profile.user_id
        AND confirmation.delivery_address = ''
    `);
    await pool.query("ALTER TABLE conversations ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT 'New chat'");
    await pool.query('DROP INDEX IF EXISTS idx_conversations_user_unique');
    await pool.query('CREATE INDEX IF NOT EXISTS idx_conversations_user_updated ON conversations(user_id, updated_at DESC)');
    await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT');
    await pool.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub)');

    await seedDataset();
    initialized = true;
  })();
  return initialization;
}

async function seedDataset(): Promise<void> {
  const restaurantCount = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM restaurants');
  const dishCount = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM dishes');
  const intentCount = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM eval_intents');
  if (Number(restaurantCount?.count) === 120 && Number(dishCount?.count) === 3000 && Number(intentCount?.count) === 40) return;

  const restaurantPath = path.resolve(workspaceRoot, 'data/twiggy_genie_v1/restaurants.json');
  const dishPath = path.resolve(workspaceRoot, 'data/twiggy_genie_v1/dishes.json');
  const intentPath = path.resolve(workspaceRoot, 'data/twiggy_genie_v1/intents.json');
  const restaurants = JSON.parse(fs.readFileSync(restaurantPath, 'utf8')) as Restaurant[];
  const dishes = JSON.parse(fs.readFileSync(dishPath, 'utf8')) as Dish[];
  const intents = JSON.parse(fs.readFileSync(intentPath, 'utf8')) as Array<{
    id: number;
    profile: Record<string, unknown>;
    text: string;
    expect: Record<string, unknown>;
  }>;

  await withTransaction(async (tx) => {
    for (const restaurant of restaurants) {
      await tx.run(`
        INSERT INTO restaurants
          (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = EXCLUDED.name, city = EXCLUDED.city, cuisine = EXCLUDED.cuisine,
          description = EXCLUDED.description, lat = EXCLUDED.lat, lng = EXCLUDED.lng,
          rating = EXCLUDED.rating, open_hours = EXCLUDED.open_hours,
          is_open = EXCLUDED.is_open, price_band = EXCLUDED.price_band
      `, restaurant.id, restaurant.name, restaurant.city, restaurant.cuisine, restaurant.description,
      restaurant.lat, restaurant.lng, restaurant.rating, restaurant.open_hours, restaurant.is_open, restaurant.price_band);
    }

    for (const dish of dishes) {
      await tx.run(`
        INSERT INTO dishes
          (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          restaurant_id = EXCLUDED.restaurant_id, name = EXCLUDED.name, veg_type = EXCLUDED.veg_type,
          jain_friendly = EXCLUDED.jain_friendly, spice_level = EXCLUDED.spice_level,
          allergens = EXCLUDED.allergens, price = EXCLUDED.price,
          prep_minutes = EXCLUDED.prep_minutes, rating = EXCLUDED.rating
      `, dish.id, dish.restaurant_id, dish.name, dish.veg_type, dish.jain_friendly,
      dish.spice_level, JSON.stringify(dish.allergens), dish.price, dish.prep_minutes, dish.rating);
    }

    for (const intent of intents) {
      await tx.run(`
        INSERT INTO eval_intents (id, profile_json, intent_text, expected_json)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          profile_json = EXCLUDED.profile_json, intent_text = EXCLUDED.intent_text,
          expected_json = EXCLUDED.expected_json
      `, intent.id, JSON.stringify(intent.profile), intent.text, JSON.stringify(intent.expect));
    }
  });

  for (const name of ['restaurants.json', 'dishes.json', 'intents.json', 'restaurants.csv', 'dishes.csv', 'README.md']) {
    const filePath = path.resolve(workspaceRoot, 'data/twiggy_genie_v1', name);
    const contents = fs.readFileSync(filePath);
    const recordCount = name.endsWith('.json')
      ? JSON.parse(contents.toString('utf8')).length
      : null;
    const parityValidated = name.endsWith('.csv') ? await validateCsvParity(name, restaurants, dishes) : true;
    await db.run(`
      INSERT INTO dataset_source_files (name, sha256, record_count, parity_validated, loaded_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        sha256 = EXCLUDED.sha256, record_count = EXCLUDED.record_count,
        parity_validated = EXCLUDED.parity_validated, loaded_at = EXCLUDED.loaded_at
    `, name, crypto.createHash('sha256').update(contents).digest('hex'), recordCount, parityValidated, new Date().toISOString());
  }

  await db.run(`
    INSERT INTO dataset_metadata (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
  `, 'twiggy_genie_v1', JSON.stringify({
    restaurants: restaurants.length,
    dishes: dishes.length,
    intents: intents.length,
    canonical_format: 'JSON',
  }), new Date().toISOString());
}

async function validateCsvParity(
  fileName: string,
  restaurants: Restaurant[],
  dishes: Dish[]
): Promise<boolean> {
  const filePath = path.resolve(workspaceRoot, 'data/twiggy_genie_v1', fileName);
  const records = parseCsv(fs.readFileSync(filePath, 'utf8'));
  const header = records[0];
  const rows = records.slice(1).map((values) => Object.fromEntries(header.map((key, index) => [key, values[index] ?? ''])));

  if (fileName === 'restaurants.csv') {
    const expected = new Map(restaurants.map((item) => [item.id, item]));
    if (rows.length !== expected.size) throw new Error('Restaurant CSV row count does not match canonical JSON.');
    for (const row of rows) {
      const item = expected.get(row.id);
      if (!item || item.name !== row.name || item.city !== row.city || item.cuisine !== row.cuisine ||
          item.description !== row.description || Number(row.lat) !== item.lat || Number(row.lng) !== item.lng ||
          Number(row.rating) !== item.rating || row.open_hours !== item.open_hours ||
          String(item.is_open) !== row.is_open.toLowerCase() || Number(row.price_band) !== item.price_band) {
        throw new Error(`Restaurant CSV record ${row.id} does not match canonical JSON.`);
      }
    }
    return true;
  }

  const expected = new Map(dishes.map((item) => [item.id, item]));
  if (rows.length !== expected.size) throw new Error('Dish CSV row count does not match canonical JSON.');
  for (const row of rows) {
    const item = expected.get(row.id);
    const csvAllergens = row.allergens ? row.allergens.split(';').filter(Boolean) : [];
    if (!item || item.restaurant_id !== row.restaurant_id || item.name !== row.name ||
        item.veg_type !== row.veg_type || String(item.jain_friendly) !== row.jain_friendly.toLowerCase() ||
        item.spice_level !== Number(row.spice_level) ||
        JSON.stringify([...item.allergens].sort()) !== JSON.stringify(csvAllergens.sort()) ||
        item.price !== Number(row.price) || item.prep_minutes !== Number(row.prep_minutes) ||
        item.rating !== Number(row.rating)) {
      throw new Error(`Dish CSV record ${row.id} does not match canonical JSON.`);
    }
  }
  return true;
}

function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (char === '"') {
      if (quoted && input[index + 1] === '"') {
        cell += '"';
        index++;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      row.push(cell);
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && input[index + 1] === '\n') index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += char;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export async function closeDatabase(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
  initialized = false;
  initialization = undefined;
}

export function hashPassword(password: string, salt: string): string {
  return crypto.pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex');
}

export function createPassword(password: string): { salt: string; hash: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: hashPassword(password, salt) };
}

export function generateToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
