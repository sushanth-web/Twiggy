import { z } from 'zod';
import { MAX_ITEM_QUANTITY } from './rules.js';

export const DietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);

export const SignupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(100),
  city: z.string().min(1).max(60).default('Bengaluru'),
  address: z.string().min(1).max(200).optional(),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  default_budget: z.number().positive().nullable().optional(),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const EvalTokenSchema = z.object({
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string()).default([]),
  city: z.string().min(1).max(60).default('Bengaluru'),
  budget: z.number().positive().optional(),
  address: z.string().min(1).max(200).optional(),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
});

export const ProfilePatchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  address: z.string().min(1).max(200).optional(),
  city: z.string().min(1).max(60).optional(),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
  diet: DietSchema.optional(),
  allergens: z.array(z.string()).optional(),
  default_budget: z.number().positive().nullable().optional(),
  preferred_restaurants: z.array(z.string()).optional(),
});

export const AddCartItemSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY).default(1),
});

export const UpdateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(MAX_ITEM_QUANTITY),
});

export const PreviewOrderSchema = z.object({
  address: z.string().trim().min(1).max(200).optional(),
  confirm_high_value: z.boolean().optional(),
});

export const PlaceOrderSchema = z.object({
  confirmation_id: z.string().min(8),
  confirm_high_value: z.boolean().optional(),
});

export const CreateGroupOrderSchema = z.object({
  restaurant_id: z.string().min(1),
});

export const JoinGroupOrderSchema = z.object({
  name: z.string().trim().min(1).max(80),
  diet: DietSchema.default('veg'),
  allergens: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
});

export const AddGroupOrderItemSchema = z.object({
  participant_token: z.string().min(32),
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY).default(1),
});

// MCP Tool Input Schemas
export const SearchRestaurantsInputSchema = z.object({
  city: z.string().optional().describe('City name, defaults to user profile city'),
  cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Chinese, Biryani'),
  diet: DietSchema.optional().describe('Dietary preference override'),
  allergens: z.array(z.string()).optional().describe('Additional allergens to avoid'),
  max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
  max_price_band: z.number().int().min(1).max(4).optional().describe('Maximum restaurant price band (1-4)'),
  max_eta: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
  min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating'),
  open_only: z.boolean().optional().default(true).describe('Whether to filter to open restaurants only'),
  query: z.string().optional().describe('Search text for restaurant name or cuisine'),
  sort_by: z.enum(['eta', 'rating', 'price_band']).optional().describe('Sort order'),
  limit: z.number().int().min(1).max(50).optional().default(15),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().min(1).describe('Restaurant ID, e.g. R001'),
  diet: DietSchema.optional().describe('Dietary preference filter'),
  allergens: z.array(z.string()).optional().describe('Allergens to filter out'),
  max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
  spice_level: z.number().int().min(1).max(5).optional().describe('Maximum spice level (1-5)'),
  include_unsafe: z.boolean().optional().default(false).describe('Whether to include dishes that conflict with user diet/allergens (marked unsafe)'),
});

export const AddToCartInputSchema = z.object({
  dish_id: z.string().min(1).describe('Dish ID, e.g. D0001'),
  quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY).default(1).describe('Quantity (1-20)'),
});

export const ViewCartInputSchema = z.object({});

export const PreviewOrderInputSchema = z.object({
  address: z.string().trim().min(1).max(200).optional().describe('Optional delivery address override; this exact address is saved with the confirmation and used if placed'),
  confirm_high_value: z.boolean().optional().describe('Set true only after user explicitly confirms >₹2,000 high-value order'),
});

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().min(1).describe('Server-generated confirmation_id returned by preview_order'),
  confirm_high_value: z.boolean().optional().describe('Explicit confirmation flag for orders above ₹2,000'),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().min(1).describe('Order ID to track'),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string().min(1).describe('Order ID to cancel (only allowed before OUT_FOR_DELIVERY)'),
});

export const ChatRequestSchema = z.object({
  message: z.string().min(1).max(2000),
  conversation_id: z.string().optional(),
  selected_restaurant_id: z.string().optional(),
  selected_dish_id: z.string().optional(),
  delivery_address: z.string().trim().min(1).max(200).optional(),
});
