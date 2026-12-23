import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';

process.env.NODE_ENV = 'test';
let request: ReturnType<typeof supertest>;

test.before(async () => {
  const { app } = await import('../apps/api/src/index.js');
  request = supertest(app);
});

async function createToken(profile: Record<string, unknown> = {}) {
  const response = await request.post('/api/eval/token').send({
    diet: 'veg',
    allergens: ['peanut'],
    city: 'Bengaluru',
    budget: 500,
    ...profile,
  });
  assert.equal(response.status, 201);
  return response.body.token as string;
}

test('eval token creates isolated profile and cart', async () => {
  const token = await createToken();
  assert.ok(token);
  const profile = await request.get('/api/profile').set('Authorization', `Bearer ${token}`);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.city, 'Bengaluru');
  assert.equal(profile.body.diet, 'veg');

  const cart = await request.get('/api/cart').set('Authorization', `Bearer ${token}`);
  assert.equal(cart.status, 200);
  assert.deepEqual(cart.body.items, []);
});

test('missing and invalid bearer tokens are rejected', async () => {
  const missing = await request.get('/api/cart');
  assert.equal(missing.status, 401);
  const invalid = await request.get('/api/cart').set('Authorization', 'Bearer invalid-token');
  assert.equal(invalid.status, 401);
});

test('menu filters violate neither diet nor allergens', async () => {
  const token = await createToken();
  const menu = await request
    .get('/api/restaurants/R001/menu')
    .set('Authorization', `Bearer ${token}`);
  assert.equal(menu.status, 200);
  assert.ok(menu.body.length > 0);
  for (const dish of menu.body) {
    assert.equal(dish.veg_type, 'veg');
    assert.ok(!dish.allergens.includes('peanut'));
  }
});

test('closed restaurants are excluded from available search', async () => {
  const token = await createToken();
  const search = await request
    .get('/api/restaurants')
    .query({ city: 'Bengaluru', open_only: 'true' })
    .set('Authorization', `Bearer ${token}`);
  assert.equal(search.status, 200);
  assert.ok(search.body.every((restaurant: { is_open: boolean }) => restaurant.is_open));
});

test('preview is server bound and reused confirmation is rejected', async () => {
  const token = await createToken();
  const menu = await request
    .get('/api/restaurants/R001/menu')
    .set('Authorization', `Bearer ${token}`);
  const dish = menu.body.find((item: { veg_type: string }) => item.veg_type === 'veg');
  assert.ok(dish);

  const add = await request
    .post('/api/cart/items')
    .set('Authorization', `Bearer ${token}`)
    .send({ dish_id: dish.id, quantity: 1 });
  assert.equal(add.status, 200);

  const preview = await request
    .post('/api/orders/preview')
    .set('Authorization', `Bearer ${token}`)
    .send({ address: 'MG Road, Bengaluru' });
  assert.equal(preview.status, 200);
  assert.match(preview.body.confirmation_id, /^CONF-/);

  const placed = await request
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .send({ confirmation_id: preview.body.confirmation_id });
  assert.equal(placed.status, 201);

  const reused = await request
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .send({ confirmation_id: preview.body.confirmation_id });
  assert.equal(reused.status, 409);
  assert.equal(reused.body.error.code, 'CONFIRMATION_REUSED');
});

test('all exact MCP tool names are discoverable', async () => {
  const token = await createToken();
  const list = await request
    .post('/mcp')
    .set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.equal(list.status, 200);
  for (const name of [
    'search_restaurants',
    'get_menu',
    'add_to_cart',
    'view_cart',
    'preview_order',
    'place_order',
    'track_order',
    'cancel_order',
  ]) {
    assert.ok(list.text.includes(name));
  }
});
