import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';

const configuredApi = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || hostname === '::1' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}
function getConflictingAddressCity(address: string, selectedCity: string, cities: string[]): string | null {
  const normalize = (value: string) => value.toLocaleLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const normalizedAddress = normalize(address);
  const normalizedSelectedCity = normalize(selectedCity);
  return cities.find((city) => {
    const normalizedCity = normalize(city);
    const isMentioned = normalizedAddress.includes(normalizedCity);
    const isSelectedCity = normalizedCity === normalizedSelectedCity
      || normalizedCity.endsWith(` ${normalizedSelectedCity}`)
      || normalizedSelectedCity.endsWith(` ${normalizedCity}`);
    return isMentioned && !isSelectedCity;
  }) || null;
}
const configuredApiIsLoopback = (() => {
  if (!configuredApi) return false;
  try {
    return isLoopbackHostname(new URL(configuredApi).hostname);
  } catch {
    return false;
  }
})();
const API = configuredApiIsLoopback && !isLoopbackHostname(window.location.hostname) ? '' : configuredApi;
const MCP_ENDPOINT = new URL(`${API}/mcp`, window.location.origin).toString();
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';

declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    google?: {
      accounts: {
        id: {
          initialize: (options: { client_id: string; callback: (response: { credential: string }) => void }) => void;
          renderButton: (element: HTMLElement, options: { theme: string; size: string; width: number }) => void;
        };
      };
    };
  }
}

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type Profile = {
  name: string;
  city: string;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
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
  id?: string;
  role: 'assistant' | 'user';
  text: string;
  created_at?: string;
};

type ConversationSummary = {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  last_message: string | null;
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

type DishRecommendation = {
  id: string;
  name: string;
  restaurant_name: string;
  price: number;
  description?: string;
  spice_level?: number;
  delivery_eta_minutes?: number;
};

type GroupOrder = {
  id: string;
  status: 'OPEN' | 'IMPORTED';
  expires_at: string;
  restaurant: { id: string; name: string; city: string; cuisine: string; is_open?: boolean };
  items: Array<{ id: string; dish_id: string; dish_name: string; quantity: number; unit_price: number; participant_name: string }>;
  share_token?: string;
};

type GroupMenuDish = DishRecommendation & { id: string };

const starterPrompts = [
  'Spicy vegetarian dinner under ₹300',
  'Jain lunch without gluten',
  'Find a dessert under ₹150',
];

export default function App() {
  const [token, setToken] = useState('');
  const [sessionReady, setSessionReady] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [cart, setCart] = useState<Cart | null>(null);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [recommendations, setRecommendations] = useState<DishRecommendation[]>([]);
  const [chatRestaurants, setChatRestaurants] = useState<Restaurant[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [suggestionPrompts, setSuggestionPrompts] = useState(starterPrompts);
  const [suggestionContext, setSuggestionContext] = useState('Ideas for right now');
  const [language, setLanguage] = useState<'english' | 'hinglish'>('english');
  const [voiceReplies, setVoiceReplies] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    { role: 'assistant', text: 'Hi! I’m Genie. What would you like to eat today?' },
  ]);
  const [conversationId, setConversationId] = useState('');
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [toolTrace, setToolTrace] = useState<ToolTrace[]>([]);
  const [pendingPreview, setPendingPreview] = useState<Record<string, unknown> | null>(null);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [cartOpen, setCartOpen] = useState(() => !window.matchMedia('(max-width: 700px)').matches);
  const [error, setError] = useState('');
  const [activeView, setActiveView] = useState<'chat' | 'restaurants' | 'orders' | 'history'>('chat');
  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authName, setAuthName] = useState('');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const googleInitialized = useRef(false);
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const streamedMessageSequence = useRef(0);
  const speechRecognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [highValueAcknowledged, setHighValueAcknowledged] = useState(false);
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupRestaurantId, setGroupRestaurantId] = useState('');
  const [groupOrder, setGroupOrder] = useState<GroupOrder | null>(null);
  const [groupShareUrl, setGroupShareUrl] = useState('');
  const [groupLoading, setGroupLoading] = useState(false);
  const [groupError, setGroupError] = useState('');
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [dietDraft, setDietDraft] = useState<Profile['diet']>('veg');
  const [allergensDraft, setAllergensDraft] = useState('');
  const [budgetDraft, setBudgetDraft] = useState('');
  const [preferencesSaving, setPreferencesSaving] = useState(false);
  const [preferencesMessage, setPreferencesMessage] = useState('');
  const [preferencesError, setPreferencesError] = useState('');
  const incomingShareToken = useMemo(() => new URLSearchParams(window.location.search).get('group'), []);
  const conflictingAddressCity = profile && deliveryAddress.trim()
    ? getConflictingAddressCity(deliveryAddress, profile.city, cities)
    : null;
  const pendingPreviewAddress = typeof pendingPreview?.delivery_address === 'string'
    ? pendingPreview.delivery_address.trim()
    : '';
  const pendingPreviewAddressChanged = Boolean(pendingPreview && pendingPreviewAddress !== deliveryAddress.trim());

  useEffect(() => {
    const mobileQuery = window.matchMedia('(max-width: 700px)');
    const syncCartVisibility = () => setCartOpen(!mobileQuery.matches);
    syncCartVisibility();
    mobileQuery.addEventListener('change', syncCartVisibility);
    return () => mobileQuery.removeEventListener('change', syncCartVisibility);
  }, []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('group')) return;
    void bootstrap();
  }, []);

  useEffect(() => {
    const scroll = chatScrollRef.current;
    if (activeView === 'chat' && scroll) scroll.scrollTop = scroll.scrollHeight;
  }, [messages, loading, recommendations, chatRestaurants, toolTrace, activeView]);

  useEffect(() => {
    const shareToken = groupOrder?.share_token;
    if (!groupDialogOpen || !shareToken || groupOrder?.status !== 'OPEN') return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`${API}/api/groups/${encodeURIComponent(shareToken)}`);
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Could not refresh group items.');
        if (active) setGroupOrder((current) => current ? { ...body, share_token: current.share_token } : current);
      } catch (refreshError) {
        if (active) setGroupError(refreshError instanceof Error ? refreshError.message : 'Could not refresh group items.');
      }
    };
    const interval = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [groupDialogOpen, groupOrder?.share_token, groupOrder?.status]);

  useEffect(() => () => {
    speechRecognitionRef.current?.stop();
    window.speechSynthesis?.cancel();
  }, []);

  useEffect(() => {
    if (!sessionReady || token || !GOOGLE_CLIENT_ID) return;
    const renderGoogleButton = () => {
      const element = document.getElementById('google-signin');
      if (!element || !window.google) return;
      if (!googleInitialized.current) {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (response) => void authenticateGoogle(response.credential),
        });
        googleInitialized.current = true;
      }
      window.google.accounts.id.renderButton(element, { theme: 'outline', size: 'large', width: 340 });
    };
    let script = document.querySelector<HTMLScriptElement>('script[data-google-identity]');
    if (!script) {
      script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.dataset.googleIdentity = 'true';
      script.onload = renderGoogleButton;
      document.head.appendChild(script);
    } else if (window.google) {
      renderGoogleButton();
    } else {
      script.addEventListener('load', renderGoogleButton, { once: true });
    }
  }, [sessionReady, token]);

  async function bootstrap() {
    const savedToken = localStorage.getItem('twiggy_token');
    if (!savedToken) {
      setSessionReady(true);
      return;
    }
    try {
      await startSession(savedToken);
    } catch (bootstrapError) {
      localStorage.removeItem('twiggy_token');
      setToken('');
      setSessionReady(true);
      setError(bootstrapError instanceof Error ? bootstrapError.message : 'Could not connect to Twiggy.');
    }
  }

  async function startSession(sessionToken: string) {
    setSessionReady(false);
    const headers = { Authorization: `Bearer ${sessionToken}` };
    const [profileResponse, cartResponse, restaurantResponse, pendingResponse, citiesResponse] = await Promise.all([
      fetch(`${API}/api/profile`, { headers }),
      fetch(`${API}/api/cart`, { headers }),
      fetch(`${API}/api/restaurants?open_only=true&max_eta=45&limit=8`, { headers }),
      fetch(`${API}/api/orders/pending-preview`, { headers }),
      fetch(`${API}/api/cities`, { headers }),
    ]);
    const [profileBody, cartBody, restaurantBody, pendingBody, citiesBody] = await Promise.all([
      profileResponse.json(),
      cartResponse.json(),
      restaurantResponse.json(),
      pendingResponse.json(),
      citiesResponse.json(),
    ]);
    if (!profileResponse.ok || !cartResponse.ok || !restaurantResponse.ok || !pendingResponse.ok || !citiesResponse.ok) {
      throw new Error(profileBody.error?.message || 'Could not load your account.');
    }
    const newConversationResponse = await fetch(`${API}/api/chat/conversations`, {
      method: 'POST',
      headers,
    });
    const newConversation = await newConversationResponse.json();
    if (!newConversationResponse.ok) throw new Error(newConversation.error?.message || 'Could not start a new chat.');
    const conversationsResponse = await fetch(`${API}/api/chat/conversations`, { headers });
    const conversationList = await conversationsResponse.json();
    if (!conversationsResponse.ok) throw new Error(conversationList.error?.message || 'Could not load chat history.');
    localStorage.setItem('twiggy_token', sessionToken);
    setToken(sessionToken);
    setProfile(profileBody);
    setCart(cartBody);
    setRestaurants(restaurantBody);
    setConversationId(newConversation.id);
    setConversations(conversationList);
    setMessages([{ role: 'assistant', text: 'Hi! I’m Genie. What would you like to eat today?' }]);
    setPendingPreview(pendingBody);
    setDeliveryAddress(
      typeof pendingBody?.delivery_address === 'string' ? pendingBody.delivery_address : profileBody.address
    );
    setCities(citiesBody);
    setSessionReady(true);
    void loadContextualSuggestions(sessionToken);
  }

  async function refreshConversations() {
    if (!token) return;
    const response = await fetch(`${API}/api/chat/conversations`, { headers: { Authorization: `Bearer ${token}` } });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Could not refresh chat history.');
    setConversations(body);
  }

  async function startNewChat() {
    if (!token) return;
    setHistoryLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/chat/conversations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not start a new chat.');
      setConversationId(body.id);
      setMessages([{ role: 'assistant', text: 'Hi! I’m Genie. What would you like to eat today?' }]);
      setToolTrace([]);
      setRecommendations([]);
      setChatRestaurants([]);
      setInput('');
      setActiveView('chat');
      await refreshConversations();
    } catch (chatError) {
      setError(chatError instanceof Error ? chatError.message : 'Could not start a new chat.');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function openConversation(id: string) {
    if (!token) return;
    setHistoryLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/chat/conversations/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not open that conversation.');
      setConversationId(body.conversation.id);
      setMessages(body.messages);
      setToolTrace([]);
      setRecommendations([]);
      setChatRestaurants([]);
      setActiveView('chat');
    } catch (chatError) {
      setError(chatError instanceof Error ? chatError.message : 'Could not open that conversation.');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function viewChatHistory() {
    setActiveView('history');
    setHistoryLoading(true);
    setError('');
    try {
      await refreshConversations();
    } catch (historyError) {
      setError(historyError instanceof Error ? historyError.message : 'Could not load chat history.');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function loadContextualSuggestions(sessionToken: string) {
    try {
      const response = await fetch(`${API}/api/suggestions`, { headers: { Authorization: `Bearer ${sessionToken}` } });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Suggestions could not be loaded.');
      setSuggestionPrompts(body.suggestions);
      const weather = body.weather;
      setSuggestionContext(weather
        ? `${body.meal_period} picks · ${weather.temperature_c}°C${weather.precipitation_mm > 0 ? ' · rain' : ''}`
        : `${body.meal_period} picks · weather unavailable`);
    } catch (suggestionError) {
      setSuggestionContext(suggestionError instanceof Error ? 'Time-of-day picks · weather unavailable' : 'Time-of-day picks');
    }
  }

  async function continueAsDemo() {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 5000 }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not create a demo session.');
      await startSession(body.token);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Could not create a demo session.');
      setSessionReady(true);
    } finally {
      setLoading(false);
    }
  }

  async function submitAuth(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/auth/${authMode === 'signup' ? 'signup' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authMode === 'signup'
          ? { name: authName, email: authEmail, password: authPassword, city: 'Bengaluru', diet: 'veg', allergens: [] }
          : { email: authEmail, password: authPassword }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Authentication failed.');
      await startSession(body.token);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Authentication failed.');
      setSessionReady(true);
    } finally {
      setLoading(false);
    }
  }

  async function authenticateGoogle(credential: string) {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Google sign-in failed.');
      await startSession(body.token);
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : 'Google sign-in failed.');
      setSessionReady(true);
    } finally {
      setLoading(false);
    }
  }

  async function signOut() {
    try {
      const response = await fetch(`${API}/api/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Could not revoke the current session on the server.');
    } catch (signOutError) {
      setError(signOutError instanceof Error ? signOutError.message : 'Could not revoke the current session.');
    } finally {
      localStorage.removeItem('twiggy_token');
      setToken('');
      setProfile(null);
      setCart(null);
      setOrders([]);
      setConversationId('');
      setConversations([]);
      setMessages([{ role: 'assistant', text: 'Hi! I’m Genie. What would you like to eat today?' }]);
      setPendingPreview(null);
      setRecommendations([]);
      setMcpOpen(false);
      setHighValueAcknowledged(false);
      setSessionReady(true);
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

  if (incomingShareToken) return <GroupOrderJoinPage shareToken={incomingShareToken} />;

  if (!sessionReady) {
    return (
      <main className="loading-screen" aria-label="Loading Twiggy Genie">
        <img className="brand-logo" src="/twiggy-mark.svg" alt="" />
        <span className="loading-spinner" role="status" aria-label="Loading" />
      </main>
    );
  }

  function GroupOrderJoinPage({ shareToken }: { shareToken: string }) {
    const [group, setGroup] = useState<GroupOrder | null>(null);
    const [name, setName] = useState('');
    const [diet, setDiet] = useState('veg');
    const [allergens, setAllergens] = useState('');
    const [participantToken, setParticipantToken] = useState('');
    const [menu, setMenu] = useState<GroupMenuDish[]>([]);
    const [loading, setLoading] = useState(true);
    const [addingDish, setAddingDish] = useState('');
    const [error, setError] = useState('');

    useEffect(() => {
      let active = true;
      const refresh = async () => {
        try {
          const response = await fetch(`${API}/api/groups/${encodeURIComponent(shareToken)}`);
          const body = await response.json();
          if (!response.ok) throw new Error(body.error?.message || 'This group order link is unavailable.');
          if (active) {
            setGroup(body);
            setError('');
          }
        } catch (loadError) {
          if (active) setError(loadError instanceof Error ? loadError.message : 'This group order link is unavailable.');
        } finally {
          if (active) setLoading(false);
        }
      };
      void refresh();
      const interval = window.setInterval(() => void refresh(), 8000);
      return () => {
        active = false;
        window.clearInterval(interval);
      };
    }, [shareToken]);

    async function join(event: FormEvent) {
      event.preventDefault();
      setLoading(true);
      setError('');
      try {
        const response = await fetch(`${API}/api/groups/${encodeURIComponent(shareToken)}/join`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            diet,
            allergens: allergens.split(',').map((item) => item.trim()).filter(Boolean),
          }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Could not join this group.');
        setParticipantToken(body.participant_token);
        setMenu(body.menu);
        setGroup(body.group);
      } catch (joinError) {
        setError(joinError instanceof Error ? joinError.message : 'Could not join this group.');
      } finally {
        setLoading(false);
      }
    }

    async function addDish(dishId: string) {
      if (!participantToken) return;
      setAddingDish(dishId);
      setError('');
      try {
        const response = await fetch(`${API}/api/groups/${encodeURIComponent(shareToken)}/items`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ participant_token: participantToken, dish_id: dishId, quantity: 1 }),
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error?.message || 'Could not add that dish.');
        setGroup(body);
      } catch (addError) {
        setError(addError instanceof Error ? addError.message : 'Could not add that dish.');
      } finally {
        setAddingDish('');
      }
    }

    return (
      <main className="auth-shell group-join-shell">
        <section className="auth-card group-join-card">
          <img className="brand-logo auth-logo" src="/twiggy-mark.svg" alt="Twiggy Genie" />
          <div className="eyebrow">Twiggy · Group order</div>
          {loading && !group ? (
            <div className="group-link-loading">
              <span className="loading-spinner" role="status" aria-label="Loading group" />
              <span>Loading group order…</span>
            </div>
          ) : null}
          {group ? (
            <>
              <h1>Order together at {group.restaurant.name}</h1>
              <p>{group.restaurant.cuisine} · {group.restaurant.city} · {group.status === 'OPEN' ? 'Accepting dishes' : 'Group closed'}</p>
              <div className="group-live-list">
                <strong>{group.items.length ? 'Group items' : 'No items added yet'}</strong>
                {group.items.map((item) => (
                  <div className="group-live-item" key={item.id}>
                    <span>{item.participant_name}: {item.dish_name} × {item.quantity}</span>
                    <strong>₹{(item.unit_price * item.quantity).toFixed(2)}</strong>
                  </div>
                ))}
              </div>
              {group.status === 'OPEN' && !participantToken && (
                <form className="auth-form group-join-form" onSubmit={(event) => void join(event)}>
                  <label>Your name<input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} /></label>
                  <label>Diet
                    <select value={diet} onChange={(event) => setDiet(event.target.value)}>
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-vegetarian</option>
                    </select>
                  </label>
                  <label>Allergens to avoid<input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="e.g. peanuts, dairy" /></label>
                  <button className="auth-submit" disabled={loading}>{loading ? 'Joining…' : 'Join and see safe dishes'}</button>
                </form>
              )}
              {participantToken && group.status === 'OPEN' && (
                <div className="group-guest-menu">
                  <strong>Menu filtered for your profile</strong>
                  <div className="group-dish-list">
                    {menu.map((dish) => (
                      <div className="group-dish-option" key={dish.id}>
                        <span><strong>{dish.name}</strong><small>₹{dish.price}</small></span>
                        <button disabled={addingDish === dish.id} onClick={() => void addDish(dish.id)}>
                          {addingDish === dish.id ? 'Adding…' : 'Add'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {group.status === 'IMPORTED' && <div className="group-note">The organizer imported this group into their cart. They will review and confirm the order.</div>}
              <small className="mcp-client-note">Your selections are sent to the organizer’s cart only after they import them. The organizer must still preview and confirm checkout.</small>
            </>
          ) : !loading ? (
            <>
              <h1>Group order unavailable</h1>
              <p>This link may be invalid, expired, or closed.</p>
            </>
          ) : null}
          {error && <div className="group-note" role="alert">{error}</div>}
        </section>
      </main>
    );
  }

  if (!token) {
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <img className="brand-logo auth-logo" src="/twiggy-mark.svg" alt="Twiggy Genie" />
          <h1>Welcome to Twiggy Genie</h1>
          <p>Find food that fits your diet and allergy preferences, then review every order before confirming.</p>
          <div className="auth-tabs">
            <button className={authMode === 'login' ? 'selected' : ''} onClick={() => setAuthMode('login')}>Sign in</button>
            <button className={authMode === 'signup' ? 'selected' : ''} onClick={() => setAuthMode('signup')}>Create account</button>
          </div>
          <form className="auth-form" onSubmit={(event) => void submitAuth(event)}>
            {authMode === 'signup' && (
              <label>Your name<input value={authName} onChange={(event) => setAuthName(event.target.value)} required minLength={1} maxLength={100} /></label>
            )}
            <label>Email<input type="email" autoComplete="email" value={authEmail} onChange={(event) => setAuthEmail(event.target.value)} required /></label>
            <label>Password<input type="password" autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} value={authPassword} onChange={(event) => setAuthPassword(event.target.value)} required minLength={authMode === 'signup' ? 6 : 1} /></label>
            <button className="auth-submit" disabled={loading}>{loading ? 'Please wait…' : authMode === 'signup' ? 'Create account' : 'Sign in'}</button>
          </form>
          {GOOGLE_CLIENT_ID && <><div className="auth-divider">or continue with</div><div id="google-signin" /></>}
          {error && <div className="error-banner auth-error">{error}</div>}
          <button className="demo-button" onClick={() => void continueAsDemo()} disabled={loading}>Explore as a demo guest</button>
        </section>
      </main>
    );
  }

  async function refreshCart() {
    if (!token) return;
    const response = await fetch(`${API}/api/cart`, { headers: { Authorization: `Bearer ${token}` } });
    setCart(await response.json());
  }

  async function changeCity(city: string) {
    if (!token || !profile || city === profile.city) return;
    setError('');
    try {
      const response = await fetch(`${API}/api/profile`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ city }),
      });
      const updatedProfile = await response.json();
      if (!response.ok) throw new Error(updatedProfile.error?.message || 'Could not change delivery city.');
      setProfile(updatedProfile);
      const restaurantResponse = await fetch(
        `${API}/api/restaurants?city=${encodeURIComponent(city)}&open_only=true&max_eta=45&limit=8`,
        { headers }
      );
      const nextRestaurants = await restaurantResponse.json();
      if (!restaurantResponse.ok) throw new Error(nextRestaurants.error?.message || 'Could not refresh nearby restaurants.');
      setRestaurants(nextRestaurants);
      void loadContextualSuggestions(token);
    } catch (locationError) {
      setError(locationError instanceof Error ? locationError.message : 'Could not change delivery city.');
    }
  }

  function openPreferences() {
    if (!profile) return;
    setDietDraft(profile.diet);
    setAllergensDraft(profile.allergens.join(', '));
    setBudgetDraft(profile.default_budget?.toString() || '');
    setPreferencesMessage('');
    setPreferencesError('');
    setPreferencesOpen(true);
  }

  async function savePreferences(event: FormEvent) {
    event.preventDefault();
    if (!profile || !token) return;
    if (cart?.items.length) {
      setPreferencesError('Empty your cart before changing diet, allergens, or budget.');
      return;
    }
    const defaultBudget = budgetDraft.trim() ? Number(budgetDraft) : null;
    if (defaultBudget !== null && (!Number.isFinite(defaultBudget) || defaultBudget <= 0)) {
      setPreferencesError('Enter a budget greater than zero, or leave it blank for no default budget.');
      return;
    }

    setPreferencesSaving(true);
    setPreferencesMessage('');
    setPreferencesError('');
    try {
      const response = await fetch(`${API}/api/profile`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          diet: dietDraft,
          allergens: allergensDraft.split(',').map((allergen) => allergen.trim()).filter(Boolean),
          default_budget: defaultBudget,
        }),
      });
      const updatedProfile = await response.json();
      if (!response.ok) throw new Error(updatedProfile.error?.message || 'Could not save your preferences.');
      setProfile(updatedProfile);
      setPendingPreview(null);
      setRecommendations([]);
      setChatRestaurants([]);
      setPreferencesMessage('Preferences saved. Genie will use them for future searches.');

      const restaurantResponse = await fetch(`${API}/api/restaurants?open_only=true&max_eta=45&limit=8`, { headers });
      const restaurantBody = await restaurantResponse.json();
      if (!restaurantResponse.ok) {
        setPreferencesError(`Preferences saved, but nearby restaurants could not be refreshed: ${restaurantBody.error?.message || 'try again later.'}`);
      } else {
        setRestaurants(restaurantBody);
      }
      void loadContextualSuggestions(token);
    } catch (preferenceError) {
      setPreferencesError(preferenceError instanceof Error ? preferenceError.message : 'Could not save your preferences.');
    } finally {
      setPreferencesSaving(false);
    }
  }

  async function startGroupOrder() {
    if (!token || !groupRestaurantId) return;
    setGroupLoading(true);
    setGroupError('');
    try {
      const response = await fetch(`${API}/api/groups`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ restaurant_id: groupRestaurantId }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not create a group order.');
      const shareUrl = new URL('/', window.location.origin);
      shareUrl.searchParams.set('group', body.share_token);
      setGroupOrder(body);
      setGroupShareUrl(shareUrl.toString());
    } catch (createError) {
      setGroupError(createError instanceof Error ? createError.message : 'Could not create a group order.');
    } finally {
      setGroupLoading(false);
    }
  }

  async function copyGroupLink() {
    if (!groupShareUrl) return;
    try {
      await navigator.clipboard.writeText(groupShareUrl);
      setGroupError('Share link copied. Anyone with this link can join the group.');
    } catch {
      setGroupError('Could not copy the link. Select and copy the share URL manually.');
    }
  }

  async function importGroupItems() {
    if (!token || !groupOrder) return;
    setGroupLoading(true);
    setGroupError('');
    try {
      const response = await fetch(`${API}/api/groups/${groupOrder.id}/import`, { method: 'POST', headers });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message || 'Could not import group items.');
      setCart(body.cart);
      setGroupOrder((current) => current ? { ...current, status: 'IMPORTED' } : current);
      setGroupError('Items imported safely. Review the cart and preview before placing the order.');
    } catch (importError) {
      setGroupError(importError instanceof Error ? importError.message : 'Could not import group items.');
    } finally {
      setGroupLoading(false);
    }
  }

  function toggleVoiceInput() {
    if (voiceListening) {
      speechRecognitionRef.current?.stop();
      return;
    }
    const SpeechRecognitionConstructor = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognitionConstructor) {
      setError('Voice input is not supported in this browser. Try a current version of Chrome or Edge.');
      return;
    }
    const recognition = new SpeechRecognitionConstructor();
    recognition.lang = language === 'hinglish' ? 'hi-IN' : 'en-IN';
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[event.results.length - 1]?.[0]?.transcript?.trim();
      if (transcript) setInput((current) => current ? `${current} ${transcript}` : transcript);
    };
    recognition.onerror = (event) => {
      setError(`Voice recognition failed: ${event.error}. You can still type your request.`);
      setVoiceListening(false);
    };
    recognition.onend = () => setVoiceListening(false);
    speechRecognitionRef.current = recognition;
    setError('');
    setVoiceListening(true);
    try {
      recognition.start();
    } catch (voiceError) {
      setVoiceListening(false);
      setError(voiceError instanceof Error ? voiceError.message : 'Could not start voice recognition.');
    }
  }

  function speakReply(text: string) {
    if (!voiceReplies || !text || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language === 'hinglish' ? 'hi-IN' : 'en-IN';
    window.speechSynthesis.speak(utterance);
  }

  function toggleVoiceReplies() {
    if (!voiceReplies && (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined')) {
      setError('Spoken replies are not supported in this browser.');
      return;
    }
    if (voiceReplies) window.speechSynthesis.cancel();
    setError('');
    setVoiceReplies((enabled) => !enabled);
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || !token || !conversationId || loading) return;
    const isOrderConfirmation = /^(?:yes(?: please)?|y|confirm(?:\s+(?:the\s+)?order)?|place(?:\s+(?:the\s+)?order)|place it|go ahead|do it)[.!'\s]*$/i.test(trimmed);
    if (isOrderConfirmation && (conflictingAddressCity || pendingPreviewAddressChanged)) {
      setError(conflictingAddressCity
        ? `The address mentions ${conflictingAddressCity}, but the selected delivery city is ${profile?.city}. Correct the address and create a fresh preview before confirming.`
        : 'The delivery address changed since this preview. Refresh the preview before confirming.');
      return;
    }
    setLoading(true);
    setError('');
    setMessages((current) => [...current, { role: 'user', text: trimmed }]);
    setRecommendations([]);
    setChatRestaurants([]);
    setInput('');
    let finalReply = '';

    try {
      const response = await fetch(`${API}/api/chat`, {
        method: 'POST',
        headers: { ...headers, Accept: 'text/event-stream' },
        body: JSON.stringify({
          message: trimmed,
          language,
          conversation_id: conversationId,
          delivery_address: deliveryAddress.trim(),
        }),
      });
      if (!response.ok) {
        const failed = await response.json();
        throw new Error(failed.error?.message || 'Could not reach Genie');
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream') || !response.body) {
        const body = await response.json();
        finalReply = body.reply;
        setMessages((current) => [...current, { role: 'assistant', text: body.reply }]);
        setToolTrace((current) => [...current, ...(body.tool_trace || [])]);
        if (body.pending_confirmation) setPendingPreview(body.pending_confirmation);
        if (body.cart) setCart(body.cart);
        if (body.profile) setProfile(body.profile);
        if (Array.isArray(body.restaurants)) {
          setChatRestaurants(body.restaurants);
          if (body.restaurants.length > 0) setRestaurants(body.restaurants);
        }
        setRecommendations(Array.isArray(body.recommendations) ? body.recommendations : []);
        if (body.order) {
          setOrders((current) => [body.order, ...current]);
          setPendingPreview(null);
        }
      } else {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let assistantText = '';
        const assistantMessageId = `stream-${Date.now()}-${++streamedMessageSequence.current}`;
        const processEvent = (block: string) => {
          let eventName = 'message';
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) eventName = line.slice(6).trim();
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
          }
          if (!dataLines.length) return;
          let payload: Record<string, unknown> | unknown[];
          try {
            payload = JSON.parse(dataLines.join('\n')) as Record<string, unknown> | unknown[];
          } catch {
            return;
          }
          if (eventName === 'tool') {
            setToolTrace((current) => [...current, payload as ToolTrace]);
          } else if (eventName === 'cart') {
            setCart(payload as Cart);
          } else if (eventName === 'profile') {
            setProfile(payload as Profile);
          } else if (eventName === 'preview') {
            setPendingPreview(payload as Record<string, unknown>);
          } else if (eventName === 'restaurants' && Array.isArray(payload)) {
            setChatRestaurants(payload as Restaurant[]);
            if (payload.length > 0) setRestaurants(payload as Restaurant[]);
          } else if (eventName === 'recommendations' && Array.isArray(payload)) {
            setRecommendations(payload as DishRecommendation[]);
          } else if (eventName === 'order') {
            setOrders((current) => [payload as Order, ...current]);
            setPendingPreview(null);
          } else if (eventName === 'token' && !Array.isArray(payload) && typeof payload.text === 'string') {
            assistantText += payload.text;
            setMessages((current) => {
              const nextMessage = { id: assistantMessageId, role: 'assistant' as const, text: assistantText };
              const existingIndex = current.findIndex((message) => message.id === assistantMessageId);
              if (existingIndex < 0) return [...current, nextMessage];
              return current.map((message) => message.id === assistantMessageId ? nextMessage : message);
            });
          }
        };
        try {
          while (true) {
            const { value, done } = await reader.read();
            buffer += decoder.decode(value, { stream: !done });
            let boundary = buffer.indexOf('\n\n');
            while (boundary >= 0) {
              processEvent(buffer.slice(0, boundary));
              buffer = buffer.slice(boundary + 2);
              boundary = buffer.indexOf('\n\n');
            }
            if (done) break;
          }
          if (buffer.trim()) processEvent(buffer);
          finalReply = assistantText;
        } finally {
          reader.releaseLock();
        }
      }
      setHighValueAcknowledged(false);
      await refreshCart();
      speakReply(finalReply);
      void refreshConversations().catch((historyError: unknown) => {
        setError(historyError instanceof Error ? historyError.message : 'Could not refresh chat history.');
      });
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
    if (pendingPreview) setPendingPreview(null);
    setHighValueAcknowledged(false);
  }

  async function addRecommendation(dish: DishRecommendation) {
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/cart/items`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ dish_id: dish.id, quantity: 1 }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || 'Could not add this dish.');
      setCart(result);
      setPendingPreview(null);
      setHighValueAcknowledged(false);
      setMessages((current) => [...current, { role: 'assistant', text: `${dish.name} was added to your cart. Review the cart and preview when ready; nothing is ordered yet.` }]);
      setRecommendations([]);
    } catch (addError) {
      setError(addError instanceof Error ? addError.message : 'Could not add this dish.');
    } finally {
      setLoading(false);
    }
  }

  async function copyMcpConfig() {
    const configuration = {
      mcpServers: {
        twiggy: {
          url: MCP_ENDPOINT,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(configuration, null, 2));
    } catch {
      setError('Clipboard access is unavailable. Select and copy the MCP configuration shown in the setup panel.');
    }
  }

  async function copyMcpEndpoint() {
    try {
      await navigator.clipboard.writeText(MCP_ENDPOINT);
    } catch {
      setError('Clipboard access is unavailable. Select and copy the endpoint shown in the setup panel.');
    }
  }

  async function copyMcpAuthorization() {
    try {
      await navigator.clipboard.writeText(`Bearer ${token}`);
    } catch {
      setError('Clipboard access is unavailable. Select and copy the authorization value shown in the setup panel.');
    }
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
    if (!deliveryAddress.trim()) {
      setError('Enter the full delivery address before creating an order preview.');
      return;
    }
    if (conflictingAddressCity) {
      setError(`The address mentions ${conflictingAddressCity}, but the selected delivery city is ${profile?.city}. Update the address before previewing.`);
      return;
    }
    if (cart.total > 2000 && !highValueAcknowledged) {
      setError('Please acknowledge the high-value order before creating its preview.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await fetch(`${API}/api/orders/preview`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          address: deliveryAddress.trim(),
          confirm_high_value: highValueAcknowledged,
        }),
      });
      const preview = await response.json();
      if (!response.ok) {
        throw new Error(preview.error?.message || 'Could not preview your order');
      }
      setPendingPreview(preview);
      setHighValueAcknowledged(false);
      setActiveView('chat');
      setMessages((current) => [
        ...current,
        {
          role: 'assistant',
          text: `Order preview ready for ${preview.delivery_address}: ₹${preview.total}. The order has not been placed. Reply “confirm” or use Confirm & place order below.`,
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
    if (conflictingAddressCity || pendingPreviewAddressChanged) {
      setError(conflictingAddressCity
        ? `The address mentions ${conflictingAddressCity}, but the selected delivery city is ${profile?.city}. Correct the address and refresh the preview.`
        : 'The delivery address changed since this preview. Refresh the preview before confirming.');
      return;
    }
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

  const mcpConfigText = JSON.stringify({
    mcpServers: {
      twiggy: {
        url: MCP_ENDPOINT,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src="/twiggy-mark.svg" alt="" />
          <div>
            <strong>Twiggy Genie</strong>
            <span>Safe food ordering</span>
          </div>
        </div>

        <nav className="nav-list">
          <button className={`nav-item ${activeView === 'chat' ? 'active' : ''}`} onClick={() => setActiveView('chat')}><span>⌂</span> Genie Chat</button>
          <button className="nav-item new-chat-nav" onClick={() => void startNewChat()} disabled={historyLoading}><span>＋</span> New chat</button>
          <button className={`nav-item ${activeView === 'history' ? 'active' : ''}`} onClick={() => void viewChatHistory()}><span>◷</span> Chat history</button>
          <button className={`nav-item ${activeView === 'restaurants' ? 'active' : ''}`} onClick={() => setActiveView('restaurants')}><span>▦</span> Restaurants</button>
          <button className={`nav-item ${activeView === 'orders' ? 'active' : ''}`} onClick={() => void openOrders()}><span>◷</span> Orders</button>
          <button className="nav-item" onClick={() => setMcpOpen(true)}><span>⌘</span> Connect assistant</button>
        </nav>

        {profile && (
          <div className="profile-card">
            <div className="profile-avatar">{profile.name?.charAt(0) || 'G'}</div>
            <div className="profile-copy">
              <strong>{profile.name}</strong>
              <span>{profile.city} · {profile.diet}</span>
              <small>{profile.allergens.length ? `Avoid: ${profile.allergens.join(', ')}` : 'No allergies set'}</small>
              {profile.default_budget && <small>Budget: ₹{profile.default_budget}</small>}
              <button className="edit-preferences" onClick={openPreferences}>Edit food preferences</button>
              <button className="sign-out" onClick={() => void signOut()}>Sign out</button>
            </div>
          </div>
        )}
      </aside>

      <main className="main-grid">
        <section className="chat-panel">
          <header className="chat-header">
            <div className="chat-header-brand">
              <strong><span className="status-dot" />Genie</strong>
            </div>
            <div className="chat-header-actions">
              <label className="location-select">
                <span>Delivery city</span>
                <select
                  value={profile?.city || ''}
                  aria-label="Delivery city"
                  title={cart?.items.length ? 'Empty your cart before changing city' : 'Change delivery city'}
                  disabled={!profile || cities.length === 0 || Boolean(cart?.items.length)}
                  onChange={(event) => void changeCity(event.target.value)}
                >
                  {cities.map((city) => <option key={city} value={city}>{city}</option>)}
                </select>
              </label>
              <button className="preference-open" onClick={openPreferences} title="Change your diet, allergens, or budget" aria-label="Change food preferences">
                <span aria-hidden="true">⚙</span><span className="preference-label">Preferences</span>
              </button>
              <button
                className={`language-toggle ${language === 'hinglish' ? 'selected' : ''}`}
                onClick={() => setLanguage((current) => current === 'english' ? 'hinglish' : 'english')}
                aria-pressed={language === 'hinglish'}
                title="Toggle Hinglish replies and voice recognition"
              >
                {language === 'hinglish' ? 'HI' : 'EN'}
              </button>
              <button
                className="group-open"
                onClick={() => {
                  setGroupRestaurantId((current) => current || restaurants[0]?.id || '');
                  setGroupError('');
                  setGroupDialogOpen(true);
                }}
                title="Start a group order"
              >
                <span aria-hidden="true">＋</span> Group
              </button>
              <button className="mcp-open" onClick={() => setMcpOpen(true)}>Connect MCP</button>
              <button className="icon-button" onClick={() => setCartOpen((open) => !open)} aria-label="Toggle cart" aria-expanded={cartOpen}>
                🛒
                {cart && cart.items.length > 0 && <span className="cart-count">{cart.items.length}</span>}
              </button>
            </div>
          </header>

          {activeView === 'chat' ? (
            <>
          <div className="chat-scroll" ref={chatScrollRef}>
            {messages.map((message, index) => (
              <div key={message.id || `history-${index}`} className={`message-row ${message.role}`}>
                {message.role === 'assistant' && <div className="genie-avatar"><img src="/twiggy-mark.svg" alt="" /></div>}
                <div className="bubble">{message.text}</div>
              </div>
            ))}
            {loading && (
              <div className="message-row assistant">
                <div className="genie-avatar"><img src="/twiggy-mark.svg" alt="" /></div>
                <div className="bubble typing"><i /><i /><i /></div>
              </div>
            )}
             {recommendations.length > 0 && (
               <div className="recommendation-grid" aria-label="Dish recommendations">
                 {recommendations.map((dish) => (
                   <article className="dish-card" key={dish.id}>
                     <div className="dish-card-top"><span>Genie pick</span><strong>₹{dish.price}</strong></div>
                     <strong>{dish.name}</strong>
                     <small>{dish.restaurant_name}{dish.delivery_eta_minutes ? ` · ${dish.delivery_eta_minutes} min` : ''}</small>
                     {dish.description && <p>{dish.description}</p>}
                     <button disabled={loading} onClick={() => void addRecommendation(dish)}>Add to cart</button>
                   </article>
                 ))}
               </div>
             )}
             {chatRestaurants.length > 0 && (
               <section className="restaurant-results" aria-label="Restaurant search results">
                 <div className="results-heading">
                   <strong>Open restaurants in {profile?.city}</strong>
                   <span>{chatRestaurants.length} places</span>
                 </div>
                 <div className="restaurant-result-grid">
                   {chatRestaurants.map((restaurant) => (
                     <button
                       className="restaurant-result-card"
                       key={restaurant.id}
                       onClick={() => void sendMessage(`Show me the menu at ${restaurant.name}`)}
                     >
                       <span className="directory-logo">{restaurant.name.charAt(0)}</span>
                       <span className="restaurant-result-copy">
                         <strong>{restaurant.name}</strong>
                         <small>{restaurant.cuisine} · {restaurant.eta_minutes} min · ★ {restaurant.rating}</small>
                       </span>
                       <span className="view-menu-label">Menu →</span>
                     </button>
                   ))}
                 </div>
               </section>
             )}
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
          </div>

          {messages.length === 1 && (
            <div className="prompt-row">
              <span className="prompt-caption">{suggestionContext}</span>
              {suggestionPrompts.map((prompt) => (
                <button key={prompt} onClick={() => void sendMessage(prompt)}>{prompt}</button>
              ))}
            </div>
          )}

          {pendingPreview && (
            <div className="preview-card">
              <div>
                <strong>Order preview</strong>
                <span>Deliver to: {String(pendingPreview.delivery_address || 'Address unavailable')}</span>
                <span>₹{String(pendingPreview.total)} · Nothing placed yet</span>
              </div>
              <button
                onClick={() => void sendMessage('confirm')}
                disabled={Boolean(conflictingAddressCity || pendingPreviewAddressChanged)}
              >
                Confirm
              </button>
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
            <button
              type="button"
              className={`voice-button ${voiceListening ? 'listening' : ''}`}
              onClick={toggleVoiceInput}
              aria-label={voiceListening ? 'Stop voice input' : 'Start voice input'}
              title={voiceListening ? 'Stop listening' : 'Speak your request'}
            >
              {voiceListening ? '■' : '🎙'}
            </button>
            <button
              type="button"
              className={`voice-button ${voiceReplies ? 'voice-enabled' : ''}`}
              onClick={toggleVoiceReplies}
              aria-label={voiceReplies ? 'Turn voice replies off' : 'Turn voice replies on'}
              aria-pressed={voiceReplies}
              title={voiceReplies ? 'Voice replies on' : 'Enable spoken replies'}
            >
              {voiceReplies ? '🔊' : '🔈'}
            </button>
            <button type="submit" disabled={!input.trim() || loading} aria-label="Send">➤</button>
          </form>

            </>
          ) : activeView === 'history' ? (
            <div className="directory-view history-view">
              <div className="directory-heading">
                <div>
                  <strong>Chat history</strong>
                  <span>Your conversations are saved to your account.</span>
                </div>
                <button className="new-chat-button" onClick={() => void startNewChat()} disabled={historyLoading}>＋ New chat</button>
              </div>
              {historyLoading ? (
                <div className="history-loading"><span className="loading-spinner" role="status" aria-label="Loading chat history" /></div>
              ) : conversations.length === 0 ? (
                <div className="empty-orders"><strong>No previous chats yet</strong></div>
              ) : (
                <div className="conversation-list">
                  {conversations.map((conversation) => (
                    <button className="conversation-card" key={conversation.id} onClick={() => void openConversation(conversation.id)}>
                      <span className="conversation-card-icon">◷</span>
                      <span className="conversation-card-copy">
                        <strong>{conversation.title || 'New chat'}</strong>
                        <small>{conversation.last_message || 'No messages yet'}</small>
                      </span>
                      <time dateTime={conversation.updated_at}>{new Date(conversation.updated_at).toLocaleDateString()}</time>
                    </button>
                  ))}
                </div>
              )}
            </div>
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
                <label className="delivery-address-field">
                  <span>Full delivery address</span>
                  <textarea
                    value={deliveryAddress}
                    onChange={(event) => {
                      setDeliveryAddress(event.target.value);
                      setError('');
                    }}
                    maxLength={200}
                    rows={2}
                    placeholder="Flat or house, street, area, city, PIN code"
                    aria-label="Full delivery address"
                  />
                  <small>Used for this order. The delivery-city selector does not change the street address.</small>
                </label>
                {conflictingAddressCity && (
                  <div className="delivery-address-warning" role="alert">
                    This address mentions {conflictingAddressCity}, but the selected delivery city is {profile?.city}. Correct it before previewing.
                  </div>
                )}
                {pendingPreviewAddressChanged && !conflictingAddressCity && (
                  <div className="delivery-address-warning" role="status">
                    The address differs from the active preview. Refresh the preview before confirming.
                  </div>
                )}
                {error && <div className="cart-error">{error}</div>}
                {pendingPreview ? (
                  <>
                  <div className="checkout-address">
                    <span>Delivering to</span>
                    <strong>{String(pendingPreview.delivery_address || 'Address unavailable')}</strong>
                  </div>
                  <div className="checkout-actions">
                      <button className="preview-button" onClick={() => void previewOrder()} disabled={loading || Boolean(conflictingAddressCity)}>Refresh preview</button>
                    <button className="place-button" onClick={() => void placePendingOrder()} disabled={loading || Boolean(conflictingAddressCity || pendingPreviewAddressChanged)}>
                      Confirm & place order
                    </button>
                  </div>
                  </>
                ) : (
                    <>
                      {cart.total > 2000 && (
                        <label className="high-value-check">
                          <input
                            type="checkbox"
                            checked={highValueAcknowledged}
                            onChange={(event) => setHighValueAcknowledged(event.target.checked)}
                          />
                          I understand this order exceeds ₹2,000
                        </label>
                      )}
                      <button className="preview-button full" onClick={() => void previewOrder()} disabled={loading || Boolean(conflictingAddressCity) || !deliveryAddress.trim() || (cart.total > 2000 && !highValueAcknowledged)}>
                        Preview order
                      </button>
                    </>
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
      {mcpOpen && (
        <div className="modal-backdrop" role="presentation" onClick={() => setMcpOpen(false)}>
          <section className="mcp-dialog" role="dialog" aria-modal="true" aria-labelledby="mcp-title" onClick={(event) => event.stopPropagation()}>
            <button className="modal-close" aria-label="Close setup" onClick={() => setMcpOpen(false)}>×</button>
            <div className="eyebrow">Twiggy · MCP</div>
            <h2 id="mcp-title">Connect your AI assistant</h2>
            <p>Use Twiggy from an MCP-compatible coding assistant. Your personal endpoint is ready; copy this configuration into the assistant’s MCP server settings.</p>
            <label className="mcp-endpoint-label">Streamable HTTP endpoint</label>
            <div className="endpoint-copy"><code>{MCP_ENDPOINT}</code><button onClick={() => void copyMcpEndpoint()}>Copy URL</button></div>
            <label className="mcp-endpoint-label" htmlFor="mcp-authorization">Authorization key (Bearer value)</label>
            <div className="endpoint-copy">
              <input
                id="mcp-authorization"
                type="text"
                readOnly
                value={`Bearer ${token}`}
                onFocus={(event) => event.currentTarget.select()}
                aria-label="MCP authorization header value"
              />
              <button onClick={() => void copyMcpAuthorization()}>Copy key</button>
            </div>
            <label className="mcp-endpoint-label" htmlFor="mcp-config">Connection configuration</label>
            <textarea id="mcp-config" readOnly value={mcpConfigText} onFocus={(event) => event.currentTarget.select()} />
            <button className="mcp-copy-button" onClick={() => void copyMcpConfig()}>Copy configuration</button>
            <ol>
              <li>Open your assistant’s MCP server settings and add a remote HTTP server.</li>
              <li>Paste the configuration above, save it, and reconnect the assistant.</li>
              <li>Ask it to search Twiggy restaurants, view your cart, and preview an order.</li>
            </ol>
            <div className="token-warning"><strong>Keep this private.</strong> The bearer token grants access to your Twiggy account, cart, and orders. Do not share it or commit it to a repository. Revoke it by signing out.</div>
            <small className="mcp-client-note">For a deployed site, use the HTTPS API URL. Remote Streamable HTTP support varies by assistant; follow that client’s remote-server setup instructions.</small>
          </section>
        </div>
      )}
      {preferencesOpen && (
        <div className="modal-backdrop" role="presentation" onClick={() => setPreferencesOpen(false)}>
          <section className="mcp-dialog preference-dialog" role="dialog" aria-modal="true" aria-labelledby="preferences-title" onClick={(event) => event.stopPropagation()}>
            <button className="modal-close" aria-label="Close preferences" onClick={() => setPreferencesOpen(false)}>×</button>
            <div className="eyebrow">Genie · Your profile</div>
            <h2 id="preferences-title">Food preferences</h2>
            <p>These settings filter restaurant and dish suggestions and are checked again before an order preview.</p>
            <form className="auth-form preference-form" onSubmit={(event) => void savePreferences(event)}>
              <label>Diet
                <select value={dietDraft} onChange={(event) => setDietDraft(event.target.value as Profile['diet'])}>
                  <option value="veg">Vegetarian</option>
                  <option value="nonveg">Non-vegetarian</option>
                  <option value="eggetarian">Eggetarian (includes eggs)</option>
                  <option value="jain">Jain vegetarian</option>
                </select>
              </label>
              <label>Allergens to avoid
                <input value={allergensDraft} onChange={(event) => setAllergensDraft(event.target.value)} placeholder="Comma-separated, e.g. peanuts, dairy" />
              </label>
              <label>Default order budget (₹)
                <input type="number" min="1" step="any" value={budgetDraft} onChange={(event) => setBudgetDraft(event.target.value)} placeholder="No limit" />
              </label>
              {cart?.items.length ? (
                <div className="preference-warning" role="status">Empty your cart before saving profile changes, so existing items cannot conflict with your updated preferences.</div>
              ) : null}
              {preferencesError && <div className="preference-error" role="alert">{preferencesError}</div>}
              {preferencesMessage && <div className="preference-message" role="status">{preferencesMessage}</div>}
              <button className="auth-submit" disabled={preferencesSaving || Boolean(cart?.items.length)}>
                {preferencesSaving ? 'Saving…' : 'Save preferences'}
              </button>
            </form>
          </section>
        </div>
      )}
      {groupDialogOpen && (
        <div className="modal-backdrop" role="presentation" onClick={() => setGroupDialogOpen(false)}>
          <section className="mcp-dialog group-dialog" role="dialog" aria-modal="true" aria-labelledby="group-title" onClick={(event) => event.stopPropagation()}>
            <button className="modal-close" aria-label="Close group order" onClick={() => setGroupDialogOpen(false)}>×</button>
            <div className="eyebrow">Twiggy · Group order</div>
            <h2 id="group-title">{groupOrder ? `Share ${groupOrder.restaurant.name}` : 'Order together'}</h2>
            {!groupOrder ? (
              <>
                <p>Choose an open restaurant and invite friends to add their own safe dishes. You review the combined cart and confirm checkout.</p>
                <label className="mcp-endpoint-label" htmlFor="group-restaurant">Restaurant · {profile?.city}</label>
                <select
                  id="group-restaurant"
                  className="group-restaurant-select"
                  value={groupRestaurantId}
                  onChange={(event) => setGroupRestaurantId(event.target.value)}
                >
                  {restaurants.map((restaurant) => (
                    <option key={restaurant.id} value={restaurant.id}>{restaurant.name} · {restaurant.cuisine}</option>
                  ))}
                </select>
                <button className="mcp-copy-button" onClick={() => void startGroupOrder()} disabled={groupLoading || !groupRestaurantId}>
                  {groupLoading ? 'Creating…' : 'Create group link'}
                </button>
              </>
            ) : (
              <>
                <p>Friends can add dishes for 24 hours. Every guest’s diet and allergens are checked; your profile is checked again before import.</p>
                <label className="mcp-endpoint-label" htmlFor="group-share-link">Private share link</label>
                <div className="endpoint-copy">
                  <input id="group-share-link" readOnly value={groupShareUrl} onFocus={(event) => event.currentTarget.select()} />
                  <button onClick={() => void copyGroupLink()}>Copy</button>
                </div>
                <div className="group-live-list">
                  <strong>{groupOrder.items.length ? `${groupOrder.items.length} item lines` : 'Waiting for friends'}</strong>
                  {groupOrder.items.map((item) => (
                    <div className="group-live-item" key={item.id}>
                      <span>{item.participant_name}: {item.dish_name} × {item.quantity}</span>
                      <strong>₹{(item.unit_price * item.quantity).toFixed(2)}</strong>
                    </div>
                  ))}
                  {groupOrder.items.length > 0 && <strong className="group-total">Items total · ₹{groupOrder.items.reduce((sum, item) => sum + item.unit_price * item.quantity, 0).toFixed(2)}</strong>}
                </div>
                {groupOrder.status === 'OPEN' ? (
                  <button className="mcp-copy-button" onClick={() => void importGroupItems()} disabled={groupLoading || groupOrder.items.length === 0}>
                    {groupLoading ? 'Importing…' : 'Import safe items to my cart'}
                  </button>
                ) : <div className="group-note">This group is closed. Review the imported items in your cart.</div>}
              </>
            )}
            {groupError && <div className="group-note" role="status">{groupError}</div>}
          </section>
        </div>
      )}
    </div>
  );
}
