/**
 * Where countries sit on the world, for the live listener map
 * (src/components/listener-map.tsx).
 *
 * One centroid per country is enough at the size the card is drawn: the dots
 * say *where* listeners are, they are not cartography. The table doubles as the
 * faint background grid, which is what makes the dot field read as a world map
 * — countries cluster into continents — so a code missing here leaves a hole
 * rather than a lie. A country that is missing still appears in the list beside
 * the map with its count, so no listener data is lost.
 *
 * Pure and free of imports on purpose: the map is a client component, and this
 * file is its whole data model.
 */

/** ISO 3166-1 alpha-2 → [longitude, latitude] of the country's middle. */
export const COUNTRY_COORDS: Record<string, [number, number]> = {
  // Americas
  US: [-98, 39], CA: [-106, 56], MX: [-102, 23], GT: [-90.4, 15.8], BZ: [-88.7, 17.2],
  SV: [-88.9, 13.8], HN: [-86.6, 14.8], NI: [-85.2, 12.9], CR: [-84, 9.9], PA: [-80.1, 8.5],
  CU: [-79.5, 21.5], DO: [-70.2, 18.8], HT: [-72.3, 19], JM: [-77.3, 18.1], PR: [-66.4, 18.2],
  TT: [-61.2, 10.5], BS: [-77.4, 25], BB: [-59.5, 13.2], GD: [-61.7, 12.1], LC: [-61, 13.9],
  VC: [-61.2, 13.2], DM: [-61.4, 15.4], AG: [-61.8, 17.1], KN: [-62.7, 17.3], GL: [-42, 72],
  BR: [-51, -10], AR: [-64, -34], CL: [-71, -35], PE: [-75, -10], CO: [-73, 4], VE: [-66, 8],
  EC: [-78.2, -1.8], BO: [-64, -17], PY: [-58, -23], UY: [-56, -33], GY: [-58.9, 4.9],
  SR: [-55.9, 4], GF: [-53, 4], FK: [-59, -51.7], AW: [-70, 12.5], CW: [-69, 12.2],
  // Europe
  GB: [-2.5, 54], IE: [-8, 53], FR: [2.5, 46.5], DE: [10, 51], ES: [-3.7, 40.4], PT: [-8, 39.5],
  IT: [12.5, 42.8], NL: [5.5, 52.2], BE: [4.5, 50.6], LU: [6.1, 49.8], CH: [8.2, 46.8],
  AT: [14.5, 47.5], DK: [9.5, 56], NO: [8.5, 61], SE: [15, 62], FI: [26, 64], IS: [-19, 65],
  PL: [19, 52], CZ: [15.5, 49.8], SK: [19.5, 48.7], HU: [19.5, 47], SI: [14.8, 46.1],
  HR: [16.4, 45.1], BA: [17.8, 44.2], RS: [20.9, 44], ME: [19.3, 42.7], XK: [21, 42.6],
  MK: [21.7, 41.6], AL: [20, 41.1], GR: [22.5, 39.3], BG: [25.5, 42.7], RO: [25, 45.9],
  MD: [28.5, 47], UA: [31, 49], BY: [28, 53.5], LT: [24, 55.2], LV: [24.6, 56.9],
  EE: [25.5, 58.6], RU: [96, 61], TR: [35, 39], CY: [33, 35], MT: [14.4, 35.9],
  MC: [7.4, 43.7], AD: [1.6, 42.5], SM: [12.5, 43.9], LI: [9.6, 47.2], VA: [12.45, 41.9],
  GI: [-5.3, 36.1], FO: [-7, 62], AX: [20, 60.2], JE: [-2.1, 49.2], GG: [-2.6, 49.5],
  IM: [-4.5, 54.2],
  // Africa
  MA: [-7, 32], DZ: [3, 28], TN: [9.5, 34], LY: [17, 27], EG: [30, 27], SD: [30, 15.5],
  SS: [31, 7.5], ET: [39, 9], ER: [39, 15], DJ: [43, 11.7], SO: [46, 10], KE: [38, 0],
  UG: [32.3, 1.4], TZ: [35, -6], RW: [29.9, -2], BI: [29.9, -3.4], CD: [23.5, -3],
  CG: [15, -0.7], GA: [11.8, -0.6], GQ: [10.3, 1.6], CM: [12.5, 5.7], CF: [20.9, 6.6],
  TD: [18.7, 15.4], NE: [9.5, 17.6], NG: [8, 10], BJ: [2.3, 9.6], TG: [1, 8.6],
  GH: [-1.2, 8], CI: [-5.5, 7.5], LR: [-9.5, 6.5], SL: [-11.8, 8.5], GN: [-11, 10.4],
  GW: [-15, 12], SN: [-14.5, 14.5], GM: [-15.3, 13.4], MR: [-10.5, 20.5], ML: [-3.5, 17.5],
  BF: [-1.7, 12.5], CV: [-24, 16], ST: [7, 0.8], AO: [17.5, -12.5], ZM: [27.8, -13.5],
  ZW: [29.8, -19], MW: [34, -13.5], MZ: [35.5, -18], MG: [47, -19], MU: [57.5, -20.2],
  RE: [55.5, -21.1], SC: [55.5, -4.6], KM: [43.3, -11.9], ZA: [24, -29], NA: [17.5, -22],
  BW: [24, -22], LS: [28.2, -29.6], SZ: [31.5, -26.5], YT: [45, -12.8], EH: [-13, 24.5],
  SH: [-5.7, -15.9],
  // Middle East & Central Asia
  SA: [45, 24], AE: [54, 24], QA: [51.2, 25.3], BH: [50.6, 26], KW: [47.5, 29.3], OM: [56, 21],
  YE: [47, 15.5], JO: [36.5, 31], IL: [35, 31.5], PS: [35.2, 32], LB: [35.8, 33.9],
  SY: [38, 35], IQ: [43.5, 33], IR: [53, 32.5], GE: [43.5, 42], AM: [45, 40.2],
  AZ: [47.5, 40.3], KZ: [67, 48], UZ: [63, 41.5], TM: [59, 39], KG: [74, 41.5], TJ: [71, 38.5],
  AF: [66, 34],
  // South & East Asia
  PK: [69, 30], IN: [79, 22], NP: [84, 28.3], BT: [90.4, 27.5], BD: [90.3, 23.8], LK: [81, 7],
  MV: [73.2, 3.8], CN: [103, 35], MN: [103, 46.8], JP: [138, 36], KR: [127.8, 36.5],
  KP: [127, 40], TW: [121, 23.7], HK: [114.1, 22.3], MO: [113.5, 22.2], VN: [106, 16],
  LA: [102.5, 18], KH: [105, 12.5], TH: [101, 15], MM: [96, 21], MY: [102, 4],
  SG: [103.8, 1.35], ID: [113, -1], PH: [122, 12], BN: [114.7, 4.5], TL: [126, -8.8],
  // Oceania
  AU: [134, -25], NZ: [174, -41], PG: [144, -6], FJ: [178, -18], SB: [160, -9], VU: [167, -16],
  NC: [165.5, -21.3], PF: [-150, -17], WS: [-172, -13.8], TO: [-175, -21], KI: [173, 1.4],
  FM: [158, 6.9], MH: [171, 7.1], PW: [134.5, 7.5], NR: [166.9, -0.5], TV: [179, -8],
  GU: [144.8, 13.4], AS: [-170.7, -14.3], CK: [-159.8, -21.2], NU: [-169.9, -19.1],
};

/**
 * A country's place in the map's own coordinate space: longitude as x and
 * *negated* latitude as y, so north is up in an SVG viewBox of
 * `-180 -90 360 180` and no scale factor is needed anywhere — one unit is one
 * degree of the world.
 */
export function mapPoint(code: string): { x: number; y: number } | null {
  const at = COUNTRY_COORDS[code];
  return at ? { x: at[0], y: -at[1] } : null;
}

let names: Intl.DisplayNames | null = null;

/** "US" → "United States", through the runtime's own region table. */
export function countryName(code: string): string {
  const key = (code || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(key)) return key || "Unknown";
  try {
    names ??= new Intl.DisplayNames(["en"], { type: "region" });
    return names.of(key) ?? key;
  } catch {
    return key;
  }
}

/** "DE" → 🇩🇪, from the regional-indicator letters every platform draws. */
export function flagOf(code: string): string {
  const key = (code || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(key)) return "";
  return String.fromCodePoint(...[...key].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
