export const CITY_CENTROIDS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871, defaultAddress: 'MG Road, Bengaluru' },
  Mumbai: { lat: 19.05897, lng: 72.87822, defaultAddress: 'Bandra West, Mumbai' },
  Delhi: { lat: 28.62248, lng: 77.21457, defaultAddress: 'Connaught Place, Delhi' },
  Hyderabad: { lat: 17.38923, lng: 78.48036, defaultAddress: 'Banjara Hills, Hyderabad' },
  Pune: { lat: 18.51159, lng: 73.87447, defaultAddress: 'Koregaon Park, Pune' },
  Chennai: { lat: 13.06893, lng: 80.27467, defaultAddress: 'T. Nagar, Chennai' },
};

export const AVERAGE_DELIVERY_SPEED_KMH = 25;
export const MIN_TRAVEL_MINUTES = 4;

export function getCityCentroid(city?: string | null): { lat: number; lng: number; defaultAddress: string } {
  if (city) {
    const match = Object.entries(CITY_CENTROIDS).find(
      ([key]) => key.toLowerCase() === city.trim().toLowerCase()
    );
    if (match) return match[1];
  }
  return CITY_CENTROIDS.Bengaluru;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371; // Earth radius in km
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function calculateTravelMinutes(
  restaurantLat: number,
  restaurantLng: number,
  userLat?: number | null,
  userLng?: number | null,
  city?: string | null
): { travel_minutes: number; distance_km: number } {
  const fallback = getCityCentroid(city);
  const targetLat = typeof userLat === 'number' && Number.isFinite(userLat) ? userLat : fallback.lat;
  const targetLng = typeof userLng === 'number' && Number.isFinite(userLng) ? userLng : fallback.lng;
  const distanceKm = haversineDistanceKm(restaurantLat, restaurantLng, targetLat, targetLng);
  const rawMinutes = Math.round((distanceKm / AVERAGE_DELIVERY_SPEED_KMH) * 60);
  const travelMinutes = Math.max(MIN_TRAVEL_MINUTES, rawMinutes);
  return {
    travel_minutes: travelMinutes,
    distance_km: Number(distanceKm.toFixed(2)),
  };
}

export function calculateEtaMinutes(params: {
  prepMinutes: number;
  restaurantLat: number;
  restaurantLng: number;
  userLat?: number | null;
  userLng?: number | null;
  city?: string | null;
}): { eta_minutes: number; prep_minutes: number; travel_minutes: number; distance_km: number } {
  const { travel_minutes, distance_km } = calculateTravelMinutes(
    params.restaurantLat,
    params.restaurantLng,
    params.userLat,
    params.userLng,
    params.city
  );
  const prep_minutes = Math.max(0, Math.round(params.prepMinutes));
  return {
    eta_minutes: prep_minutes + travel_minutes,
    prep_minutes,
    travel_minutes,
    distance_km,
  };
}
