import { initializeDatabase, db } from '../apps/api/src/db.js';

initializeDatabase();

const restaurants = db.prepare('SELECT COUNT(*) AS count FROM restaurants').get() as { count: number };
const dishes = db.prepare('SELECT COUNT(*) AS count FROM dishes').get() as { count: number };

console.log(JSON.stringify({
  ok: true,
  restaurants: restaurants.count,
  dishes: dishes.count,
  database: process.env.SQLITE_PATH || 'data/twiggy.db',
}, null, 2));
