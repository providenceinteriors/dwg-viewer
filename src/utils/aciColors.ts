// Standard AutoCAD Color Index (ACI) 0-255 palette (subset + full algorithmic fallback)
const ACI_BASE: Record<number, string> = {
  0: '#ffffff',
  1: '#ff0000',
  2: '#ffff00',
  3: '#00ff00',
  4: '#00ffff',
  5: '#0000ff',
  6: '#ff00ff',
  7: '#ffffff',
  8: '#808080',
  9: '#c0c0c0',
  10: '#ff0000',
  11: '#ff7f7f',
  12: '#cc0000',
  13: '#cc6666',
  14: '#990000',
  15: '#994c4c',
  20: '#ff3f00',
  30: '#ff7f00',
  40: '#ffbf00',
  50: '#ffff00',
  60: '#bfff00',
  70: '#7fff00',
  80: '#3fff00',
  90: '#00ff00',
  100: '#00ff3f',
  110: '#00ff7f',
  120: '#00ffbf',
  130: '#00ffff',
  140: '#00bfff',
  150: '#007fff',
  160: '#003fff',
  170: '#0000ff',
  180: '#3f00ff',
  190: '#7f00ff',
  200: '#bf00ff',
  210: '#ff00ff',
  220: '#ff00bf',
  230: '#ff007f',
  240: '#ff003f',
  250: '#333333',
  251: '#505050',
  252: '#696969',
  253: '#828282',
  254: '#bebebe',
  255: '#ffffff',
};

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Convert an AutoCAD Color Index (1..255) to a CSS hex color string. */
export function aciToHex(index: number | undefined): { hex: string; isDefault: boolean } {
  if (index === undefined || index === null || index === 256 || index === 0) {
    return { hex: '#e2e8f0', isDefault: true };
  }
  const absIdx = Math.abs(index);
  if (absIdx === 7 || absIdx === 255) {
    return { hex: '#e2e8f0', isDefault: true };
  }
  if (ACI_BASE[absIdx]) {
    return { hex: ACI_BASE[absIdx], isDefault: false };
  }
  if (absIdx >= 10 && absIdx <= 249) {
    const hueIndex = Math.floor((absIdx - 10) / 10); // 0..23
    const shade = absIdx % 10; // 0..9
    const hue = (hueIndex / 24) * 360;
    const sat = shade % 2 === 1 ? 0.55 : 0.95;
    const lightTable = [0.5, 0.72, 0.42, 0.62, 0.34, 0.54, 0.26, 0.46, 0.18, 0.38];
    return { hex: hslToHex(hue, sat, lightTable[shade] ?? 0.5), isDefault: false };
  }
  return { hex: '#e2e8f0', isDefault: true };
}

/** Convert a 24-bit integer color (0x00RRGGBB) to CSS hex. */
export function rgbIntToHex(rgb: number | undefined): string | null {
  if (rgb === undefined || rgb === null || rgb < 0) return null;
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}
