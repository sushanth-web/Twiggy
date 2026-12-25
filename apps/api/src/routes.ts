import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { analyzeGenieMessage } from './ai.js';
import {
  normalizeAllergens,
  SignupSchema,
  LoginSchema,
  EvalTokenSchema,
  ProfilePatchSchema,
  AddCartItemSchema,
  UpdateCartItemSchema,
  PreviewOrderSchema,
  PlaceOrderSchema,
  CreateGroupOrderSchema,
  JoinGroupOrderSchema,
  AddGroupOrderItemSchema,
} from '@twiggy/shared';
import {
  ApiError,
  errorPayload,
  createUser,
  loginUser,
  loginWithGoogle,
  resolveBearerToken,
  revokeBearerToken,
  getConversationContext,
  createConversation,
  listConversations,
  getRecentConversationContext,
  updateConversationSelection,
  saveConversationMessage,
  getConversationHistory,
  getProfile,
  patchProfile,
  getAvailableCities,
  createGroupOrder,
  getGroupOrder,
  joinGroupOrder,
  addGroupOrderItem,
  importGroupOrder,
  searchRestaurants,
  getRestaurant,
  getMenu,
  getCart,
  addToCart,
  updateCartItem,
  deleteCartItem,
  previewOrder,
  getPendingOrderPreview,
  placeOrder,
  getOrder,
  listOrders,
  cancelOrder,
  scheduleOrderSimulation,
  addOrderStatusEvent,
} from './services.js';

export type AuthRequest = Request & {
  authUser?: Awaited<ReturnType<typeof resolveBearerToken>>;
};

export const router = Router();
const asyncHandler = (
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>
) => (req: Request, res: Response, next: NextFunction) => {
  void handler(req, res, next).catch(next);
};

router.use((req, _res, next) => {
  (req as AuthRequest).authUser = undefined;
  next();
});

export const authMiddleware = asyncHandler(async (req, _res, next) => {
  (req as AuthRequest).authUser = await resolveBearerToken(req.headers.authorization);
  next();
});

function validate<T extends z.ZodTypeAny>(schema: T, req: Request): z.infer<T> {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request body.', {
      issues: result.error.issues,
    });
  }
  return result.data;
}

router.post('/api/auth/signup', asyncHandler(async (req, res) => {
  const body = validate(SignupSchema, req);
  const result = await createUser({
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
}));

router.post('/api/auth/login', asyncHandler(async (req, res) => {
  const body = validate(LoginSchema, req);
  const result = await loginUser(body.email, body.password);
  res.json({ token: result.token, user: result.user });
}));

router.post('/api/auth/google', asyncHandler(async (req, res) => {
  const credential = typeof req.body?.credential === 'string' ? req.body.credential : '';
  if (!credential) throw new ApiError(400, 'VALIDATION_ERROR', 'Google credential is required.');
  res.json(await loginWithGoogle(credential));
}));

router.post('/api/auth/logout', authMiddleware, asyncHandler(async (req, res) => {
  await revokeBearerToken(req.headers.authorization);
  res.status(204).end();
}));

router.post('/api/eval/token', asyncHandler(async (req, res) => {
  const body = validate(EvalTokenSchema, req);
  const result = await createUser({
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
}));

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

function isRestaurantBrowseRequest(text: string): boolean {
  const mentionsRestaurant = /\b(?:restaurants?|restraunts?|resturants?|restuarants?|rstraunts?|places)\b/.test(text);
  return mentionsRestaurant && (
    /\b(?:list|show|browse|find|what|which|available|availble|open|nearby|all)\b/.test(text) ||
    /^(?:restaurants?|restraunts?|resturants?|restuarants?|rstraunts?|places)$/.test(text.trim())
  );
}

function getDishListQuery(text: string): string | undefined {
  const asksForList = (
    /\b(?:all|every|list|show|give)\b/.test(text) &&
      /\b(?:dish|dishes|items?|options?|varieties|types)\b/.test(text)
  ) || /\b(?:all|every)\s+(?:the\s+)?(?:dosa|idli|biryani|biriyani|pizza|burger|paneer|pasta|noodles?|sandwich|thali|paratha|vada|chai|coffee)s?\b/.test(text);
  if (!asksForList) return undefined;
  const dish = text.match(/\b(dosas?|idlis?|biryani|biriyani|pizzas?|burgers?|paneer|pastas?|noodles?|sandwiches?|thalis?|parathas?|vada|chai|coffee)\b/i)?.[1];
  if (!dish) return undefined;
  return dish.toLowerCase().replace(/s$/, '') === 'biriyani' ? 'biryani' : dish.toLowerCase().replace(/s$/, '');
}

function toHinglishReply(reply: string): string {
  let match = reply.match(/^I found (.+) at (.+) for ₹([\d.]+), with an estimated ETA of (\d+) minutes\. It matches your search and profile\..*$/);
  if (match) return `${match[1]} ${match[2]} mein ₹${match[3]} ka mila; delivery lagbhag ${match[4]} minute mein hai. Yeh aapki profile ke liye safe hai. Cart mein add karne ke liye “add it” bhejein—order aapki confirmation ke bina place nahi hoga.`;

  match = reply.match(/^Here are (\d+) open restaurants in (.+?): (.+)\. Choose one to see its menu\.$/);
  if (match) return `${match[2]} mein ${match[1]} restaurants abhi open hain: ${match[3]}. Menu dekhne ke liye kisi restaurant ko select karein.`;

  match = reply.match(/^Order (.+) was placed successfully\. Current status: (.+)\.$/);
  if (match) return `Aapka order ${match[1]} place ho gaya hai. Abhi status: ${match[2]}.`;
  match = reply.match(/^Order (.+) was cancelled\.$/);
  if (match) return `Aapka order ${match[1]} cancel ho gaya hai.`;

  match = reply.match(/^Order preview ready for ₹([\d.]+)\..*$/);
  if (match) return `Order preview ₹${match[1]} ka ready hai. Abhi order place nahi hua. Is exact order ko place karne ke liye “confirm” bhejein.`;
  match = reply.match(/^High-value order preview ready for ₹([\d.]+)\..*$/);
  if (match) return `High-value order preview ₹${match[1]} ka ready hai. Abhi order place nahi hua. Aage badhne ke liye “confirm” bhejein.`;

  match = reply.match(/^Added the selected dish to your cart\. Cart total: ₹([\d.]+)\..*$/);
  if (match) return `Selected dish cart mein add ho gayi. Cart total ₹${match[1]} hai. Order place karne se pehle preview zaroor dekhein.`;

  match = reply.match(/^Your cart has (\d+) item\(s\), totalling ₹([\d.]+)\.$/);
  if (match) return `Aapke cart mein ${match[1]} item(s) hain; total ₹${match[2]} hai.`;
  match = reply.match(/^Done — your selected dish is set to two\. Your cart total is ₹([\d.]+)\.$/);
  if (match) return `Selected dish ki quantity 2 kar di hai. Cart total ₹${match[1]} hai.`;
  match = reply.match(/^I found (\d+) open (.+) options\. Choose a restaurant to see its safe menu\.$/);
  if (match) return `${match[1]} open ${match[2]} options mile. Safe menu dekhne ke liye restaurant choose karein.`;

  if (/^What dish or cuisine should I search for/.test(reply)) {
    return 'Aapko kaunsi dish ya cuisine chahiye? Budget ya delivery time bhi bata sakte hain.';
  }
  if (/^What kind of food sounds good/.test(reply)) return 'Kaisa khana pasand karenge—dish, cuisine, ya price range bata dein.';
  if (/^Which dish would you like two of/.test(reply)) return 'Kaunsi dish ke 2 portions chahiye? Pehle mujhe dish dhoondhne ko bolein.';
  if (/^Which dish should I add/.test(reply)) return 'Kaunsi dish add karni hai? Pehle dish search karein ya suggestion choose karein.';
  if (/^There is no active order preview/.test(reply)) return 'Abhi koi active order preview nahi hai. Pehle cart ka preview dekhein; uske bina order place nahi hoga.';
  if (/^Your current total is ₹/.test(reply)) return `${reply} Order preview dekhne ke liye “confirm high value” bhejein.`;
  if (/^Your cart total is ₹/.test(reply)) return `${reply} Ab order preview dekhne ke liye mujhe bolein.`;
  if (/^I could not find an open restaurant named/.test(reply)) return `${reply} Koi doosra restaurant ya dish try karein.`;
  if (/^I found restaurants matching/.test(reply)) return `${reply} Koi doosri dish ya cuisine try karein.`;
  if (/^I could not find an open option matching/.test(reply)) {
    return 'Aapki diet aur allergy preferences ke saath koi matching open option nahi mila. Maine cart mein kuch add nahi kiya.';
  }
  if (/^I could not find any open restaurants/.test(reply)) {
    return 'Aapki city mein abhi aapki profile ke hisaab se koi open restaurant nahi mila.';
  }
  if (/^Your cart is empty/.test(reply)) return 'Aapka cart abhi khaali hai. Pehle koi dish add karein.';
  if (/^Hi! I’m Genie/.test(reply)) return 'Namaste! Main Genie hoon. Aaj aap kya khana chahenge? Restaurant list bhi maang sakte hain.';
  return reply;
}

router.get('/api/profile', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await getProfile((req as AuthRequest).authUser!.id));
}));

router.patch('/api/profile', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(ProfilePatchSchema, req);
  res.json(await patchProfile((req as AuthRequest).authUser!.id, body));
}));

router.get('/api/chat/conversations', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await listConversations((req as AuthRequest).authUser!.id));
}));

router.post('/api/chat/conversations', authMiddleware, asyncHandler(async (req, res) => {
  res.status(201).json(await createConversation((req as AuthRequest).authUser!.id));
}));

router.get('/api/chat/conversations/:conversationId', authMiddleware, asyncHandler(async (req, res) => {
  const userId = (req as AuthRequest).authUser!.id;
  const conversation = await getConversationContext(userId, req.params.conversationId);
  res.json({
    conversation,
    messages: await getConversationHistory(userId, conversation.id),
  });
}));

router.get('/api/chat/history', authMiddleware, asyncHandler(async (req, res) => {
  const userId = (req as AuthRequest).authUser!.id;
  const conversationId = typeof req.query.conversation_id === 'string' ? req.query.conversation_id : undefined;
  res.json({ messages: await getConversationHistory(userId, conversationId) });
}));

router.get('/api/cities', authMiddleware, asyncHandler(async (_req, res) => {
  res.json(await getAvailableCities());
}));

router.get('/api/suggestions', authMiddleware, asyncHandler(async (req, res) => {
  const profile = (req as AuthRequest).authUser!.profile;
  const hour = Number(new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hourCycle: 'h23',
  }).format(new Date()));
  const mealPeriod = hour >= 5 && hour < 11
    ? 'breakfast'
    : hour >= 11 && hour < 16
      ? 'lunch'
      : hour >= 16 && hour < 19
        ? 'evening snacks'
        : 'dinner';

  let weather: { temperature_c: number; precipitation_mm: number; weather_code: number } | null = null;
  let weatherStatus: 'available' | 'unavailable' = 'unavailable';
  try {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.search = new URLSearchParams({
      latitude: String(profile.lat),
      longitude: String(profile.lng),
      current: 'temperature_2m,precipitation,weather_code',
      timezone: 'Asia/Kolkata',
    }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (response.ok) {
      const body = await response.json() as {
        current?: { temperature_2m?: number; precipitation?: number; weather_code?: number };
      };
      if (
        typeof body.current?.temperature_2m === 'number' &&
        typeof body.current.precipitation === 'number' &&
        typeof body.current.weather_code === 'number'
      ) {
        weather = {
          temperature_c: body.current.temperature_2m,
          precipitation_mm: body.current.precipitation,
          weather_code: body.current.weather_code,
        };
        weatherStatus = 'available';
      }
    }
  } catch {
    weatherStatus = 'unavailable';
  }

  const suggestions = [`Find a popular ${mealPeriod} under ₹300`];
  if (weather?.precipitation_mm && weather.precipitation_mm > 0) {
    suggestions.push('Find warm snacks for rainy weather');
  } else if (weather && weather.temperature_c >= 30) {
    suggestions.push('Find cooling drinks and a light meal');
  } else if (weather && weather.temperature_c <= 18) {
    suggestions.push('Find a warm, comforting meal');
  } else {
    suggestions.push('Find a highly rated local favourite');
  }
  res.json({
    meal_period: mealPeriod,
    weather,
    weather_status: weatherStatus,
    suggestions,
  });
}));

router.post('/api/groups', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(CreateGroupOrderSchema, req);
  res.status(201).json(await createGroupOrder((req as AuthRequest).authUser!.id, body.restaurant_id));
}));

router.get('/api/groups/:shareToken', asyncHandler(async (req, res) => {
  res.json(await getGroupOrder(req.params.shareToken));
}));

router.post('/api/groups/:shareToken/join', asyncHandler(async (req, res) => {
  const body = validate(JoinGroupOrderSchema, req);
  res.status(201).json(await joinGroupOrder(req.params.shareToken, body));
}));

router.post('/api/groups/:shareToken/items', asyncHandler(async (req, res) => {
  const body = validate(AddGroupOrderItemSchema, req);
  res.json(await addGroupOrderItem(req.params.shareToken, body.participant_token, body.dish_id, body.quantity));
}));

router.post('/api/groups/:groupId/import', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await importGroupOrder((req as AuthRequest).authUser!.id, req.params.groupId));
}));

router.post('/api/chat', authMiddleware, asyncHandler(async (request, res) => {
  const req = request as AuthRequest;
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) throw new ApiError(400, 'VALIDATION_ERROR', 'Message is required.');

  const userId = req.authUser!.id;
  const profile = req.authUser!.profile;
  const suppliedDeliveryAddress = req.body?.delivery_address;
  if (suppliedDeliveryAddress !== undefined && (
    typeof suppliedDeliveryAddress !== 'string'
    || !suppliedDeliveryAddress.trim()
    || suppliedDeliveryAddress.trim().length > 200
  )) {
    throw new ApiError(400, 'INVALID_DELIVERY_ADDRESS', 'Delivery address must be a non-empty value of at most 200 characters.');
  }
  const deliveryAddress = typeof suppliedDeliveryAddress === 'string'
    ? suppliedDeliveryAddress.trim()
    : profile.address;
  const lower = message.toLowerCase().trim()
    .replace(/\brestraunts?\b/g, 'restaurants')
    .replace(/\bresturants?\b/g, 'restaurants')
    .replace(/\brestuarants?\b/g, 'restaurants')
    .replace(/\brstraunts?\b/g, 'restaurants')
    .replace(/\bavailble\b/g, 'available');
  const useHinglish = req.body?.language === 'hinglish';
  const conversationId = typeof req.body?.conversation_id === 'string' ? req.body.conversation_id : undefined;
  const conversation = await getConversationContext(userId, conversationId);
  const trace: Array<Record<string, unknown>> = [];
  let reply = '';
  let pendingConfirmation: Record<string, unknown> | null = null;
  let cartPreview: Record<string, unknown> | null = null;
  let updatedProfile: Record<string, unknown> | null = null;
  let placedOrder: Record<string, unknown> | null = null;
  let restaurantResults: Array<Record<string, unknown>> = [];
  let dishResults: Array<Record<string, unknown>> = [];

  await saveConversationMessage(conversation.id, 'user', message);
  const listAllQuery = getDishListQuery(lower);
  const pendingOrderForYes = lower === 'yes' ? await getPendingOrderPreview(userId) : null;
  const explicitOrderConfirmation = /^(confirm|place it|place the order|go ahead)$/.test(lower) ||
    /^(please )?place (the )?order$/.test(lower);

  const toolCall = async <T>(tool: string, args: Record<string, unknown>, operation: () => Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      const result = await operation();
      trace.push({ id: cryptoRandom(), tool, args, result, ok: true, duration_ms: Date.now() - started });
      return result;
    } catch (error) {
      trace.push({
        id: cryptoRandom(),
        tool,
        args,
        result: error instanceof ApiError ? errorPayload(error) : { ok: false },
        ok: false,
        duration_ms: Date.now() - started,
      });
      throw error;
    }
  };

  try {
    if (/^(hi|hello|hey|hiya|good morning|good afternoon|good evening)[!. ]*$/.test(lower)) {
      reply = 'Hi! I’m Genie. What would you like to eat today? You can also ask to see restaurants.';
    } else if (/^(make it two|make that two|double it)$/.test(lower)) {
      const selectedDishId = conversation.selected_dish_id;
      if (!selectedDishId) {
        reply = 'Which dish would you like two of? Ask me to find a dish first.';
      } else {
        const cart = await getCart(userId);
        const existing = cart.items.find((item) => item.dish_id === selectedDishId);
        cartPreview = (existing
          ? await toolCall('update_cart_item', { dish_id: selectedDishId, quantity: 2 }, () => updateCartItem(userId, existing.id, 2))
          : await toolCall('add_to_cart', { dish_id: selectedDishId, quantity: 2 }, () => addToCart(userId, selectedDishId, 2))) as unknown as Record<string, unknown>;
        reply = `Done — your selected dish is set to two. Your cart total is ₹${String(cartPreview.total)}.`;
      }
    } else if (explicitOrderConfirmation || pendingOrderForYes) {
      const pending = pendingOrderForYes || await getPendingOrderPreview(userId);
      if (!pending) {
        reply = 'There is no active order preview to confirm. Preview your current cart first; I will not place an order without that preview.';
      } else {
        const confirmationId = pending.confirmation_id as string;
        placedOrder = await toolCall('place_order', {
          confirmation_id: confirmationId,
          confirm_high_value: Number(pending.total) > 2000,
        }, () => placeOrder(userId, confirmationId, Number(pending.total) > 2000)) as unknown as Record<string, unknown>;
        reply = `Order ${String(placedOrder.id)} was placed successfully. Current status: ${String(placedOrder.status)}.`;
      }
    } else if (/^(cancel|cancel my order|cancel the order)$/.test(lower)) {
      const orders = await listOrders(userId);
      if (orders.length === 0) {
        reply = 'You do not have an order to cancel yet.';
      } else {
        const cancelled = await toolCall('cancel_order', { order_id: orders[0].id }, () => cancelOrder(userId, orders[0].id));
        reply = `Order ${cancelled.id} was cancelled.`;
      }
    } else if (/^(list|show|view)\s+(my\s+)?orders?$/.test(lower) || /\bmy orders\b/.test(lower)) {
      const orders = await toolCall('list_orders', {}, () => listOrders(userId));
      reply = orders.length
        ? `You have ${orders.length} order(s): ${orders.slice(0, 10).map((order) => `${order.restaurant_name} — ${order.status} — ₹${order.total}`).join('; ')}.`
        : 'You do not have any orders yet.';
    } else if (/\b(cart|basket)\b/.test(lower) && !/\b(clear|empty)\b/.test(lower)) {
      const cart = await toolCall('view_cart', {}, () => getCart(userId));
      cartPreview = cart as unknown as Record<string, unknown>;
      reply = cart.items.length
        ? `Your cart has ${cart.items.length} item(s), totalling ₹${cart.total}.`
        : 'Your cart is empty.';
    } else if (/^(add it|add that|add this|add 1|add the dish)$/.test(lower)) {
      const selectedDishId = conversation.selected_dish_id;
      if (!selectedDishId) {
        reply = 'Which dish should I add? Search for a dish or choose one of the suggestions first.';
      } else {
        const cart = await toolCall('add_to_cart', { dish_id: selectedDishId, quantity: 1 }, () => addToCart(userId, selectedDishId, 1));
        cartPreview = cart as unknown as Record<string, unknown>;
        reply = `Added the selected dish to your cart. Cart total: ₹${cart.total}. Preview the order when you are ready; nothing is placed until you confirm.`;
      }
    } else if (/^(preview|preview order|check out|checkout|order this)$/.test(lower)) {
      const cart = await toolCall('view_cart', {}, () => getCart(userId));
      cartPreview = cart as unknown as Record<string, unknown>;
      if (!cart.items.length) {
        reply = 'Your cart is empty. Find a dish and add it before previewing an order.';
      } else if (cart.total > 2000) {
        reply = `Your current total is ₹${cart.total}, above ₹2,000. I have not prepared the order preview. Reply “confirm high value” if you want to review this high-value order.`;
      } else {
        pendingConfirmation = await toolCall('preview_order', { address: deliveryAddress, confirm_high_value: false }, () => previewOrder(userId, deliveryAddress, false)) as Record<string, unknown>;
        reply = `Order preview ready for ${deliveryAddress}: ₹${String(pendingConfirmation.total)}. Nothing has been placed. Reply “confirm” to place this exact order, or edit your cart first.`;
      }
    } else if (/^(confirm high value|approve high value|i confirm high value)$/.test(lower)) {
      const cart = await toolCall('view_cart', {}, () => getCart(userId));
      cartPreview = cart as unknown as Record<string, unknown>;
      if (!cart.items.length) {
        reply = 'Your cart is empty, so there is no high-value order to review.';
      } else if (cart.total <= 2000) {
        reply = `Your cart total is ₹${cart.total}, which does not need the high-value review. Ask me to preview your order.`;
      } else {
        pendingConfirmation = await toolCall('preview_order', { address: deliveryAddress, confirm_high_value: true }, () => previewOrder(userId, deliveryAddress, true)) as Record<string, unknown>;
        reply = `High-value order preview ready for ${deliveryAddress}: ₹${String(pendingConfirmation.total)}. Nothing has been placed. Reply “confirm” to place this exact order.`;
      }
    } else if (isRestaurantBrowseRequest(lower)) {
      const filters = {
        city: profile.city,
        open_only: true,
        diet: profile.diet,
        allergens: profile.allergens,
        limit: 50,
      };
      const restaurants = await toolCall('search_restaurants', filters, () => searchRestaurants(profile, filters));
      restaurantResults = restaurants as unknown as Array<Record<string, unknown>>;
      reply = restaurants.length
        ? `Here are ${restaurants.length} open restaurants in ${profile.city}: ${restaurants.map((restaurant) => restaurant.name).join(', ')}. Choose one to see its menu.`
        : `I could not find any open restaurants in ${profile.city} that match your profile.`;
    } else if (listAllQuery) {
      const query = listAllQuery;
      const filters = {
        query,
        city: profile.city,
        open_only: true,
        diet: profile.diet,
        allergens: profile.allergens,
        limit: 50,
      };
      const restaurants = await toolCall('search_restaurants', filters, () => searchRestaurants(profile, filters));
      const menus = await Promise.all(restaurants.map(async (restaurant) => {
        const menuFilters = { query, diet: profile.diet, allergens: profile.allergens };
        const menu = await toolCall('get_menu', { restaurant_id: restaurant.id, ...menuFilters }, () =>
          getMenu(profile, restaurant.id, menuFilters)
        );
        return menu.filter((dish) => dish.diet_compatible && dish.allergen_safe).map((dish) => ({
          ...dish,
          restaurant_name: restaurant.name,
          restaurant_id: restaurant.id,
        }));
      }));
      dishResults = menus.flat().slice(0, 30) as unknown as Array<Record<string, unknown>>;
      if (dishResults.length) {
        const firstDish = dishResults[0];
        await updateConversationSelection(userId, conversation.id, String(firstDish.restaurant_id), String(firstDish.id));
        reply = `Here are ${dishResults.length} safe ${query} dishes from open restaurants in ${profile.city}. Choose one to add it to your cart.`;
      } else {
        reply = `I could not find open ${query} dishes in ${profile.city} that match your diet and allergy preferences.`;
      }
    } else if (/^(something nice|anything|recommend something|make it two)$/.test(lower)) {
      reply = 'What kind of food sounds good — a dish, cuisine, or a price range?';
    } else {
      const menuRequest = /\bmenu\b/.test(lower);
      const menuRestaurantName = menuRequest
        ? message.match(/\b(?:at|for)\s+(.+?)(?:\s+menu)?$/i)?.[1]?.trim()
        : undefined;

      if (menuRestaurantName) {
        const filters = {
          city: profile.city,
          open_only: true,
          diet: profile.diet,
          allergens: profile.allergens,
          query: menuRestaurantName,
          limit: 5,
        };
        const restaurants = await toolCall('search_restaurants', filters, () => searchRestaurants(profile, filters));
        const restaurant = restaurants.find((candidate) => candidate.name.toLowerCase() === menuRestaurantName.toLowerCase()) || restaurants[0];
        if (!restaurant) {
          reply = `I could not find an open restaurant named ${menuRestaurantName} in ${profile.city}.`;
        } else {
          const menu = await toolCall('get_menu', { restaurant_id: restaurant.id, diet: profile.diet, allergens: profile.allergens }, () =>
            getMenu(profile, restaurant.id, { diet: profile.diet, allergens: profile.allergens })
          );
          await updateConversationSelection(userId, conversation.id, restaurant.id, '');
          dishResults = menu.filter((dish) => dish.diet_compatible && dish.allergen_safe).slice(0, 12).map((dish) => ({
            ...dish,
            restaurant_name: restaurant.name,
            restaurant_id: restaurant.id,
          })) as unknown as Array<Record<string, unknown>>;
          reply = dishResults.length
            ? `Here are safe menu options at ${restaurant.name}. Choose a dish to add it to your cart.`
            : `I could not find a menu item at ${restaurant.name} that matches your diet and allergy profile.`;
        }
      } else {
        const genericDishRequest = /^(?:(?:show|list|recommend|suggest)\s+(?:me\s+)?(?:some\s+)?)?(?:dishes|items|options|food|menu|something)(?:\s+please)?[?.!]*$/.test(lower);
        if (genericDishRequest && conversation.selected_restaurant_id) {
          const selectedRestaurant = await getRestaurant(conversation.selected_restaurant_id);
          const menu = await toolCall('get_menu', {
            restaurant_id: selectedRestaurant.id,
            diet: profile.diet,
            allergens: profile.allergens,
          }, () => getMenu(profile, selectedRestaurant.id, { diet: profile.diet, allergens: profile.allergens }));
          await updateConversationSelection(userId, conversation.id, selectedRestaurant.id, '');
          dishResults = menu.filter((dish) => dish.diet_compatible && dish.allergen_safe).slice(0, 12).map((dish) => ({
            ...dish,
            restaurant_name: selectedRestaurant.name,
            restaurant_id: selectedRestaurant.id,
          })) as unknown as Array<Record<string, unknown>>;
          reply = dishResults.length
            ? `Here are safe dishes at ${selectedRestaurant.name}. Choose one to add it to your cart.`
            : `I could not find menu items at ${selectedRestaurant.name} that match your diet and allergy profile.`;
        } else {
          const [currentMessages, rememberedMessages] = await Promise.all([
            getConversationHistory(userId, conversation.id),
            getRecentConversationContext(userId, conversation.id, 12),
          ]);
          const analysis = await analyzeGenieMessage(message, useHinglish ? 'hinglish' : 'english', {
            profile: {
              city: profile.city,
              diet: profile.diet,
              allergens: profile.allergens,
              budget: profile.default_budget,
            },
            current_chat: currentMessages.slice(-10).map(({ role, text }) => ({ role, text })),
            remembered_chat: rememberedMessages,
          });
          if (analysis.intent === 'profile_update') {
            const allergens = normalizeAllergens([...profile.allergens, ...(analysis.add_allergens || [])]);
            if (analysis.diet || analysis.add_allergens?.length) {
              const profileResult = await patchProfile(userId, ProfilePatchSchema.parse({
                ...(analysis.diet ? { diet: analysis.diet } : {}),
                ...(analysis.add_allergens?.length ? { allergens } : {}),
              }));
              updatedProfile = profileResult as unknown as Record<string, unknown>;
              const additions = normalizeAllergens(analysis.add_allergens || [])
                .filter((allergen) => !profile.allergens.includes(allergen));
              const changes = [
                analysis.diet ? `diet to ${profileResult.diet}` : '',
                additions.length ? `allergy filters to include ${additions.join(', ')}` : '',
              ].filter(Boolean);
              reply = changes.length
                ? `Updated your ${changes.join(' and ')}. These preferences will be applied to future searches and menu safety checks.`
                : 'Those food preferences are already saved to your profile.';
            } else {
              reply = 'Which food preference would you like to update? You can change your diet or add an allergy in Preferences.';
            }
          } else if (analysis.intent === 'conversation' || analysis.intent === 'clarify') {
            reply = analysis.response || 'What dish or cuisine are you in the mood for?';
          } else {
            const filters: Record<string, unknown> = {
              ...(analysis.query ? { query: analysis.query } : {}),
              ...(analysis.cuisine ? { cuisine: analysis.cuisine } : {}),
              ...(analysis.max_price ? { max_price: analysis.max_price } : {}),
              ...(analysis.max_eta ? { max_eta: analysis.max_eta } : {}),
              ...(analysis.spice_level ? { spice_level: analysis.spice_level } : {}),
              city: profile.city,
              open_only: true,
              diet: profile.diet,
              allergens: profile.allergens,
              limit: 20,
            };
            const priceLimit = lower.match(/\b(?:under|below|less than)\s+(\d+)\b/);
            const etaLimit = lower.match(/\bwithin\s+(\d+)\s*(?:min|minutes)\b/);
            if (priceLimit) filters.max_price = Number(priceLimit[1]);
            if (etaLimit) filters.max_eta = Number(etaLimit[1]);
            if (!filters.query && !filters.cuisine) {
              reply = 'What dish or cuisine should I search for? You can also give me a budget or delivery-time limit.';
            } else {
              const restaurants = await toolCall('search_restaurants', filters, () => searchRestaurants(profile, filters));
              if (!restaurants.length) {
                reply = `I could not find an open option matching ${String(filters.query || filters.cuisine)} and your diet/allergy preferences. I have not added anything.`;
              } else if (!filters.query) {
                restaurantResults = restaurants.slice(0, 8) as unknown as Array<Record<string, unknown>>;
                reply = `I found ${restaurantResults.length} open ${String(filters.cuisine || 'restaurant')} options. Choose a restaurant to see its safe menu.`;
              } else {
                const restaurantMenus = await Promise.all(restaurants.map(async (restaurant) => {
                  const menuFilters: Record<string, unknown> = {
                    diet: profile.diet,
                    allergens: profile.allergens,
                    query: filters.query,
                  };
                  if (typeof filters.max_price === 'number') menuFilters.max_price = filters.max_price;
                  if (typeof filters.spice_level === 'number') menuFilters.spice_level = filters.spice_level;
                  const menu = await toolCall('get_menu', { restaurant_id: restaurant.id, ...menuFilters }, () =>
                    getMenu(profile, restaurant.id, menuFilters)
                  );
                  return { restaurant, menu };
                }));
                for (const { restaurant, menu } of restaurantMenus) {
                  const compatible = menu.filter((dish) => dish.diet_compatible && dish.allergen_safe);
                  if (!compatible.length) continue;

                  const matches = compatible.slice(0, 3).map((dish) => ({
                    ...dish,
                    restaurant_name: restaurant.name,
                    restaurant_id: restaurant.id,
                  }));
                  dishResults = matches as unknown as Array<Record<string, unknown>>;
                  const dish = compatible[0];
                  await updateConversationSelection(userId, conversation.id, restaurant.id, dish.id);
                  reply = `I found ${dish.name} at ${restaurant.name} for ₹${dish.price}, with an estimated ETA of ${dish.delivery_eta_minutes} minutes. It matches your search and profile. Add it to your cart when you are ready; I will not place an order without showing you a preview first.`;
                  break;
                }
                if (!dishResults.length) {
                  reply = `I found restaurants matching ${String(filters.query)}, but no open menu item matched that dish and your diet/allergy filters. I have not selected a different dish. Try another dish or cuisine.`;
                }
              }
            }
          }
        }
      }
    }
  } catch (error) {
    reply = error instanceof ApiError
      ? `${error.message}${error.code.startsWith('AI_') ? ' I have not changed your cart or profile.' : ''}`
      : 'I could not complete that request safely.';
  }

  if (useHinglish) reply = toHinglishReply(reply);
  await saveConversationMessage(conversation.id, 'assistant', reply, trace);
  if (req.headers.accept?.includes('text/event-stream')) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    for (const entry of trace) res.write(`event: tool\ndata: ${JSON.stringify(entry)}\n\n`);
    if (cartPreview) res.write(`event: cart\ndata: ${JSON.stringify(cartPreview)}\n\n`);
    if (updatedProfile) res.write(`event: profile\ndata: ${JSON.stringify(updatedProfile)}\n\n`);
    if (pendingConfirmation) res.write(`event: preview\ndata: ${JSON.stringify(pendingConfirmation)}\n\n`);
    if (restaurantResults.length) res.write(`event: restaurants\ndata: ${JSON.stringify(restaurantResults)}\n\n`);
    if (dishResults.length) res.write(`event: recommendations\ndata: ${JSON.stringify(dishResults)}\n\n`);
    if (placedOrder) res.write(`event: order\ndata: ${JSON.stringify(placedOrder)}\n\n`);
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
    profile: updatedProfile,
    pending_confirmation: pendingConfirmation,
    order: placedOrder,
    restaurants: restaurantResults,
    recommendations: dishResults,
  });
}));

router.get('/api/restaurants', authMiddleware, asyncHandler(async (request, res) => {
  const req = request as AuthRequest;
  const query = req.query as Record<string, unknown>;
  const filters: Record<string, unknown> = { ...query };
  if (typeof query.min_rating === 'string') filters.min_rating = Number(query.min_rating);
  if (typeof query.max_price_band === 'string') filters.max_price_band = Number(query.max_price_band);
  if (typeof query.max_price === 'string') filters.max_price = Number(query.max_price);
  if (typeof query.max_eta === 'string') filters.max_eta = Number(query.max_eta);
  if (typeof query.limit === 'string') filters.limit = Number(query.limit);
  if (typeof query.open_only === 'string') filters.open_only = query.open_only !== 'false';
  if (typeof query.allergens === 'string') filters.allergens = query.allergens.split(',');
  res.json(await searchRestaurants(req.authUser!.profile, filters));
}));

router.get('/api/restaurants/:id', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await getRestaurant(req.params.id));
}));

router.get('/api/restaurants/:id/menu', authMiddleware, asyncHandler(async (request, res) => {
  const req = request as AuthRequest;
  const query = req.query as Record<string, unknown>;
  if (typeof query.max_price === 'string') query.max_price = Number(query.max_price);
  if (typeof query.spice_level === 'string') query.spice_level = Number(query.spice_level);
  if (typeof query.allergens === 'string') query.allergens = query.allergens.split(',');
  if (typeof query.include_unsafe === 'string') query.include_unsafe = query.include_unsafe === 'true';
  res.json(await getMenu(req.authUser!.profile, req.params.id, query));
}));

router.get('/api/cart', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await getCart((req as AuthRequest).authUser!.id));
}));

router.post('/api/cart/items', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(AddCartItemSchema, req);
  res.json(await addToCart((req as AuthRequest).authUser!.id, body.dish_id, body.quantity));
}));

router.patch('/api/cart/items/:itemId', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(UpdateCartItemSchema, req);
  res.json(await updateCartItem((req as AuthRequest).authUser!.id, req.params.itemId, body.quantity));
}));

router.delete('/api/cart/items/:itemId', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await deleteCartItem((req as AuthRequest).authUser!.id, req.params.itemId));
}));

router.post('/api/orders/preview', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(PreviewOrderSchema, req);
  res.json(await previewOrder((req as AuthRequest).authUser!.id, body.address, body.confirm_high_value === true));
}));

router.post('/api/orders', authMiddleware, asyncHandler(async (req, res) => {
  const body = validate(PlaceOrderSchema, req);
  res.status(201).json(await placeOrder((req as AuthRequest).authUser!.id, body.confirmation_id, body.confirm_high_value === true));
}));

router.get('/api/orders/pending-preview', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await getPendingOrderPreview((req as AuthRequest).authUser!.id));
}));

router.get('/api/orders', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await listOrders((req as AuthRequest).authUser!.id));
}));

router.get('/api/orders/:id', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await getOrder((req as AuthRequest).authUser!.id, req.params.id));
}));

router.post('/api/orders/:id/cancel', authMiddleware, asyncHandler(async (req, res) => {
  res.json(await cancelOrder((req as AuthRequest).authUser!.id, req.params.id));
}));

router.get('/api/orders/:id/events', authMiddleware, asyncHandler(async (request, res) => {
  const req = request as AuthRequest;
  const orderId = req.params.id;
  const order = await getOrder(req.authUser!.id, orderId);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  res.write(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
  const interval = setInterval(() => {
    void (async () => {
      try {
      const latest = await getOrder(req.authUser!.id, orderId);
      res.write(`event: status\ndata: ${JSON.stringify(latest)}\n\n`);
      if (latest.status === 'DELIVERED' || latest.status === 'CANCELLED') {
        clearInterval(interval);
        res.end();
      }
    } catch {
      clearInterval(interval);
      res.end();
      }
    })();
  }, 1000);
  req.on('close', () => clearInterval(interval));
}));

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
