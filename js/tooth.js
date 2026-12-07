// Drilldown tooth art: a molar cross-section with 7 drill columns, plus the mascot.
// Pure functions that return SVG markup strings (no DOM access), so they work in
// the browser, in node tests, and for SVG -> PNG export (every color is a CSS
// variable WITH a hex fallback, so a standalone/exported SVG still renders).
//
// ---------------------------------------------------------------------------
// UI hooks (what css/style.css and js/app.js can rely on)
// ---------------------------------------------------------------------------
// <svg class="tooth tooth-large|tooth-small" data-size> has width/height attrs
//   (large 326x316, small 120x168); override in CSS freely (width:100%; height:auto).
//   Columns are data-col 0..6, left to right.
// Every drilled hole:    <g class="hole hole-t{0..6}" data-col="i" data-tier="t">
//   tier 0 is a small surface scuff (class "scuff" inside), 1..6 are shafts.
// The active hole adds:  class "hole-active"  and  style="--hole-len: <n>px"
//   (shaft length in SVG user units; px == user units inside the SVG).
//   Inside it:
//   .hole-shaft  -> transform: scaleY(var(--drill, 1)), origin = top of shaft
//                   (transform-box: fill-box; transform-origin: 50% 0).
//   .hole-glow   -> mint outline around the active shaft (scales with it).
//   .hole-caret  -> small mint triangle above the column.
//   .drill-bit   -> a dental bur whose tip rides the shaft bottom:
//                   transform: translateY(calc((var(--drill, 1) - 1) * var(--hole-len)))
//                   opacity: var(--bit, 0)   (hidden unless the UI sets --bit: 1)
//   Option A (no JS): register the property and animate it:
//     @property --drill { syntax: '<number>'; inherits: true; initial-value: 1; }
//     @keyframes drill-in { from { --drill: 0; } to { --drill: 1; } }
//     .hole-active { --bit: 1; animation: drill-in 900ms cubic-bezier(.3,.7,.4,1) both; }
//   Option B: animate transforms directly, e.g.
//     .hole-active .hole-shaft, .hole-active .hole-glow { animation: grow 900ms both; }
//     @keyframes grow { from { transform: scaleY(0); } }
//   Option C: element.style.setProperty('--drill', progress) from JS.
//   With no animation at all (prefers-reduced-motion) the final state renders.
// If holes[active] is null, a target marker renders instead:
//   <g class="hole-target" data-col="i"> (caret above the column + faint guide).
// Undrilled columns show a faint slot dot: <circle class="slot" data-col="i">.
// An active tier-0 hole (missed) has only the scuff + .hole-caret, no shaft.
// zap: true -> <g class="zap"> burst at the nerve, at the bottom of the active
//   hole when it is a Hit-a-Nerve hole (else the first nerve hole, else centre).
//   It has transform-box: fill-box; transform-origin: center, so CSS can pop /
//   flicker it with scale/opacity. Its parts: .zap-burst, .zap-bolt.
// Large size also draws a depth gauge on the right: <g class="depth-gauge">.
//
// mascotSVG(mood): <svg class="mascot mascot-{happy|wow|ouch}" viewBox="0 0 120 120">
//   parts: .mascot-body, .mascot-face, .mascot-lamp (+ .mascot-fx extras).
// ---------------------------------------------------------------------------

import { TIERS } from './tiers.js';

let seq = 0;
const uid = (kind) => `dd${kind}${++seq}`;

// Same family as the page body (css --font-body), so the gauge matches the UI.
const FONT = "'Atkinson Hyperlegible Next', 'Atkinson Hyperlegible', 'Segoe UI', system-ui, -apple-system, sans-serif";

const C = {
  ink: 'var(--ink, #2A1B2D)',
  muted: 'var(--muted, #6E5F71)',
  mint: 'var(--mint, #7FD8BE)',
  mintDeep: 'var(--mint-deep, #2FA98A)',
  gum: 'var(--gum, #F28CA8)',
  gumDeep: 'var(--gum-deep, #D9577C)',
};
const TIER_FILL = [
  'var(--tier-missed, #3A3340)',
  'var(--tier-plaque, #EFE6B0)',
  'var(--tier-enamel, #FFFDF4)',
  'var(--tier-dentin, #F2CF8E)',
  'var(--tier-pulp, #F08A9B)',
  'var(--tier-root, #B98ACF)',
  'var(--tier-nerve, #FFD23F)',
];
const LAYER_LABELS = ['', 'Plaque', 'Enamel', 'Dentin', 'Pulp', 'Root', 'Nerve'];

// ---------------------------------------------------------------------------
// Geometry. Tooth coordinates: x = 0 is the tooth's centre line, y grows down.
// ---------------------------------------------------------------------------
const f = (n) => Math.round(n * 10) / 10;
const G = (x, m, s) => Math.exp(-0.5 * ((x - m) / s) ** 2);

const COLS = [-72, -48, -24, 0, 24, 48, 72];
// viewBox x-origin and width per size (tooth coordinates).
const VIEW = { large: { x: -116, w: 326 }, small: { x: -113, w: 226 } };

// Column centres as fractions (0..1) of the rendered SVG's width, so the UI
// can line labels up under the holes (results strip, saved PNG).
export const TOOTH_COLUMNS = COLS.slice();
export function toothColumnFractions(size = 'large') {
  const v = size === 'small' ? VIEW.small : VIEW.large;
  return COLS.map((x) => (x - v.x) / v.w);
}
const SHAFT_W = 12;
const OCC = 94;          // half-width of the chewing surface
const NECK_Y = 126;      // where the enamel cap ends (cervical line)
const ROOT_RIM = 6;      // root wall around the nerve
const PX = 84;           // half-width of the pulp chamber

// Chewing surface: two tall outer cusps, two lower inner cusps, a central groove.
function top(x) {
  let y = 30
    - 16 * (G(x, -70, 14) + G(x, 70, 14))
    - 10 * (G(x, -24, 11) + G(x, 24, 11))
    + 3 * G(x, 0, 5);
  const ax = Math.abs(x);
  if (ax > 80) y += (ax - 80) ** 2 * 0.075;
  return y;
}
const topc = (x) => top(Math.max(-OCC, Math.min(OCC, x)));             // flat past the shoulders
const b1 = (x) => topc(x) + 14;                                        // plaque | enamel
const b2 = (x) => 62 + 0.45 * (topc(x) - 22);                          // enamel | dentin
const b3 = (x) => 112 - 14 * (G(x, -67, 11) + G(x, 67, 11))            // dentin | pulp (horns)
  - 8 * (G(x, -24, 9) + G(x, 24, 9));
const b4 = (x) => 154 + 4 * (1 - (x / 100) ** 2);                      // pulp | root
const b5 = (x) => 196 - 2 * (1 - (x / 100) ** 2);                      // root | nerve

// Three tapering root tips. Creases fall between columns 1|2 and 4|5.
const LOBES = [[-86, -36, 44], [-36, 36, 52], [36, 86, 44]]; // from, to, drop
const LOBE_BASE = 244;
function bottom(x) {
  let y = LOBE_BASE;
  for (const [a, b, d] of LOBES) {
    const u = (x - (a + b) / 2) / ((b - a) / 2);
    if (Math.abs(u) < 1) y = Math.max(y, LOBE_BASE + d * (1 - u * u));
  }
  return y;
}
const nerveFloor = (x) => bottom(x) - ROOT_RIM;

// Catmull-Rom through points -> cubic Bezier path data.
function smooth(pts, closed = false) {
  const n = pts.length;
  const P = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} `
      + `${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return closed ? `${d}Z` : d;
}
const sample = (fn, x0, x1, step) => {
  const pts = [];
  for (let x = x0; x <= x1 + 1e-9; x += step) pts.push([x, fn(x)]);
  return pts;
};
const line = (fn) => smooth(sample(fn, -126, 126, 9));
// Region below a boundary curve (gets clipped by the silhouette).
const below = (fn) => `${line(fn)}L126 330L-126 330Z`;

const SIDE = [[100, 48], [106, 60], [108.5, 75], [106.5, 94], [101, 112], [95.5, NECK_Y], [93, 146], [90, 172], [87.5, 200], [86, 226]];

const GEO = (() => {
  const left = SIDE.map(([x, y]) => [-x, y]).reverse();
  const outline = smooth([
    ...sample(top, -OCC, OCC, 4),
    ...SIDE,
    ...sample(bottom, -84, 84, 3).reverse(),
    ...left,
  ], true);

  // Pulp chamber: rounded box between b3 and b4 with horns reaching into the dentin.
  const chamber = smooth([
    ...sample(b3, -PX + 8, PX - 8, 6),
    [PX - 1, b3(PX) + 6], [PX + 1, (b3(PX) + b4(PX)) / 2], [PX - 2, b4(PX) - 4],
    ...sample(b4, -PX + 8, PX - 8, 8).reverse(),
    [-PX + 2, b4(-PX) - 4], [-PX - 1, (b3(-PX) + b4(-PX)) / 2], [-PX + 1, b3(-PX) + 6],
  ], true);

  // Shaft bottom (mid-layer) per column and tier. The nerve band is measured only
  // down to a cap, so every Hit-a-Nerve hole ends at about the same depth.
  // Plaque shafts end at the bottom of the film (a real U, not a bump on the outline).
  const bands = [null, [top, b1], [b1, b2], [b2, b3], [b3, b4], [b4, b5]];
  const depth = (x, t) => {
    if (t === 6) return b5(x) + Math.min(nerveFloor(x) - b5(x), 76) / 2;
    if (t === 1) return b1(x) - 1;
    return (bands[t][0](x) + bands[t][1](x)) / 2;
  };

  // Nerve fibres running down each root, and dentin grain.
  const fibres = [];
  for (const [a, b, d] of LOBES) {
    const c = (a + b) / 2, h = (b - a) / 2;
    const tip = LOBE_BASE + d - ROOT_RIM - 5;
    fibres.push(smooth([[c, 200], [c - 1.5, 222], [c + 1.5, 246], [c, tip]]));
    for (const s of [-1, 1]) {
      fibres.push(smooth([[c + s * 1, 224], [c + s * h * 0.32, 212], [c + s * h * 0.62, 201]]));
      fibres.push(smooth([[c + s * 1, 246], [c + s * h * 0.3, 238], [c + s * h * 0.48, 226]]));
    }
  }
  const grain = [12, 24, 36].map((o) => line((x) => b2(x) + o));

  // Enamel cap: only under the plaque film, outside the columns, thinning to the neck.
  const capSide = (sx) => {
    const p = [];
    for (let x = 86; x <= 112; x += 2) p.push([sx * x, b1(x)]);
    p.push([sx * 130, b1(OCC)], [sx * 130, NECK_Y + 4], [sx * 95.2, NECK_Y + 1], [sx * 99.6, 92], [sx * 86, 72]);
    return `M${p.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z`;
  };
  const capClip = capSide(1) + capSide(-1);

  return {
    outline, chamber, depth, fibres, grain, capClip,
    bands: [null, null, below(b1), below(b2), null, below(b4), below(b5)],
    hairs: [line(b1), line(b2), line(b4), line(b5)],
  };
})();

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------
// The mouth of a shaft follows the chewing surface (raised by `lip` so it cuts the outline).
function mouth(x0, x1, lip) {
  const pts = [];
  for (let k = 0; k <= 4; k++) {
    const x = x0 + ((x1 - x0) * k) / 4;
    pts.push(`${f(x)} ${f(top(x) - lip)}`);
  }
  return pts;
}
function shaftPath(x, yb, lip) {
  const r = SHAFT_W / 2;
  const x0 = x - r, x1 = x + r;
  const m = mouth(x0, x1, lip);
  const tm = top(x) - lip;
  if (yb - r <= tm + 1) {
    // Shallow bowl (plaque tier): a squashed half-ellipse.
    const ry = Math.max(2.5, yb - tm);
    return `M${m.join('L')}A${r} ${f(ry)} 0 0 1 ${m[0]}Z`;
  }
  return `M${m.join('L')}L${f(x1)} ${f(yb - r)}A${r} ${r} 0 0 1 ${f(x0)} ${f(yb - r)}Z`;
}
function shaftWalls(x, yb, lip) {
  // Open U for the outline/glow (no line across the mouth).
  const r = SHAFT_W / 2;
  const x0 = x - r, x1 = x + r;
  const t0 = top(x0) - lip, t1 = top(x1) - lip;
  const tm = top(x) - lip;
  if (yb - r <= tm + 1) {
    const ry = Math.max(2.5, yb - tm);
    return `M${f(x1)} ${f(t1)}A${r} ${f(ry)} 0 0 1 ${f(x0)} ${f(t0)}`;
  }
  return `M${f(x1)} ${f(t1)}L${f(x1)} ${f(yb - r)}A${r} ${r} 0 0 1 ${f(x0)} ${f(yb - r)}L${f(x0)} ${f(t0)}`;
}

// Missed the tooth: an ink X floating just above the surface, no shaft.
const SCUFF_LIFT = 13; // X centred at top-9 (large: top-13..top-5); an active caret sits above it
function scuff(x, large) {
  const y = top(x);
  const s = large ? 4 : 6.5;
  const yc = y - SCUFF_LIFT + 4;
  return `<g class="scuff">`
    + `<path d="M${f(x - s)} ${f(yc - s)}l${f(2 * s)} ${f(2 * s)}M${f(x + s)} ${f(yc - s)}l${f(-2 * s)} ${f(2 * s)}" stroke="${C.ink}" stroke-width="${large ? 2.4 : 4.2}" stroke-linecap="round" fill="none"/>`
    + `</g>`;
}
const caret = (x, lift) => `<path class="hole-caret" d="M${x - 6} ${f(top(x) - lift - 8)}H${x + 6}L${x} ${f(top(x) - lift)}Z" fill="${C.mintDeep}" stroke="${C.mintDeep}" stroke-width="2" stroke-linejoin="round"/>`;

function drillBit(x, yb) {
  // A dental bur: fluted head at the tip, steel neck, shank running up out of frame.
  const tipY = yb + 1;
  const headTop = tipY - 16;
  return `<g>`
    + `<rect x="${f(x - 3)}" y="-60" width="6" height="${f(headTop + 60 + 2)}" rx="2" fill="#B9C3CC" stroke="${C.ink}" stroke-width="1.4"/>`
    + `<rect x="${f(x - 1.6)}" y="-60" width="1.4" height="${f(headTop + 60)}" fill="#fff" opacity=".7"/>`
    + `<path d="M${f(x - 5)} ${f(headTop)}H${f(x + 5)}L${f(x + 4)} ${f(tipY - 4)}Q${f(x)} ${f(tipY + 1.5)} ${f(x - 4)} ${f(tipY - 4)}Z" fill="#8E9AA6" stroke="${C.ink}" stroke-width="1.4" stroke-linejoin="round"/>`
    + `<path d="M${f(x - 4.4)} ${f(headTop + 4)}l8.4 3M${f(x - 4.2)} ${f(headTop + 8.5)}l8 3" stroke="${C.ink}" stroke-width="1" opacity=".55"/>`
    + `</g>`;
}

function bolt(cx, cy, angleDeg, len) {
  // Lightning bolt pointing outward from (cx, cy).
  const s = len / 16;
  const shape = [[-2.5, 0], [3.2, 0], [0.8, 6], [4.6, 6], [-1.4, 16], [0, 8.6], [-3.8, 8.6]];
  const a = (angleDeg * Math.PI) / 180;
  const pts = shape.map(([px, py]) => {
    const X = px * s, Y = py * s;
    return [cx + X * Math.cos(a) - Y * Math.sin(a), cy + X * Math.sin(a) + Y * Math.cos(a)];
  });
  return `<path class="zap-bolt" d="M${pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L')}Z" fill="${TIER_FILL[6]}" stroke="${C.ink}" stroke-width="1.5" stroke-linejoin="round"/>`;
}

function zapBurst(x, y, glowId) {
  // Irregular electric star + four bolts; radii vary so it crackles rather than reads as a stamp.
  const radii = [24, 10, 17, 9, 22, 11, 15, 9.5, 25, 10, 18, 9, 21, 11, 16, 9.5];
  const pts = radii.map((r, i) => {
    const a = (i / radii.length) * Math.PI * 2 - Math.PI / 2 + (i % 2 ? 0.06 : 0);
    return `${f(x + r * Math.cos(a))} ${f(y + r * Math.sin(a))}`;
  });
  return `<g class="zap" style="transform-box:fill-box;transform-origin:center">`
    + `<circle cx="${f(x)}" cy="${f(y)}" r="34" fill="url(#${glowId})"/>`
    + `<path class="zap-burst" d="M${pts.join('L')}Z" fill="${TIER_FILL[6]}" stroke="${C.ink}" stroke-width="1.8" stroke-linejoin="round"/>`
    + `<circle cx="${f(x)}" cy="${f(y)}" r="5.5" fill="#fff"/>`
    + bolt(x - 22, y - 16, 130, 17)
    + bolt(x + 23, y - 13, 236, 15)
    + bolt(x - 22, y + 14, 58, 14)
    + bolt(x + 21, y + 17, -52, 16)
    + `</g>`;
}

function ariaLabel(holes) {
  const drilled = holes.filter((t) => t !== null);
  if (!drilled.length) return 'Tooth with no drill holes yet';
  const names = drilled.map((t) => TIERS[t].name).join(', ');
  const n = drilled.length;
  return n === 7
    ? `Tooth with 7 drill holes: ${names}`
    : `Tooth with ${n} of 7 drill holes: ${names}`;
}

function normHoles(holes) {
  const out = [];
  for (let i = 0; i < 7; i++) {
    const t = Array.isArray(holes) ? holes[i] : null;
    out.push(Number.isInteger(t) && t >= 0 && t <= 6 ? t : null);
  }
  return out;
}

// ---------------------------------------------------------------------------
// toothSVG
// ---------------------------------------------------------------------------
export function toothSVG({ holes = [], active = null, zap = false, size = 'large' } = {}) {
  const H = normHoles(holes);
  const large = size !== 'small';
  const act = Number.isInteger(active) && active >= 0 && active < 7 ? active : null;
  const id = uid('t');
  const clip = `${id}-clip`, capClip = `${id}-cap`, rootClip = `${id}-root`, shaftGrad = `${id}-shaft`;
  const sw = large ? 2.6 : 4.2;       // outline weight (small is scaled down ~0.5x)
  const lip = sw / 2 + 0.4;            // shafts start just above the surface to cut the outline

  // Layout: viewBox is in tooth coordinates (x = 0 on the centre line).
  const view = large ? VIEW.large : VIEW.small;
  const vbX = view.x;
  const vbY = -16;
  const vbW = view.w;
  const vbH = 316;
  const pxW = large ? 326 : 120;
  const pxH = Math.round((pxW * vbH) / vbW);
  const shape = `${id}-shape`, shade = `${id}-shade`, pulpGlow = `${id}-glow`;

  const defs = `<defs>`
    + `<path id="${shape}" d="${GEO.outline}"/>`
    + `<clipPath id="${clip}"><use href="#${shape}"/></clipPath>`
    + `<clipPath id="${capClip}"><path d="${GEO.capClip}"/></clipPath>`
    + `<clipPath id="${rootClip}"><rect x="-130" y="193" width="260" height="150"/></clipPath>`
    + `<linearGradient id="${shaftGrad}" x1="0" x2="1" y1="0" y2="0">`
    + `<stop offset="0" stop-color="#140C17"/><stop offset=".28" stop-color="#3B2A40"/><stop offset=".5" stop-color="#2A1B2D"/><stop offset="1" stop-color="#0F0812"/>`
    + `</linearGradient>`
    + `<linearGradient id="${shade}" gradientUnits="userSpaceOnUse" x1="-110" x2="110" y1="0" y2="0">`
    + `<stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".3" stop-color="#fff" stop-opacity="0"/>`
    + `<stop offset=".62" stop-color="#2A1B2D" stop-opacity="0"/><stop offset="1" stop-color="#2A1B2D" stop-opacity=".09"/>`
    + `</linearGradient>`
    + (zap ? `<radialGradient id="${id}-zap"><stop offset="0" stop-color="#FFF8D6" stop-opacity=".95"/><stop offset=".45" stop-color="#FFE27A" stop-opacity=".55"/><stop offset="1" stop-color="#FFD23F" stop-opacity="0"/></radialGradient>` : '')
    + `<radialGradient id="${pulpGlow}" cx=".5" cy=".42" r=".6">`
    + `<stop offset="0" stop-color="#fff" stop-opacity=".3"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>`
    + `</radialGradient>`
    + `</defs>`;

  const hair = `stroke="${C.ink}" stroke-opacity=".16" stroke-width="1" fill="none"`;
  const rim = (w, color) => `<use href="#${shape}" fill="none" stroke="${C.ink}" stroke-opacity=".16" stroke-width="${w + 2}"/><use href="#${shape}" fill="none" stroke="${color}" stroke-width="${w}"/>`;
  let body = `<g clip-path="url(#${clip})">`
    + `<rect x="-130" y="-10" width="260" height="340" fill="${TIER_FILL[1]}"/>`
    + `<path d="${GEO.bands[2]}" fill="${TIER_FILL[2]}"/>`
    + `<path d="${GEO.bands[3]}" fill="${TIER_FILL[3]}"/>`;
  if (large) body += GEO.grain.map((d) => `<path d="${d}" fill="none" stroke="#A8742A" stroke-opacity=".22" stroke-width="1" stroke-dasharray="1.2 5" stroke-linecap="round"/>`).join('');
  body += `<path d="${GEO.bands[5]}" fill="${TIER_FILL[5]}"/>`
    + `<path d="${GEO.bands[6]}" fill="${TIER_FILL[6]}"/>`
    + GEO.hairs.map((d) => `<path d="${d}" ${hair}/>`).join('')
    + `<path d="${GEO.chamber}" fill="${TIER_FILL[4]}" stroke="${C.gumDeep}" stroke-opacity=".5" stroke-width="1.2"/>`
    + `<path d="${GEO.chamber}" fill="url(#${pulpGlow})"/>`;
  if (large) {
    body += `<g class="detail" fill="none" stroke-linecap="round">`
      + GEO.fibres.map((d) => `<path d="${d}" stroke="#C98B00" stroke-width="1.3" opacity=".5"/>`).join('')
      + `</g>`;
  }
  // Enamel cap wrapping the crown sides; root wall around the nerve; soft volume shading.
  body += `<g clip-path="url(#${capClip})">${rim(15, TIER_FILL[2])}</g>`
    + `<g clip-path="url(#${rootClip})">${rim(ROOT_RIM * 2, TIER_FILL[5])}</g>`
    + `<rect x="-130" y="-10" width="260" height="340" fill="url(#${shade})"/>`
    + `</g>`;
  body += `<use class="tooth-outline" href="#${shape}" fill="none" stroke="${C.ink}" stroke-width="${sw}" stroke-linejoin="round"/>`;

  // Slots, holes, active marker.
  let holesSvg = '';
  let zapAt = null;
  H.forEach((t, i) => {
    const x = COLS[i];
    const isActive = i === act;
    if (t === null) {
      holesSvg += `<circle class="slot" data-col="${i}" cx="${x}" cy="${f(top(x) + 5)}" r="${large ? 2 : 3}" fill="${C.ink}" opacity=".22"/>`;
      if (isActive) {
        const y = top(x);
        holesSvg += `<g class="hole-target" data-col="${i}">`
          + `<path d="M${x} ${f(y + 9)}V${f(b5(x) + 14)}" stroke="${C.mintDeep}" stroke-width="${large ? 1.6 : 2.6}" stroke-dasharray="${large ? '3 4' : '5 6'}" stroke-linecap="round" opacity=".75"/>`
          + caret(x, 5)
          + `</g>`;
      }
      return;
    }
    const cls = `hole hole-t${t}${isActive ? ' hole-active' : ''}`;
    if (t === 0) {
      holesSvg += `<g class="${cls}" data-col="${i}" data-tier="0">${scuff(x, large)}`
        + (isActive ? caret(x, SCUFF_LIFT + 6) : '')
        + `</g>`;
      return;
    }
    const yb = GEO.depth(x, t);
    const len = yb - top(x);
    const d = shaftPath(x, yb, lip);
    const walls = shaftWalls(x, yb, lip);
    const grow = `style="transform-box:fill-box;transform-origin:50% 0;transform:scaleY(var(--drill, 1))"`;
    let g = `<g class="${cls}" data-col="${i}" data-tier="${t}"${isActive ? ` style="--hole-len:${f(len)}px"` : ''}>`;
    if (isActive) {
      g += `<g class="hole-glow" ${grow}><path d="${walls}" fill="none" stroke="${C.mint}" stroke-width="${large ? 9 : 12}" stroke-linecap="round" opacity=".55"/>`
        + `<path d="${walls}" fill="none" stroke="${C.mintDeep}" stroke-width="${large ? 3.2 : 4.6}" stroke-linecap="round"/></g>`;
    }
    g += `<g class="hole-shaft" ${grow}>`
      + `<path d="${d}" fill="url(#${shaftGrad})"/>`
      + `<path d="${walls}" fill="none" stroke="#140C17" stroke-width="1.2"/>`;
    if (len > 12) {
      g += `<path d="M${f(x - SHAFT_W / 2 + 2.6)} ${f(top(x) + 2)}V${f(yb - SHAFT_W / 2 - 1)}" stroke="#fff" stroke-opacity=".22" stroke-width="${large ? 1.6 : 2.4}" stroke-linecap="round"/>`;
    }
    // Tier-coloured tip, so each shaft shows its layer by colour as well as depth.
    g += `<circle class="hole-tip" cx="${x}" cy="${f(yb - 4.5)}" r="${large ? 2.7 : 3.2}" fill="${TIER_FILL[t]}" stroke="#140C17" stroke-width=".8"/>`;
    g += `</g>`;
    if (isActive) {
      g += `<g class="drill-bit" style="transform:translateY(calc((var(--drill, 1) - 1) * var(--hole-len)));opacity:var(--bit, 0)">${drillBit(x, yb)}</g>`;
      g += caret(x, 5);
    }
    g += `</g>`;
    holesSvg += g;
    if (t === 6 && (zapAt === null || isActive)) zapAt = [x, yb];
  });

  let zapSvg = '';
  if (zap) {
    const [zx, zy] = zapAt || [0, GEO.depth(0, 6)];
    zapSvg = zapBurst(zx, zy, `${id}-zap`);
  }

  // Depth gauge (large only): a strip whose segments match the layer depths at column 6.
  let gauge = '';
  if (large) {
    const gx = 122, gw = 7, lx = 136;
    const xr = COLS[6];
    const edges = [top(xr), b1(xr), b2(xr), b3(xr), b4(xr), b5(xr), 2 * GEO.depth(xr, 6) - b5(xr)];
    gauge += `<g class="depth-gauge" font-family="${FONT}">`;
    for (let k = 1; k <= 6; k++) {
      const y0 = edges[k - 1], y1 = edges[k];
      gauge += `<rect x="${gx}" y="${f(y0)}" width="${gw}" height="${f(y1 - y0)}" fill="${TIER_FILL[k]}"/>`;
    }
    gauge += `<rect x="${gx}" y="${f(edges[0])}" width="${gw}" height="${f(edges[6] - edges[0])}" rx="2" fill="none" stroke="${C.ink}" stroke-width="1.3"/>`;
    for (let k = 1; k <= 6; k++) {
      const ym = (edges[k - 1] + edges[k]) / 2;
      gauge += `<path d="M${gx + gw + 1} ${f(ym)}h5" stroke="${C.ink}" stroke-opacity=".45" stroke-width="1"/>`
        + `<text x="${lx}" y="${f(ym)}" dy=".34em" font-size="12" font-weight="700" fill="${C.ink}">${LAYER_LABELS[k]}</text>`
        + `<text x="${lx + 64}" y="${f(ym)}" dy=".34em" font-size="10.5" font-weight="600" fill="${C.muted}" text-anchor="end">${TIERS[k].points}</text>`;
    }
    gauge += `</g>`;
  }

  const label = ariaLabel(H);
  return `<svg xmlns="http://www.w3.org/2000/svg" class="tooth tooth-${large ? 'large' : 'small'}" data-size="${large ? 'large' : 'small'}" `
    + `viewBox="${vbX} ${vbY} ${vbW} ${vbH}" width="${pxW}" height="${pxH}" role="img" aria-label="${label}">`
    + defs + body + holesSvg + zapSvg + gauge + `</svg>`;
}

// ---------------------------------------------------------------------------
// Mascot: a chubby little molar wearing a dentist's head-lamp.
// ---------------------------------------------------------------------------
const MASCOT_BODY = 'M60 27C54 18 42 14 33 17C21 21 15 34 15.5 49C16 63 22 73 26 82C29 89 29.5 100 35.5 104.5C42 109 49.5 104.5 51 97.5C52.5 91 55.5 88.5 60 88.5C64.5 88.5 67.5 91 69 97.5C70.5 104.5 78 109 84.5 104.5C90.5 100 91 89 94 82C98 73 104 63 104.5 49C105 34 99 21 87 17C78 14 66 18 60 27Z';
const MOODS = { happy: 'smiling', wow: 'amazed', ouch: 'wincing' };

export function mascotSVG(mood = 'happy') {
  const m = ['happy', 'wow', 'ouch'].includes(mood) ? mood : 'happy';
  const id = uid('m');
  const clip = `${id}-body`;
  const enamel = TIER_FILL[2];
  const ink = C.ink;
  const nerve = TIER_FILL[6];
  // Arm = outlined noodle ending in a mint exam-glove mitten at (hx, hy).
  const arm = (d, hx, hy) => `<path d="${d}" fill="none" stroke="${ink}" stroke-width="10" stroke-linecap="round"/>`
    + `<path d="${d}" fill="none" stroke="${enamel}" stroke-width="4.8" stroke-linecap="round"/>`
    + `<circle cx="${hx}" cy="${hy}" r="5.4" fill="${C.mint}" stroke="${ink}" stroke-width="2.4"/>`
    + `<circle cx="${f(hx - 1.6)}" cy="${f(hy - 1.7)}" r="1.4" fill="#fff" opacity=".8"/>`;
  const cheeks = (op, col) => `<ellipse cx="35.5" cy="69" rx="6.4" ry="3.8" fill="${col}" opacity="${op}"/>`
    + `<ellipse cx="84.5" cy="69" rx="6.4" ry="3.8" fill="${col}" opacity="${op}"/>`;
  const sparkle = (x, y, r, col) => `<path d="M${x} ${y - r}Q${f(x + r * 0.18)} ${f(y - r * 0.18)} ${x + r} ${y}`
    + `Q${f(x + r * 0.18)} ${f(y + r * 0.18)} ${x} ${y + r}Q${f(x - r * 0.18)} ${f(y + r * 0.18)} ${x - r} ${y}`
    + `Q${f(x - r * 0.18)} ${f(y - r * 0.18)} ${x} ${y - r}Z" fill="${col}" stroke="${ink}" stroke-width="1.4" stroke-linejoin="round"/>`;

  let arms = '';
  let face = '';
  let fx = '';
  if (m === 'happy') {
    arms = arm('M20 66Q13 71 12 78', 12, 79) + arm('M100 63Q107 58 108.5 50', 108.5, 49);
    face = `<ellipse cx="46" cy="58" rx="4.4" ry="5.6" fill="${ink}"/><ellipse cx="74" cy="58" rx="4.4" ry="5.6" fill="${ink}"/>`
      + `<circle cx="47.7" cy="55.7" r="1.8" fill="#fff"/><circle cx="75.7" cy="55.7" r="1.8" fill="#fff"/>`
      + cheeks('.75', C.gum)
      + `<path d="M51.5 67.5Q60 69.2 68.5 67.5Q67 78.5 60 78.5Q53 78.5 51.5 67.5Z" fill="${ink}"/>`
      + `<path d="M54.6 75.2Q60 71.6 65.4 75.2Q63.4 78.3 60 78.3Q56.6 78.3 54.6 75.2Z" fill="${C.gum}"/>`;
  } else if (m === 'wow') {
    arms = arm('M19 58Q10 53 7.5 44', 7.5, 43) + arm('M101 58Q110 53 112.5 44', 112.5, 43);
    face = `<circle cx="45.5" cy="58" r="6.6" fill="${ink}"/><circle cx="74.5" cy="58" r="6.6" fill="${ink}"/>`
      + `<circle cx="47.7" cy="55.3" r="2.5" fill="#fff"/><circle cx="76.7" cy="55.3" r="2.5" fill="#fff"/>`
      + `<circle cx="43.6" cy="60.8" r="1.1" fill="#fff"/><circle cx="72.6" cy="60.8" r="1.1" fill="#fff"/>`
      + `<path d="M39.5 47Q45 43.5 50.5 46M69.5 46Q75 43.5 80.5 47" fill="none" stroke="${ink}" stroke-width="2.3" stroke-linecap="round"/>`
      + cheeks('.65', C.gum)
      + `<ellipse cx="60" cy="73.5" rx="5.2" ry="6.2" fill="${ink}"/><ellipse cx="60" cy="76.3" rx="3.3" ry="2.5" fill="${C.gum}"/>`;
    fx = `<g class="mascot-fx">`
      + `<path d="M47.5 13.5L43.5 5.5M60 11V2.5M72.5 13.5L76.5 5.5" stroke="${nerve}" stroke-width="2.8" stroke-linecap="round"/>`
      + sparkle(13, 25, 6.5, C.mint) + sparkle(107, 23, 5, nerve) + sparkle(112, 76, 4, C.mint)
      + `</g>`;
  } else {
    arms = arm('M20 63L12.5 59', 12, 58.6) + arm('M100 63L107.5 59', 108, 58.6);
    face = `<path d="M41 53.5L49.5 58L41 62.5M79 53.5L70.5 58L79 62.5" fill="none" stroke="${ink}" stroke-width="3.3" stroke-linecap="round" stroke-linejoin="round"/>`
      + cheeks('.85', C.gumDeep)
      + `<path d="M49 74Q52 70 55 74T61 74T67 74T71 72.4" fill="none" stroke="${ink}" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round"/>`;
    fx = `<g class="mascot-fx">`
      + `<path d="M108.5 27C105.8 32.4 105.3 36.2 108.5 38.4C111.7 36.2 111.2 32.4 108.5 27Z" fill="${C.mint}" stroke="${ink}" stroke-width="1.5" stroke-linejoin="round"/>`
      + `<path d="M6 48l-4.5-2M6.5 55H1.5M6 62l-4.5 2M114 48l4.5-2M114 62l4.5 2" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>`
      + `<path d="M58.5 98.5H64L61 104.5H65L57 116.5L59 108H55Z" fill="${nerve}" stroke="${ink}" stroke-width="1.5" stroke-linejoin="round"/>`
      + `</g>`;
  }

  const tilt = m === 'ouch' ? ' transform="rotate(-4 60 64)"' : '';
  const lamp = `<g class="mascot-lamp">`
    + (m === 'wow' ? `<circle cx="60" cy="36" r="13.5" fill="${nerve}" opacity=".35"/>` : '')
    + `<circle cx="60" cy="36" r="8.4" fill="${C.mintDeep}" stroke="${ink}" stroke-width="2.2"/>`
    + `<circle cx="60" cy="36" r="4.7" fill="${m === 'ouch' ? '#CFC7BF' : nerve}" stroke="${ink}" stroke-width="1.4"/>`
    + `<circle cx="58.4" cy="34.4" r="1.4" fill="#fff"/>`
    + `</g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" class="mascot mascot-${m}" viewBox="0 0 120 120" width="120" height="120" role="img" aria-label="Drilldown tooth mascot, ${MOODS[m]}">`
    + `<defs><clipPath id="${clip}"><path d="${MASCOT_BODY}"/></clipPath></defs>`
    + `<ellipse cx="60" cy="111" rx="31" ry="3.6" fill="${ink}" opacity=".12"/>`
    + `<g${tilt}>`
    + arms
    + `<g class="mascot-body">`
    + `<path d="${MASCOT_BODY}" fill="${enamel}"/>`
    + `<g clip-path="url(#${clip})">`
    + `<path d="M86 17C101 28 104 52 96 74C92 86 90 96 86 112H122V8Z" fill="${C.mint}" opacity=".38"/>`
    + `<path d="M8 38Q60 26 112 38V47Q60 35 8 47Z" fill="${C.mint}"/>`
    + `<path d="M8 38Q60 26 112 38M8 47Q60 35 112 47" fill="none" stroke="${ink}" stroke-width="1.6"/>`
    + `</g>`
    + `<path d="M24.5 54C24 62 26 69 29.5 75" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/>`
    + `<path d="${MASCOT_BODY}" fill="none" stroke="${ink}" stroke-width="3" stroke-linejoin="round"/>`
    + `</g>`
    + lamp
    + `<g class="mascot-face">${face}</g>`
    + `</g>`
    + fx
    + `</svg>`;
}
