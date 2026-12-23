/**
 * Distances are worked out in miles inside the app but shown in kilometres,
 * the unit used on Nigerian roads.
 */
const KM_PER_MILE = 1.609;

/** "350 m" under a kilometre, otherwise "2.7 km". */
export function formatDistance(miles: number): string {
  const km = miles * KM_PER_MILE;
  return km < 1 ? `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m` : `${km.toFixed(1)} km`;
}

/** A whole-kilometre alert radius: 2 mi → "3 km". */
export function formatRadius(miles: number): string {
  return `${Math.round(miles * KM_PER_MILE)} km`;
}
