/** A city chosen for the weather. Mirrors the location saved by /api/settings/weather. */
export interface WeatherLocation {
  /** Open-Meteo (GeoNames) place id. */
  id?: number;
  name: string;
  /** State, province or region. */
  admin1?: string;
  country?: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

export type WeatherUnits = 'imperial' | 'metric';

/** Stable key for a location, used as the drop-down value. */
export function locationKey(location: WeatherLocation): string {
  return location.id !== undefined ? String(location.id) : `${location.latitude},${location.longitude}`;
}

/** "Chicago, Illinois, United States", leaving out repeats such as "Singapore, Singapore". */
export function locationLabel(location: WeatherLocation): string {
  return [location.name, location.admin1, location.country]
    .filter((part, i, all): part is string => !!part && all.indexOf(part) === i)
    .join(', ');
}
