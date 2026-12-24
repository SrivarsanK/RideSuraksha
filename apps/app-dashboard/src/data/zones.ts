import { CHENNAI_ZONES, type ZoneTier } from './chennaiZones';

export interface ZoneGeoData {
  id: string;
  name: string;
  region: string;
  city: string;
  tier: ZoneTier;
  lat: number;
  lng: number;
  radiusMeters: number;
}

export const ZONE_GEO_DATA: ZoneGeoData[] = CHENNAI_ZONES.map((z) => ({
  id: z.id,
  name: z.name,
  region: z.region,
  city: z.city,
  tier: z.tier,
  lat: z.lat,
  lng: z.lng,
  radiusMeters: z.radiusMeters,
}));
