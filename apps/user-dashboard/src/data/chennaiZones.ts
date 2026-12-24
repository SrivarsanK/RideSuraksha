export type ZoneTier = 'RED' | 'ORANGE' | 'GREEN';

export interface ChennaiZone {
  id: string;
  name: string;
  region: string;
  tier: ZoneTier;
  lat: number;
  lng: number;
}

export const CHENNAI_ZONES: ChennaiZone[] = [
  // 18 RED ZONES
  { id: 'CH-RED-01', name: 'Sholinganallur', region: 'South Chennai (OMR)', tier: 'RED', lat: 12.9010, lng: 80.2279 },
  { id: 'CH-RED-02', name: 'Karapakkam', region: 'South Chennai (OMR)', tier: 'RED', lat: 12.9248, lng: 80.2222 },
  { id: 'CH-RED-03', name: 'Thiruvanmiyur', region: 'Coastal South', tier: 'RED', lat: 12.9864, lng: 80.2641 },
  { id: 'CH-RED-04', name: 'Saidapet', region: 'Central-South', tier: 'RED', lat: 13.0216, lng: 80.2231 },
  { id: 'CH-RED-05', name: 'Kotturpuram', region: 'Central-South', tier: 'RED', lat: 13.0158, lng: 80.2419 },
  { id: 'CH-RED-06', name: 'Jafferkhanpet', region: 'Central-South', tier: 'RED', lat: 13.0254, lng: 80.2107 },
  { id: 'CH-RED-07', name: 'Nandambakkam', region: 'Central-South', tier: 'RED', lat: 13.0150, lng: 80.2004 },
  { id: 'CH-RED-08', name: 'Ennore', region: 'North Chennai', tier: 'RED', lat: 13.2131, lng: 80.3214 },
  { id: 'CH-RED-09', name: 'Manali', region: 'North Chennai', tier: 'RED', lat: 13.1660, lng: 80.2606 },
  { id: 'CH-RED-10', name: 'Kolathur', region: 'North Chennai', tier: 'RED', lat: 13.1237, lng: 80.2176 },
  { id: 'CH-RED-11', name: 'Vyasarpadi', region: 'North Chennai', tier: 'RED', lat: 13.1131, lng: 80.2565 },
  { id: 'CH-RED-12', name: 'Wimco Nagar', region: 'North Chennai', tier: 'RED', lat: 13.2015, lng: 80.3128 },
  { id: 'CH-RED-13', name: 'Tiruvottiyur', region: 'North Chennai', tier: 'RED', lat: 13.1637, lng: 80.3002 },
  { id: 'CH-RED-14', name: 'Royapuram', region: 'North Chennai (Coastal)', tier: 'RED', lat: 13.1164, lng: 80.2918 },
  { id: 'CH-RED-15', name: 'Tondiarpet', region: 'North Chennai', tier: 'RED', lat: 13.1258, lng: 80.2818 },
  { id: 'CH-RED-16', name: 'Guindy', region: 'Central-South', tier: 'RED', lat: 13.0067, lng: 80.2206 },
  { id: 'CH-RED-17', name: 'Perungudi', region: 'South Chennai (OMR)', tier: 'RED', lat: 12.9614, lng: 80.2423 },
  { id: 'CH-RED-18', name: 'Perambur', region: 'North Chennai', tier: 'RED', lat: 13.1183, lng: 80.2338 },

  // 28 ORANGE ZONES
  { id: 'CH-ORG-01', name: 'Velachery', region: 'South Chennai', tier: 'ORANGE', lat: 12.9813, lng: 80.2209 },
  { id: 'CH-ORG-02', name: 'Pallikaranai', region: 'South Chennai', tier: 'ORANGE', lat: 12.9379, lng: 80.2033 },
  { id: 'CH-ORG-03', name: 'Madipakkam', region: 'South Chennai', tier: 'ORANGE', lat: 12.9623, lng: 80.2029 },
  { id: 'CH-ORG-04', name: 'Perumbakkam', region: 'South Chennai', tier: 'ORANGE', lat: 12.9191, lng: 80.2013 },
  { id: 'CH-ORG-05', name: 'Semmencherry', region: 'South Chennai', tier: 'ORANGE', lat: 12.8800, lng: 80.2239 },
  { id: 'CH-ORG-06', name: 'Adyar Estuarine Belt', region: 'South Chennai', tier: 'ORANGE', lat: 13.0066, lng: 80.2565 },
  { id: 'CH-ORG-07', name: 'Sunnambu Kolathur', region: 'South Chennai', tier: 'ORANGE', lat: 12.9100, lng: 80.2113 },
  { id: 'CH-ORG-08', name: 'Ambattur', region: 'West Chennai', tier: 'ORANGE', lat: 13.0985, lng: 80.1604 },
  { id: 'CH-ORG-09', name: 'Avadi', region: 'North-West Chennai', tier: 'ORANGE', lat: 13.1145, lng: 80.1011 },
  { id: 'CH-ORG-10', name: 'Porur', region: 'West Chennai', tier: 'ORANGE', lat: 13.0383, lng: 80.1563 },
  { id: 'CH-ORG-11', name: 'Chrompet', region: 'South-West Chennai', tier: 'ORANGE', lat: 12.9516, lng: 80.1426 },
  { id: 'CH-ORG-12', name: 'Pallavaram', region: 'South-West Chennai', tier: 'ORANGE', lat: 12.9675, lng: 80.1498 },
  { id: 'CH-ORG-13', name: 'Tambaram', region: 'South-West Chennai', tier: 'ORANGE', lat: 12.9249, lng: 80.1277 },
  { id: 'CH-ORG-14', name: 'Medavakkam', region: 'South Chennai', tier: 'ORANGE', lat: 12.9184, lng: 80.1920 },
  { id: 'CH-ORG-15', name: 'Nanganallur', region: 'South Chennai', tier: 'ORANGE', lat: 12.9825, lng: 80.1887 },
  { id: 'CH-ORG-16', name: 'Meenambakkam', region: 'South-West Chennai', tier: 'ORANGE', lat: 12.9847, lng: 80.1633 },
  { id: 'CH-ORG-17', name: 'Egmore', region: 'Central', tier: 'ORANGE', lat: 13.0732, lng: 80.2609 },
  { id: 'CH-ORG-18', name: 'Chepauk', region: 'Central-East', tier: 'ORANGE', lat: 13.0627, lng: 80.2828 },
  { id: 'CH-ORG-19', name: 'Mylapore', region: 'Central-East', tier: 'ORANGE', lat: 13.0368, lng: 80.2676 },
  { id: 'CH-ORG-20', name: 'Triplicane', region: 'Central-East', tier: 'ORANGE', lat: 13.0548, lng: 80.2741 },
  { id: 'CH-ORG-21', name: 'Royapettah', region: 'Central-East', tier: 'ORANGE', lat: 13.0498, lng: 80.2635 },
  { id: 'CH-ORG-22', name: 'Virugambakkam', region: 'West Chennai', tier: 'ORANGE', lat: 13.0495, lng: 80.1924 },
  { id: 'CH-ORG-23', name: 'Valasaravakkam', region: 'West Chennai', tier: 'ORANGE', lat: 13.0427, lng: 80.1717 },
  { id: 'CH-ORG-24', name: 'Mogappair', region: 'North-West Chennai', tier: 'ORANGE', lat: 13.0856, lng: 80.1730 },
  { id: 'CH-ORG-25', name: 'Poonamallee', region: 'West Chennai', tier: 'ORANGE', lat: 13.0473, lng: 80.0893 },
  { id: 'CH-ORG-26', name: 'Korattur', region: 'North-West Chennai', tier: 'ORANGE', lat: 13.1109, lng: 80.2000 },
  { id: 'CH-ORG-27', name: 'Anna Nagar', region: 'North-West Chennai', tier: 'ORANGE', lat: 13.0856, lng: 80.2101 },
  { id: 'CH-ORG-28', name: 'Adyar', region: 'South Chennai', tier: 'ORANGE', lat: 13.0012, lng: 80.2565 },

  // 16 GREEN ZONES
  { id: 'CH-GRN-01', name: 'Nungambakkam', region: 'Central', tier: 'GREEN', lat: 13.0569, lng: 80.2425 },
  { id: 'CH-GRN-02', name: 'T Nagar', region: 'Central', tier: 'GREEN', lat: 13.0418, lng: 80.2341 },
  { id: 'CH-GRN-03', name: 'Kilpauk', region: 'Central', tier: 'GREEN', lat: 13.0782, lng: 80.2452 },
  { id: 'CH-GRN-04', name: 'Teynampet', region: 'Central', tier: 'GREEN', lat: 13.0398, lng: 80.2498 },
  { id: 'CH-GRN-05', name: 'Alwarpet', region: 'Central-South', tier: 'GREEN', lat: 13.0333, lng: 80.2503 },
  { id: 'CH-GRN-06', name: 'Thousand Lights', region: 'Central', tier: 'GREEN', lat: 13.0568, lng: 80.2553 },
  { id: 'CH-GRN-07', name: 'Choolaimedu', region: 'Central-West', tier: 'GREEN', lat: 13.0627, lng: 80.2227 },
  { id: 'CH-GRN-08', name: 'Vadapalani', region: 'Central-West', tier: 'GREEN', lat: 13.0520, lng: 80.2120 },
  { id: 'CH-GRN-09', name: 'Saligramam', region: 'West Chennai', tier: 'GREEN', lat: 13.0537, lng: 80.2036 },
  { id: 'CH-GRN-10', name: 'Ashok Nagar', region: 'Central-West', tier: 'GREEN', lat: 13.0383, lng: 80.2141 },
  { id: 'CH-GRN-11', name: 'Kodambakkam', region: 'Central-West', tier: 'GREEN', lat: 13.0484, lng: 80.2241 },
  { id: 'CH-GRN-12', name: 'Purasaiwakkam', region: 'North-Central', tier: 'GREEN', lat: 13.0879, lng: 80.2538 },
  { id: 'CH-GRN-13', name: 'Aminjikarai', region: 'Central-West', tier: 'GREEN', lat: 13.0731, lng: 80.2227 },
  { id: 'CH-GRN-14', name: 'Besant Nagar', region: 'South Coastal', tier: 'GREEN', lat: 13.0008, lng: 80.2666 },
  { id: 'CH-GRN-15', name: 'Nandanam', region: 'Central', tier: 'GREEN', lat: 13.0263, lng: 80.2412 },
  { id: 'CH-GRN-16', name: 'Santhome', region: 'Central-East', tier: 'GREEN', lat: 13.0335, lng: 80.2781 },
];

const TIER_WEIGHT_INR: Record<ZoneTier, number> = {
  RED: 15,
  ORANGE: 10,
  GREEN: 5,
};

export interface SandboxPricingInputs {
  rainfall7dMm?: number;
  aqiLevel?: number;
  cycloneInForecast?: boolean;
  isMonsoonSeason?: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Deterministic sandbox premium estimator with exact parity to Rust `services/oracle-rs/src/pricing.rs`.
 */
export function estimateSandboxPremium(
  zoneIds: readonly string[],
  days: number,
  inputs: SandboxPricingInputs = {}
): number {
  const weight = zoneIds.reduce((sum, id) => {
    const zone = CHENNAI_ZONES.find((z) => z.id === id);
    return sum + (zone ? TIER_WEIGHT_INR[zone.tier] : 5);
  }, 0);

  const durationMultiplier =
    days <= 1
      ? 1.0
      : days === 2
        ? 1.25
        : days === 3
          ? 1.5
          : days <= 7
            ? 2.15
            : days <= 14
              ? 3.6
              : 5.5;

  const rain7d = Math.min(Math.max(inputs.rainfall7dMm ?? 0, 0), 300);
  const aqiExcess = Math.min(Math.max((inputs.aqiLevel ?? 0) - 100, 0), 400);
  const rainLoad = (rain7d / 300) * 0.25;
  const aqiLoad = (aqiExcess / 400) * 0.15;
  const cycloneLoad = inputs.cycloneInForecast ? 0.2 : 0;
  const monsoonLoad = inputs.isMonsoonSeason ? 0.1 : 0;
  const weatherLoadingFactor = round2(
    Math.min(Math.max(1 + rainLoad + aqiLoad + cycloneLoad + monsoonLoad, 1.0), 1.65)
  );

  const rawFinal = weight * durationMultiplier * weatherLoadingFactor;
  const cap = days <= 3 ? 50 : 159;
  return round2(Math.min(rawFinal, cap));
}

/**
 * Generates an anonymized deterministic worker token (zero Aadhaar/PAN/biometric PII).
 */
export function createAnonymizedWorkerToken(partner: string, rawHandle: string): string {
  const normalized = `${partner.trim().toLowerCase()}:${rawHandle.trim().toUpperCase()}`;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  const prefix = (partner.trim().slice(0, 3) || 'wkr').toLowerCase();
  return `wkr_${prefix}_${hex}`;
}
