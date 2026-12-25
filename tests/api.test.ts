import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import '../apps/api/src/db.js';

process.env.NODE_ENV = 'test';
let request: ReturnType<typeof supertest>;

if (!process.env.TEST_DATABASE_URL) {
  test('API integration tests require TEST_DATABASE_URL to avoid the application database', { skip: true }, () => {});
} else {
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

test('email signup and login create usable authenticated sessions', async () => {
  const email = `test-${Date.now()}@example.com`;
  const signup = await request.post('/api/auth/signup').send({
    email,
    password: 'safe-demo-password',
    name: 'Test User',
    city: 'Bengaluru',
    diet: 'veg',
    allergens: [],
  });
  assert.equal(signup.status, 201);

  const login = await request.post('/api/auth/login').send({ email, password: 'safe-demo-password' });
  assert.equal(login.status, 200);
  const profile = await request.get('/api/profile').set('Authorization', `Bearer ${login.body.token}`);
  assert.equal(profile.status, 200);
  assert.equal(profile.body.email, email);

  const logout = await request.post('/api/auth/logout').set('Authorization', `Bearer ${login.body.token}`);
  assert.equal(logout.status, 204);
  const revoked = await request.get('/api/profile').set('Authorization', `Bearer ${login.body.token}`);
  assert.equal(revoked.status, 401);
});

test('diet preferences cannot be changed while the cart contains dishes', async () => {
  const token = await createToken();
  const headers = { Authorization: `Bearer ${token}` };
  const restaurants = await request.get('/api/restaurants')
    .query({ city: 'Bengaluru', open_only: 'true', limit: 10 })
    .set(headers);
  const restaurant = restaurants.body[0];
  assert.ok(restaurant);
  const menu = await request.get(`/api/restaurants/${restaurant.id}/menu`).set(headers);
  const dish = menu.body[0];
  assert.ok(dish);
  const added = await request.post('/api/cart/items').set(headers).send({ dish_id: dish.id, quantity: 1 });
  assert.equal(added.status, 200);

  const rejected = await request.patch('/api/profile').set(headers).send({ diet: 'nonveg' });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.error.code, 'CART_NOT_EMPTY');

  const emptied = await request.delete(`/api/cart/items/${added.body.items[0].id}`).set(headers);
  assert.equal(emptied.status, 200);
  const updated = await request.patch('/api/profile').set(headers).send({ diet: 'nonveg' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.diet, 'nonveg');
});

test('Google sign-in reports missing server configuration', async () => {
  const originalClientId = process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_ID;
  try {
    const response = await request.post('/api/auth/google').send({ credential: 'not-a-real-credential' });
    assert.equal(response.status, 503);
    assert.equal(response.body.error.code, 'GOOGLE_AUTH_NOT_CONFIGURED');
  } finally {
    if (originalClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = originalClientId;
  }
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
  const token = await createToken({ address: 'MG Road, Bengaluru' });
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
    .send({ address: 'Flat 4-8, Kukatpally, Hyderabad' });
  assert.equal(preview.status, 200);
  assert.match(preview.body.confirmation_id, /^CONF-/);
  assert.equal(preview.body.delivery_address, 'Flat 4-8, Kukatpally, Hyderabad');
  const profile = await request.get('/api/profile').set('Authorization', `Bearer ${token}`);
  assert.notEqual(profile.body.address, preview.body.delivery_address);

  const placed = await request
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .send({ confirmation_id: preview.body.confirmation_id });
  assert.equal(placed.status, 201);
  assert.equal(placed.body.delivery_address, preview.body.delivery_address);

  const reused = await request
    .post('/api/orders')
    .set('Authorization', `Bearer ${token}`)
    .send({ confirmation_id: preview.body.confirmation_id });
  assert.equal(reused.status, 409);
  assert.equal(reused.body.error.code, 'CONFIRMATION_REUSED');
});

test('a web checkout preview is restored and confirmed by Genie chat', async () => {
  const token = await createToken();
  const headers = { Authorization: `Bearer ${token}` };
  const menu = await request.get('/api/restaurants/R001/menu').set(headers);
  const dish = menu.body.find((item: { price: number }) => item.price < 1500);
  assert.ok(dish, 'test restaurant should have an affordable menu item');

  const added = await request.post('/api/cart/items').set(headers).send({ dish_id: dish.id, quantity: 1 });
  assert.equal(added.status, 200);
  const preview = await request.post('/api/chat').set(headers).send({
    message: 'preview order',
    delivery_address: 'Flat 4-8, Kukatpally, Hyderabad',
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.pending_confirmation.delivery_address, 'Flat 4-8, Kukatpally, Hyderabad');

  const restored = await request.get('/api/orders/pending-preview').set(headers);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.confirmation_id, preview.body.pending_confirmation.confirmation_id);
  assert.equal(restored.body.delivery_address, preview.body.pending_confirmation.delivery_address);

  const confirmed = await request.post('/api/chat').set(headers).send({ message: 'confirm' });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.order.id.length > 0, true);
  assert.equal(confirmed.body.order.delivery_address, preview.body.pending_confirmation.delivery_address);
  assert.equal((await request.get('/api/orders/pending-preview').set(headers)).body, null);
});

test('restaurant listing intent returns restaurants instead of dish suggestions', async () => {
  const token = await createToken();
  const response = await request.post('/api/chat')
    .set('Authorization', `Bearer ${token}`)
    .send({ message: 'what restraunts are availble' });
  assert.equal(response.status, 200);
  assert.ok(response.body.restaurants.length > 0);
  assert.ok(response.body.restaurants.every((restaurant: { is_open: boolean }) => restaurant.is_open));
  assert.equal(response.body.recommendations.length, 0);
});

test('greetings do not trigger a random food search', async () => {
  const token = await createToken();
  const response = await request.post('/api/chat')
    .set('Authorization', `Bearer ${token}`)
    .send({ message: 'hi' });
  assert.equal(response.status, 200);
  assert.match(response.body.reply, /^Hi!/);
  assert.deepEqual(response.body.restaurants, []);
  assert.deepEqual(response.body.recommendations, []);
});

test('chat conversations persist independently and are isolated by user', async () => {
  const token = await createToken();
  const headers = { Authorization: `Bearer ${token}` };
  const first = await request.post('/api/chat/conversations').set(headers).send({});
  const second = await request.post('/api/chat/conversations').set(headers).send({});
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);

  const sent = await request.post('/api/chat').set(headers).send({
    message: 'hi',
    conversation_id: first.body.id,
  });
  assert.equal(sent.status, 200);

  const firstHistory = await request.get(`/api/chat/conversations/${first.body.id}`).set(headers);
  const secondHistory = await request.get(`/api/chat/conversations/${second.body.id}`).set(headers);
  assert.deepEqual(firstHistory.body.messages.map((message: { role: string }) => message.role), ['user', 'assistant']);
  assert.deepEqual(secondHistory.body.messages, []);
  const historyList = await request.get('/api/chat/conversations').set(headers);
  assert.deepEqual(historyList.body.map((conversation: { id: string }) => conversation.id), [first.body.id]);

  const otherUserToken = await createToken();
  const forbiddenConversation = await request
    .get(`/api/chat/conversations/${first.body.id}`)
    .set('Authorization', `Bearer ${otherUserToken}`);
  assert.equal(forbiddenConversation.status, 404);
});

test('group order link filters guest menu and imports only owner-safe items', async () => {
  const token = await createToken();
  const headers = { Authorization: `Bearer ${token}` };
  const restaurants = await request.get('/api/restaurants')
    .query({ city: 'Bengaluru', open_only: 'true', limit: 20 })
    .set(headers);
  const restaurant = restaurants.body[0];
  assert.ok(restaurant, 'test dataset should have an open restaurant');

  const created = await request.post('/api/groups').set(headers).send({ restaurant_id: restaurant.id });
  assert.equal(created.status, 201);
  assert.ok(created.body.share_token);
  const shareToken = created.body.share_token as string;
  const joined = await request.post(`/api/groups/${shareToken}/join`).send({
    name: 'Group guest',
    diet: 'veg',
    allergens: [],
  });
  assert.equal(joined.status, 201);
  const safeDish = joined.body.menu.find((dish: { veg_type: string; allergens: string[] }) =>
    dish.veg_type === 'veg' && !dish.allergens.includes('peanut')
  );
  assert.ok(safeDish, 'guest menu should include at least one vegetarian dish safe for the organizer');

  const added = await request.post(`/api/groups/${shareToken}/items`).send({
    participant_token: joined.body.participant_token,
    dish_id: safeDish.id,
    quantity: 1,
  });
  assert.equal(added.status, 200);
  assert.equal(added.body.items.length, 1);

  const imported = await request.post(`/api/groups/${created.body.id}/import`).set(headers);
  assert.equal(imported.status, 200);
  assert.equal(imported.body.cart.items.length, 1);
  const repeatedImport = await request.post(`/api/groups/${created.body.id}/import`).set(headers);
  assert.equal(repeatedImport.status, 409);

  const otherUser = await createToken();
  const forbidden = await request.post(`/api/groups/${created.body.id}/import`)
    .set('Authorization', `Bearer ${otherUser}`);
  assert.equal(forbidden.status, 404);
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
}
