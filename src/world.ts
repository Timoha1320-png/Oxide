// src/world.ts — процедурный мир: рельеф, POI, дороги, ресурсы, бочки, ящики

import {
  COLORS,
  GATHER_YIELD,
  NODE_DROP,
  NODE_HP,
  STACK_SIZE,
  WORLD,
  type Barrel,
  type Crate,
  type CrateTier,
  type EntityId,
  type GatherToolId,
  type ItemId,
  type ItemStack,
  type NodeKind,
  type Poi,
  type PoiKind,
  type ResourceNode,
  type RoadSegment,
  type Vec2,
  type Vec3,
} from './types';

// ───────────── Константы ─────────────
export const WORLD_SEED = 20240611;
export const SEA_LEVEL = 0;
export const BEACH_MAX_HEIGHT = 3.0;
export const ROAD_WIDTH = 6;
export const SAFE_ZONE_MARGIN = 10;

const POI_BLEND = 25; // ширина плавного перехода площадки POI в рельеф
const HALF = WORLD.SIZE / 2;

export const NODE_RADIUS: Record<NodeKind, number> = {
  tree: 0.6,
  cloth: 0.5,
  stone: 1.2,
  iron_ore: 1.0,
  mvk_ore: 1.0,
};

export const WORLD_GEN = {
  TREES: 1600,
  ROCKS: 260,
  IRON: 110,
  MVK: 45,
  CLOTH: 300,
  BARRELS: 70,
  BARREL_HP: 15,
  NODE_RESPAWN: 300,
  SPAWN_RADIUS: 1000,
  NODE_CELL: 4,
} as const;

// ───────────── ГСЧ и шум ─────────────
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

function hash2(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(WORLD_SEED, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

function fbm(x: number, z: number, oct: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let f = 1;
  for (let i = 0; i < oct; i++) {
    sum += vnoise(x * f + i * 31.7, z * f - i * 17.3) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
}

// ───────────── Рельеф ─────────────
function rawHeight(x: number, z: number): number {
  const n = fbm(x / 260, z / 260, 4);
  const hill = smooth(0.5, 0.85, vnoise(x / 600 + 17, z / 600 - 9));
  const land = 4 + n * 10 + hill * 20;
  const warp = vnoise(x / 500 + 101, z / 500 + 53);
  const r = Math.hypot(x, z);
  const m = 1 - smooth(850, 1300, r + (warp - 0.5) * 300);
  return lerp(-10, land, m);
}

export interface PoiDef {
  name: string;
  kind: PoiKind;
  pos: Vec2;
  flatRadius: number;
  safeZone: boolean;
  hasRecycler: boolean;
}

export const POI_DEFS: PoiDef[] = [
  { name: 'Заправка Север', kind: 'gas_station', pos: { x: -520, z: -380 }, flatRadius: 30, safeZone: true, hasRecycler: true },
  { name: 'Заправка Восток', kind: 'gas_station', pos: { x: 480, z: -300 }, flatRadius: 30, safeZone: true, hasRecycler: true },
  { name: 'Заправка Юг', kind: 'gas_station', pos: { x: 60, z: 620 }, flatRadius: 30, safeZone: true, hasRecycler: true },
  { name: 'Лесоруб', kind: 'lumberjack', pos: { x: -80, z: 100 }, flatRadius: 40, safeZone: true, hasRecycler: true },
];

const POI_H: number[] = POI_DEFS.map((p) => Math.max(rawHeight(p.pos.x, p.pos.z), 5));

export function getHeight(x: number, z: number): number {
  let h = rawHeight(x, z);
  for (let i = 0; i < POI_DEFS.length; i++) {
    const p = POI_DEFS[i]!;
    const d = Math.hypot(x - p.pos.x, z - p.pos.z);
    if (d >= p.flatRadius + POI_BLEND) continue;
    const t = d <= p.flatRadius ? 1 : 1 - smooth(p.flatRadius, p.flatRadius + POI_BLEND, d);
    h += (POI_H[i]! - h) * t;
  }
  return h;
}

export function getSlope(x: number, z: number): number {
  const dx = (getHeight(x + 1, z) - getHeight(x - 1, z)) / 2;
  const dz = (getHeight(x, z + 1) - getHeight(x, z - 1)) / 2;
  return Math.hypot(dx, dz);
}

export function isWater(x: number, z: number): boolean {
  return getHeight(x, z) < SEA_LEVEL;
}

export function isBeach(x: number, z: number): boolean {
  const h = getHeight(x, z);
  return h >= SEA_LEVEL && h <= BEACH_MAX_HEIGHT;
}

/** Приблизительное расстояние до воды (лучи по 16 направлениям, шаг 10 м). */
export function approxShoreDistance(x: number, z: number, maxD = 200): number {
  if (isWater(x, z)) return 0;
  let best = maxD;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const cx = Math.cos(a);
    const cz = Math.sin(a);
    for (let t = 10; t < best; t += 10) {
      if (getHeight(x + cx * t, z + cz * t) < SEA_LEVEL) {
        best = t;
        break;
      }
    }
  }
  return best;
}

export function isInSafeZone(x: number, z: number): boolean {
  for (const p of POI_DEFS) {
    if (!p.safeZone) continue;
    if (Math.hypot(x - p.pos.x, z - p.pos.z) <= p.flatRadius + SAFE_ZONE_MARGIN) return true;
  }
  return false;
}

// ───────────── Дороги ─────────────
function buildPath(a: Vec2, b: Vec2, rng: () => number): Vec2[] {
  const N = 8;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz) || 1;
  const px = -dz / len;
  const pz = dx / len;
  const bend = (rng() - 0.5) * len * 0.18;
  const pts: Vec2[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const s = Math.sin(Math.PI * t);
    const lat = s * bend + (rng() - 0.5) * 16 * s;
    const p: Vec2 = { x: a.x + dx * t + px * lat, z: a.z + dz * t + pz * lat };
    if (i > 0 && i < N) {
      for (let k = 0; k < 40 && approxShoreDistance(p.x, p.z, 80) < WORLD.ROAD_MIN_DIST_FROM_SHORE; k++) {
        p.x *= 0.94;
        p.z *= 0.94;
      }
    } else {
      p.x = i === 0 ? a.x : b.x;
      p.z = i === 0 ? a.z : b.z;
    }
    pts.push(p);
  }
  return pts;
}

function makeRoadPaths(): Vec2[][] {
  const rng = createRng((WORLD_SEED ^ 0x5bd1e995) >>> 0);
  const gas = POI_DEFS.filter((p) => p.kind === 'gas_station');
  const lumber = POI_DEFS.filter((p) => p.kind === 'lumberjack');
  const out: Vec2[][] = [];
  for (let i = 0; i < gas.length; i++) {
    for (let j = i + 1; j < gas.length; j++) out.push(buildPath(gas[i]!.pos, gas[j]!.pos, rng));
  }
  for (const g of gas) for (const l of lumber) out.push(buildPath(g.pos, l.pos, rng));
  return out;
}

export const ROAD_PATHS: Vec2[][] = makeRoadPaths();

export const ROADS: RoadSegment[] = (() => {
  const segs: RoadSegment[] = [];
  for (const path of ROAD_PATHS) {
    for (let i = 0; i + 1 < path.length; i++) {
      segs.push({ a: path[i]!, b: path[i + 1]!, width: ROAD_WIDTH });
    }
  }
  return segs;
})();

export function distToRoad(x: number, z: number): number {
  let best = Infinity;
  for (const s of ROADS) {
    const vx = s.b.x - s.a.x;
    const vz = s.b.z - s.a.z;
    const l2 = vx * vx + vz * vz || 1;
    const t = clamp(((x - s.a.x) * vx + (z - s.a.z) * vz) / l2, 0, 1);
    const d = Math.hypot(x - (s.a.x + vx * t), z - (s.a.z + vz * t));
    if (d < best) best = d;
  }
  return best;
}

export function isOnRoad(x: number, z: number, margin = 0): boolean {
  return distToRoad(x, z) < ROAD_WIDTH / 2 + margin;
}

// ───────────── Цвет рельефа ─────────────
const rgb = (r: number, g: number, b: number): number =>
  (clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255);

export function getTerrainColor(x: number, z: number, h?: number): number {
  const y = h ?? getHeight(x, z);
  if (y < SEA_LEVEL) return COLORS.WATER;
  if (y <= BEACH_MAX_HEIGHT) return COLORS.BEACH;
  for (const p of POI_DEFS) {
    if (Math.hypot(x - p.pos.x, z - p.pos.z) < p.flatRadius) return 0xa8a89c;
  }
  if (isOnRoad(x, z)) return COLORS.ROAD;
  const t = clamp((y - BEACH_MAX_HEIGHT) / 30, 0, 1);
  const v = (vnoise(x / 18, z / 18) - 0.5) * 24;
  const rock = smooth(0.55, 0.85, t);
  return rgb(lerp(96, 142, rock) + v, lerp(150, 138, rock) + v, lerp(64, 128, rock) + v * 0.6);
}

// ───────────── Свободная земля, случайные точки ─────────────
export function isFreeGround(x: number, z: number, margin = 2): boolean {
  if (Math.abs(x) > HALF - 5 || Math.abs(z) > HALF - 5) return false;
  const h = getHeight(x, z);
  if (h <= SEA_LEVEL + 0.3) return false;
  if (isOnRoad(x, z, margin)) return false;
  for (const p of POI_DEFS) {
    if (Math.hypot(x - p.pos.x, z - p.pos.z) < p.flatRadius + SAFE_ZONE_MARGIN + margin) return false;
  }
  return true;
}

export function randomBeachPoint(rng: () => number): Vec3 {
  for (let i = 0; i < 3000; i++) {
    const a = rng() * Math.PI * 2;
    const r = 600 + rng() * 800;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.abs(x) > HALF - 5 || Math.abs(z) > HALF - 5) continue;
    if (isBeach(x, z) && !isInSafeZone(x, z) && !isOnRoad(x, z)) return { x, y: getHeight(x, z), z };
  }
  const a = rng() * Math.PI * 2;
  for (let r = 0; r < HALF; r += 5) {
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (isBeach(x, z)) return { x, y: getHeight(x, z), z };
  }
  return { x: 0, y: getHeight(0, 0), z: 0 };
}

export function randomLandPoint(rng: () => number, margin = 3, minR = 0, maxR: number = WORLD_GEN.SPAWN_RADIUS): Vec3 {
  for (let i = 0; i < 6000; i++) {
    const a = rng() * Math.PI * 2;
    const r = minR + Math.sqrt(rng()) * (maxR - minR);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (!isFreeGround(x, z, margin)) continue;
    const h = getHeight(x, z);
    if (h <= BEACH_MAX_HEIGHT) continue;
    return { x, y: h, z };
  }
  const p = POI_DEFS[POI_DEFS.length - 1]!;
  const x = p.pos.x + p.flatRadius + SAFE_ZONE_MARGIN + margin + 2;
  return { x, y: getHeight(x, p.pos.z), z: p.pos.z };
}

// ───────────── Ящики и бочки ─────────────
const CRATE_COUNT: Record<CrateTier, [number, number]> = {
  normal: [1, 3],
  red: [2, 3],
  military: [3, 3],
};

interface LootEntry {
  id: ItemId;
  min: number;
  max: number;
  w: number;
}

const LOOT: Record<CrateTier, LootEntry[]> = {
  normal: [
    { id: 'wood', min: 20, max: 60, w: 5 },
    { id: 'stone', min: 20, max: 50, w: 5 },
    { id: 'cloth', min: 5, max: 15, w: 4 },
    { id: 'leather', min: 3, max: 10, w: 3 },
    { id: 'scrap', min: 5, max: 15, w: 4 },
    { id: 'arrow', min: 5, max: 12, w: 3 },
    { id: 'ammo', min: 6, max: 15, w: 2 },
    { id: 'splint', min: 1, max: 1, w: 2 },
    { id: 'leather_helmet', min: 1, max: 1, w: 1 },
    { id: 'bow', min: 1, max: 1, w: 1 },
  ],
  red: [
    { id: 'scrap', min: 20, max: 50, w: 5 },
    { id: 'iron_ingot', min: 5, max: 15, w: 4 },
    { id: 'iron_ore', min: 20, max: 40, w: 3 },
    { id: 'leather', min: 10, max: 20, w: 3 },
    { id: 'ammo', min: 20, max: 40, w: 4 },
    { id: 'splint', min: 1, max: 2, w: 2 },
    { id: 'revolver', min: 1, max: 1, w: 2 },
    { id: 'leather_chest', min: 1, max: 1, w: 2 },
    { id: 'iron_helmet', min: 1, max: 1, w: 1 },
  ],
  military: [
    { id: 'ak', min: 1, max: 1, w: 3 },
    { id: 'rifle', min: 1, max: 1, w: 2 },
    { id: 'launcher', min: 1, max: 1, w: 1 },
    { id: 'rocket', min: 1, max: 3, w: 2 },
    { id: 'ammo', min: 40, max: 90, w: 4 },
    { id: 'iron_chest', min: 1, max: 1, w: 2 },
    { id: 'iron_helmet', min: 1, max: 1, w: 2 },
    { id: 'mvk_ingot', min: 3, max: 10, w: 2 },
    { id: 'scrap', min: 50, max: 120, w: 3 },
  ],
};

const rangeInt = (rng: () => number, a: number, b: number): number => a + Math.floor(rng() * (b - a + 1));

function pickLoot(rng: () => number, tier: CrateTier, taken: Set<ItemId>): ItemStack {
  const table = LOOT[tier];
  let pool = table.filter((e) => !taken.has(e.id));
  if (!pool.length) pool = table;
  let total = 0;
  for (const e of pool) total += e.w;
  let r = rng() * total;
  let pick = pool[pool.length - 1]!;
  for (const e of pool) {
    r -= e.w;
    if (r <= 0) {
      pick = e;
      break;
    }
  }
  taken.add(pick.id);
  const count = Math.min(rangeInt(rng, pick.min, pick.max), STACK_SIZE[pick.id] ?? 1);
  return { id: pick.id, count };
}

function makeCrateItems(rng: () => number, tier: CrateTier): ItemStack[] {
  const [lo, hi] = CRATE_COUNT[tier];
  const n = Math.min(rangeInt(rng, lo, hi), WORLD.CRATE_MAX_ITEMS);
  const taken = new Set<ItemId>();
  const out: ItemStack[] = [];
  for (let i = 0; i < n; i++) out.push(pickLoot(rng, tier, taken));
  return out;
}

/** Забирает первый предмет из ящика. */
export function takeCrateItem(crate: Crate): ItemStack | null {
  const it = crate.items.shift() ?? null;
  if (it || crate.items.length === 0) crate.opened = true;
  return it;
}

/** Разбивает бочку: возвращает лом (BARREL_SCRAP). */
export function breakBarrel(barrel: Barrel): ItemStack | null {
  if (!barrel.alive) return null;
  barrel.alive = false;
  barrel.hp = 0;
  return { id: 'scrap', count: barrel.scrap || WORLD.BARREL_SCRAP };
}

// ───────────── Ресурсы ─────────────
function toolOf(tool: unknown): GatherToolId {
  return typeof tool === 'string' && tool in GATHER_YIELD ? (tool as GatherToolId) : 'hand';
}

export function canHarvest(node: ResourceNode, tool?: GatherToolId | string | null): boolean {
  if (!node.alive) return false;
  return GATHER_YIELD[toolOf(tool)][node.kind] > 0;
}

export function harvestNode(
  node: ResourceNode,
  tool?: GatherToolId | string | null,
): { item: ItemId; amount: number; depleted: boolean } | null {
  if (!canHarvest(node, tool)) return null;
  const y = GATHER_YIELD[toolOf(tool)][node.kind];
  const amount = Math.max(1, Math.min(y, Math.ceil(node.hp)));
  node.hp -= amount;
  const depleted = node.hp <= 0;
  if (depleted) {
    node.hp = 0;
    node.alive = false;
    node.respawnIn = WORLD_GEN.NODE_RESPAWN;
  }
  return { item: NODE_DROP[node.kind], amount, depleted };
}

/** Респаун истощённых нод (вызывать из игрового цикла при желании). */
export function tickNodes(nodes: ResourceNode[], dt: number): void {
  for (const n of nodes) {
    if (n.alive || n.respawnIn === undefined) continue;
    n.respawnIn -= dt;
    if (n.respawnIn <= 0) {
      n.alive = true;
      n.hp = NODE_HP[n.kind];
      n.respawnIn = undefined;
    }
  }
}

export function nearestAliveNode(
  nodes: ResourceNode[],
  x: number,
  z: number,
  maxDist = 3,
  kind?: NodeKind,
): ResourceNode | null {
  let best: ResourceNode | null = null;
  let bd = maxDist;
  for (const n of nodes) {
    if (!n.alive) continue;
    if (kind && n.kind !== kind) continue;
    const d = Math.hypot(n.pos.x - x, n.pos.z - z) - NODE_RADIUS[n.kind];
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  return best;
}

// ───────────── Генерация мира ─────────────
export type PoiWithRecycler = Poi & { hasRecycler: boolean };

interface NodeSpec {
  kind: NodeKind;
  count: number;
  minH: number;
  maxH: number;
}

function genNodes(rng: () => number, nextId: () => EntityId): ResourceNode[] {
  // тип "sulfur" в NodeKind отсутствует — не генерируется
  const specs: NodeSpec[] = [
    { kind: 'tree', count: WORLD_GEN.TREES, minH: BEACH_MAX_HEIGHT + 1, maxH: 24 },
    { kind: 'stone', count: WORLD_GEN.ROCKS, minH: BEACH_MAX_HEIGHT + 1, maxH: 1e9 },
    { kind: 'iron_ore', count: WORLD_GEN.IRON, minH: 9, maxH: 1e9 },
    { kind: 'mvk_ore', count: WORLD_GEN.MVK, minH: 17, maxH: 1e9 },
    { kind: 'cloth', count: WORLD_GEN.CLOTH, minH: BEACH_MAX_HEIGHT + 0.5, maxH: 14 },
  ];
  const nodes: ResourceNode[] = [];
  const used = new Set<string>();
  const cell = WORLD_GEN.NODE_CELL;
  for (const s of specs) {
    let placed = 0;
    for (let i = 0; i < s.count * 80 && placed < s.count; i++) {
      const a = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * WORLD_GEN.SPAWN_RADIUS;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const margin = NODE_RADIUS[s.kind] + 1;
      if (!isFreeGround(x, z, margin)) continue;
      const h = getHeight(x, z);
      if (h < s.minH || h > s.maxH) continue;
      const key = Math.floor(x / cell) + ',' + Math.floor(z / cell);
      if (used.has(key)) continue;
      used.add(key);
      nodes.push({ id: nextId(), kind: s.kind, pos: { x, z }, hp: NODE_HP[s.kind], alive: true });
      placed++;
    }
  }
  return nodes;
}

function genCrates(rng: () => number, nextId: () => EntityId, pois: PoiWithRecycler[]): Crate[] {
  const crates: Crate[] = [];
  const add = (tier: CrateTier, x: number, z: number): void => {
    crates.push({ id: nextId(), pos: { x, y: getHeight(x, z), z }, tier, items: makeCrateItems(rng, tier), opened: false });
  };
  let normalLeft = WORLD.CRATES_NORMAL;
  for (const p of pois) {
    if (p.kind !== 'gas_station') continue;
    for (let i = 0; i < WORLD.CRATES_NORMAL_PER_GAS_STATION && normalLeft > 0; i++) {
      const a = rng() * Math.PI * 2;
      const r = 6 + rng() * Math.max(2, p.flatRadius - 10);
      add('normal', p.pos.x + Math.cos(a) * r, p.pos.z + Math.sin(a) * r);
      normalLeft--;
    }
  }
  for (let i = 0; i < normalLeft; i++) {
    const q = randomLandPoint(rng, 3);
    add('normal', q.x, q.z);
  }
  for (let i = 0; i < WORLD.CRATES_RED; i++) {
    const q = randomLandPoint(rng, 3, 200);
    add('red', q.x, q.z);
  }
  for (let i = 0; i < WORLD.CRATES_MILITARY; i++) {
    const q = randomLandPoint(rng, 3, 450);
    add('military', q.x, q.z);
  }
  return crates;
}

function genBarrels(rng: () => number, nextId: () => EntityId): Barrel[] {
  const barrels: Barrel[] = [];
  for (let i = 0; i < WORLD_GEN.BARRELS * 40 && barrels.length < WORLD_GEN.BARRELS; i++) {
    let x: number;
    let z: number;
    if (rng() < 0.6 && ROADS.length) {
      const s = ROADS[Math.floor(rng() * ROADS.length)]!;
      const t = rng();
      const side = rng() < 0.5 ? -1 : 1;
      const dx = s.b.x - s.a.x;
      const dz = s.b.z - s.a.z;
      const len = Math.hypot(dx, dz) || 1;
      const off = ROAD_WIDTH / 2 + 2 + rng() * 6;
      x = s.a.x + dx * t + (-dz / len) * off * side;
      z = s.a.z + dz * t + (dx / len) * off * side;
    } else {
      const q = randomLandPoint(rng, 2);
      x = q.x;
      z = q.z;
    }
    if (!isFreeGround(x, z, 1.5)) continue;
    if (getHeight(x, z) <= BEACH_MAX_HEIGHT) continue;
    barrels.push({
      id: nextId(),
      pos: { x, y: getHeight(x, z), z },
      hp: WORLD_GEN.BARREL_HP,
      alive: true,
      scrap: WORLD.BARREL_SCRAP,
    });
  }
  return barrels;
}

export function generateWorld(seed: number = WORLD_SEED): {
  pois: PoiWithRecycler[];
  roads: RoadSegment[];
  barrels: Barrel[];
  crates: Crate[];
  nodes: ResourceNode[];
  nextId: number;
} {
  const rng = createRng(seed);
  let idc = 1;
  const nextId = (): EntityId => idc++;

  const pois: PoiWithRecycler[] = POI_DEFS.map((d) => ({
    id: nextId(),
    name: d.name,
    kind: d.kind,
    pos: { x: d.pos.x, z: d.pos.z },
    flatRadius: d.flatRadius,
    safeZone: d.safeZone,
    safeRadius: d.flatRadius + SAFE_ZONE_MARGIN,
    hasRecycler: d.hasRecycler,
  }));

  const roads: RoadSegment[] = ROADS.map((r) => ({ a: { ...r.a }, b: { ...r.b }, width: r.width }));
  const nodes = genNodes(rng, nextId);
  const crates = genCrates(rng, nextId, pois);
  const barrels = genBarrels(rng, nextId);

  return { pois, roads, barrels, crates, nodes, nextId: idc };
}
