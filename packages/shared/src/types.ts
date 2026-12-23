export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface RestaurantWithEta extends Restaurant {
  eta_minutes: number;
  distance_km: number;
  safe_dish_count?: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishWithEta extends Dish {
  restaurant_name: string;
  restaurant_is_open: boolean;
  delivery_eta_minutes: number;
  diet_compatible: boolean;
  allergen_safe: boolean;
  allergen_conflicts: string[];
}

export interface UserProfile {
  user_id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  default_budget: number | null;
  preferred_restaurants: string[];
}

export interface CartItem {
  id: string;
  cart_id: string;
  dish_id: string;
  restaurant_id: string;
  restaurant_name: string;
  display_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
  allergens: string[];
  veg_type: VegType;
  jain_friendly: boolean;
}

export interface CartSummary {
  cart_id: string;
  user_id: string;
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number | null;
  requires_confirmation: boolean;
  validation_warnings: string[];
}

export interface OrderPreview {
  confirmation_id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  items: CartItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number;
  requires_confirmation: boolean;
  high_value_order: boolean;
  expires_at: string;
  warnings: string[];
}

export interface OrderItem {
  id: string;
  order_id: string;
  dish_id: string;
  display_name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  allergens: string[];
  veg_type: VegType;
}

export interface OrderStatusEvent {
  id: string;
  order_id: string;
  status: OrderStatus;
  note: string;
  created_at: string;
}

export interface Order {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  delivery_address: string;
  status: OrderStatus;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  eta_minutes: number;
  confirmation_id: string;
  items: OrderItem[];
  events: OrderStatusEvent[];
  created_at: string;
  updated_at: string;
}

export interface StructuredErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ToolTraceEntry {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  duration_ms: number;
}
