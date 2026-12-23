import { FormEvent, useEffect, useMemo, useState } from 'react';

const API = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:3001').replace(/\/$/, '');

type Profile = {
  name: string;
  city: string;
  diet: string;
  allergens: string[];
  address: string;
  default_budget: number | null;
};

type Cart = {
  items: Array<{
    id: string;
    display_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number | null;
  requires_confirmation: boolean;
  validation_warnings: string[];
};

type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  eta_minutes: number;
  is_open: boolean;
};

type Message = {
  role: 'assistant' | 'user';
  text: string;
};

type ToolTrace = {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  duration_ms: number;
};

type Order = {
  id: string;
  restaurant_name: string;
  status: string;
  total: number;
  eta_minutes: number;
  created_at: string;
};

const starterPrompts = [
  'Spicy vegetarian dinner under ₹300',
  'Jain lunch without gluten',
  'Find a dessert under ₹150',
];

export default function App() {
  const [token, setToken] = useState('');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [messages, setMessages] = useState<Message[]>([
    { role: 'assistant', text: 'Hi! I’m Genie. What would you like to eat today?' },
  ]);
  const [toolTrace, setToolTrace] = useState<ToolTrace[]>([]);
  const [pendingPreview, setPendingPreview] = useState<Record<string, unknown> | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [cartOpen, setCartOpen] = useState(true);
  const [error, setError] = useState('');
  const [activeView, setActiveView] = useState<'chat' | 'restaurants' | 'orders'>('chat');
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);

  useEffect(() => {
    void bootstrap();
  }, []);

  async function bootstrap() {
    try {
      const tokenResponse = await fetch(`${API}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diet: 'veg',
          allergens: ['peanut'],
          city: 'Bengaluru',
          budget: 5000,
        }),
      });
      const tokenBody = await tokenResponse.json();
      if (!tokenResponse.ok) throw new Error(tokenBody.error?.message || 'Could not create session');
      setToken(tokenBody.token);

      const headers = { Authorization: `Bearer ${tokenBody.token}` };
      const [profileResponse, cartResponse, restaurantResponse] = await Promise.all([
        fetch(`${API}/api/profile`, { headers }),
        fetch(`${API}/api/cart`, { headers }),
        fetch(`${API}/api/restaurants?open_only=true&max_eta=45&limit=8`, { headers }),
      ]);
      setProfile(await profileResponse.json());
      setCart(await cartResponse.json());
      setRestaurants(await restaurantResponse.json());
    } catch (bootstrapError) {
      setError(bootstrapError instanceof Error ? bootstrapError.message : 'Could not connect to Twiggy.');
    }
  }

  const headers = useMemo<Record<string, string>>(() => {
    const result: Record<string, string> = {};
    if (token) {
      result.Authorization = `Bearer ${token}`;
      result['Content-Type'] = 'application/json';
    }
    return result;
  }, [token]);

  async function refreshCart() {
    if (!token) return;
    const response = await fetch(`${API}/api/cart`, { headers: { Authorization: `Bearer ${token}` } });
    setCart(await response.json());
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !token || loading) return;
    setLoading(true);
    setError('');
    setMessages((current) => [...current, { role: 'user', text: trimmed }]);
    setInput('');

    try {
      const response = await fetch(`${API}/api/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ message: trimmed }),
      });
      if (!response.ok) {
        const failed = await response.json();
        throw new Error(failed.error?.message || 'Could not reach Genie');
      }
      const body = await response.json();
      setMessages((current) => [...current, { role: 'assistant', text: body.reply }]);
      setToolTrace((current) => [...current, ...(body.tool_trace || [])]);
      if (body.pending_confirmation) setPendingPreview(body.pending_confirmation);
      if (body.cart) setCart(body.cart);
      await refreshCart();
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : 'Genie could not respond.');
    } finally {
      setLoading(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void sendMessage(input);
  }

  async function updateCartItem(itemId: string, quantity: number) {
    const response = await fetch(`${API}/api/cart/items/${itemId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ quantity }),
    });
    const nextCart = await response.json();
    if (!response.ok) {
      setError(nextCart.error?.message || 'Could not update cart');
      return;
    }
    setCart(nextCart);
  }

  async function openOrders() {
    setActiveView('orders');
    if (!token) return;
    setOrdersLoading(true);
    try {
      const response = await fetch(`${API}/api/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) setOrders(await response.json());
    } finally {
      setOrdersLoading(false);
    }
  }

  async function previewOrder() {
    if (!token || !cart || cart.items.length === 0) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/orders/preview`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          address: profile?.address,
          confirm_high_value: cart.total > 2000,
        }),
      });
      const preview = await response.json();
      if (!response.ok) {
        throw new Error(preview.error?.message || 'Could not preview your order');
      }
      setPendingPreview(preview);
      setActiveView('chat');
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text: `Order preview ready: ₹${preview.total}. The order has not been placed. Reply “confirm” or use Confirm & place order below.`,
        },
      ]);
    } catch (previewError) {
      setError(previewError instanceof Error ? previewError.message : 'Could not preview the order');
    } finally {
      setLoading(false);
    }
  }

  async function placePendingOrder() {
    if (!token || !pendingPreview?.confirmation_id) return;
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/orders`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          confirmation_id: pendingPreview.confirmation_id,
          confirm_high_value: Number(pendingPreview.total) > 2000,
        }),
      });
      const placed = await response.json();
      if (!response.ok) {
        throw new Error(placed.error?.message || 'Could not place the order');
      }
      setPendingPreview(null);
      await refreshCart();
      setOrders((current) => [placed, ...current]);
      setMessages((current) => [
        ...current,
        { role: 'assistant', text: `Order ${placed.id} placed successfully. Current status: ${placed.status}.` },
      ]);
    } catch (placeError) {
      setError(placeError instanceof Error ? placeError.message : 'Could not place the order');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">TG</div>
          <div>
            <strong>Twiggy Genie</strong>
            <span>Safe food ordering</span>
          </div>
        </div>

        <nav className="nav-list">
          <button className={`nav-item ${activeView === 'chat' ? 'active' : ''}`} onClick={() => setActiveView('chat')}><span>⌂</span> Genie Chat</button>
          <button className={`nav-item ${activeView === 'restaurants' ? 'active' : ''}`} onClick={() => setActiveView('restaurants')}><span>▦</span> Restaurants</button>
          <button className={`nav-item ${activeView === 'orders' ? 'active' : ''}`} onClick={() => void openOrders()}><span>◷</span> Orders</button>
        </nav>

        {profile && (
          <div className="profile-card">
            <div className="profile-avatar">{profile.name?.charAt(0) || 'G'}</div>
            <div className="profile-copy">
              <strong>{profile.name}</strong>
              <span>{profile.city} · {profile.diet}</span>
              <small>{profile.allergens.length ? `Avoid: ${profile.allergens.join(', ')}` : 'No allergies set'}</small>
              {profile.default_budget && <small>Budget: ₹{profile.default_budget}</small>}
            </div>
          </div>
        )}
      </aside>

      <main className="main-grid">
        <section className="chat-panel">
          <header className="chat-header">
            <div>
              <span className="status-dot" />
              <strong>Genie</strong>
              <small>Checking diet and allergy safety</small>
            </div>
            <button className="icon-button" onClick={() => setCartOpen((open) => !open)} aria-label="Toggle cart">
              🛒
              {cart && cart.items.length > 0 && <span className="cart-count">{cart.items.length}</span>}
            </button>
          </header>

          {activeView === 'chat' ? (
            <>
          <div className="chat-scroll">
            {messages.map((message, index) => (
              <div key={index} className={`message-row ${message.role}`}>
                {message.role === 'assistant' && <div className="genie-avatar">✦</div>}
                <div className="bubble">{message.text}</div>
              </div>
            ))}
            {loading && (
              <div className="message-row assistant">
                <div className="genie-avatar">✦</div>
                <div className="bubble typing"><i /><i /><i /></div>
              </div>
            )}
          </div>

          {messages.length === 1 && (
            <div className="prompt-row">
              {starterPrompts.map((prompt) => (
                <button key={prompt} onClick={() => void sendMessage(prompt)}>{prompt}</button>
              ))}
            </div>
          )}

          {pendingPreview && (
            <div className="preview-card">
              <div>
                <strong>Order preview</strong>
                <span>₹{String(pendingPreview.total)} · Nothing placed yet</span>
              </div>
              <button onClick={() => void sendMessage('confirm')}>Confirm</button>
            </div>
          )}

          {error && <div className="error-banner">{error}</div>}

          <form className="composer" onSubmit={submit}>
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Ask Genie for safe, delicious food..."
              aria-label="Chat message"
            />
            <button type="submit" disabled={!input.trim() || loading} aria-label="Send">➤</button>
          </form>

          {toolTrace.length > 0 && (
            <details className="tool-trace">
              <summary>Tool trace · {toolTrace.length} calls</summary>
              {toolTrace.slice(-5).map((trace) => (
                <div className="trace-row" key={trace.id}>
                  <span className={trace.ok ? 'ok' : 'bad'}>{trace.ok ? '✓' : '!'}</span>
                  <code>{trace.tool}</code>
                  <small>{trace.duration_ms} ms</small>
                  <pre>{JSON.stringify(trace.args)}</pre>
                </div>
              ))}
            </details>
          )}
            </>
          ) : activeView === 'restaurants' ? (
            <div className="directory-view">
              <div className="directory-heading">
                <div>
                  <strong>Restaurants near {profile?.city || 'you'}</strong>
                  <span>{restaurants.length} open places available</span>
                </div>
              </div>
              <div className="directory-grid">
                {restaurants.map((restaurant) => (
                  <button
                    className="directory-card"
                    key={restaurant.id}
                    onClick={() => {
                      setActiveView('chat');
                      void sendMessage(`Show me the menu at ${restaurant.name}`);
                    }}
                  >
                    <div className="directory-logo">{restaurant.name.charAt(0)}</div>
                    <strong>{restaurant.name}</strong>
                    <span>{restaurant.cuisine}</span>
                    <small>★ {restaurant.rating} · {restaurant.eta_minutes} min · Band {restaurant.price_band}</small>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="directory-view">
              <div className="directory-heading">
                <div>
                  <strong>Your orders</strong>
                  <span>{ordersLoading ? 'Loading latest status...' : `${orders.length} order(s)`}</span>
                </div>
              </div>
              {orders.length === 0 ? (
                <div className="empty-orders">
                  <div>◷</div>
                  <strong>No orders yet</strong>
                  <button onClick={() => setActiveView('chat')}>Ask Genie to order</button>
                </div>
              ) : (
                <div className="order-list">
                  {orders.map((order) => (
                    <div className="order-card" key={order.id}>
                      <div>
                        <strong>{order.restaurant_name}</strong>
                        <span>{order.id}</span>
                      </div>
                      <div className="order-status">
                        <strong>{order.status}</strong>
                        <span>₹{order.total} · {order.eta_minutes} min ETA</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <aside className={`right-panel ${cartOpen ? '' : 'closed'}`}>
          <section className="cart-section">
            <div className="section-title">
              <strong>Your cart</strong>
              {cart && <span>{cart.items.length} items</span>}
            </div>

            {!cart || cart.items.length === 0 ? (
              <div className="empty-cart">
                <div>🛍</div>
                <strong>Nothing in your cart</strong>
                <small>Ask Genie to find something delicious.</small>
              </div>
            ) : (
              <>
                {cart.items.map((item) => (
                  <div className="cart-item" key={item.id}>
                    <div>
                      <strong>{item.display_name}</strong>
                      <span>₹{item.unit_price}</span>
                    </div>
                    <div className="quantity">
                      <button onClick={() => void updateCartItem(item.id, item.quantity - 1)}>−</button>
                      <strong>{item.quantity}</strong>
                      <button onClick={() => void updateCartItem(item.id, item.quantity + 1)}>+</button>
                    </div>
                  </div>
                ))}
                <div className="totals">
                  <div><span>Subtotal</span><strong>₹{cart.subtotal}</strong></div>
                  <div><span>Delivery</span><strong>₹{cart.delivery_fee}</strong></div>
                  <div><span>Taxes</span><strong>₹{cart.taxes}</strong></div>
                  <div className="grand-total"><span>Total</span><strong>₹{cart.total}</strong></div>
                  {cart.eta_minutes && <small>Estimated arrival: {cart.eta_minutes} min</small>}
                </div>
                {error && <div className="cart-error">{error}</div>}
                {pendingPreview ? (
                  <div className="checkout-actions">
                    <button className="preview-button" onClick={() => setPendingPreview(null)}>Edit / refresh preview</button>
                    <button className="place-button" onClick={() => void placePendingOrder()} disabled={loading}>
                      Confirm & place order
                    </button>
                  </div>
                ) : (
                  <button className="preview-button full" onClick={() => void previewOrder()} disabled={loading}>
                    Preview order
                  </button>
                )}
              </>
            )}
          </section>

          <section className="restaurant-section">
            <div className="section-title">
              <strong>Available now</strong>
              <span>{restaurants.length} places</span>
            </div>
            <div className="restaurant-list">
              {restaurants.slice(0, 4).map((restaurant) => (
                <button className="restaurant-card" key={restaurant.id} onClick={() => void sendMessage(`Show menu at ${restaurant.name}`)}>
                  <div className="restaurant-logo">{restaurant.name.charAt(0)}</div>
                  <div>
                    <strong>{restaurant.name}</strong>
                    <span>{restaurant.cuisine} · {restaurant.eta_minutes} min</span>
                  </div>
                  <div className="rating">★ {restaurant.rating}</div>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </main>
    </div>
  );
}
