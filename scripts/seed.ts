import { initializeDatabase, db, closeDatabase } from '../apps/api/src/db.js';

async function main(): Promise<void> {
await initializeDatabase();

const restaurants = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM restaurants');
const dishes = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM dishes');
const intents = await db.get<{ count: number | string }>('SELECT COUNT(*) AS count FROM eval_intents');
const csvSources = await db.all<{ name: string; parity_validated: boolean }>(
  'SELECT name, parity_validated FROM dataset_source_files WHERE name LIKE ?',
  '%.csv'
);

console.log(JSON.stringify({
  ok: true,
  restaurants: Number(restaurants?.count || 0),
  dishes: Number(dishes?.count || 0),
  intents: Number(intents?.count || 0),
  csv_parity: csvSources,
  database: 'PostgreSQL/Neon',
}, null, 2));
await closeDatabase();
}

main().catch((error: unknown) => {
  console.error('Dataset seed failed:', error);
  process.exitCode = 1;
});
