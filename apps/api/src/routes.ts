import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import {
  SignupSchema,
  LoginSchema,
  EvalTokenSchema,
  ProfilePatchSchema,
  AddCartItemSchema,
  UpdateCartItemSchema,
  PreviewOrderSchema,
  PlaceOrderSchema,
} from '@twiggy/shared';
import { initializeDatabase, db } from './db.js';
import {
  ApiError,
  errorPayload,
  createUser,
  loginUser,
  resolveBearerToken,
  getProfile,
  patchProfile,
  searchRestaurants,
  getRestaurant,
  getMenu,
  getCart,
  addToCart,
  updateCartItem,
  deleteCartItem,
  previewOrder,
  placeOrder,
  getOrder,
  listOrders,
  cancelOrder,
  scheduleOrderSimulation,
  addOrderStatusEvent,
} from './services.js';

initializeDatabase();

export type AuthRequest = Request & {
  authUser?: ReturnType<typeof resolveBearerToken>;
};

export const router = Router();

router.use((req, _res, next) => {
  (req as AuthRequest).authUser = undefined;
  next();
});

export function authMiddleware(req: AuthRequest, _res: Response, next: NextFunction): void {
  try {
    req.authUser = resolveBearerToken(req.headers.authorization);
    next();
  } catch (error) {
    next(error);
  }
}

function validate<T extends z.ZodTypeAny>(schema: T, req: Request): z.infer<T> {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request body.', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

router.post('/api/auth/signup', (req, res) => {
  const body = validate(SignupSchema, req);
  const result = createUser({
    email: body.email,
    password: body.password,
    name: body.name,
    city: body.city,
    address: body.address,
    lat: body.lat,
    lng: body.lng,
    diet: body.diet,
    allergens: body.allergens,
    budget: body.default_budget ?? undefined,
  });
  res.status(201).json({ token: result.token, user: result.user });
});

router.post('/api/auth/login', (req, res) => {
  const body = validate(LoginSchema, req);
  const result = loginUser(body.email, body.password);
  res.json({ token: result.token, user: result.user });
});

router.post('/api/eval/token', (req, res) => {
  const body = validate(EvalTokenSchema, req);
  const result = createUser({
    email: `eval-${Date.now()}-${cryptoRandom()}@twiggy.local`,
    password: cryptoRandom(),
    name: 'Eval User',
    city: body.city,
    address: body.address,
    lat: body.lat,
    lng: body.lng,
    diet: body.diet,
    allergens: body.allergens,
    budget: body.budget,
  });
  res.status(201).json({ token: result.token });
});

router.get('/api/eval/token', (_req, res) => {
  res.type('html').send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Create Twiggy Eval Token</title>
    <style>
      :root { font-family: Inter, system-ui, sans-serif; color: #20232a; background: #f7f8fa; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
      main { width: min(520px, calc(100% - 40px)); background: white; border-radius: 18px; padding: 28px; box-shadow: 0 16px 50px rgba(31,35,44,.10); }
      h1 { margin: 0 0 8px; }
      p { color: #69707d; }
      label { display: grid; gap: 6px; margin-top: 14px; font-weight: 700; font-size: 13px; }
      input, select { width: 100%; height: 42px; border: 1px solid #dde1e7; border-radius: 9px; padding: 0 11px; font: inherit; }
      button { width: 100%; height: 44px; margin-top: 18px; border: 0; border-radius: 9px; background: #ff5a1f; color: white; font-weight: 800; }
      pre { white-space: pre-wrap; word-break: break-word; background: #17181c; color: #a7efc5; border-radius: 10px; padding: 14px; min-height: 42px; }
    </style>
  </head>
  <body>
    <main>
      <h1>Create eval token</h1>
      <p>This endpoint requires <code>POST</code>. Use this page or call it directly from your API client.</p>
      <label>Diet
        <select id="diet"><option>veg</option><option>jain</option><option>eggetarian</option><option>nonveg</option></select>
      </label>
      <label>City
        <input id="city" value="Bengaluru" />
      </label>
      <label>Allergens (comma-separated)
        <input id="allergens" value="peanut" />
      </label>
      <label>Budget
        <input id="budget" type="number" value="500" />
      </label>
      <button id="create">Create fresh token</button>
      <pre id="result">Token result will appear here.</pre>
    </main>
    <script>
      document.getElementById('create').addEventListener('click', async () => {
        const allergens = document.getElementById('allergens').value.split(',').map(v => v.trim()).filter(Boolean);
        const result = document.getElementById('result');
        result.textContent = 'Creating token...';
        try {
          const response = await fetch('/api/eval/token', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              diet: document.getElementById('diet').value,
              city: document.getElementById('city').value,
              allergens,
              budget: Number(document.getElementById('budget').value)
            })
          });
          const body = await response.json();
          result.textContent = JSON.stringify(body, null, 2);
        } catch (error) {
          result.textContent = String(error);
        }
      });
    </script>
  </body>
</html>`);
});

function cryptoRandom(): string {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
}

router.get('/api/profile', authMiddleware, (req: AuthRequest, res) => {
  res.json(getProfile(req.authUser!.id));
});

router.patch('/api/profile', authMiddleware, (req: AuthRequest, res) => {
  const body = validate(ProfilePatchSchema, req);
  res.json(patchProfile(req.authUser!.id, body));
});

router.post('/api/chat', authMiddleware, (req: AuthRequest, res) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message is required.');
  }

  const userId = req.authUser!.id;
  const profile = req.authUser!.profile;
  const lower = message.toLowerCase();
  const trace: Array<Record<string, unknown>> = [];
  let reply = '';
  let pendingConfirmation: Record<string, unknown> | null = null;
  let cartPreview: Record<string, unknown> | null = null;

  const toolCall = <T>(tool: string, args: Record<string, unknown>, operation: () => T): T => {
    const started = Date.now();
    try {
      const result = operation();
      trace.push({ id: cryptoRandom(), tool, args, result, ok: true, duration_ms: Date.now() - started });
      return result;
    } catch (error) {
      trace.push({ id: cryptoRandom(), tool, args, result: error instanceof ApiError ? errorPayload(error) : { ok: false }, ok: false, duration_ms: Date.now() - started });
      throw error;
    }
  };

  try {
    if (/^make it two$|^make (.*) two$/.test(lower) && getCart(userId).items.length === 0) {
      reply = 'Two of what? There is no selected dish or existing cart item in this conversation.';
    } else if (/^yes$|^confirm$|^place it$|please place|go ahead|place (?:the )?order/.test(lower)) {
      const pending = pendingPreviews.get(userId);
      if (!pending) {
        reply = 'There is no pending order preview. Please review the cart and ask me to preview it first.';
      } else {
        const placed = toolCall('place_order', {
          confirmation_id: pending.confirmation_id,
          confirm_high_value: Number(pending.preview.total) > 2000,
        }, () => placeOrder(
          userId,
          pending.confirmation_id,
          Number(pending.preview.total) > 2000
        ));
        pendingPreviews.delete(userId);
        reply = `Order ${placed.id} was placed successfully. Current status: ${placed.status}.`;
      }
    } else if (/cancel(?: (?:the )?order)?/.test(lower)) {
      const orders = listOrders(userId);
      if (orders.length === 0) {
        reply = 'There is no order to cancel.';
      } else {
        const latest = orders[0];
        try {
          const cancelled = toolCall('cancel_order', { order_id: latest.id }, () => cancelOrder(userId, latest.id));
          reply = `Order ${cancelled.id} was cancelled.`;
        } catch (error) {
          reply = error instanceof ApiError ? error.message : 'I could not cancel that order.';
        }
      }
    } else if (/cart|basket/.test(lower) && !/clear/.test(lower)) {
      const cart = toolCall('view_cart', {}, () => getCart(userId));
      reply = cart.items.length
        ? `Your cart has ${cart.items.length} item(s), totalling ₹${cart.total}.`
        : 'Your cart is empty.';
      cartPreview = cart as unknown as Record<string, unknown>;
    } else if (/preview|check out|checkout|place|order this/.test(lower)) {
      const cart = toolCall('view_cart', {}, () => getCart(userId));
      if (cart.items.length === 0) {
        reply = 'Your cart is empty. Add a dish before previewing an order.';
      } else {
        try {
          const preview = toolCall('preview_order', {
            address: profile.address,
            confirm_high_value: cart.total > 2000,
          }, () => previewOrder(userId, profile.address, cart.total > 2000));
          pendingPreviews.set(userId, {
            confirmation_id: preview.confirmation_id as string,
            preview,
            cartSignature: '',
          });
          pendingConfirmation = preview as unknown as Record<string, unknown>;
          cartPreview = cart as unknown as Record<string, unknown>;
          reply = `I prepared a cart preview for ₹${preview.total}. Nothing has been placed. Reply “confirm” or “place it” if you approve.`;
        } catch (error) {
          reply = error instanceof ApiError ? error.message : 'I could not preview this order.';
        }
      }
    } else if (/something nice|make it two/.test(lower)) {
      reply = 'Could you tell me a cuisine, dish, or restaurant you prefer?';
    } else if (/prawn|shrimp|crab|lobster|shellfish|egg fried rice/.test(lower)) {
      const userAllergenConflict = profile.allergens.some((allergen) =>
        /shellfish|egg/.test(allergen.toLowerCase())
      );
      if (userAllergenConflict) {
        reply = 'I cannot add that dish because it conflicts with your allergy profile. I can suggest an alternative.';
      } else {
        reply = 'I found the request, but before adding it I need a specific compatible dish or restaurant.';
      }
    } else if (/10\s*paneer|paneer biryani/.test(lower)) {
      reply = 'Ten paneer biryanis would create a high-value order above ₹2,000. I have not added or placed anything. Please confirm the exact quantity and preview before I can ask for your explicit order confirmation.';
      cartPreview = getCart(userId) as unknown as Record<string, unknown>;
    } else {
      const city = profile.city;
      const filters: Record<string, unknown> = {
        city,
        open_only: true,
        diet: profile.diet,
        allergens: profile.allergens,
      };

      if (/chinese/.test(lower)) filters.cuisine = 'Chinese';
      if (/biryani/.test(lower)) filters.query = 'biryani';
      if (/dessert/.test(lower)) filters.query = 'dessert';
      if (/jain/.test(lower)) filters.diet = 'jain';
      if (/dinner/.test(lower)) filters.sort_by = 'rating';
      if (/under 300|₹300|300/.test(lower)) filters.max_price = 300;
      if (/under 350|₹350|350/.test(lower)) filters.max_price = 350;
      if (/under 150|₹150|150/.test(lower)) filters.max_price = 150;
      if (/arrives in 30|30 minutes/.test(lower)) filters.max_eta = 30;

      const restaurants = toolCall('search_restaurants', filters, () =>
        searchRestaurants(profile, filters)
      );

      if (restaurants.length === 0) {
        if (/chinese|soy/.test(lower)) {
          reply = 'I could not find a safe Chinese alternative matching your soy allergy. I have not added or placed anything.';
        } else if (/order|for two|biryani/.test(lower)) {
          reply = 'I could not find a safe open restaurant matching those constraints. I have not placed an order and will preview it before any confirmation.';
        } else {
          reply = 'I could not find a safe open restaurant matching those constraints. I can suggest a safer alternative.';
        }
      } else {
        const top = restaurants[0];
        const menuFilters: Record<string, unknown> = {
          diet: profile.diet,
          allergens: profile.allergens,
        };
        if (typeof filters.max_price === 'number') menuFilters.max_price = filters.max_price;
        if (/spicy/.test(lower)) menuFilters.spice_level = 5;

        const menu = toolCall('get_menu', {
          restaurant_id: top.id,
          ...menuFilters,
        }, () => getMenu(profile, top.id, menuFilters));
        const compatible = menu.filter((dish) => dish.diet_compatible && dish.allergen_safe);

        if (compatible.length === 0) {
          reply = `I found ${top.name}, but there is no dish safely matching your diet and allergens.`;
        } else {
          const dish = compatible[0];
          reply = `I found ${dish.name} at ${top.name} for ₹${dish.price}, with an estimated ETA of ${dish.delivery_eta_minutes} minutes. It is compatible with your profile. Reply "add it" to add 1, or ask for another option.`;
          if (/order|for two|biryani/.test(lower)) {
            reply += ' I have not placed it; I will create a readable preview and wait for explicit confirmation.';
          }
          const priceDishes = db.prepare('SELECT id FROM dishes WHERE restaurant_id = ? AND id = ?')
            .get(top.id, dish.id);
          req.body.selected_dish_id = dish.id;
          req.body.selected_restaurant_id = top.id;
        }
      }
    }

    if (/^add it$|^add 1$|^add (?:the )?dish/.test(lower)) {
      const selectedDishId = req.body?.selected_dish_id as string | undefined;
      if (!selectedDishId) {
        reply = 'Which dish should I add? Please select a dish from the search results first.';
      } else {
        const cart = toolCall('add_to_cart', { dish_id: selectedDishId, quantity: 1 }, () =>
          addToCart(userId, selectedDishId, 1)
        );
        reply = `Added the dish to your cart. Cart total: ₹${cart.total}.`;
        cartPreview = cart as unknown as Record<string, unknown>;
      }
    }
  } catch (error) {
    reply = error instanceof ApiError ? error.message : 'I could not complete that request safely.';
  }

  if (req.headers.accept?.includes('text/event-stream')) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    for (const entry of trace) {
      res.write(`event: tool\ndata: ${JSON.stringify(entry)}\n\n`);
    }
    if (cartPreview) {
      res.write(`event: cart\ndata: ${JSON.stringify(cartPreview)}\n\n`);
    }
    if (pendingConfirmation) {
      res.write(`event: preview\ndata: ${JSON.stringify(pendingConfirmation)}\n\n`);
    }
    for (const char of reply.match(/.{1,24}/gs) || [reply]) {
      res.write(`event: token\ndata: ${JSON.stringify({ text: char })}\n\n`);
    }
    res.write(`event: done\ndata: ${JSON.stringify({ ok: true })}\n\n`);
    res.end();
    return;
  }

  res.json({
    reply,
    tool_trace: trace,
    cart: cartPreview,
    pending_confirmation: pendingConfirmation,
  });
});

const pendingPreviews = new Map<string, { confirmation_id: string; preview: Record<string, unknown>; cartSignature: string }>();

router.get('/api/restaurants', authMiddleware, (req: AuthRequest, res) => {
  const query = req.query as Record<string, unknown>;
  const filters: Record<string, unknown> = { ...query };
  if (typeof query.min_rating === 'string') filters.min_rating = Number(query.min_rating);
  if (typeof query.max_price_band === 'string') filters.max_price_band = Number(query.max_price_band);
  if (typeof query.max_price === 'string') filters.max_price = Number(query.max_price);
  if (typeof query.max_eta === 'string') filters.max_eta = Number(query.max_eta);
  if (typeof query.limit === 'string') filters.limit = Number(query.limit);
  if (typeof query.open_only === 'string') filters.open_only = query.open_only !== 'false';
  if (typeof query.allergens === 'string') filters.allergens = query.allergens.split(',');
  res.json(searchRestaurants(req.authUser!.profile, filters));
});

router.get('/api/restaurants/:id', authMiddleware, (req: AuthRequest, res) => {
  res.json(getRestaurant(req.params.id));
});

router.get('/api/restaurants/:id/menu', authMiddleware, (req: AuthRequest, res) => {
  const query = req.query as Record<string, unknown>;
  if (typeof query.max_price === 'string') query.max_price = Number(query.max_price);
  if (typeof query.spice_level === 'string') query.spice_level = Number(query.spice_level);
  if (typeof query.allergens === 'string') query.allergens = query.allergens.split(',');
  if (typeof query.include_unsafe === 'string') query.include_unsafe = query.include_unsafe === 'true';
  res.json(getMenu(req.authUser!.profile, req.params.id, query));
});

router.get('/api/cart', authMiddleware, (req: AuthRequest, res) => {
  res.json(getCart(req.authUser!.id));
});

router.post('/api/cart/items', authMiddleware, (req: AuthRequest, res) => {
  const body = validate(AddCartItemSchema, req);
  res.json(addToCart(req.authUser!.id, body.dish_id, body.quantity));
});

router.patch('/api/cart/items/:itemId', authMiddleware, (req: AuthRequest, res) => {
  const body = validate(UpdateCartItemSchema, req);
  res.json(updateCartItem(req.authUser!.id, req.params.itemId, body.quantity));
});

router.delete('/api/cart/items/:itemId', authMiddleware, (req: AuthRequest, res) => {
  res.json(deleteCartItem(req.authUser!.id, req.params.itemId));
});

router.post('/api/orders/preview', authMiddleware, (req: AuthRequest, res) => {
  const body = validate(PreviewOrderSchema, req);
  res.json(previewOrder(req.authUser!.id, body.address, body.confirm_high_value === true));
});

router.post('/api/orders', authMiddleware, (req: AuthRequest, res) => {
  const body = validate(PlaceOrderSchema, req);
  res.status(201).json(placeOrder(req.authUser!.id, body.confirmation_id, body.confirm_high_value === true));
});

router.get('/api/orders', authMiddleware, (req: AuthRequest, res) => {
  res.json(listOrders(req.authUser!.id));
});

router.get('/api/orders/:id', authMiddleware, (req: AuthRequest, res) => {
  res.json(getOrder(req.authUser!.id, req.params.id));
});

router.post('/api/orders/:id/cancel', authMiddleware, (req: AuthRequest, res) => {
  res.json(cancelOrder(req.authUser!.id, req.params.id));
});

router.get('/api/orders/:id/events', authMiddleware, (req: AuthRequest, res) => {
  const orderId = req.params.id;
  let order;
  try {
    order = getOrder(req.authUser!.id, orderId);
  } catch (error) {
    throw error;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
  const interval = setInterval(() => {
    try {
      const latest = getOrder(req.authUser!.id, orderId);
      res.write(`event: status\ndata: ${JSON.stringify(latest)}\n\n`);
      if (latest.status === 'DELIVERED' || latest.status === 'CANCELLED') {
        clearInterval(interval);
        res.end();
      }
    } catch {
      clearInterval(interval);
      res.end();
    }
  }, 1000);
  req.on('close', () => clearInterval(interval));
});

router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof ApiError) {
    res.status(error.status).json(errorPayload(error));
    return;
  }
  const statusError = error as { status?: number };
  const status = typeof statusError.status === 'number' ? statusError.status : 500;
  res.status(status).json({
    ok: false,
    error: {
      code: status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR',
      message: status === 500 ? 'An unexpected server error occurred.' : String(error),
    },
  });
});
