export type ZoneTier = 'RED' | 'ORANGE' | 'GREEN';

export interface ChennaiZoneMeta {
  id: string;
  name: string;
  region: string;
  city: 'Chennai';
  tier: ZoneTier;
  lat: number;
  lng: number;
  radiusMeters: number;
  sandboxPolicies: number;
  sandboxReserveLakhs: number;
  sandboxLiabilityLakhs: number;
}

export const CHENNAI_ZONES: ChennaiZoneMeta[] = [
  // 18 RED ZONES (Priority 1 — High Scrutiny)
  { id: 'CH-RED-01', name: 'Sholinganallur', region: 'South Chennai (OMR)', city: 'Chennai', tier: 'RED', lat: 12.9010, lng: 80.2279, radiusMeters: 2200, sandboxPolicies: 620, sandboxReserveLakhs: 14.8, sandboxLiabilityLakhs: 16.5 },
  { id: 'CH-RED-02', name: 'Karapakkam', region: 'South Chennai (OMR)', city: 'Chennai', tier: 'RED', lat: 12.9248, lng: 80.2222, radiusMeters: 1900, sandboxPolicies: 490, sandboxReserveLakhs: 11.4, sandboxLiabilityLakhs: 13.0 },
  { id: 'CH-RED-03', name: 'Thiruvanmiyur', region: 'Coastal South', city: 'Chennai', tier: 'RED', lat: 12.9864, lng: 80.2641, radiusMeters: 2000, sandboxPolicies: 540, sandboxReserveLakhs: 13.1, sandboxLiabilityLakhs: 14.8 },
  { id: 'CH-RED-04', name: 'Saidapet', region: 'Central-South', city: 'Chennai', tier: 'RED', lat: 13.0216, lng: 80.2231, radiusMeters: 1800, sandboxPolicies: 510, sandboxReserveLakhs: 12.6, sandboxLiabilityLakhs: 14.1 },
  { id: 'CH-RED-05', name: 'Kotturpuram', region: 'Central-South', city: 'Chennai', tier: 'RED', lat: 13.0158, lng: 80.2419, radiusMeters: 1700, sandboxPolicies: 380, sandboxReserveLakhs: 9.8, sandboxLiabilityLakhs: 10.9 },
  { id: 'CH-RED-06', name: 'Jafferkhanpet', region: 'Central-South', city: 'Chennai', tier: 'RED', lat: 13.0254, lng: 80.2107, radiusMeters: 1600, sandboxPolicies: 340, sandboxReserveLakhs: 8.9, sandboxLiabilityLakhs: 9.8 },
  { id: 'CH-RED-07', name: 'Nandambakkam', region: 'Central-South', city: 'Chennai', tier: 'RED', lat: 13.0150, lng: 80.2004, radiusMeters: 1700, sandboxPolicies: 310, sandboxReserveLakhs: 8.5, sandboxLiabilityLakhs: 9.2 },
  { id: 'CH-RED-08', name: 'Ennore', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.2131, lng: 80.3214, radiusMeters: 2400, sandboxPolicies: 290, sandboxReserveLakhs: 7.4, sandboxLiabilityLakhs: 8.6 },
  { id: 'CH-RED-09', name: 'Manali', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1660, lng: 80.2606, radiusMeters: 2300, sandboxPolicies: 330, sandboxReserveLakhs: 8.2, sandboxLiabilityLakhs: 9.4 },
  { id: 'CH-RED-10', name: 'Kolathur', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1237, lng: 80.2176, radiusMeters: 1900, sandboxPolicies: 460, sandboxReserveLakhs: 11.2, sandboxLiabilityLakhs: 12.6 },
  { id: 'CH-RED-11', name: 'Vyasarpadi', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1131, lng: 80.2565, radiusMeters: 1800, sandboxPolicies: 390, sandboxReserveLakhs: 9.6, sandboxLiabilityLakhs: 11.1 },
  { id: 'CH-RED-12', name: 'Wimco Nagar', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.2015, lng: 80.3128, radiusMeters: 1900, sandboxPolicies: 260, sandboxReserveLakhs: 6.9, sandboxLiabilityLakhs: 7.8 },
  { id: 'CH-RED-13', name: 'Tiruvottiyur', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1637, lng: 80.3002, radiusMeters: 2100, sandboxPolicies: 410, sandboxReserveLakhs: 10.1, sandboxLiabilityLakhs: 11.5 },
  { id: 'CH-RED-14', name: 'Royapuram', region: 'North Chennai (Coastal)', city: 'Chennai', tier: 'RED', lat: 13.1164, lng: 80.2918, radiusMeters: 1800, sandboxPolicies: 420, sandboxReserveLakhs: 10.4, sandboxLiabilityLakhs: 11.8 },
  { id: 'CH-RED-15', name: 'Tondiarpet', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1258, lng: 80.2818, radiusMeters: 1800, sandboxPolicies: 370, sandboxReserveLakhs: 9.3, sandboxLiabilityLakhs: 10.4 },
  { id: 'CH-RED-16', name: 'Guindy', region: 'Central-South', city: 'Chennai', tier: 'RED', lat: 13.0067, lng: 80.2206, radiusMeters: 2000, sandboxPolicies: 680, sandboxReserveLakhs: 17.2, sandboxLiabilityLakhs: 18.9 },
  { id: 'CH-RED-17', name: 'Perungudi', region: 'South Chennai (OMR)', city: 'Chennai', tier: 'RED', lat: 12.9614, lng: 80.2423, radiusMeters: 2000, sandboxPolicies: 570, sandboxReserveLakhs: 14.0, sandboxLiabilityLakhs: 15.6 },
  { id: 'CH-RED-18', name: 'Perambur', region: 'North Chennai', city: 'Chennai', tier: 'RED', lat: 13.1183, lng: 80.2338, radiusMeters: 1900, sandboxPolicies: 480, sandboxReserveLakhs: 11.9, sandboxLiabilityLakhs: 13.2 },

  // 28 ORANGE ZONES (Priority 2 — Standard)
  { id: 'CH-ORG-01', name: 'Velachery', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9813, lng: 80.2209, radiusMeters: 2200, sandboxPolicies: 740, sandboxReserveLakhs: 21.6, sandboxLiabilityLakhs: 19.2 },
  { id: 'CH-ORG-02', name: 'Pallikaranai', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9379, lng: 80.2033, radiusMeters: 2300, sandboxPolicies: 520, sandboxReserveLakhs: 15.4, sandboxLiabilityLakhs: 14.2 },
  { id: 'CH-ORG-03', name: 'Madipakkam', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9623, lng: 80.2029, radiusMeters: 1900, sandboxPolicies: 470, sandboxReserveLakhs: 14.1, sandboxLiabilityLakhs: 12.8 },
  { id: 'CH-ORG-04', name: 'Perumbakkam', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9191, lng: 80.2013, radiusMeters: 2000, sandboxPolicies: 410, sandboxReserveLakhs: 12.3, sandboxLiabilityLakhs: 11.2 },
  { id: 'CH-ORG-05', name: 'Semmencherry', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.8800, lng: 80.2239, radiusMeters: 2000, sandboxPolicies: 350, sandboxReserveLakhs: 10.6, sandboxLiabilityLakhs: 9.7 },
  { id: 'CH-ORG-06', name: 'Adyar Estuarine Belt', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0066, lng: 80.2565, radiusMeters: 1800, sandboxPolicies: 390, sandboxReserveLakhs: 11.8, sandboxLiabilityLakhs: 10.9 },
  { id: 'CH-ORG-07', name: 'Sunnambu Kolathur', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9100, lng: 80.2113, radiusMeters: 1700, sandboxPolicies: 280, sandboxReserveLakhs: 8.6, sandboxLiabilityLakhs: 7.9 },
  { id: 'CH-ORG-08', name: 'Ambattur', region: 'West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0985, lng: 80.1604, radiusMeters: 2300, sandboxPolicies: 610, sandboxReserveLakhs: 18.5, sandboxLiabilityLakhs: 16.4 },
  { id: 'CH-ORG-09', name: 'Avadi', region: 'North-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.1145, lng: 80.1011, radiusMeters: 2400, sandboxPolicies: 440, sandboxReserveLakhs: 13.4, sandboxLiabilityLakhs: 11.8 },
  { id: 'CH-ORG-10', name: 'Porur', region: 'West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0383, lng: 80.1563, radiusMeters: 2100, sandboxPolicies: 590, sandboxReserveLakhs: 17.8, sandboxLiabilityLakhs: 15.6 },
  { id: 'CH-ORG-11', name: 'Chrompet', region: 'South-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9516, lng: 80.1426, radiusMeters: 2000, sandboxPolicies: 510, sandboxReserveLakhs: 15.6, sandboxLiabilityLakhs: 13.5 },
  { id: 'CH-ORG-12', name: 'Pallavaram', region: 'South-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9675, lng: 80.1498, radiusMeters: 1900, sandboxPolicies: 460, sandboxReserveLakhs: 14.0, sandboxLiabilityLakhs: 12.2 },
  { id: 'CH-ORG-13', name: 'Tambaram', region: 'South-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9249, lng: 80.1277, radiusMeters: 2300, sandboxPolicies: 640, sandboxReserveLakhs: 19.6, sandboxLiabilityLakhs: 17.1 },
  { id: 'CH-ORG-14', name: 'Medavakkam', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9184, lng: 80.1920, radiusMeters: 2000, sandboxPolicies: 490, sandboxReserveLakhs: 14.9, sandboxLiabilityLakhs: 13.1 },
  { id: 'CH-ORG-15', name: 'Nanganallur', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9825, lng: 80.1887, radiusMeters: 1700, sandboxPolicies: 380, sandboxReserveLakhs: 11.7, sandboxLiabilityLakhs: 10.2 },
  { id: 'CH-ORG-16', name: 'Meenambakkam', region: 'South-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 12.9847, lng: 80.1633, radiusMeters: 1900, sandboxPolicies: 320, sandboxReserveLakhs: 10.1, sandboxLiabilityLakhs: 8.8 },
  { id: 'CH-ORG-17', name: 'Egmore', region: 'Central', city: 'Chennai', tier: 'ORANGE', lat: 13.0732, lng: 80.2609, radiusMeters: 1800, sandboxPolicies: 530, sandboxReserveLakhs: 16.4, sandboxLiabilityLakhs: 14.2 },
  { id: 'CH-ORG-18', name: 'Chepauk', region: 'Central-East', city: 'Chennai', tier: 'ORANGE', lat: 13.0627, lng: 80.2828, radiusMeters: 1700, sandboxPolicies: 360, sandboxReserveLakhs: 11.2, sandboxLiabilityLakhs: 9.8 },
  { id: 'CH-ORG-19', name: 'Mylapore', region: 'Central-East', city: 'Chennai', tier: 'ORANGE', lat: 13.0368, lng: 80.2676, radiusMeters: 1800, sandboxPolicies: 490, sandboxReserveLakhs: 15.2, sandboxLiabilityLakhs: 13.1 },
  { id: 'CH-ORG-20', name: 'Triplicane', region: 'Central-East', city: 'Chennai', tier: 'ORANGE', lat: 13.0548, lng: 80.2741, radiusMeters: 1700, sandboxPolicies: 420, sandboxReserveLakhs: 13.0, sandboxLiabilityLakhs: 11.4 },
  { id: 'CH-ORG-21', name: 'Royapettah', region: 'Central-East', city: 'Chennai', tier: 'ORANGE', lat: 13.0498, lng: 80.2635, radiusMeters: 1700, sandboxPolicies: 450, sandboxReserveLakhs: 13.9, sandboxLiabilityLakhs: 12.0 },
  { id: 'CH-ORG-22', name: 'Virugambakkam', region: 'West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0495, lng: 80.1924, radiusMeters: 1800, sandboxPolicies: 410, sandboxReserveLakhs: 12.7, sandboxLiabilityLakhs: 11.0 },
  { id: 'CH-ORG-23', name: 'Valasaravakkam', region: 'West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0427, lng: 80.1717, radiusMeters: 1800, sandboxPolicies: 430, sandboxReserveLakhs: 13.2, sandboxLiabilityLakhs: 11.5 },
  { id: 'CH-ORG-24', name: 'Mogappair', region: 'North-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0856, lng: 80.1730, radiusMeters: 2000, sandboxPolicies: 520, sandboxReserveLakhs: 16.0, sandboxLiabilityLakhs: 13.8 },
  { id: 'CH-ORG-25', name: 'Poonamallee', region: 'West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0473, lng: 80.0893, radiusMeters: 2300, sandboxPolicies: 370, sandboxReserveLakhs: 11.5, sandboxLiabilityLakhs: 10.0 },
  { id: 'CH-ORG-26', name: 'Korattur', region: 'North-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.1109, lng: 80.2000, radiusMeters: 1900, sandboxPolicies: 400, sandboxReserveLakhs: 12.4, sandboxLiabilityLakhs: 10.8 },
  { id: 'CH-ORG-27', name: 'Anna Nagar', region: 'North-West Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0856, lng: 80.2101, radiusMeters: 2100, sandboxPolicies: 710, sandboxReserveLakhs: 22.1, sandboxLiabilityLakhs: 18.6 },
  { id: 'CH-ORG-28', name: 'Adyar', region: 'South Chennai', city: 'Chennai', tier: 'ORANGE', lat: 13.0012, lng: 80.2565, radiusMeters: 1900, sandboxPolicies: 560, sandboxReserveLakhs: 17.4, sandboxLiabilityLakhs: 14.9 },

  // 16 GREEN ZONES (Priority 3 — Fast Track)
  { id: 'CH-GRN-01', name: 'Nungambakkam', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0569, lng: 80.2425, radiusMeters: 1800, sandboxPolicies: 610, sandboxReserveLakhs: 20.5, sandboxLiabilityLakhs: 14.2 },
  { id: 'CH-GRN-02', name: 'T Nagar', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0418, lng: 80.2341, radiusMeters: 1900, sandboxPolicies: 780, sandboxReserveLakhs: 25.8, sandboxLiabilityLakhs: 17.9 },
  { id: 'CH-GRN-03', name: 'Kilpauk', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0782, lng: 80.2452, radiusMeters: 1700, sandboxPolicies: 420, sandboxReserveLakhs: 14.6, sandboxLiabilityLakhs: 10.1 },
  { id: 'CH-GRN-04', name: 'Teynampet', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0398, lng: 80.2498, radiusMeters: 1700, sandboxPolicies: 490, sandboxReserveLakhs: 16.9, sandboxLiabilityLakhs: 11.7 },
  { id: 'CH-GRN-05', name: 'Alwarpet', region: 'Central-South', city: 'Chennai', tier: 'GREEN', lat: 13.0333, lng: 80.2503, radiusMeters: 1600, sandboxPolicies: 410, sandboxReserveLakhs: 14.4, sandboxLiabilityLakhs: 9.8 },
  { id: 'CH-GRN-06', name: 'Thousand Lights', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0568, lng: 80.2553, radiusMeters: 1600, sandboxPolicies: 440, sandboxReserveLakhs: 15.1, sandboxLiabilityLakhs: 10.4 },
  { id: 'CH-GRN-07', name: 'Choolaimedu', region: 'Central-West', city: 'Chennai', tier: 'GREEN', lat: 13.0627, lng: 80.2227, radiusMeters: 1700, sandboxPolicies: 460, sandboxReserveLakhs: 15.8, sandboxLiabilityLakhs: 10.9 },
  { id: 'CH-GRN-08', name: 'Vadapalani', region: 'Central-West', city: 'Chennai', tier: 'GREEN', lat: 13.0520, lng: 80.2120, radiusMeters: 1800, sandboxPolicies: 550, sandboxReserveLakhs: 18.6, sandboxLiabilityLakhs: 12.9 },
  { id: 'CH-GRN-09', name: 'Saligramam', region: 'West Chennai', city: 'Chennai', tier: 'GREEN', lat: 13.0537, lng: 80.2036, radiusMeters: 1700, sandboxPolicies: 390, sandboxReserveLakhs: 13.5, sandboxLiabilityLakhs: 9.3 },
  { id: 'CH-GRN-10', name: 'Ashok Nagar', region: 'Central-West', city: 'Chennai', tier: 'GREEN', lat: 13.0383, lng: 80.2141, radiusMeters: 1800, sandboxPolicies: 480, sandboxReserveLakhs: 16.4, sandboxLiabilityLakhs: 11.4 },
  { id: 'CH-GRN-11', name: 'Kodambakkam', region: 'Central-West', city: 'Chennai', tier: 'GREEN', lat: 13.0484, lng: 80.2241, radiusMeters: 1800, sandboxPolicies: 510, sandboxReserveLakhs: 17.5, sandboxLiabilityLakhs: 12.1 },
  { id: 'CH-GRN-12', name: 'Purasaiwakkam', region: 'North-Central', city: 'Chennai', tier: 'GREEN', lat: 13.0879, lng: 80.2538, radiusMeters: 1700, sandboxPolicies: 470, sandboxReserveLakhs: 16.1, sandboxLiabilityLakhs: 11.2 },
  { id: 'CH-GRN-13', name: 'Aminjikarai', region: 'Central-West', city: 'Chennai', tier: 'GREEN', lat: 13.0731, lng: 80.2227, radiusMeters: 1700, sandboxPolicies: 430, sandboxReserveLakhs: 14.9, sandboxLiabilityLakhs: 10.3 },
  { id: 'CH-GRN-14', name: 'Besant Nagar', region: 'South Coastal', city: 'Chennai', tier: 'GREEN', lat: 13.0008, lng: 80.2666, radiusMeters: 1800, sandboxPolicies: 450, sandboxReserveLakhs: 15.6, sandboxLiabilityLakhs: 10.8 },
  { id: 'CH-GRN-15', name: 'Nandanam', region: 'Central', city: 'Chennai', tier: 'GREEN', lat: 13.0263, lng: 80.2412, radiusMeters: 1600, sandboxPolicies: 380, sandboxReserveLakhs: 13.2, sandboxLiabilityLakhs: 9.1 },
  { id: 'CH-GRN-16', name: 'Santhome', region: 'Central-East', city: 'Chennai', tier: 'GREEN', lat: 13.0335, lng: 80.2781, radiusMeters: 1700, sandboxPolicies: 360, sandboxReserveLakhs: 12.6, sandboxLiabilityLakhs: 8.7 },
];
