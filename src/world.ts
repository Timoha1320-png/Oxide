// src/world.ts — чистая генерация мира и логика добычи (без THREE.Mesh)

import { WORLD, COLORS, NODE_HP, NODE_DROP, GATHER_YIELD, STACK_SIZE } from './types';
import type {
  Vec2, Vec3, EntityId, Poi, PoiKind, RoadSegment, Barrel, Crate, CrateTier,
  ResourceNode, NodeKind, GatherToolId, ItemId, ItemStack,
} from './types';

// ───────────── Константы ─────────────
/** Сид рельефа: рельеф, дороги и площадки одинаковы у судьи и у клиента. */
export const WORLD_SEED = 20240611;
export const SEA_LEVEL = 0;
export const BEACH_MAX_HEIGHT = 3.0;      // выше — уже не пляж
export const ROAD_WIDTH = 6;
export const SAFE_ZONE_MARGIN = 10;       // сейв-зона лесоруба = flatRadius + margin
const HALF = WORLD.SIZE / 2;
const PAD_BLEND = 22;                     // плавный переход площадки в рельеф
const ROAD_SHORE_CLEARANCE = WORLD.ROAD_MIN_DIST_FROM_SHORE + ROAD_WIDTH / 2 + 10;

export const NODE_RADIUS: Record<NodeKind, number> = {
  tree: 1.0, rock: 1.4, iron: 1.4, sulfur: 1.4, mvk: 1.4, cloth_bush: 0.5,
};

export const WORLD_GEN = {
  NODE_COUNT: {
    tree: 900, rock: 140, iron: 100, sulfur: 70, mvk: 12, cloth_bush: 140,
  } as Record<NodeKind, number>,
} as const;

// ───────────── Математика и шум ─────────────
function clamp(v: number, a: number, b: number): number { return v < a ? a : v > b ? b : v; }
function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iz: number, salt: number): number {
  let h = (Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263)
    + Math.imul(salt | 0, 2246822519) + Math.imul(WORLD_SEED, 3266489917)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function valueNoise(x: number, z: number, salt: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, salt), b = hash2(ix + 1, iz, salt);
  const c = hash2(ix, iz + 1, salt), d = hash2(ix + 1, iz + 1, salt);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

function fbm(x: number, z: number, salt: number, octaves = 4): number {
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(x * freq, z * freq, salt + i * 17);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}

// ───────────── Остров и берег ─────────────
function islandRadius(ang: number): number {
  const n = fbm(Math.cos(ang) * 2.2 + 40, Math.sin(ang) * 2.2 + 40, 101, 3);
  return 1250 + 200 * n; // 1250..1450 м, всегда внутри 3×3 км
}

/** s > 0 — суша (доля пути от кромки к центру), s <= 0 — вода. */
function coastS(x: number, z: number): number {
  const d = Math.hypot(x, z);
  const r = islandRadius(Math.atan2(z, x));
  return 1 - d / r + (fbm(x * 0.008, z * 0.008, 202, 3) - 0.5) * 0.03;
}

/** Приблизительное расстояние до воды (м), 0 в воде. */
export function approxShoreDistance(x: number, z: number): number {
  const s = coastS(x, z);
  if (s <= 0) return 0;
  return s * islandRadius(Math.atan2(z, x));
}

// ───────────── Точки интереса (фиксированные) ─────────────
interface PoiDef {
  kind: PoiKind;
  x: number;
  z: number;
  flatRadius: number;
  safeZone: boolean;
  hasRecycler: boolean;
}

export const POI_DEFS: readonly PoiDef[] = [
  { kind: 'gas_station', x: -520, z: -260, flatRadius: 28, safeZone: false, hasRecycler: false },
  { kind: 'gas_station', x: 470,  z: -380, flatRadius: 28, safeZone: false, hasRecycler: false },
  { kind: 'gas_station', x: 120,  z: 560,  flatRadius: 28, safeZone: false, hasRecycler: false },
  { kind: 'lumberjack',  x: -380, z: 380,  flatRadius: 40, safeZone: true,  hasRecycler: true  },
];

function baseHeight(x: number, z: number): number {
  const s = coastS(x, z);
  if (s <= 0) return Math.max(-30, s * 70);
  const beach = 3 * smoothstep(0, 0.05, s);
  const inland = smoothstep(0.05, 0.4, s);
  const hills = fbm(x * 0.0035, z * 0.0035, 303, 4);
  const detail = fbm(x * 0.03, z * 0.03, 404, 2) - 0.5;
  const rise = 6 * smoothstep(0.3, 0.9, s);
  return beach + inland * Math.max(0, hills * 30 + detail * 3 + rise);
}

const POI_HEIGHT: number[] = POI_DEFS.map((p) => Math.max(5, baseHeight(p.x, p.z)));

// ───────────── Публичный рельеф ─────────────
export function getHeight(x: number, z: number): number {
  let h = baseHeight(x, z);
  for (let i = 0; i < POI_DEFS.length; i++) {
    const p = POI_DEFS[i];
    const d = Math.hypot(x - p.x, z - p.z);
    if (d < p.flatRadius + PAD_BLEND) {
      const t = smoothstep(p.flatRadius, p.flatRadius + PAD_BLEND, d);
      h = lerp(POI_HEIGHT[i], h, t);
    }
  }
  return h;
}

/** Уклон = |∇h| (подъём на метр пути). */
export function getSlope(x: number, z: number): number {
  const e = 1;
  const dx = (getHeight(x + e, z) - getHeight(x - e, z)) / (2 * e);
  const dz = (getHeight(x, z + e) - getHeight(x, z - e)) / (2 * e);
  return Math.hypot(dx, dz);
}

export function isWater(x: number, z: number): boolean {
  return coastS(x, z) <= 0;
}

export function isBeach(x: number, z: number): boolean {
  return !isWater(x, z) && getHeight(x, z) < BEACH_MAX_HEIGHT;
}

export function isInSafeZone(x: number, z: number): boolean {
  for (const p of POI_DEFS) {
    if (p.safeZone && Math.hypot(x - p.x, z - p.z) < p.flatRadius + SAFE_ZONE_MARGIN) return true;
  }
  return false;
}

function insideAnyPad(x: number, z: number, extra: number): boolean {
  for (const p of POI_DEFS) {
    if (Math.hypot(x - p.x, z - p.z) < p.flatRadius + extra) return true;
  }
  return false;
}

// ───────────── Дороги ─────────────
/** Рёбра: между заправками (0,1,2) и от каждой заправки к лесорубу (3). */
const ROAD_EDGES: ReadonlyArray<readonly [number, number]> = [, [1, 2], [2, 0], [0, 3], [1, 3], [2, 3],
];

function buildRoadPaths(): Vec2[][] {
  const rng = createRng(WORLD_SEED ^ 0x9e3779b9);
  const paths: Vec2[][] = [];
  for (const [i, j] of ROAD_EDGES) {
    const A = POI_DEFS[i], B = POI_DEFS[j];
    const len = Math.hypot(B.x - A.x, B.z - A.z);
    const ux = (B.x - A.x) / len, uz = (B.z - A.z) / len;
    const sx = A.x + ux * A.flatRadius * 0.85, sz = A.z + uz * A.flatRadius * 0.85;
    const ex = B.x - ux * B.flatRadius * 0.85, ez = B.z - uz * B.flatRadius * 0.85;
    const segLen = Math.hypot(ex - sx, ez - sz);
    const n = Math.max(2, Math.ceil(segLen / 55));
    const bend = (rng() - 0.5) * 2 * segLen * 0.07;
    const nx = -uz, nz = ux;
    const pts: Vec2[] = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const lat = bend * Math.sin(Math.PI * t) + (k > 0 && k < n ? (rng() - 0.5) * 6 : 0);
      let px = lerp(sx, ex, t) + nx * lat;
      let pz = lerp(sz, ez, t) + nz * lat;
      let guard = 0;
      while (approxShoreDistance(px, pz) < ROAD_SHORE_CLEARANCE && guard < 40) {
        px *= 0.95; pz *= 0.95; guard++;
      }
      pts.push({ x: px, z: pz });
    }
    paths.push(pts);
  }
  return paths;
}

export const ROAD_PATHS: Vec2[][] = buildRoadPaths();

export const ROADS: RoadSegment[] = (() => {
  const out: RoadSegment[] = [];
  for (const path of ROAD_PATHS) {
    for (let i = 0; i < path.length - 1; i++) {
      out.push({ a: path[i], b: path[i + 1], width: ROAD_WIDTH });
    }
  }
  return out;
})();

const ROAD_BOXES = ROADS.map((s) => ({
  minX: Math.min(s.a.x, s.b.x), maxX: Math.max(s.a.x, s.b.x),
  minZ: Math.min(s.a.z, s.b.z), maxZ: Math.max(s.a.z, s.b.z),
}));

function distToSegment(px: number, pz: number, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x, abz = b.z - a.z;
  const l2 = abx * abx + abz * abz;
  const t = l2 === 0 ? 0 : clamp(((px - a.x) * abx + (pz - a.z) * abz) / l2, 0, 1);
  return Math.hypot(px - (a.x + abx * t), pz - (a.z + abz * t));
}

/** Расстояние от точки до оси ближайшей дороги (Infinity, если дорог нет). */
export function distToRoad(x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < ROADS.length; i++) {
    const bx = ROAD_BOXES[i];
    const ddx = Math.max(bx.minX - x, 0, x - bx.maxX);
    const ddz = Math.max(bx.minZ - z, 0, z - bx.maxZ);
    if (Math.hypot(ddx, ddz) >= best) continue;
    const d = distToSegment(x, z, ROADS[i].a, ROADS[i].b);
    if (d < best) best = d;
  }
  return best;
}

export function isOnRoad(x: number, z: number, margin = 0): boolean {
  return distToRoad(x, z) < ROAD_WIDTH / 2 + margin;
}

// ───────────── Цвет земли ─────────────
const C_WATER_SHALLOW = 0x4fa3d9;
const C_GRASS_LOW = 0x5b9a3c;
const C_GRASS_HIGH = 0x3f7a35;
const C_ROCK = 0x7d776b;
const C_PAD_GAS = 0x8c8a82;
const C_PAD_LUMBER = 0x8a6f4d;

function lerpColor(a: number, b: number, t: number): number {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(lerp(ar, br, t)) << 16) | (Math.round(lerp(ag, bg, t)) << 8) | Math.round(lerp(ab, bb, t));
}

function shade(c: number, f: number): number {
  const r = clamp(Math.round(((c >> 16) & 255) * f), 0, 255);
  const g = clamp(Math.round(((c >> 8) & 255) * f), 0, 255);
  const b = clamp(Math.round((c & 255) * f), 0, 255);
  return (r << 16) | (g << 8) | b;
}

/** Цвет поверхности: вода, светло-жёлтый пляж, суша, площадки и тёмно-жёлтые дороги. */
export function getTerrainColor(x: number, z: number): number {
  const s = coastS(x, z);
  if (s <= 0) {
    const depth = clamp((-s * 70) / 12, 0, 1);
    return lerpColor(C_WATER_SHALLOW, COLORS.WATER, depth);
  }
  const h = getHeight(x, z);
const n = valueNoise(x * 0.05, z * 0.05, 606);
let col: number;
if (h < BEACH_MAX_HEIGHT) {
col = shade(COLORS.BEACH, 0.96 + n * 0.06);
} else {
let grass = lerpColor(C_GRASS_LOW, C_GRASS_HIGH, smoothstep(5, 25, h));
grass = shade(grass, 0.92 + n * 0.16);
const slope = getSlope(x, z);
grass = lerpColor(grass, C_ROCK, smoothstep(0.6, 0.95, slope));
col = lerpColor(shade(COLORS.BEACH, 0.96 + n * 0.06), grass, smoothstep(BEACH_MAX_HEIGHT, 4.5, h));
}
for (const p of POI_DEFS) {
const d = Math.hypot(x - p.x, z - p.z);
if (d < p.flatRadius + 2) {
const padT = 1 - smoothstep(p.flatRadius - 1, p.flatRadius + 2, d);
col = lerpColor(col, p.kind === 'gas_station' ? C_PAD_GAS : C_PAD_LUMBER, padT);
}
}
const rd = distToRoad(x, z);
if (rd < ROAD_WIDTH / 2 + 0.6) {
const roadT = 1 - smoothstep(ROAD_WIDTH / 2 - 0.5, ROAD_WIDTH / 2 + 0.5, rd);
col = lerpColor(col, shade(COLORS.ROAD, 0.95 + n * 0.1), roadT);
}
return col;
}
// ───────────── Свободная земля и точки спавна ─────────────
/** Не вода, не дорога и не площадка POI (с запасом на радиус объекта). */
export function isFreeGround(x: number, z: number, radius: number): boolean {
if (Math.abs(x) > HALF || Math.abs(z) > HALF) return false;
if (isWater(x, z)) return false;
if (isOnRoad(x, z, radius + 1.5)) return false;
if (insideAnyPad(x, z, radius + 2)) return false;
return true;
}
function rngRange(rng: () => number, a: number, b: number): number { return a + (b - a) * rng(); }
function rngInt(rng: () => number, a: number, b: number): number { return a + Math.floor(rng() * (b - a + 1)); }
/** Случайная точка пляжа (спавн игроков и части ботов). y — высота земли. */
export function randomBeachPoint(rng: () => number): Vec3 {
for (let attempt = 0; attempt < 50; attempt++) {
const ang = rng() * Math.PI * 2;
const ca = Math.cos(ang), sa = Math.sin(ang);
const rMax = islandRadius(ang) * 1.1;
let d0 = -1;
for (let d = rMax; d > 0; d -= 3) {
if (!isWater(ca * d, sa * d)) { d0 = d; break; }
}
if (d0 < 0) continue;
const d = d0 - 2 - rng() * 30;
const x = ca * d, z = sa * d;
const h = getHeight(x, z);
if (!isWater(x, z) && h >= 0.6 && h < BEACH_MAX_HEIGHT && !insideAnyPad(x, z, 2)) {
return { x, y: h, z };
}
}
return { x: 0, y: getHeight(0, 0), z: 0 };
}
/** Случайная точка суши не ближе minShore м к воде. null — если не нашли. */
export function randomLandPoint(rng: () => number, minShore = 60, tries = 300): Vec3 | null {
for (let i = 0; i < tries; i++) {
const x = rngRange(rng, -1450, 1450), z = rngRange(rng, -1450, 1450);
if (approxShoreDistance(x, z) < minShore) continue;
if (!isFreeGround(x, z, 1)) continue;
const h = getHeight(x, z);
if (h < BEACH_MAX_HEIGHT + 0.5) continue;
return { x, y: h, z };
}
return null;
}
// ───────────── Ящики и лут ─────────────
interface LootEntry { id: ItemId; min: number; max: number; weight: number; }
const LOOT_TABLES: Record<CrateTier, LootEntry[]> = {
normal: [
{ id: 'wood',     min: 20, max: 60, weight: 30 },
{ id: 'stone',    min: 15, max: 40, weight: 20 },
{ id: 'cloth',    min: 3,  max: 8,  weight: 15 },
{ id: 'scrap',    min: 3,  max: 10, weight: 15 },
{ id: 'coal',     min: 2,  max: 6,  weight: 8 },
{ id: 'iron_ore', min: 5,  max: 15, weight: 8 },
{ id: 'bandage',  min: 1,  max: 2,  weight: 4 },
{ id: 'arrow',    min: 3,  max: 9,  weight: 3 },
],
red: [
{ id: 'scrap',       min: 10, max: 30, weight: 25 },
{ id: 'iron_ingot',  min: 10, max: 30, weight: 20 },
{ id: 'gunpowder',   min: 4,  max: 12, weight: 12 },
{ id: 'leather',     min: 5,  max: 15, weight: 12 },
{ id: 'sulfur_ore',  min: 10, max: 25, weight: 10 },
{ id: 'bullet',      min: 3,  max: 10, weight: 10 },
{ id: 'bandage',     min: 1,  max: 3,  weight: 6 },
{ id: 'coal',        min: 5,  max: 15, weight: 5 },
],
military: [
{ id: 'mvk_ingot',    min: 2,  max: 8,  weight: 14 },
{ id: 'iron_ingot',   min: 20, max: 50, weight: 18 },
{ id: 'scrap',        min: 25, max: 60, weight: 18 },
{ id: 'gunpowder',    min: 10, max: 25, weight: 14 },
{ id: 'bullet',       min: 8,  max: 20, weight: 16 },
{ id: 'sulfur_ingot', min: 10, max: 30, weight: 10 },
{ id: 'rocket',       min: 1,  max: 1,  weight: 3 },
],
};
const CRATE_ITEM_COUNT: Record<CrateTier, [number, number]> = {
  normal:, red:, military:,

};
function rollCrateSlots(tier: CrateTier, rng: () => number): (ItemStack | null)[] {
const slots = new Array<ItemStack | null>(WORLD.CRATE_MAX_ITEMS).fill(null);
const [lo, hi] = CRATE_ITEM_COUNT[tier];
const n = Math.min(WORLD.CRATE_MAX_ITEMS, rngInt(rng, lo, hi));
const pool = LOOT_TABLES[tier].slice();
for (let i = 0; i < n && pool.length > 0; i++) {
const total = pool.reduce((s, e) => s + e.weight, 0);
let roll = rng() * total;
let idx = 0;
for (; idx < pool.length - 1; idx++) {
roll -= pool[idx].weight;
if (roll < 0) break;
}
const e = pool.splice(idx, 1)[0];
const count = Math.min(STACK_SIZE[e.id], rngInt(rng, e.min, e.max));
slots[i] = { id: e.id, count };
}
return slots;
}
/** Забрать предмет из ящика; ящик помечается looted, когда пуст. */
export function takeCrateItem(crate: Crate, index: number): ItemStack | null {
const item = crate.slots[index] ?? null;
if (!item) return null;
crate.slots[index] = null;
crate.looted = crate.slots.every((s) => s === null);
return item;
}
// ───────────── Бочки ─────────────
/** Разбить бочку: возвращает 10 скрапа (0, если уже разбита). */
export function breakBarrel(barrel: Barrel): number {
if (!barrel.alive) return 0;
barrel.alive = false;
return barrel.scrap;
}
// ───────────── Добыча нод ─────────────
export interface HarvestResult {
item: ItemId;
amount: number;
depleted: boolean;
}
export function canHarvest(kind: NodeKind, tool: GatherToolId): boolean {
return (GATHER_YIELD[tool][kind] ?? 0) > 0;
}
/**
• Один удар: лут сразу, hp ноды = остаток ресурса.
• Последний удар отдаёт точный остаток. null — инструмент не бьёт эту ноду или нода мертва.
*/
export function harvestNode(node: ResourceNode, tool: GatherToolId): HarvestResult | null {
if (!node.alive || node.hp <= 0) return null;
const perHit = GATHER_YIELD[tool][node.kind];
if (!perHit) return null;
const amount = Math.min(perHit, node.hp);
node.hp -= amount;
const depleted = node.hp <= 0;
if (depleted) {
node.hp = 0;
node.alive = false;
}
return { item: NODE_DROP[node.kind], amount, depleted };
}
export function nearestAliveNode(nodes: ResourceNode[], x: number, z: number, maxDist: number): ResourceNode | null {
let best: ResourceNode | null = null;
let bestD = maxDist;
for (const n of nodes) {
if (!n.alive) continue;
const d = Math.hypot(n.pos.x - x, n.pos.z - z) - NODE_RADIUS[n.kind];
if (d < bestD) { bestD = d; best = n; }
}
return best;
}
// ───────────── Генерация содержимого мира ─────────────
export interface WorldContent {
pois: Poi[];
roads: RoadSegment[];
barrels: Barrel[];
crates: Crate[];
nodes: ResourceNode[];
nextId: EntityId;
}
function nodeAccepts(
kind: NodeKind, x: number, z: number, h: number, shore: number, slope: number, rng: () => number,
): boolean {
switch (kind) {
case 'tree': {
if (h < 3.6 || slope > 0.55) return false;
const dens = fbm(x * 0.005, z * 0.005, 505, 3);
return rng() < 0.08 + 0.92 * smoothstep(0.42, 0.62, dens);
}
case 'rock':       return h >= 0.6 && slope < 1.2;
case 'iron':       return shore >= 150 && slope < 1.0;
case 'sulfur':     return shore >= 250 && h >= 8;
case 'mvk':        return shore >= 350 && h >= 10 && slope < 1.0;
case 'cloth_bush': return h >= 0.6 && slope < 0.6; // пляж или суша
}
}
const NODE_SPAWN_ORDER: NodeKind[] = ['mvk', 'sulfur', 'iron', 'rock', 'cloth_bush', 'tree'];
export function generateWorld(seed = 1337): WorldContent {
const rng = createRng(seed);
let nextId: EntityId = 1;
const newId = (): EntityId => nextId++;
// POI
const pois: Poi[] = POI_DEFS.map((d) => ({
id: newId(),
kind: d.kind,
pos: { x: d.x, z: d.z },
flatRadius: d.flatRadius,
safeZone: d.safeZone,
hasRecycler: d.hasRecycler,
}));
// Дороги
const roads: RoadSegment[] = ROADS.map((s) => ({ a: { ...s.a }, b: { ...s.b }, width: s.width }));
// Бочки у обочины
const barrels: Barrel[] = [];
for (const path of ROAD_PATHS) {
let carry = rngRange(rng, 30, 80);
for (let i = 0; i < path.length - 1; i++) {
const a = path[i], b = path[i + 1];
const segLen = Math.hypot(b.x - a.x, b.z - a.z);
if (segLen === 0) continue;
const ux = (b.x - a.x) / segLen, uz = (b.z - a.z) / segLen;
const nx = -uz, nz = ux;
let pos = carry;
while (pos < segLen) {
const side = rng() < 0.5 ? -1 : 1;
const off = ROAD_WIDTH / 2 + 2 + rng() * 1.5;
const px = a.x + ux * pos + nx * side * off;
const pz = a.z + uz * pos + nz * side * off;
if (
!isWater(px, pz) && getHeight(px, pz) >= 1 &&
!insideAnyPad(px, pz, 1.5) && distToRoad(px, pz) >= ROAD_WIDTH / 2 + 1.2
) {
barrels.push({ id: newId(), pos: { x: px, z: pz }, scrap: WORLD.BARREL_SCRAP, alive: true });
}
pos += rngRange(rng, 70, 130);
}
carry = pos - segLen;
}
}
// Ящики
const crates: Crate[] = [];
const crateSpots: Vec2[] = [];
const tooClose = (x: number, z: number, minDist: number): boolean =>
crateSpots.some((c) => Math.hypot(c.x - x, c.z - z) < minDist);
const addCrate = (tier: CrateTier, x: number, z: number): void => {
crateSpots.push({ x, z });
crates.push({ id: newId(), tier, pos: { x, z }, slots: rollCrateSlots(tier, rng), looted: false });
};
// по 2 обычных на каждой заправке
for (const poi of pois) {
if (poi.kind !== 'gas_station') continue;
let placed = 0;
for (let a = 0; a < 80 && placed < WORLD.CRATES_NORMAL_PER_GAS_STATION; a++) {
const ang = rng() * Math.PI * 2;
const rad = poi.flatRadius * rngRange(rng, 0.45, 0.75);
const x = poi.pos.x + Math.cos(ang) * rad, z = poi.pos.z + Math.sin(ang) * rad;
if (tooClose(x, z, 4)) continue;
addCrate('normal', x, z);
placed++;
}
}
const mapNormal = WORLD.CRATES_NORMAL - WORLD.CRATES_NORMAL_PER_GAS_STATION * WORLD.GAS_STATION_COUNT;
const placeOnMap = (tier: CrateTier, count: number, minShore: number, minSep: number): void => {
let placed = 0;
for (let a = 0; a < count * 80 && placed < count; a++) {
const p = randomLandPoint(rng, minShore, 20);
if (!p || tooClose(p.x, p.z, minSep)) continue;
addCrate(tier, p.x, p.z);
placed++;
}
};
placeOnMap('normal', mapNormal, 60, 8);
placeOnMap('red', WORLD.CRATES_RED, 150, 10);
placeOnMap('military', WORLD.CRATES_MILITARY, 300, 12);
// Ноды
const nodes: ResourceNode[] = [];
const CELL = 6;
const grid = new Map<number, Array<{ x: number; z: number; r: number }>>();
const cellKey = (cx: number, cz: number): number => (cx + 1000) * 4096 + (cz + 1000);
const spacingOk = (x: number, z: number, r: number): boolean => {
const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
for (let dx = -1; dx <= 1; dx++) {
for (let dz = -1; dz <= 1; dz++) {
const list = grid.get(cellKey(cx + dx, cz + dz));
if (!list) continue;
for (const o of list) {
if (Math.hypot(o.x - x, o.z - z) < o.r + r + 0.8) return false;
}
}
}
return true;
};
const occupy = (x: number, z: number, r: number): void => {
const key = cellKey(Math.floor(x / CELL), Math.floor(z / CELL));
const list = grid.get(key);
if (list) list.push({ x, z, r });
else grid.set(key, [{ x, z, r }]);
};
for (const kind of NODE_SPAWN_ORDER) {
const target = WORLD_GEN.NODE_COUNT[kind];
const radius = NODE_RADIUS[kind];
let placed = 0;
for (let a = 0; a < target * 80 && placed < target; a++) {
const x = rngRange(rng, -1450, 1450), z = rngRange(rng, -1450, 1450);
if (isWater(x, z)) continue;
if (!isFreeGround(x, z, radius)) continue;
const h = getHeight(x, z);
if (h < 0.4) continue;
const shore = approxShoreDistance(x, z);
const slope = getSlope(x, z);
if (!nodeAccepts(kind, x, z, h, shore, slope, rng)) continue;
if (!spacingOk(x, z, radius)) continue;
occupy(x, z, radius);
nodes.push({
id: newId(),
kind,
pos: { x, z },
hp: NODE_HP[kind],
maxHp: NODE_HP[kind],
alive: true,
});
placed++;
}
}
return { pois, roads, barrels, crates, nodes, nextId };
}
