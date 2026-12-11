// src/main.ts — клиент: рендер, управление (iPhone Safari + клавиатура), UI, игровой цикл
import * as THREE from 'three';
import {
  ADMIN_KEYS,
  ARROW_GRAVITY,
  BOW_DAMAGE,
  BUILD,
  COLORS,
  CRAFT_RECIPES,
  DAY_CYCLE,
  DOOR_HP,
  FURNACE,
  GATHER_COOLDOWN,
  GRADE_ORDER,
  GUN_DAMAGE,
  ITEM_NAME_RU,
  LAUNCHER,
  LEARN_RECIPES,
  NODE_HP,
  NODE_SIZE_SCALE,
  PLAYER,
  REVOLVER_DAMAGE,
  SPLINT_COOLDOWN,
  STACK_SIZE,
  WORLD,
  armorTierForZone,
  canMerge,
  dayPhaseAt,
  isCommandLine,
  type Barrel,
  type BoarEntity,
  type BotEntity,
  type BuildGrade,
  type BuildKind,
  type Carcass,
  type ChatMessage,
  type Cost,
  type Crate,
  type DoorGrade,
  type GatherToolId,
  type ItemId,
  type ItemStack,
  type PlayerState,
  type Poi,
  type Projectile,
  type ResourceNode,
  type SlotRef,
  type Vec3,
  type WeaponId,
  type WorldState,
} from './types';
import { generateWorld, getHeight, getTerrainColor, harvestNode } from './world';
import {
  addItemOrDrop,
  containerContents,
  countItem,
  craftItem,
  createFurnace,
  createInventory,
  createStorageBox,
  createTc,
  dropFromSlot,
  dropInventoryOnDeath,
  getSelectedStack,
  giveItem,
  hasCost,
  learnItem,
  moveItem,
  pickupBag,
  removeItem,
  respawnInventory,
  selectSlot,
  tickBags,
  tickFurnaces,
  canAccessTc,
} from './inventory';
import { explode, inSafeZone, placePiece, upgradePiece } from './build';
import {
  applyExplosionEvents,
  damageEntity,
  harvestCarcass,
  initBotsAndWildlife,
  resetBotBrains,
  tickBotsAndWildlife,
  type BotEnv,
} from './bots';

// ───────────── Константы клиента ─────────────
const MAP_HALF = WORLD.SIZE / 2;
const G = BUILD.GRID;
const H = BUILD.HEIGHT;
const EYE = PLAYER.HEIGHT * 0.9;
const STEP_UP = 0.6;
const MAX_SUBSTEP = 0.2;
const WATER_LEVEL = 0;
const BEACH_MAX = 1.4;
const EDGE: [number, number][] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
function hash01(n: number): number {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}
const cellKey = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);
const nameRu = (id: ItemId): string => ITEM_NAME_RU[id] ?? id;

// ───────────── Мир ─────────────
const gen = generateWorld();
const startInv = createInventory();
const player: PlayerState = {
  id: gen.nextId,
  name: 'Игрок',
  pos: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  hp: PLAYER.MAX_HP,
  alive: true,
  inventory: startInv,
  armor: startInv.armor,
  learned: [],
  isAdmin: false,
};

const world: WorldState = {
  time: 0,
  players: [player],
  bots: [],
  boars: [],
  carcasses: [],
  nodes: gen.nodes,
  pieces: [],
  doors: [],
  tcs: [],
  furnaces: [],
  storages: [],
  bags: [],
  barrels: gen.barrels,
  crates: gen.crates,
  pois: gen.pois,
  roads: gen.roads,
  projectiles: [],
  nextId: gen.nextId + 1,
};

function findSpawn(): Vec3 {
  for (let i = 0; i < 4000; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = MAP_HALF * (0.5 + Math.random() * 0.5);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const h = getHeight(x, z);
    if (h > 0.8 && h < BEACH_MAX) return { x, y: h, z };
  }
  const t = world.pois[0];
  if (t) return { x: t.pos.x, y: getHeight(t.pos.x, t.pos.z), z: t.pos.z };
  return { x: 0, y: getHeight(0, 0), z: 0 };
}

player.pos = findSpawn();
const botEnv: BotEnv = {
  mapHalf: MAP_HALF,
  groundY: getHeight,
  isLand: (x, z) => getHeight(x, z) > 0.05,
  isBeach: (x, z) => {
    const h = getHeight(x, z);
    return h > 0.05 && h < 3;
  },
  isBuildable: (x, z) => getHeight(x, z) > 0.5,
  requireTools: false,
};
initBotsAndWildlife(world, botEnv);

// Сетка ресурсных узлов (статичные позиции)
const NODE_CELL = 24;
const nodeGrid = new Map<number, ResourceNode[]>();
for (const n of world.nodes) {
  const k = cellKey(Math.floor(n.pos.x / NODE_CELL), Math.floor(n.pos.z / NODE_CELL));
  const arr = nodeGrid.get(k);
  if (arr) arr.push(n);
  else nodeGrid.set(k, [n]);
}
function nodesNear(x: number, z: number, r: number): ResourceNode[] {
  const out: ResourceNode[] = [];
  const x0 = Math.floor((x - r) / NODE_CELL);
  const x1 = Math.floor((x + r) / NODE_CELL);
  const z0 = Math.floor((z - r) / NODE_CELL);
  const z1 = Math.floor((z + r) / NODE_CELL);
  for (let cx = x0; cx <= x1; cx++) {
    for (let cz = z0; cz <= z1; cz++) {
      const arr = nodeGrid.get(cellKey(cx, cz));
      if (arr) for (const n of arr) out.push(n);
    }
  }
  return out;
}

// ───────────── Коллайдеры построек ─────────────
interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  door?: number;
}
interface Surf {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  y0: number;
  y1: number;
  cx: number;
  cz: number;
  fx: number;
  fz: number;
  ramp: boolean;
}
const solidGrid = new Map<number, Box[]>();
const surfGrid = new Map<number, Surf[]>();
let colliderSig = '';

function pieceBase(gx: number, gz: number, level: number): number {
  return getHeight(gx * G + G / 2, gz * G + G / 2) + level * H;
}

function addSolid(b: Box): void {
  const cx0 = Math.floor(b.x0 / G);
  const cx1 = Math.floor((b.x1 - 1e-6) / G);
  const cz0 = Math.floor(b.z0 / G);
  const cz1 = Math.floor((b.z1 - 1e-6) / G);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const k = cellKey(cx, cz);
      const arr = solidGrid.get(k);
      if (arr) arr.push(b);
      else solidGrid.set(k, [b]);
    }
  }
}
function boxAt(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, door?: number): Box {
  return {
    x0: cx - sx / 2,
    x1: cx + sx / 2,
    y0: cy - sy / 2,
    y1: cy + sy / 2,
    z0: cz - sz / 2,
    z1: cz + sz / 2,
    door,
  };
}

function rebuildColliders(): void {
  const last = world.pieces[world.pieces.length - 1];
  const sig = `${world.pieces.length}:${last ? last.id : 0}:${world.doors.length}`;
  if (sig === colliderSig) return;
  colliderSig = sig;
  solidGrid.clear();
  surfGrid.clear();
  for (const p of world.pieces) {
    const cx = p.gx * G + G / 2;
    const cz = p.gz * G + G / 2;
    const base = pieceBase(p.gx, p.gz, p.level);
    const f = EDGE[p.rot & 3] ?? EDGE[0]!;
    const alongX = f[0] === 0;
    const ex = cx + f[0] * (G / 2 - 0.15);
    const ez = cz + f[1] * (G / 2 - 0.15);
    const addSurf = (y0: number, y1: number, ramp: boolean): void => {
      const s: Surf = { x0: cx - G / 2, x1: cx + G / 2, z0: cz - G / 2, z1: cz + G / 2, y0, y1, cx, cz, fx: f[0], fz: f[1], ramp };
      const k = cellKey(p.gx, p.gz);
      const arr = surfGrid.get(k);
      if (arr) arr.push(s);
      else surfGrid.set(k, [s]);
    };
    switch (p.kind) {
      case 'foundation':
        addSolid(boxAt(cx, base - 0.75, cz, G, 1.5, G));
        addSurf(base, base, false);
        break;
      case 'roof':
        addSolid(boxAt(cx, base + H - 0.15, cz, G, 0.3, G));
        addSurf(base + H, base + H, false);
        break;
      case 'wall':
        addSolid(boxAt(ex, base + H / 2, ez, alongX ? G : 0.3, H, alongX ? 0.3 : G));
        break;
      case 'doorway': {
        const off = G / 2 - 0.45;
        if (alongX) {
          addSolid(boxAt(cx - off, base + H / 2, ez, 0.9, H, 0.3));
          addSolid(boxAt(cx + off, base + H / 2, ez, 0.9, H, 0.3));
          addSolid(boxAt(cx, base + H - 0.4, ez, 1.2, 0.8, 0.3));
        } else {
          addSolid(boxAt(ex, base + H / 2, cz - off, 0.3, H, 0.9));
          addSolid(boxAt(ex, base + H / 2, cz + off, 0.3, H, 0.9));
          addSolid(boxAt(ex, base + H - 0.4, cz, 0.3, 0.8, 1.2));
        }
        if (world.doors.some((d) => d.pieceId === p.id)) {
          addSolid(boxAt(ex, base + 1.1, ez, alongX ? 1.2 : 0.2, 2.2, alongX ? 0.2 : 1.2, p.id));
        }
        break;
      }
      case 'stairs':
        addSurf(base, base + H, true);
        break;
    }
  }
}

function groundAt(x: number, z: number, feet: number): number {
  let best = getHeight(x, z);
  const arr = surfGrid.get(cellKey(Math.floor(x / G), Math.floor(z / G)));
  if (arr) {
    for (const s of arr) {
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
      const y = s.ramp
        ? s.y0 + clamp(((x - s.cx) * s.fx + (z - s.cz) * s.fz) / G + 0.5, 0, 1) * (s.y1 - s.y0)
        : s.y0;
      if (y <= feet + STEP_UP && y > best) best = y;
    }
  }
  return best;
}

function doorOpen(pieceId: number): boolean {
  const d = world.doors.find((x) => x.pieceId === pieceId);
  return !!d && d.open;
}

function blocked(x: number, z: number, feet: number, step: number, fly: boolean): boolean {
  if (Math.abs(x) > MAP_HALF - 1 || Math.abs(z) > MAP_HALF - 1) return true;
  const r = PLAYER.RADIUS;
  const top = feet + PLAYER.HEIGHT;
  for (let cx = Math.floor((x - r) / G); cx <= Math.floor((x + r) / G); cx++) {
    for (let cz = Math.floor((z - r) / G); cz <= Math.floor((z + r) / G); cz++) {
      const arr = solidGrid.get(cellKey(cx, cz));
      if (!arr) continue;
      for (const b of arr) {
        if (x + r > b.x0 && x - r < b.x1 && z + r > b.z0 && z - r < b.z1 && b.y1 > feet + step && b.y0 < top) {
          if (b.door !== undefined && doorOpen(b.door)) continue;
          return true;
        }
      }
    }
  }
  const px = player.pos.x;
  const pz = player.pos.z;
  for (const n of nodesNear(x, z, 2)) {
    if (!n.alive || n.kind === 'cloth') continue;
    const rad = (n.kind === 'tree' ? 0.5 : 1.0) + r;
    const dNew = Math.hypot(n.pos.x - x, n.pos.z - z);
    if (dNew < rad && dNew < Math.hypot(n.pos.x - px, n.pos.z - pz)) return true;
  }
  if (!fly && getHeight(x, z) < -1.2) return true;
  return false;
}

function pointInSolid(x: number, y: number, z: number): boolean {
  const arr = solidGrid.get(cellKey(Math.floor(x / G), Math.floor(z / G)));
  if (!arr) return false;
  for (const b of arr) {
    if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1 && z > b.z0 && z < b.z1) {
      if (b.door !== undefined && doorOpen(b.door)) continue;
      return true;
    }
  }
  return false;
}

function raycastSolid(o: THREE.Vector3, d: THREE.Vector3, max: number): number | null {
  for (let t = 0.4; t <= max; t += 0.4) {
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    if (y < getHeight(x, z) || pointInSolid(x, y, z)) return t;
  }
  return null;
}

// ───────────── Рендер ─────────────
const renderer = new THREE.WebGLRenderer({ antialias: (window.devicePixelRatio || 1) < 2, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = false;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.domElement.id = 'game';
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 600);
camera.rotation.order = 'YXZ';
scene.add(camera);
const SKY_DAY = new THREE.Color(0x8ec9ff);
const SKY_NIGHT = new THREE.Color(0x0e1633);
scene.background = SKY_DAY.clone();
scene.fog = new THREE.Fog(0x8ec9ff, 140, 400);
const hemi = new THREE.HemisphereLight(0xdfeaff, 0x5a5a44, 1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d6, 1);
sun.position.set(80, 150, 40);
scene.add(sun);

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

function applyDayNight(): { phase: string; remaining: number } {
  const d = dayPhaseAt(world.time);
  const nf = DAY_CYCLE.NIGHT_LIGHT_FACTOR;
  const k = clamp((d.light - nf) / (1 - nf), 0, 1);
  hemi.intensity = 1.0 * d.light;
  sun.intensity = 0.9 * d.light;
  const sky = scene.background as THREE.Color;
  sky.copy(SKY_NIGHT).lerp(SKY_DAY, k);
  (scene.fog as THREE.Fog).color.copy(sky);
  return { phase: d.phase, remaining: d.remaining };
}

// ───────────── Материалы и геометрия ─────────────
const matCache = new Map<number, THREE.MeshLambertMaterial>();
function mat(color: number): THREE.MeshLambertMaterial {
  let m = matCache.get(color);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color, flatShading: true });
    matCache.set(color, m);
  }
  return m;
}
const boxGeoCache = new Map<string, THREE.BoxGeometry>();
function boxGeo(x: number, y: number, z: number): THREE.BoxGeometry {
  const k = `${x}|${y}|${z}`;
  let g = boxGeoCache.get(k);
  if (!g) {
    g = new THREE.BoxGeometry(x, y, z);
    boxGeoCache.set(k, g);
  }
  return g;
}
function mk(geo: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat(color));
  m.position.set(x, y, z);
  return m;
}

const gTrunk = new THREE.CylinderGeometry(0.22, 0.34, 3, 7);
const gCone1 = new THREE.ConeGeometry(1.7, 3.2, 8);
const gCone2 = new THREE.ConeGeometry(1.3, 2.6, 8);
const gBushBall = new THREE.IcosahedronGeometry(1, 1);
const gTuft = new THREE.IcosahedronGeometry(0.3, 0);
const gRock = new THREE.IcosahedronGeometry(1.2, 0);
const gRockSm = new THREE.IcosahedronGeometry(0.7, 0);
const gCrystal = new THREE.OctahedronGeometry(0.4, 0);
const gBarrel = new THREE.CylinderGeometry(0.4, 0.4, 1, 12);
const gBand = new THREE.CylinderGeometry(0.42, 0.42, 0.08, 12);
const gSphere = new THREE.SphereGeometry(1, 12, 8);

function makeNodeMesh(n: ResourceNode): THREE.Object3D {
  const g = new THREE.Group();
  const s = 0.85 + hash01(n.id) * 0.4;
  switch (n.kind) {
    case 'tree':
      g.add(mk(gTrunk, 0x6b4423, 0, 1.5, 0));
      g.add(mk(gCone1, 0x2f7d3a, 0, 4.0, 0));
      g.add(mk(gCone2, 0x3a9448, 0, 5.9, 0));
      break;
    case 'cloth': {
      g.add(mk(gBushBall, 0x6fa84a, 0, 1.0, 0));
      const b2 = mk(gBushBall, 0x5f9a42, 0.9, 0.8, 0.3);
      b2.scale.setScalar(0.75);
      g.add(b2);
      const b3 = mk(gBushBall, 0x7ab552, -0.7, 0.8, -0.5);
      b3.scale.setScalar(0.7);
      g.add(b3);
      for (let i = 0; i < 6; i++) {
        const a = i * 1.1 + n.id;
        g.add(mk(gTuft, 0xf2efe6, Math.cos(a) * 1.0, 1.0 + (i % 3) * 0.3, Math.sin(a) * 1.0));
      }
      break;
    }
    case 'stone': {
      const r = mk(gRock, 0x8d9096, 0, 0.7, 0);
      r.scale.set(1.1, 0.8, 1.0);
      g.add(r);
      g.add(mk(gRockSm, 0x7b7e84, 1.2, 0.4, 0.5));
      break;
    }
    case 'iron_ore': {
      const r = mk(gRock, 0x6a6a70, 0, 0.7, 0);
      r.scale.set(1.0, 0.8, 1.0);
      g.add(r);
      for (let i = 0; i < 5; i++) {
        const a = i * 1.3 + n.id;
        const c = mk(gCrystal, 0xb5651d, Math.cos(a) * 0.8, 0.9 + (i % 2) * 0.3, Math.sin(a) * 0.8);
        c.rotation.set(0.4 * i, a, 0.3);
        g.add(c);
      }
      break;
    }
    case 'mvk_ore': {
      const r = mk(gRock, 0x3d3a52, 0, 0.7, 0);
      r.scale.set(1.0, 0.85, 1.0);
      g.add(r);
      for (let i = 0; i < 5; i++) {
        const a = i * 1.3 + n.id;
        const c = mk(gCrystal, i % 2 ? 0x9b6bff : 0x4fe0d0, Math.cos(a) * 0.7, 1.0 + (i % 2) * 0.35, Math.sin(a) * 0.7);
        c.scale.set(1, 2.0, 1);
        c.rotation.set(0.3 * i, a, 0.25);
        g.add(c);
      }
      break;
    }
  }
  g.rotation.y = hash01(n.id + 7) * Math.PI * 2;
  g.scale.setScalar(s * NODE_SIZE_SCALE[n.kind]);
  g.position.set(n.pos.x, getHeight(n.pos.x, n.pos.z), n.pos.z);
  return g;
}

function makeBarrelMesh(b: Barrel): THREE.Object3D {
  const g = new THREE.Group();
  g.add(mk(gBarrel, 0xb8472a, 0, 0.5, 0));
  g.add(mk(gBand, 0x55585c, 0, 0.2, 0));
  g.add(mk(gBand, 0x55585c, 0, 0.8, 0));
  g.position.set(b.pos.x, b.pos.y, b.pos.z);
  return g;
}

function makeCrateMesh(c: Crate): THREE.Object3D {
  const col = c.tier === 'normal' ? 0x9a6b3a : c.tier === 'red' ? 0xb02e2e : 0x4a5d3a;
  const dark = c.tier === 'normal' ? 0x6e4b27 : c.tier === 'red' ? 0x7d1f1f : 0x2f3d25;
  const g = new THREE.Group();
  g.add(mk(boxGeo(1.1, 0.7, 0.75), col, 0, 0.35, 0));
  g.add(mk(boxGeo(1.14, 0.1, 0.79), dark, 0, 0.72, 0));
  g.add(mk(boxGeo(0.12, 0.72, 0.8), dark, -0.35, 0.36, 0));
  g.add(mk(boxGeo(0.12, 0.72, 0.8), dark, 0.35, 0.36, 0));
  g.position.set(c.pos.x, c.pos.y, c.pos.z);
  g.rotation.y = hash01(c.id) * Math.PI;
  return g;
}

function makePoiMesh(p: Poi): THREE.Object3D {
  const g = new THREE.Group();
  const y = getHeight(p.pos.x, p.pos.z);
  const cone4 = (r: number, h: number): THREE.ConeGeometry => new THREE.ConeGeometry(r, h, 4);
  const house = (x: number, z: number, rot: number, col: number): void => {
    const h = new THREE.Group();
    h.add(mk(boxGeo(6, 3, 5), col, 0, 1.5, 0));
    const roof = mk(cone4(4.6, 2), 0x8a3b2a, 0, 4, 0);
    roof.rotation.y = Math.PI / 4;
    roof.scale.z = 0.85;
    h.add(roof);
    h.add(mk(boxGeo(1, 2, 0.2), 0x4b3320, 0, 1, 2.55));
    h.position.set(x, 0, z);
    h.rotation.y = rot;
    g.add(h);
  };
  const rad = p.flatRadius * 0.55;
  switch (p.kind) {
    case 'town':
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2 + 0.3;
        house(Math.cos(a) * rad, Math.sin(a) * rad, -a + Math.PI / 2, i % 2 ? 0xd9c9a3 : 0xc4b08a);
      }
      break;
    case 'gas_station':
      g.add(mk(boxGeo(12, 0.4, 8), 0xd8d8d8, 0, 4.5, 0));
      for (const [x, z] of [[-5, -3], [5, -3], [-5, 3], [5, 3]] as const) {
        g.add(mk(new THREE.CylinderGeometry(0.2, 0.2, 4.3, 8), 0x888888, x, 2.15, z));
      }
      g.add(mk(boxGeo(7, 3, 5), 0xe3e0d0, 0, 1.5, -9));
      g.add(mk(boxGeo(1, 1.5, 0.8), 0xc0392b, -2, 0.75, 0));
      g.add(mk(boxGeo(1, 1.5, 0.8), 0xc0392b, 2, 0.75, 0));
      break;
    case 'lumberjack':
      g.add(mk(boxGeo(7, 3, 5), 0x7a5230, 0, 1.5, 0));
      g.add(mk(cone4(5.4, 2.4), 0x4b3320, 0, 4.2, 0)).rotation.y = Math.PI / 4;
      for (let i = 0; i < 5; i++) {
        const log = mk(new THREE.CylinderGeometry(0.35, 0.35, 4, 8), 0x8b5a2b, 6, 0.4 + (i > 2 ? 0.6 : 0), -2 + (i % 3) * 0.75);
        log.rotation.z = Math.PI / 2;
        g.add(log);
      }
      break;
    case 'military':
      g.add(mk(boxGeo(14, 4, 10), 0x55603f, 0, 2, 0));
      g.add(mk(boxGeo(14.4, 0.4, 10.4), 0x3d4630, 0, 4.2, 0));
      for (const [x, z] of [[-10, -8], [10, -8], [-10, 8], [10, 8]] as const) {
        g.add(mk(new THREE.CylinderGeometry(0.8, 1, 7, 8), 0x6a7254, x, 3.5, z));
        g.add(mk(new THREE.CylinderGeometry(1.5, 1.5, 0.5, 8), 0x3d4630, x, 7.2, z));
      }
      break;
    case 'camp':
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const t = mk(cone4(2.2, 2.4), [0xb85c38, 0x4a7a5a, 0xc9b458][i % 3]!, Math.cos(a) * 4, 1.2, Math.sin(a) * 4);
        t.rotation.y = a + Math.PI / 4;
        g.add(t);
      }
      g.add(mk(new THREE.CylinderGeometry(0.5, 0.6, 0.3, 8), 0x444444, 0, 0.15, 0));
      break;
  }
  g.position.set(p.pos.x, y, p.pos.z);
  return g;
}

// ───────────── Существа ─────────────
const gCap = (r: number, l: number): THREE.CapsuleGeometry => new THREE.CapsuleGeometry(r, l, 4, 8);
const gTorso = gCap(0.27, 0.5);
const gHead = new THREE.SphereGeometry(0.2, 12, 10);
const gLeg = gCap(0.11, 0.55);
const gArm = gCap(0.08, 0.5);
const gHelm = new THREE.SphereGeometry(0.24, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
const gChest = gCap(0.3, 0.46);

interface HumanRig {
  legL: THREE.Object3D;
  legR: THREE.Object3D;
  armL: THREE.Object3D;
  armR: THREE.Object3D;
  helm: THREE.Mesh;
  chest: THREE.Mesh;
  phase: number;
  last: THREE.Vector3;
}
const SHIRTS = [0x3b6ea5, 0xa5483b, 0x4e8a4e, 0x8a6bb0, 0xc9a43a, 0x3b9a9a];

function makeHuman(id: number): THREE.Group {
  const g = new THREE.Group();
  const shirt = SHIRTS[id % SHIRTS.length]!;
  g.add(mk(gTorso, shirt, 0, 1.15, 0));
  g.add(mk(gHead, 0xe0b48f, 0, 1.68, 0));
  const pivot = (x: number, y: number, geo: THREE.BufferGeometry, col: number, dy: number): THREE.Group => {
    const p = new THREE.Group();
    p.position.set(x, y, 0);
    p.add(mk(geo, col, 0, dy, 0));
    g.add(p);
    return p;
  };
  const legL = pivot(-0.13, 0.82, gLeg, 0x2f3b4d, -0.4);
  const legR = pivot(0.13, 0.82, gLeg, 0x2f3b4d, -0.4);
  const armL = pivot(-0.36, 1.45, gArm, shirt, -0.3);
  const armR = pivot(0.36, 1.45, gArm, shirt, -0.3);
  const helm = new THREE.Mesh(gHelm, mat(0x999999));
  helm.position.set(0, 1.7, 0);
  helm.visible = false;
  g.add(helm);
  const chest = new THREE.Mesh(gChest, mat(0x999999));
  chest.position.set(0, 1.15, 0);
  chest.scale.set(1.1, 1, 1.15);
  chest.visible = false;
  g.add(chest);
  const rig: HumanRig = { legL, legR, armL, armR, helm, chest, phase: 0, last: new THREE.Vector3() };
  g.userData.rig = rig;
  return g;
}

interface BoarRig {
  legs: THREE.Object3D[];
  phase: number;
  last: THREE.Vector3;
}
function makeBoar(): THREE.Group {
  const g = new THREE.Group();
  const body = mk(gCap(0.36, 0.7), 0x5b4033, 0, 0.7, 0);
  body.rotation.x = Math.PI / 2;
  g.add(body);
  g.add(mk(new THREE.SphereGeometry(0.34, 10, 8), 0x4c3429, 0, 0.72, 0.75));
  const snout = mk(new THREE.CylinderGeometry(0.12, 0.15, 0.25, 8), 0x8a6a5a, 0, 0.64, 1.05);
  snout.rotation.x = Math.PI / 2;
  g.add(snout);
  for (const sx of [-1, 1]) {
    g.add(mk(new THREE.ConeGeometry(0.08, 0.25, 6), 0xf0ead8, sx * 0.17, 0.6, 1.0)).rotation.z = -sx * 0.5;
    g.add(mk(new THREE.ConeGeometry(0.09, 0.2, 5), 0x3b271d, sx * 0.2, 1.0, 0.68));
  }
  const legs: THREE.Object3D[] = [];
  for (const [x, z] of [[-0.2, 0.4], [0.2, 0.4], [-0.2, -0.4], [0.2, -0.4]] as const) {
    const p = new THREE.Group();
    p.position.set(x, 0.45, z);
    p.add(mk(new THREE.CylinderGeometry(0.07, 0.06, 0.45, 6), 0x3b271d, 0, -0.22, 0));
    g.add(p);
    legs.push(p);
  }
  const rig: BoarRig = { legs, phase: 0, last: new THREE.Vector3() };
  g.userData.rig = rig;
  return g;
}

function animWalk(o: THREE.Object3D, x: number, y: number, z: number, dt: number): number {
  const rig = o.userData.rig as { phase: number; last: THREE.Vector3 };
  const spd = dt > 0 ? Math.hypot(x - rig.last.x, z - rig.last.z) / dt : 0;
  rig.last.set(x, y, z);
  rig.phase += Math.min(spd, 8) * dt * 2.2;
  return Math.sin(rig.phase) * Math.min(1, spd / 3) * 0.8;
}

function armorColor(id: ItemId | null): number {
  if (!id) return 0x999999;
  return id.startsWith('iron') ? 0x9aa4ad : 0x7a4a24;
}

function updateBotMesh(o: THREE.Object3D, b: BotEntity, dt: number): void {
  o.position.set(b.pos.x, b.pos.y, b.pos.z);
  o.rotation.y = b.yaw;
  const rig = o.userData.rig as HumanRig;
  const s = animWalk(o, b.pos.x, b.pos.y, b.pos.z, dt);
  rig.legL.rotation.x = s;
  rig.legR.rotation.x = -s;
  rig.armL.rotation.x = -s * 0.8;
  rig.armR.rotation.x = s * 0.8;
  const hd = b.armor.head;
  const bd = b.armor.body;
  rig.helm.visible = !!hd;
  rig.chest.visible = !!bd;
  if (hd) (rig.helm.material as THREE.MeshLambertMaterial) = mat(armorColor(hd));
  if (bd) (rig.chest.material as THREE.MeshLambertMaterial) = mat(armorColor(bd));
}
function updateBoarMesh(o: THREE.Object3D, b: BoarEntity, dt: number): void {
  o.position.set(b.pos.x, b.pos.y, b.pos.z);
  o.rotation.y = b.yaw;
  const rig = o.userData.rig as BoarRig;
  const s = animWalk(o, b.pos.x, b.pos.y, b.pos.z, dt);
  rig.legs.forEach((l, i) => {
    l.rotation.x = i % 2 === 0 ? s : -s;
  });
}

// ───────────── Постройки (визуал) ─────────────
const GRADE_COLOR: Record<BuildGrade, number> = { wood: 0xb07840, stone: 0x8c8f94, iron: 0x5d6a78, mvk: 0x7a56c8 };

function pieceVisual(kind: BuildKind, rot: number, material: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const add = (sx: number, sy: number, sz: number, x: number, y: number, z: number): void => {
    const m = new THREE.Mesh(boxGeo(sx, sy, sz), material);
    m.position.set(x, y, z);
    g.add(m);
  };
  const f = EDGE[rot & 3] ?? EDGE[0]!;
  const alongX = f[0] === 0;
  const ox = f[0] * (G / 2 - 0.15);
  const oz = f[1] * (G / 2 - 0.15);
  switch (kind) {
    case 'foundation':
      add(G, 1.5, G, 0, -0.75, 0);
      break;
    case 'roof':
      add(G, 0.3, G, 0, H - 0.15, 0);
      break;
    case 'wall':
      add(alongX ? G : 0.3, H, alongX ? 0.3 : G, ox, H / 2, oz);
      break;
    case 'doorway': {
      const off = G / 2 - 0.45;
      if (alongX) {
        add(0.9, H, 0.3, -off, H / 2, oz);
        add(0.9, H, 0.3, off, H / 2, oz);
        add(1.2, 0.8, 0.3, 0, H - 0.4, oz);
      } else {
        add(0.3, H, 0.9, ox, H / 2, -off);
        add(0.3, H, 0.9, ox, H / 2, off);
        add(0.3, 0.8, 1.2, ox, H - 0.4, 0);
      }
      break;
    }
    case 'stairs': {
      const holder = new THREE.Group();
      holder.position.y = H / 2;
      holder.rotation.y = Math.atan2(f[0], f[1]);
      const ramp = new THREE.Mesh(boxGeo(G - 0.2, 0.25, G * Math.SQRT2), material);
      ramp.rotation.x = -Math.PI / 4;
      holder.add(ramp);
      g.add(holder);
      break;
    }
  }
  return g;
}

// ───────────── Динамические слои сцены ─────────────
const layer = {
  chunks: new THREE.Group(),
  nodes: new THREE.Group(),
  barrels: new THREE.Group(),
  crates: new THREE.Group(),
  pois: new THREE.Group(),
  bots: new THREE.Group(),
  boars: new THREE.Group(),
  carcasses: new THREE.Group(),
  bags: new THREE.Group(),
  pieces: new THREE.Group(),
  doors: new THREE.Group(),
  deploy: new THREE.Group(),
  proj: new THREE.Group(),
  fx: new THREE.Group(),
};
for (const k of Object.keys(layer) as (keyof typeof layer)[]) scene.add(layer[k]);

for (const p of world.pois) layer.pois.add(makePoiMesh(p));

const meshMaps = {
  nodes: new Map<number, THREE.Object3D>(),
  barrels: new Map<number, THREE.Object3D>(),
  crates: new Map<number, THREE.Object3D>(),
  bots: new Map<number, THREE.Object3D>(),
  boars: new Map<number, THREE.Object3D>(),
  carcasses: new Map<number, THREE.Object3D>(),
  bags: new Map<number, THREE.Object3D>(),
  pieces: new Map<number, THREE.Object3D>(),
  doors: new Map<number, THREE.Object3D>(),
  tcs: new Map<number, THREE.Object3D>(),
  furnaces: new Map<number, THREE.Object3D>(),
  storages: new Map<number, THREE.Object3D>(),
  proj: new Map<number, THREE.Object3D>(),
};

function stream<T extends { id: number }>(
  list: T[],
  map: Map<number, THREE.Object3D>,
  radius: number,
  live: (t: T) => boolean,
  pos: (t: T) => { x: number; z: number },
  make: (t: T) => THREE.Object3D,
  parent: THREE.Object3D,
): void {
  const px = player.pos.x;
  const pz = player.pos.z;
  for (const t of list) {
    const p = pos(t);
    const dx = p.x - px;
    const dz = p.z - pz;
    const has = map.get(t.id);
    const r = has ? radius * 1.2 : radius;
    if (dx * dx + dz * dz < r * r && live(t)) {
      if (!has) {
        const o = make(t);
        map.set(t.id, o);
        parent.add(o);
      }
    } else if (has) {
      parent.remove(has);
      map.delete(t.id);
    }
  }
}

function syncList<T extends { id: number }>(
  list: T[],
  map: Map<number, THREE.Object3D>,
  parent: THREE.Object3D,
  make: (t: T) => THREE.Object3D,
  update: (o: THREE.Object3D, t: T) => void,
): void {
  const seen = new Set<number>();
  for (const t of list) {
    seen.add(t.id);
    let o = map.get(t.id);
    if (!o) {
      o = make(t);
      map.set(t.id, o);
      parent.add(o);
    }
    update(o, t);
  }
  for (const [id, o] of map) {
    if (!seen.has(id)) {
      parent.remove(o);
      map.delete(id);
    }
  }
}

// ───────────── Террейн ─────────────
const CHUNK = 64;
const SEG = 32;
const VIEW_CH = 5;
const terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
const chunkMap = new Map<string, THREE.Mesh>();
const cWater = new THREE.Color(COLORS.WATER).multiplyScalar(0.75);
const cBeach = new THREE.Color(COLORS.BEACH);
const cRoad = new THREE.Color(COLORS.ROAD);
const tmpCol = new THREE.Color();

function readColor(v: unknown, out: THREE.Color): THREE.Color {
  if (typeof v === 'number') return out.setHex(v);
  if (v instanceof THREE.Color) return out.copy(v);
  if (Array.isArray(v)) {
    const m = Math.max(v[0], v[1], v[2]) > 1 ? 255 : 1;
    return out.setRGB(v[0] / m, v[1] / m, v[2] / m);
  }
  if (v && typeof v === 'object' && 'r' in v) {
    const o = v as { r: number; g: number; b: number };
    const m = Math.max(o.r, o.g, o.b) > 1 ? 255 : 1;
    return out.setRGB(o.r / m, o.g / m, o.b / m);
  }
  return out.setHex(0x5a8f3a);
}

function nearRoad(x: number, z: number): boolean {
  for (const r of world.roads) {
    const abx = r.b.x - r.a.x;
    const abz = r.b.z - r.a.z;
    const l2 = abx * abx + abz * abz || 1;
    const t = clamp(((x - r.a.x) * abx + (z - r.a.z) * abz) / l2, 0, 1);
    const dx = x - (r.a.x + abx * t);
    const dz = z - (r.a.z + abz * t);
    const hw = r.width / 2;
    if (dx * dx + dz * dz <= hw * hw) return true;
  }
  return false;
}

function terrainColorAt(x: number, z: number, h: number, out: THREE.Color): THREE.Color {
  if (h <= WATER_LEVEL) {
    const depth = clamp(-h / 25, 0, 1);
    return out.copy(cBeach).multiplyScalar(0.55).lerp(cWater, 0.5 + depth * 0.5);
  }
  if (h < BEACH_MAX) return out.copy(cBeach);
  if (nearRoad(x, z)) return out.copy(cRoad);
  return readColor(getTerrainColor(x, z), out);
}

function buildChunk(cx: number, cz: number): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(CHUNK, CHUNK, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const ox = cx * CHUNK + CHUNK / 2;
  const oz = cz * CHUNK + CHUNK / 2;
  for (let i = 0; i < pos.count; i++) {
    const x = ox + pos.getX(i);
    const z = oz + pos.getZ(i);
    const h = getHeight(x, z);
    pos.setXYZ(i, x, h, z);
    terrainColorAt(x, z, h, tmpCol);
    col[i * 3] = tmpCol.r;
    col[i * 3 + 1] = tmpCol.g;
    col[i * 3 + 2] = tmpCol.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return new THREE.Mesh(geo, terrainMat);
}

let chunkBudget = 0;
function updateChunks(): void {
  const pcx = Math.floor(player.pos.x / CHUNK);
  const pcz = Math.floor(player.pos.z / CHUNK);
  chunkBudget = 3;
  const wanted: [number, number, number][] = [];
  for (let dx = -VIEW_CH; dx <= VIEW_CH; dx++) {
    for (let dz = -VIEW_CH; dz <= VIEW_CH; dz++) {
      const cx = pcx + dx;
      const cz = pcz + dz;
      if (Math.abs(cx * CHUNK + CHUNK / 2) > MAP_HALF + CHUNK || Math.abs(cz * CHUNK + CHUNK / 2) > MAP_HALF + CHUNK) continue;
      wanted.push([cx, cz, dx * dx + dz * dz]);
    }
  }
  wanted.sort((a, b) => a[2] - b[2]);
  for (const [cx, cz] of wanted) {
    const k = `${cx},${cz}`;
    if (chunkMap.has(k)) continue;
    if (chunkBudget-- <= 0) break;
    const m = buildChunk(cx, cz);
    chunkMap.set(k, m);
    layer.chunks.add(m);
  }
  for (const [k, m] of chunkMap) {
    const [sx, sz] = k.split(',').map(Number) as [number, number];
    if (Math.abs(sx - pcx) > VIEW_CH + 2 || Math.abs(sz - pcz) > VIEW_CH + 2) {
      layer.chunks.remove(m);
      m.geometry.dispose();
      chunkMap.delete(k);
    }
  }
}

const water = new THREE.Mesh(
  new THREE.PlaneGeometry(2600, 2600).rotateX(-Math.PI / 2),
  new THREE.MeshLambertMaterial({ color: COLORS.WATER, transparent: true, opacity: 0.8 }),
);
water.position.y = WATER_LEVEL;
scene.add(water);

// ───────────── Оружие в руках (вид от первого лица) ─────────────
const heldRoot = new THREE.Group();
camera.add(heldRoot);
const heldCache = new Map<string, THREE.Group>();
function makeHeld(id: ItemId | null): THREE.Group {
  const key = id ?? 'hand';
  const cached = heldCache.get(key);
  if (cached) return cached;
  const g = new THREE.Group();
  const cyl = (r: number, l: number, col: number, x: number, y: number, z: number, rx = 0): THREE.Mesh => {
    const m = mk(new THREE.CylinderGeometry(r, r, l, 8), col, x, y, z);
    m.rotation.x = rx;
    return m;
  };
  switch (id) {
    case 'stone_axe':
    case 'iron_axe':
      g.add(cyl(0.025, 0.6, 0x5a3a1e, 0, 0.1, 0));
      g.add(mk(boxGeo(0.28, 0.12, 0.05), id === 'iron_axe' ? 0x9aa4ad : 0x8d9096, 0.1, 0.32, 0));
      break;
    case 'stone_pickaxe':
    case 'iron_pickaxe':
      g.add(cyl(0.025, 0.6, 0x5a3a1e, 0, 0.1, 0));
      g.add(mk(boxGeo(0.45, 0.07, 0.05), id === 'iron_pickaxe' ? 0x9aa4ad : 0x8d9096, 0, 0.4, 0));
      break;
    case 'mallet':
      g.add(cyl(0.025, 0.55, 0x5a3a1e, 0, 0.1, 0));
      g.add(mk(boxGeo(0.22, 0.14, 0.14), 0x6b4423, 0, 0.4, 0));
      break;
    case 'bow': {
      const arc = mk(new THREE.TorusGeometry(0.35, 0.025, 6, 16, Math.PI), 0x7a4e24, 0, 0.1, 0);
      g.add(arc);
      break;
    }
    case 'revolver':
      g.add(mk(boxGeo(0.06, 0.1, 0.3), 0x333338, 0, 0, 0));
      g.add(mk(boxGeo(0.05, 0.14, 0.07), 0x5a3a1e, 0, -0.1, 0.1));
      break;
    case 'ak':
      g.add(mk(boxGeo(0.07, 0.1, 0.8), 0x2b2b30, 0, 0, 0));
      g.add(mk(boxGeo(0.06, 0.2, 0.1), 0x5a3a1e, 0, -0.14, 0.05));
      break;
    case 'rifle':
      g.add(mk(boxGeo(0.06, 0.08, 1.0), 0x3a2f24, 0, 0, 0));
      break;
    case 'launcher': {
      const t = cyl(0.08, 0.9, 0x4b5a3a, 0, 0, 0, Math.PI / 2);
      g.add(t);
      break;
    }
    default:
      g.add(mk(gRockSm, id ? 0x8d9096 : 0xe0b48f, 0, 0, 0)).scale.setScalar(0.18);
  }
  g.position.set(0.32, -0.3, -0.55);
    if (id === 'stone_axe' || id === 'iron_axe' || id === 'bow' || id === 'revolver' || id === 'ak' || id === 'rifle') {
    g.clear();
    const box = (w: number, h: number, d: number, col: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: col }));
      m.position.set(x, y, z);
      m.rotation.set(rx, ry, rz);
      g.add(m);
    };
    if (id === 'stone_axe' || id === 'iron_axe') {
      const head = id === 'iron_axe' ? 0x8f98a3 : 0x7a7670;
      box(0.045, 0.56, 0.055, 0x6f4a2b, 0, 0.16, 0, 0.08, 0, 0);
      box(0.055, 0.07, 0.07, 0x3b2c20, 0, 0.39, 0);
      box(0.04, 0.12, 0.16, head, 0, 0.4, 0.07);
      box(0.024, 0.15, 0.07, id === 'iron_axe' ? 0xbec6cf : 0x97928b, 0, 0.4, 0.16, 0.12, 0, 0);
    } else if (id === 'bow') {
      box(0.032, 0.36, 0.04, 0x764f2d, 0, 0.18, 0);
      box(0.028, 0.36, 0.034, 0x865b35, 0, 0.5, -0.07, -0.38, 0, 0);
      box(0.028, 0.36, 0.034, 0x865b35, 0, -0.14, -0.07, 0.38, 0, 0);
      box(0.008, 0.88, 0.008, 0xd8d2c2, 0, 0.18, -0.15);
      box(0.012, 0.012, 0.62, 0x9b7444, 0.02, 0.2, 0.08);
    } else if (id === 'revolver') {
      box(0.042, 0.14, 0.06, 0x5c3b22, 0, 0.06, -0.06, 0.24, 0, 0);
      box(0.052, 0.075, 0.17, 0x34383e, 0, 0.15, 0.02);
      box(0.072, 0.072, 0.075, 0x555b64, 0, 0.15, 0.03);
      box(0.032, 0.036, 0.22, 0x26292e, 0, 0.165, 0.19);
      box(0.012, 0.022, 0.016, 0xd99b38, 0, 0.192, 0.28);
    } else if (id === 'ak') {
      box(0.048, 0.11, 0.24, 0x7b4926, 0, 0.11, -0.22, -0.08, 0, 0);
      box(0.04, 0.12, 0.055, 0x6a3d20, 0, 0.06, -0.06, 0.22, 0, 0);
      box(0.058, 0.08, 0.32, 0x2b2f36, 0, 0.15, 0.05);
      box(0.052, 0.062, 0.2, 0x8a532c, 0, 0.142, 0.27);
      box(0.044, 0.21, 0.068, 0x9c4e24, 0, 0.02, 0.13, 0.26, 0, 0);
      box(0.024, 0.024, 0.26, 0x1f2227, 0, 0.16, 0.46);
      box(0.022, 0.02, 0.17, 0x353a42, 0, 0.188, 0.38);
      box(0.014, 0.032, 0.018, 0x1f2227, 0, 0.192, 0.56);
    } else if (id === 'rifle') {
      box(0.048, 0.11, 0.28, 0x664329, 0, 0.11, -0.22, -0.04, 0, 0);
      box(0.056, 0.072, 0.44, 0x734c30, 0, 0.142, 0.12);
      box(0.05, 0.065, 0.22, 0x2b2f36, 0, 0.165, 0.04);
      box(0.026, 0.026, 0.36, 0x1f2227, 0, 0.17, 0.5);
      box(0.044, 0.044, 0.24, 0x1c1f24, 0, 0.228, 0.07);
      box(0.02, 0.03, 0.02, 0x383d45, 0, 0.198, 0.01);
      box(0.02, 0.03, 0.02, 0x383d45, 0, 0.198, 0.13);
    }
  }

    g.rotation.y = id === 'stone_axe' || id === 'iron_axe' ? -Math.PI / 2 : -0.15;
  heldCache.set(key, g);
  return g;
}
let heldCur: THREE.Group | null = null;
let swing = 0;
function updateHeld(dt: number): void {
  const s = getSelectedStack(player.inventory);
  const g = makeHeld(s ? s.id : null);
  if (g !== heldCur) {
    if (heldCur) heldRoot.remove(heldCur);
    heldRoot.add(g);
    heldCur = g;
  }
  swing = Math.max(0, swing - dt * 4);
  heldRoot.rotation.x = -swing * 0.9;
}

// ───────────── Состояние и вспомогательное ─────────────
const ctl = {
  sprint: false,
  fly: false,
  vy: 0,
  joy: { x: 0, y: 0 },
  keys: new Set<string>(),
  attackHeld: false,
  jump: false,
};
let atkCd = 0;
let splintCd = 0;
let launcherReload = 0;
let launcherCheck = 0;
let lastSelId = '';
let hurtT = 0;
let lastHp = player.hp;
let hitT = 0;
const nodeRespawn = new Map<number, number>();
const barrelRespawn = new Map<number, number>();
const barrelMax = new Map<number, number>();
for (const b of world.barrels) barrelMax.set(b.id, b.hp);

const fxList: { obj: THREE.Object3D; life: number; max: number; grow: boolean }[] = [];
function addExplosionFx(p: Vec3): void {
  const m = new THREE.Mesh(gSphere, new THREE.MeshBasicMaterial({ color: 0xff8a2a, transparent: true, opacity: 0.8 }));
  m.position.set(p.x, p.y, p.z);
  layer.fx.add(m);
  fxList.push({ obj: m, life: 0.5, max: 0.5, grow: true });
}
function addTracer(o: THREE.Vector3, d: THREE.Vector3, len: number): void {
  const a = o.clone().addScaledVector(d, 1.0);
  const b = o.clone().addScaledVector(d, len);
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([a, b]),
    new THREE.LineBasicMaterial({ color: 0xffe9a0, transparent: true, opacity: 0.8 }),
  );
  layer.fx.add(line);
  fxList.push({ obj: line, life: 0.06, max: 0.06, grow: false });
}
function updateFx(dt: number): void {
  for (let i = fxList.length - 1; i >= 0; i--) {
    const f = fxList[i]!;
    f.life -= dt;
    const k = 1 - f.life / f.max;
    if (f.grow) f.obj.scale.setScalar(0.5 + k * EXPL_R);
    const m = (f.obj as THREE.Mesh).material as THREE.Material;
    m.opacity = Math.max(0, 0.8 * (1 - k));
    if (f.life <= 0) {
      layer.fx.remove(f.obj);
      if (!f.grow) (f.obj as THREE.Line).geometry.dispose();
      fxList.splice(i, 1);
    }
  }
}
const EXPL_R = 3.8;

// ───────────── UI ─────────────
const styleEl = document.createElement('style');
styleEl.textContent = `
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
html,body{margin:0;position:fixed;inset:0;width:100%;height:100%;overflow:hidden;background:#000;overscroll-behavior:none;touch-action:none;font-family:-apple-system,system-ui,sans-serif;color:#fff}
#game{position:fixed;inset:0;width:100%;height:100%;display:block;touch-action:none}
#ui{position:fixed;inset:0;pointer-events:none;z-index:5;font-size:13px}
#ui .pb{pointer-events:auto;touch-action:none}
#zoneL,#zoneR{position:absolute;top:0;bottom:0}
#zoneL{left:0;width:45%}#zoneR{right:0;width:55%}
#joy{position:absolute;width:112px;height:112px;margin:-56px 0 0 -56px;border-radius:50%;border:2px solid #fff6;background:#ffffff18;display:none}
#knob{position:absolute;left:36px;top:36px;width:40px;height:40px;border-radius:50%;background:#fffa}
#cross{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px;border:2px solid #fff9;border-radius:50%}
#hitm{position:absolute;left:50%;top:50%;width:26px;height:26px;margin:-13px;border:3px solid #f44;border-radius:50%;opacity:0}
#hurt{position:absolute;inset:0;background:radial-gradient(transparent 40%,#f00a);opacity:0}
#hpw{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(10px + env(safe-area-inset-top));width:150px;height:18px;background:#0008;border-radius:9px;overflow:hidden}
#hpf{height:100%;background:#d33;width:100%}#hpt{position:absolute;inset:0;text-align:center;line-height:18px;font-size:12px}
#clock{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(34px + env(safe-area-inset-top));background:#0007;padding:2px 8px;border-radius:8px}
#chatlog{position:absolute;left:calc(10px + env(safe-area-inset-left));top:calc(64px + env(safe-area-inset-top));max-width:60%;text-shadow:0 1px 2px #000}
#toast{position:absolute;left:50%;top:22%;transform:translateX(-50%);background:#000a;padding:6px 14px;border-radius:12px;opacity:0;transition:opacity .25s;white-space:nowrap}
button{font:inherit;color:#fff;background:#222c;border:1px solid #fff5;border-radius:10px;padding:8px 12px}
button:active{background:#555c}
#menu{position:absolute;right:calc(10px + env(safe-area-inset-right));top:calc(10px + env(safe-area-inset-top));display:flex;flex-direction:column;gap:6px}
#bSprint{position:absolute;left:calc(16px + env(safe-area-inset-left));bottom:calc(86px + env(safe-area-inset-bottom))}
#bSprint.on{background:#2a8a3acc}
#bAttack{position:absolute;right:calc(20px + env(safe-area-inset-right));bottom:calc(96px + env(safe-area-inset-bottom));width:84px;height:84px;border-radius:50%;background:#c33a;font-size:15px}
#bUse{position:absolute;right:calc(112px + env(safe-area-inset-right));bottom:calc(150px + env(safe-area-inset-bottom));width:56px;height:56px;border-radius:50%}
#bJump{position:absolute;right:calc(24px + env(safe-area-inset-right));bottom:calc(192px + env(safe-area-inset-bottom));width:52px;height:52px;border-radius:50%}
#hotbar{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(8px + env(safe-area-inset-bottom));display:flex;gap:4px}
.slot{position:relative;width:48px;height:48px;background:#000a;border:2px solid #fff4;border-radius:8px;font-size:9px;text-align:center;overflow:hidden;pointer-events:auto;touch-action:none}
.slot b{display:block;padding-top:8px;font-weight:600;line-height:1.1}
.slot i{position:absolute;right:3px;bottom:1px;font-style:normal;font-size:10px;color:#ffd}
.slot.sel{border-color:#ffd23a;background:#554a1aaa}
.drawer{position:absolute;top:0;bottom:0;width:min(86vw,370px);background:#101820ee;padding:12px;overflow:auto;transition:transform .2s;pointer-events:auto}
#dBag{left:0;transform:translateX(-105%)}#dMap{right:0;transform:translateX(105%)}
.drawer.open{transform:none}
.grid{display:grid;grid-template-columns:repeat(5,48px);gap:4px;margin:8px 0}
.row{display:flex;gap:4px;margin:6px 0}
#craft button{display:block;width:100%;margin:3px 0;text-align:left;font-size:12px}
#craft button:disabled{opacity:.4}
#mapc{width:100%;background:#000;border-radius:8px}
#panel{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:#101820ee;padding:12px;border-radius:14px;display:none;pointer-events:auto;max-width:94vw}
#bar{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(64px + env(safe-area-inset-bottom));display:none;gap:5px;flex-wrap:wrap;justify-content:center;max-width:92vw}
#chatrow{position:absolute;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top));display:none;gap:6px;z-index:9}
#chatrow input{flex:1;font-size:16px;padding:8px;border-radius:8px;border:1px solid #fff5;background:#000c;color:#fff;-webkit-user-select:text;user-select:text}
#dead{position:absolute;inset:0;background:#400c;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;font-size:22px;pointer-events:auto}
#zoneL,#zoneR{z-index:1}
#menu,#bar,#bSprint,#bAttack,#bUse,#bJump,#hotbar{z-index:10}
#menu{flex-direction:row;flex-wrap:wrap;justify-content:flex-end;max-width:62vw}
#ui #menu button{padding:6px 9px;font-size:12px;touch-action:manipulation}
#chatrow,#dead{z-index:20}
#chatrow input,#dead button{touch-action:manipulation}
.drawer,#panel{z-index:30;touch-action:pan-y;-webkit-overflow-scrolling:touch}
`;
document.head.appendChild(styleEl);
let vpMeta = document.querySelector('meta[name=viewport]');
if (!vpMeta) {
  vpMeta = document.createElement('meta');
  vpMeta.setAttribute('name', 'viewport');
  document.head.appendChild(vpMeta);
}
vpMeta.setAttribute('content', 'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover');
for (const ev of ['gesturestart', 'gesturechange', 'contextmenu'] as const) {
  document.addEventListener(ev, (e) => e.preventDefault());
}
document.addEventListener('touchmove', (e) => {
  if (!(e.target instanceof HTMLElement && e.target.closest('.drawer,#panel'))) e.preventDefault();
}, { passive: false });

const ui = document.createElement('div');
ui.id = 'ui';
ui.innerHTML = `
<div id="zoneL" class="pb"></div><div id="zoneR" class="pb"></div>
<div id="joy"><i id="knob"></i></div>
<div id="cross"></div><div id="hitm"></div><div id="hurt"></div>
<div id="hpw"><div id="hpf"></div><span id="hpt"></span></div>
<div id="clock"></div><div id="chatlog"></div><div id="toast"></div>
<div id="menu"><button class="pb" id="bBag">Рюкзак</button><button class="pb" id="bMap">Карта</button><button class="pb" id="bChat">Чат</button><button class="pb" id="bBuild">Стройка</button></div>
<button class="pb" id="bSprint">Спринт: выкл</button>
<button class="pb" id="bAttack">Удар</button><button class="pb" id="bUse">E</button><button class="pb" id="bJump">↑</button>
<div id="bar"><button class="pb" id="bKind"></button><button class="pb" id="bRot">Поворот</button><button class="pb" id="bLvU">Этаж ▲</button><button class="pb" id="bLvD">Этаж ▼</button><button class="pb" id="bPlace">Поставить</button><button class="pb" id="bUpg">Улучшить</button></div>
<div id="hotbar"></div>
<div id="dBag" class="drawer"><h3>Рюкзак</h3><div class="row" id="armorRow"></div><div class="grid" id="bpGrid"></div><button id="bDrop">Выбросить выбранное</button><h3>Крафт</h3><div id="craft"></div></div>
<div id="dMap" class="drawer"><h3>Карта</h3><canvas id="mapc" width="320" height="320"></canvas></div>
<div id="panel"><h3 id="pTitle"></h3><div class="grid" id="pGrid"></div><div id="pInfo"></div><button id="pFur">Вкл/Выкл</button> <button id="pClose">Закрыть</button></div>
<div id="chatrow"><input id="chatIn" maxlength="120" placeholder="Сообщение или /команда"><button id="chatSend">→</button></div>
<div id="dead"><div>Вы погибли</div><button id="bResp">Возродиться</button></div>`;
document.body.appendChild(ui);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

let toastT = 0;
function toast(t: string): void {
  const el = $('toast');
  el.textContent = t;
  el.style.opacity = '1';
  toastT = 2.2;
}
function toastResult(r: unknown): void {
  if (r && typeof r === 'object') {
    const o = r as { msg?: string; error?: string; message?: string };
    const t = o.msg ?? o.error ?? o.message;
    if (t) toast(t);
  }
}
function hitMarker(): void {
  hitT = 0.15;
}

// Слоты
let uiSel: SlotRef | null = null;
let bagOpen = false;
let mapOpen = false;
let panelState: { area: 'tc' | 'storage' | 'furnace' | 'bag'; id: number } | null = null;

function refStack(ref: SlotRef): ItemStack | null {
  const inv = player.inventory;
  if (ref.area === 'hotbar') return inv.hotbar[ref.index] ?? null;
  if (ref.area === 'backpack') return inv.backpack[ref.index] ?? null;
  if (ref.area === 'armor') {
    const id = inv.armor[ref.index === 0 ? 'head' : 'body'];
    return id ? { id, count: 1 } : null;
  }
  return containerContents(world, ref.area, ref.containerId)?.[ref.index] ?? null;
}
function sameRef(a: SlotRef | null, b: SlotRef): boolean {
  return !!a && a.area === b.area && a.index === b.index && a.containerId === b.containerId;
}
function mkSlot(ref: SlotRef): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'slot';
  el.innerHTML = '<b></b><i></i>';
  el.addEventListener('click', () => onSlotTap(ref));
  (el as unknown as { _ref: SlotRef })._ref = ref;
  return el;
}
function paintSlot(el: HTMLElement, ref: SlotRef): void {
  const s = refStack(ref);
  (el.firstElementChild as HTMLElement).textContent = s ? nameRu(s.id) : '';
  (el.lastElementChild as HTMLElement).textContent = s && s.count > 1 ? `x${s.count}` : '';
  const sel = ref.area === 'hotbar' && !bagOpen ? player.inventory.selected === ref.index : sameRef(uiSel, ref);
  el.classList.toggle('sel', sel);
}
function invTargetFor(s: ItemStack): SlotRef | null {
  const inv = player.inventory;
  for (const area of ['hotbar', 'backpack'] as const) {
    const arr = inv[area];
    for (let i = 0; i < arr.length; i++) if (arr[i] && canMerge(arr[i]!, s)) return { area, index: i };
  }
  for (const area of ['hotbar', 'backpack'] as const) {
    const arr = inv[area];
    for (let i = 0; i < arr.length; i++) if (!arr[i]) return { area, index: i };
  }
  return null;
}
function containerTargetFor(s: ItemStack): SlotRef | null {
  if (!panelState) return null;
  const { area, id } = panelState;
  if (area === 'furnace') return { area, index: s.id === FURNACE.FUEL_ITEM ? 1 : 0, containerId: id };
  const arr = containerContents(world, area, id);
  if (!arr) return null;
  for (let i = 0; i < arr.length; i++) if (arr[i] && canMerge(arr[i]!, s)) return { area, index: i, containerId: id };
  for (let i = 0; i < arr.length; i++) if (!arr[i]) return { area, index: i, containerId: id };
  return area === 'bag' ? { area, index: arr.length, containerId: id } : null;
}
function onSlotTap(ref: SlotRef): void {
  if (!player.alive) return;
  if (panelState) {
    const s = refStack(ref);
    if (!s) return;
    const inContainer = ref.area !== 'hotbar' && ref.area !== 'backpack' && ref.area !== 'armor';
    const to = inContainer || ref.area === 'armor' ? invTargetFor(s) : containerTargetFor(s);
    if (to) toastResult(moveItem(world, player, ref, to));
    return;
  }
  if (bagOpen || ref.area === 'armor') {
    if (!uiSel) {
      if (refStack(ref)) uiSel = ref;
    } else {
      if (!sameRef(uiSel, ref)) toastResult(moveItem(world, player, uiSel, ref));
      uiSel = null;
    }
  } else if (ref.area === 'hotbar') {
    selectSlot(player.inventory, ref.index);
  }
}

const hotbarEls: HTMLDivElement[] = [];
for (let i = 0; i < player.inventory.hotbar.length; i++) {
  const el = mkSlot({ area: 'hotbar', index: i });
  hotbarEls.push(el);
  $('hotbar').appendChild(el);
}
const backpackEls: HTMLDivElement[] = [];
for (let i = 0; i < player.inventory.backpack.length; i++) {
  const el = mkSlot({ area: 'backpack', index: i });
  backpackEls.push(el);
  $('bpGrid').appendChild(el);
}
const armorEls: HTMLDivElement[] = [];
for (let i = 0; i < 2; i++) {
  const el = mkSlot({ area: 'armor', index: i });
  armorEls.push(el);
  const w = document.createElement('div');
  w.innerHTML = `<div style="font-size:11px">${i === 0 ? 'Шлем (head)' : 'Нагрудник (body)'}</div>`;
  w.appendChild(el);
  $('armorRow').appendChild(w);
}
let panelEls: HTMLDivElement[] = [];

function setHtml(el: HTMLElement, html: string): void {
  if (el.dataset.h !== html) {
    el.dataset.h = html;
    el.innerHTML = html;
  }
}
const costText = (c: Cost): string =>
  (Object.keys(c) as ItemId[]).map((k) => `${nameRu(k)} ${c[k]}`).join(', ');
function updateCraft(): void {
  let h = '';
  for (const r of CRAFT_RECIPES) {
    h += `<button data-c="${r.result}" ${hasCost(player.inventory, r.cost) ? '' : 'disabled'}>${nameRu(r.result)}${r.resultCount > 1 ? ' x' + r.resultCount : ''} — ${costText(r.cost)}</button>`;
  }
  for (const r of LEARN_RECIPES) {
    if (player.learned?.includes(r.item)) {
      h += `<button data-c="${r.item}" ${hasCost(player.inventory, r.craftCost) ? '' : 'disabled'}>${nameRu(r.item)} — ${costText(r.craftCost)}</button>`;
    } else {
      h += `<button data-l="${r.item}" ${countItem(player.inventory, 'scrap') >= r.scrapCost ? '' : 'disabled'}>Изучить: ${nameRu(r.item)} (${r.scrapCost} лома)</button>`;
    }
  }
  setHtml($('craft'), h);
}
$('craft').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (b.dataset.c) toastResult(craftItem(world, player, b.dataset.c as ItemId));
  else if (b.dataset.l) toastResult(learnItem(player, b.dataset.l as ItemId));
  updateCraft();
});
$('bDrop').addEventListener('click', () => {
  const ref = uiSel ?? { area: 'hotbar' as const, index: player.inventory.selected };
  toastResult(dropFromSlot(world, player, ref));
  uiSel = null;
});

// Панель контейнера
function openPanel(area: 'tc' | 'storage' | 'furnace' | 'bag', id: number): void {
  panelState = { area, id };
  const n = area === 'furnace' ? 3 : (containerContents(world, area, id)?.length ?? 0) + (area === 'bag' ? 1 : 0);
  const grid = $('pGrid');
  grid.innerHTML = '';
  panelEls = [];
  for (let i = 0; i < n; i++) {
    const el = mkSlot({ area, index: i, containerId: id });
    panelEls.push(el);
    grid.appendChild(el);
  }
  $('pTitle').textContent = area === 'tc' ? 'Шкаф' : area === 'storage' ? 'Ящик' : area === 'furnace' ? 'Печь (вход / топливо / выход)' : 'Мешок';
  $('pFur').style.display = area === 'furnace' ? 'inline-block' : 'none';
  $('panel').style.display = 'block';
  setBag(true);
}
function closePanel(): void {
  panelState = null;
  $('panel').style.display = 'none';
}
$('pClose').addEventListener('click', closePanel);
$('pFur').addEventListener('click', () => {
  if (!panelState) return;
  const f = world.furnaces.find((x) => x.id === panelState!.id);
  if (f) f.on = !f.on;
});
function updatePanel(): void {
  if (!panelState) return;
  const { area, id } = panelState;
  const pos = area === 'tc' ? world.tcs.find((t) => t.id === id)?.pos
    : area === 'storage' ? world.storages.find((t) => t.id === id)?.pos
    : area === 'furnace' ? world.furnaces.find((t) => t.id === id)?.pos
    : world.bags.find((t) => t.id === id)?.pos;
  if (!pos || Math.hypot(pos.x - player.pos.x, pos.z - player.pos.z) > 10) {
    closePanel();
    return;
  }
  if (area === 'bag') {
    const n = (containerContents(world, 'bag', id)?.length ?? 0) + 1;
    if (n !== panelEls.length) openPanel(area, id);
  }
  panelEls.forEach((el) => paintSlot(el, (el as unknown as { _ref: SlotRef })._ref));
  if (area === 'furnace') {
    const f = world.furnaces.find((x) => x.id === id);
    if (f) $('pInfo').textContent = `${f.on ? 'Горит' : 'Выключена'} · топливо ${f.burnLeft.toFixed(0)} · ${(f.progress).toFixed(1)} с`;
  }
}

function setBag(v: boolean): void {
  bagOpen = v;
  $('dBag').classList.toggle('open', v);
  if (v) updateCraft();
  if (!v) {
    uiSel = null;
    closePanel();
  }
}
function setMap(v: boolean): void {
  mapOpen = v;
  $('dMap').classList.toggle('open', v);
}
$('bBag').addEventListener('click', () => setBag(!bagOpen));
$('bMap').addEventListener('click', () => setMap(!mapOpen));

// Карта
const mapBase = document.createElement('canvas');
mapBase.width = 256;
mapBase.height = 256;
(() => {
  const c = mapBase.getContext('2d')!;
  const img = c.createImageData(256, 256);
  for (let j = 0; j < 256; j++) {
    for (let i = 0; i < 256; i++) {
      const x = (i / 256) * WORLD.SIZE - MAP_HALF;
      const z = (j / 256) * WORLD.SIZE - MAP_HALF;
      const h = getHeight(x, z);
      let r = 42, g = 111, b = 181;
      if (h > WATER_LEVEL) {
        if (h < BEACH_MAX) [r, g, b] = [242, 227, 160];
        else {
          const k = clamp(h / 60, 0, 1);
          [r, g, b] = [70 + k * 70, 130 - k * 30, 60 + k * 40];
        }
      }
      const o = (j * 256 + i) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = 255;
    }
  }
  c.putImageData(img, 0, 0);
})();
function drawMap(): void {
  const cv = $<HTMLCanvasElement>('mapc');
  const c = cv.getContext('2d')!;
  const W = cv.width;
  const S = W / WORLD.SIZE;
  const mx = (x: number): number => (x + MAP_HALF) * S;
  c.drawImage(mapBase, 0, 0, W, W);
  c.strokeStyle = '#c68642';
  c.lineWidth = 2;
  for (const r of world.roads) {
    c.beginPath();
    c.moveTo(mx(r.a.x), mx(r.a.z));
    c.lineTo(mx(r.b.x), mx(r.b.z));
    c.stroke();
  }
  c.fillStyle = '#fff';
  c.font = '11px sans-serif';
  for (const p of world.pois) {
    c.fillRect(mx(p.pos.x) - 3, mx(p.pos.z) - 3, 6, 6);
    c.strokeStyle = '#000';
    c.lineWidth = 3;
    c.strokeText(p.name, mx(p.pos.x) + 5, mx(p.pos.z) - 4);
    c.fillText(p.name, mx(p.pos.x) + 5, mx(p.pos.z) - 4);
  }
  c.save();
  c.translate(mx(player.pos.x), mx(player.pos.z));
  c.rotate(Math.atan2(-Math.cos(player.yaw), -Math.sin(player.yaw)));
  c.fillStyle = '#f33';
  c.beginPath();
  c.moveTo(9, 0);
  c.lineTo(-6, -5);
  c.lineTo(-6, 5);
  c.fill();
  c.restore();
}

// Чат и команды
const chatMsgs: ChatMessage[] = [];
let chatShowT = 0;
let chatOpen = false;
function setChat(v: boolean): void {
  chatOpen = v;
  $('chatrow').style.display = v ? 'flex' : 'none';
  if (v) $<HTMLInputElement>('chatIn').focus();
  else $<HTMLInputElement>('chatIn').blur();
}
$('bChat').addEventListener('click', () => setChat(!chatOpen));

function findNamed(name: string): BotEntity | null {
  const n = name.toLowerCase();
  return world.bots.find((b) => b.name.toLowerCase() === n) ?? null;
}
function runCommand(line: string): string {
  const [c0, ...args] = line.trim().slice(1).split(/\s+/);
  const cmd = (c0 ?? '').toLowerCase();
  if (cmd === 'admin') {
    if ((ADMIN_KEYS as readonly string[]).includes(args[0] ?? '')) {
      player.isAdmin = true;
      return 'Права администратора выданы';
    }
    return 'Неверный ключ';
  }
  if (!player.isAdmin) return 'Нужны права: /admin <ключ>';
  switch (cmd) {
    case 'tp': {
      const nums = args.map(Number);
      if (args.length >= 2 && nums.every((v) => Number.isFinite(v))) {
        const x = nums[0]!;
        const z = nums.length >= 3 ? nums[2]! : nums[1]!;
        player.pos.x = clamp(x, -MAP_HALF + 2, MAP_HALF - 2);
        player.pos.z = clamp(z, -MAP_HALF + 2, MAP_HALF - 2);
        player.pos.y = nums.length >= 3 ? nums[1]! : groundAt(player.pos.x, player.pos.z, 1e9) + 0.1;
        ctl.vy = 0;
        return 'Телепорт';
      }
      const b = findNamed(args.join(' '));
      if (!b) return 'Цель не найдена. /tp x z | /tp x y z | /tp <имя>';
      player.pos = { x: b.pos.x + 1.5, y: b.pos.y + 0.1, z: b.pos.z };
      ctl.vy = 0;
      return `Телепорт к ${b.name}`;
    }
    case 'tphere': {
      const b = findNamed(args.join(' '));
      if (!b) return 'Цель не найдена';
      b.pos = { x: player.pos.x + 1.5, y: player.pos.y, z: player.pos.z };
      return `${b.name} телепортирован к вам`;
    }
    case 'give': {
      const q = (args[0] ?? '').toLowerCase();
      const ids = Object.keys(STACK_SIZE) as ItemId[];
      const id = ids.find((i) => i === q) ?? ids.find((i) => nameRu(i).toLowerCase() === q);
      if (!id) return 'Предмет не найден';
      const n = Math.max(1, Math.floor(Number(args[1] ?? 1)) || 1);
      return giveItem(world, player, id, n).msg ?? 'Готово';
    }
    case 'fly':
      ctl.fly = !ctl.fly;
      ctl.vy = 0;
      return ctl.fly ? 'Полёт включён' : 'Полёт выключен';
    default:
      return 'Неизвестная команда';
  }
}
function sendChat(): void {
  const inp = $<HTMLInputElement>('chatIn');
  const text = inp.value.trim();
  inp.value = '';
  if (!text) {
    setChat(false);
    return;
  }
  if (isCommandLine(text)) {
    toast(runCommand(text));
  } else {
    chatMsgs.push({ id: world.nextId++, from: player.name, text, time: world.time });
    if (chatMsgs.length > 50) chatMsgs.shift();
    chatShowT = 10;
  }
  setChat(false);
}
$('chatSend').addEventListener('click', sendChat);
$('chatIn').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
  e.stopPropagation();
});
$('chatIn').addEventListener('keyup', (e) => e.stopPropagation());

// ───────────── Ввод ─────────────
let joyId = -1;
let joyOx = 0;
let joyOy = 0;
const zoneL = $('zoneL');
zoneL.addEventListener('pointerdown', (e) => {
  if (joyId !== -1) return;
  joyId = e.pointerId;
  zoneL.setPointerCapture(e.pointerId);
  joyOx = e.clientX;
  joyOy = e.clientY;
  const j = $('joy');
  j.style.display = 'block';
  j.style.left = `${joyOx}px`;
  j.style.top = `${joyOy}px`;
});
zoneL.addEventListener('pointermove', (e) => {
  if (e.pointerId !== joyId) return;
  const max = 56;
  let dx = e.clientX - joyOx;
  let dy = e.clientY - joyOy;
  const l = Math.hypot(dx, dy);
  if (l > max) {
    dx = (dx / l) * max;
    dy = (dy / l) * max;
  }
  ctl.joy.x = dx / max;
  ctl.joy.y = -dy / max;
  const k = $('knob');
  k.style.transform = `translate(${dx}px,${dy}px)`;
});
const joyEnd = (e: PointerEvent): void => {
  if (e.pointerId !== joyId) return;
  joyId = -1;
  ctl.joy.x = 0;
  ctl.joy.y = 0;
  $('joy').style.display = 'none';
  $('knob').style.transform = '';
};
zoneL.addEventListener('pointerup', joyEnd);
zoneL.addEventListener('pointercancel', joyEnd);

let lookId = -1;
let lookX = 0;
let lookY = 0;
let lookMoved = 0;
const zoneR = $('zoneR');
zoneR.addEventListener('pointerdown', (e) => {
  if (lookId !== -1) return;
  lookId = e.pointerId;
  zoneR.setPointerCapture(e.pointerId);
  lookX = e.clientX;
  lookY = e.clientY;
  lookMoved = 0;
});
zoneR.addEventListener('pointermove', (e) => {
  if (e.pointerId !== lookId) return;
  const dx = e.clientX - lookX;
  const dy = e.clientY - lookY;
  lookX = e.clientX;
  lookY = e.clientY;
  lookMoved += Math.abs(dx) + Math.abs(dy);
  player.yaw -= dx * 0.0045;
  player.pitch = clamp(player.pitch - dy * 0.0045, -1.5, 1.5);
});
const lookEnd = (e: PointerEvent): void => {
  if (e.pointerId !== lookId) return;
  lookId = -1;
  if (e.pointerType === 'mouse' && lookMoved < 4 && e.type === 'pointerup') doAttack();
};
zoneR.addEventListener('pointerup', lookEnd);
zoneR.addEventListener('pointercancel', lookEnd);

let atkPtr = -1;
const bAtk = $('bAttack');
bAtk.addEventListener('pointerdown', (e) => {
  if (atkPtr !== -1) return;
  atkPtr = e.pointerId;
  bAtk.setPointerCapture(e.pointerId);
  ctl.attackHeld = true;
  doAttack();
});
const atkEnd = (e: PointerEvent): void => {
  if (e.pointerId !== atkPtr) return;
  atkPtr = -1;
  ctl.attackHeld = false;
};
bAtk.addEventListener('pointerup', atkEnd);
bAtk.addEventListener('pointercancel', atkEnd);
$('bUse').addEventListener('pointerdown', () => interact());
$('bJump').addEventListener('pointerdown', () => {
  ctl.jump = true;
});
$('bSprint').addEventListener('click', () => {
  ctl.sprint = !ctl.sprint;
  $('bSprint').classList.toggle('on', ctl.sprint);
  $('bSprint').textContent = `Спринт: ${ctl.sprint ? 'вкл' : 'выкл'}`;
});
$('bResp').addEventListener('click', () => respawn());

window.addEventListener('keydown', (e) => {
  if (chatOpen) return;
  if (e.code === 'Enter') {
    setChat(true);
    e.preventDefault();
    return;
  }
  ctl.keys.add(e.code);
  if (e.code === 'Space') ctl.jump = true;
  if (e.code === 'KeyE') interact();
  if (e.code === 'KeyI' || e.code === 'Tab') {
    setBag(!bagOpen);
    e.preventDefault();
  }
  if (e.code === 'KeyM') setMap(!mapOpen);
  if (e.code === 'KeyB') setBuild(!bs.on);
  if (e.code === 'KeyF') doAttack();
  if (e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5)) - 1;
    if (n >= 0 && n < 6) selectSlot(player.inventory, n);
  }
});
window.addEventListener('keyup', (e) => ctl.keys.delete(e.code));

// ───────────── Движение ─────────────
function movePlayer(dt: number): void {
  const p = player.pos;
  const k = ctl.keys;
  let jx = ctl.joy.x;
  let jy = ctl.joy.y;
  if (!chatOpen) {
    if (k.has('KeyW') || k.has('ArrowUp')) jy += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) jy -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) jx += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) jx -= 1;
  }
  const sprint = ctl.sprint || k.has('ShiftLeft') || k.has('ShiftRight');
  const speed = sprint ? PLAYER.SPRINT_SPEED : PLAYER.WALK_SPEED;
  const sy = Math.sin(player.yaw);
  const cy = Math.cos(player.yaw);
  const sp = Math.sin(player.pitch);
  const cp = ctl.fly ? Math.cos(player.pitch) : 1;
  let vx = -sy * cp * jy + cy * jx;
  let vz = -cy * cp * jy - sy * jx;
  let vyy = ctl.fly ? sp * jy : 0;
  if (ctl.fly) vyy += (k.has('Space') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
  let len = Math.hypot(vx, vyy, vz);
  if (len > 1) {
    vx /= len;
    vyy /= len;
    vz /= len;
    len = 1;
  }
  const dist = len * speed * dt;
  const stepUp = ctl.fly ? 0.05 : STEP_UP;
  if (dist > 1e-5) {
    const steps = Math.max(1, Math.ceil(dist / MAX_SUBSTEP));
    const sd = dist / steps / len;
    for (let i = 0; i < steps; i++) {
      const nx = p.x + vx * sd;
      if (!blocked(nx, p.z, p.y, stepUp, ctl.fly)) p.x = nx;
      const nz = p.z + vz * sd;
      if (!blocked(p.x, nz, p.y, stepUp, ctl.fly)) p.z = nz;
      if (ctl.fly) {
        const ny = Math.max(p.y + vyy * sd, getHeight(p.x, p.z));
        if (!blocked(p.x, p.z, ny, 0.05, true)) p.y = ny;
      } else {
        const g = groundAt(p.x, p.z, p.y);
        if (p.y < g && g <= p.y + STEP_UP) p.y = g;
      }
    }
  }
  if (ctl.fly) {
    ctl.vy = 0;
    ctl.jump = false;
    return;
  }
  const g = groundAt(p.x, p.z, p.y);
  if (ctl.jump && p.y - g < 0.1 && ctl.vy <= 0) ctl.vy = 7.5;
  ctl.jump = false;
  if (ctl.vy > 0 || p.y - g > 0.4) {
    ctl.vy -= 22 * dt;
    let ny = p.y + ctl.vy * dt;
    if (ctl.vy > 0 && blocked(p.x, p.z, ny, 0.05, false)) {
      ctl.vy = 0;
      ny = p.y;
    }
    if (ny <= g) {
      ny = g;
      ctl.vy = 0;
    }
    p.y = ny;
  } else {
    p.y = g;
    ctl.vy = 0;
  }
}

// ───────────── Бой ─────────────
const eyePos = (): THREE.Vector3 => new THREE.Vector3(player.pos.x, player.pos.y + EYE, player.pos.z);
const lookDir = (): THREE.Vector3 => {
  const cp = Math.cos(player.pitch);
  return new THREE.Vector3(-Math.sin(player.yaw) * cp, Math.sin(player.pitch), -Math.cos(player.yaw) * cp);
};

function raySphere(o: THREE.Vector3, d: THREE.Vector3, cx: number, cy: number, cz: number, r: number): number | null {
  const ox = o.x - cx;
  const oy = o.y - cy;
  const oz = o.z - cz;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t = -b - s;
  if (t >= 0) return t;
  return -b + s >= 0 ? 0 : null;
}
const minT = (a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : Math.min(a, b);

type Hit =
  | { t: number; kind: 'bot'; ref: BotEntity; head: boolean }
  | { t: number; kind: 'boar'; ref: BoarEntity; head: boolean }
  | { t: number; kind: 'node'; ref: ResourceNode; head: false }
  | { t: number; kind: 'barrel'; ref: Barrel; head: false }
  | { t: number; kind: 'crate'; ref: Crate; head: false }
  | { t: number; kind: 'carcass'; ref: Carcass; head: false };

function traceTargets(o: THREE.Vector3, d: THREE.Vector3, maxD: number, melee: boolean): Hit | null {
  const hits: Hit[] = [];
  const near = (x: number, z: number): boolean => Math.abs(x - o.x) < maxD + 2 && Math.abs(z - o.z) < maxD + 2;
  const ok = (t: number | null): t is number => t !== null && t <= maxD;
  for (const b of world.bots) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const th = raySphere(o, d, b.pos.x, b.pos.y + 1.65, b.pos.z, 0.28);
    const tb = minT(raySphere(o, d, b.pos.x, b.pos.y + 1.1, b.pos.z, 0.48), raySphere(o, d, b.pos.x, b.pos.y + 0.5, b.pos.z, 0.45));
    if (ok(th) && (tb === null || th <= tb)) hits.push({ t: th, kind: 'bot', ref: b, head: true });
    else if (ok(tb)) hits.push({ t: tb, kind: 'bot', ref: b, head: false });
  }
  for (const b of world.boars) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const t = raySphere(o, d, b.pos.x, b.pos.y + 0.65, b.pos.z, 0.75);
    if (ok(t)) hits.push({ t, kind: 'boar', ref: b, head: false });
  }
  for (const b of world.barrels) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const t = raySphere(o, d, b.pos.x, b.pos.y + 0.5, b.pos.z, 0.55);
    if (ok(t)) hits.push({ t, kind: 'barrel', ref: b, head: false });
  }
  if (melee) {
    for (const n of nodesNear(o.x, o.z, maxD + 2)) {
      if (!n.alive) continue;
      const y = getHeight(n.pos.x, n.pos.z);
      const sc = NODE_SIZE_SCALE[n.kind];
      let t: number | null = null;
      if (n.kind === 'tree') for (const h of [0.8, 1.8, 2.8]) t = minT(t, raySphere(o, d, n.pos.x, y + h, n.pos.z, 0.8));
      else t = raySphere(o, d, n.pos.x, y + 0.7 * Math.max(sc, 0.5), n.pos.z, n.kind === 'cloth' ? 0.7 : 1.3);
      if (ok(t)) hits.push({ t, kind: 'node', ref: n, head: false });
    }
    for (const c of world.crates) {
      if (c.opened || !near(c.pos.x, c.pos.z)) continue;
      const t = raySphere(o, d, c.pos.x, c.pos.y + 0.4, c.pos.z, 0.75);
      if (ok(t)) hits.push({ t, kind: 'crate', ref: c, head: false });
    }
    for (const c of world.carcasses) {
      if (!near(c.pos.x, c.pos.z)) continue;
      const t = raySphere(o, d, c.pos.x, c.pos.y + 0.4, c.pos.z, 0.85);
      if (ok(t)) hits.push({ t, kind: 'carcass', ref: c, head: false });
    }
  }
  if (hits.length === 0) return null;
  let best = hits[0]!;
  for (const h of hits) if (h.t < best.t) best = h;
  const solid = raycastSolid(o, d, Math.min(best.t, maxD));
  if (solid !== null && solid < best.t - 0.05) return null;
  return best;
}

function hurt(kind: 'bot' | 'boar', ent: BotEntity | BoarEntity, amount: number, zone: 'head' | 'body', weapon: WeaponId): void {
  if (kind === 'bot' && (inSafeZone(world, ent.pos.x, ent.pos.z) || inSafeZone(world, player.pos.x, player.pos.z))) {
    toast('Безопасная зона');
    return;
  }
  const was = ent.alive;
  damageEntity(world, kind, ent.id, amount, { kind: 'player', id: player.id });
  hitMarker();
  if (was && !ent.alive && kind === 'bot') player.hp = Math.min(PLAYER.MAX_HP, player.hp + PLAYER.KILL_HEAL);
}
function gunDamage(w: 'ak' | 'rifle', kind: 'bot' | 'boar', ent: BotEntity | BoarEntity, head: boolean): number {
  const tier = kind === 'bot' ? armorTierForZone((ent as BotEntity).armor, head ? 'head' : 'body') : 'none';
  return GUN_DAMAGE[w][tier][head ? 0 : 1];
}
function hurtBarrel(b: Barrel, dmg: number): void {
  b.hp -= dmg;
  hitMarker();
  if (b.hp <= 0 && b.alive) {
    b.alive = false;
    addItemOrDrop(world, player.inventory, player.pos, 'scrap', b.scrap);
    toast(`+${b.scrap} ${nameRu('scrap')}`);
    barrelRespawn.set(b.id, 120);
  }
}
function openCrate(c: Crate): void {
  if (c.opened) return;
  c.opened = true;
  for (const s of c.items) addItemOrDrop(world, player.inventory, player.pos, s.id, s.count, s.hp);
  toast('Ящик открыт');
}

const MELEE_DMG: Partial<Record<ItemId, number>> = {
  cobblestone: 10, stone_axe: 18, iron_axe: 25, stone_pickaxe: 14, iron_pickaxe: 20, mallet: 15,
};
const isGatherTool = (id: ItemId | undefined): boolean => !!id && id in GATHER_COOLDOWN;

function shoot(w: 'revolver' | 'ak' | 'rifle'): void {
  const o = eyePos();
  const d = lookDir();
  const hit = traceTargets(o, d, 150, false);
  addTracer(o, d, hit ? hit.t : (raycastSolid(o, d, 150) ?? 150));
  swing = 0.4;
  if (!hit) return;
  if (hit.kind === 'bot' || hit.kind === 'boar') {
    const dmg = w === 'revolver' ? REVOLVER_DAMAGE : gunDamage(w, hit.kind, hit.ref, hit.head);
    hurt(hit.kind, hit.ref, dmg, hit.head ? 'head' : 'body', w);
  } else if (hit.kind === 'barrel') hurtBarrel(hit.ref, 25);
}

function spawnProj(kind: 'arrow' | 'rocket', speed: number): void {
  const o = eyePos();
  const d = lookDir();
  const pr: Projectile = {
    id: world.nextId++,
    kind,
    pos: { x: o.x + d.x * 0.8, y: o.y + d.y * 0.8, z: o.z + d.z * 0.8 },
    vel: { x: d.x * speed, y: d.y * speed, z: d.z * speed },
    ownerId: player.id,
    ttl: 8,
  };
  world.projectiles.push(pr);
}

function meleeOrGather(id: ItemId | undefined): void {
  const hit = traceTargets(eyePos(), lookDir(), 3.4, true);
  const tool = (isGatherTool(id) ? id : 'hand') as GatherToolId;
  swing = 0.7;
  atkCd = 0.55;
  if (!hit) return;
  switch (hit.kind) {
    case 'node': {
      atkCd = GATHER_COOLDOWN[tool];
      const res = harvestNode(hit.ref, tool);
      if (!res) {
        toast('Нужен другой инструмент');
        return;
      }
      addItemOrDrop(world, player.inventory, player.pos, res.item, res.amount);
      toast(`+${res.amount} ${nameRu(res.item)}`);
      hitMarker();
      if (res.depleted) {
        hit.ref.alive = false;
        nodeRespawn.set(hit.ref.id, hit.ref.respawnIn ?? 120);
      }
      break;
    }
    case 'bot':
    case 'boar':
      hurt(hit.kind, hit.ref, (id && MELEE_DMG[id]) || 8, 'body', 'melee');
      break;
    case 'barrel':
      hurtBarrel(hit.ref, (id && MELEE_DMG[id]) || 8);
      break;
    case 'crate':
      openCrate(hit.ref);
      break;
    case 'carcass':
      toastResult(harvestCarcass(world, player, hit.ref.id));
      break;
  }
}

function aheadCell(): { gx: number; gz: number; cx: number; cz: number } {
  const ax = player.pos.x - Math.sin(player.yaw) * 4;
  const az = player.pos.z - Math.cos(player.yaw) * 4;
  const gx = Math.floor(ax / G);
  const gz = Math.floor(az / G);
  return { gx, gz, cx: gx * G + G / 2, cz: gz * G + G / 2 };
}
function placeDeployable(id: 'tc' | 'furnace' | 'storage_box'): void {
  const c = aheadCell();
  const pos: Vec3 = { x: c.cx, y: groundAt(c.cx, c.cz, player.pos.y + 1), z: c.cz };
  if (!removeItem(player.inventory, id, 1)) return;
  const nid = world.nextId++;
  if (id === 'tc') world.tcs.push(createTc(nid, player.id, pos, c.gx, c.gz, 0));
  else if (id === 'furnace') world.furnaces.push(createFurnace(nid, player.id, pos, c.gx, c.gz, 0));
  else world.storages.push(createStorageBox(nid, player.id, pos, c.gx, c.gz, 0));
  toast(`Поставлено: ${nameRu(id)}`);
}
function placeDoor(id: 'door_wood' | 'door_iron' | 'door_mvk'): void {
  const tier: DoorGrade = id === 'door_wood' ? 'wood' : id === 'door_iron' ? 'iron' : 'mvk';
  let best: { id: number; d: number; grade: BuildGrade } | null = null;
  for (const p of world.pieces) {
    if (p.kind !== 'doorway' || world.doors.some((d) => d.pieceId === p.id)) continue;
    const d = Math.hypot(p.gx * G + G / 2 - player.pos.x, p.gz * G + G / 2 - player.pos.z);
    if (d < 5 && (!best || d < best.d)) best = { id: p.id, d, grade: p.grade };
  }
  if (!best) {
    toast('Рядом нет проёма');
    return;
  }
  if (!removeItem(player.inventory, id, 1)) return;
  world.doors.push({
    id: world.nextId++, pieceId: best.id, tier, grade: tier, hp: DOOR_HP[tier], maxHp: DOOR_HP[tier],
    open: false, locked: false, ownerId: player.id,
  });
  toast('Дверь установлена');
}

function doAttack(): void {
  if (!player.alive || atkCd > 0 || bagOpen || chatOpen) return;
  const inv = player.inventory;
  const sel = getSelectedStack(inv);
  const id = sel?.id;
  switch (id) {
    case 'revolver':
    case 'ak':
    case 'rifle':
      if (!removeItem(inv, 'ammo', 1)) {
        toast('Нет патронов');
        atkCd = 0.4;
        return;
      }
      atkCd = id === 'revolver' ? 0.45 : id === 'ak' ? 0.1 : 1.3;
      shoot(id);
      break;
    case 'bow':
      if (!removeItem(inv, 'arrow', 1)) {
        toast('Нет стрел');
        atkCd = 0.4;
        return;
      }
      atkCd = 0.9;
      swing = 0.5;
      spawnProj('arrow', 70);
      break;
    case 'launcher':
      if (launcherCheck > 0) {
        toast('Проверка ракетницы…');
        return;
      }
      if (launcherReload > 0) {
        toast('Перезарядка…');
        return;
      }
      if (!removeItem(inv, 'rocket', 1)) {
        toast('Нет ракет');
        atkCd = 0.4;
        return;
      }
      launcherReload = LAUNCHER.RELOAD_TIME;
      atkCd = 0.4;
      swing = 0.8;
      spawnProj('rocket', 45);
      break;
    case 'splint':
      if (splintCd > 0) {
        toast(`Шина: ждите ${Math.ceil(splintCd)} с`);
        return;
      }
      if (player.hp >= PLAYER.MAX_HP) return;
      removeItem(inv, 'splint', 1);
      player.hp = Math.min(PLAYER.MAX_HP, player.hp + 30);
      splintCd = SPLINT_COOLDOWN;
      atkCd = 0.5;
      break;
    case 'tc':
    case 'furnace':
    case 'storage_box':
      atkCd = 0.5;
      placeDeployable(id);
      break;
    case 'door_wood':
    case 'door_iron':
    case 'door_mvk':
      atkCd = 0.5;
      placeDoor(id);
      break;
    default:
      meleeOrGather(id);
  }
}

function entityAt(x: number, y: number, z: number): { kind: 'bot' | 'boar'; ent: BotEntity | BoarEntity; head: boolean } | null {
  for (const b of world.bots) {
    if (b.alive && Math.hypot(b.pos.x - x, b.pos.z - z) < 0.55 && y > b.pos.y && y < b.pos.y + 1.9) {
      return { kind: 'bot', ent: b, head: y > b.pos.y + 1.45 };
    }
  }
  for (const b of world.boars) {
    if (b.alive && Math.hypot(b.pos.x - x, b.pos.z - z) < 0.75 && y > b.pos.y && y < b.pos.y + 1.2) {
      return { kind: 'boar', ent: b, head: false };
    }
  }
  return null;
}

function updateProjectiles(dt: number): void {
  for (let i = world.projectiles.length - 1; i >= 0; i--) {
    const pr = world.projectiles[i]!;
    pr.ttl -= dt;
    let done = pr.ttl <= 0;
    const speed = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
    const steps = Math.max(1, Math.ceil((speed * dt) / 0.5));
    const sdt = dt / steps;
    for (let s = 0; s < steps && !done; s++) {
      if (pr.kind === 'arrow') pr.vel.y -= ARROW_GRAVITY * sdt;
      pr.pos.x += pr.vel.x * sdt;
      pr.pos.y += pr.vel.y * sdt;
      pr.pos.z += pr.vel.z * sdt;
      const ent = entityAt(pr.pos.x, pr.pos.y, pr.pos.z);
      const solid = pr.pos.y < getHeight(pr.pos.x, pr.pos.z) || pointInSolid(pr.pos.x, pr.pos.y, pr.pos.z);
      if (ent || solid) {
        done = true;
        if (pr.kind === 'arrow') {
          if (ent) hurt(ent.kind, ent.ent, BOW_DAMAGE, ent.head ? 'head' : 'body', 'bow');
        } else {
          const l = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z) || 1;
          const dir: Vec3 = { x: pr.vel.x / l, y: pr.vel.y / l, z: pr.vel.z / l };
          const res = explode(world, { ...pr.pos }, pr.ownerId, dir);
          applyExplosionEvents(world, res.events, { kind: 'player', id: pr.ownerId });
          addExplosionFx(pr.pos);
        }
      }
    }
    if (done) world.projectiles.splice(i, 1);
  }
}

// ───────────── Взаимодействие ─────────────
function pieceCenter(pieceId: number): { x: number; z: number } | null {
  const p = world.pieces.find((q) => q.id === pieceId);
  return p ? { x: p.gx * G + G / 2, z: p.gz * G + G / 2 } : null;
}
function interact(): void {
  if (!player.alive) return;
  const px = player.pos.x;
  const pz = player.pos.z;
  const cands: { d: number; act: () => void }[] = [];
  const add = (x: number, z: number, r: number, act: () => void): void => {
    const d = Math.hypot(x - px, z - pz);
    if (d <= r) cands.push({ d, act });
  };
  for (const b of world.bags) add(b.pos.x, b.pos.z, 3.5, () => toastResult(pickupBag(world, player, b.id)));
  for (const c of world.crates) if (!c.opened) add(c.pos.x, c.pos.z, 3, () => openCrate(c));
  for (const c of world.carcasses) add(c.pos.x, c.pos.z, 3, () => toastResult(harvestCarcass(world, player, c.id)));
  for (const t of world.tcs) {
    add(t.pos.x, t.pos.z, 3.5, () => {
      if (canAccessTc(t, player.id)) openPanel('tc', t.id);
      else toast('Нет доступа к шкафу');
    });
  }
  for (const s of world.storages) add(s.pos.x, s.pos.z, 3.5, () => openPanel('storage', s.id));
  for (const f of world.furnaces) add(f.pos.x, f.pos.z, 3.5, () => openPanel('furnace', f.id));
  for (const d of world.doors) {
    const c = pieceCenter(d.pieceId);
    if (!c) continue;
    add(c.x, c.z, 4, () => {
      if (d.locked && d.ownerId !== player.id) toast('Заперто');
      else d.open = !d.open;
    });
  }
  if (cands.length === 0) return;
  cands.sort((a, b) => a.d - b.d);
  cands[0]!.act();
}

// ───────────── Стройка ─────────────
const BUILD_KINDS: BuildKind[] = ['foundation', 'wall', 'doorway', 'roof', 'stairs'];
const BUILD_RU: Record<BuildKind, string> = { foundation: 'Фундамент', wall: 'Стена', doorway: 'Проём', roof: 'Потолок', stairs: 'Лестница' };
const bs = { on: false, kind: 0, level: 0, rot: 0 };
const ghostMat = new THREE.MeshBasicMaterial({ color: 0x44ff66, transparent: true, opacity: 0.4 });
let ghost: THREE.Group | null = null;
let ghostKey = '';
function setBuild(v: boolean): void {
  bs.on = v;
  $('bar').style.display = v ? 'flex' : 'none';
  if (!v && ghost) {
    scene.remove(ghost);
    ghost = null;
    ghostKey = '';
  }
}
function updateBuildBtn(): void {
  $('bKind').textContent = `${BUILD_RU[BUILD_KINDS[bs.kind]!]} · эт.${bs.level + 1}`;
}
$('bBuild').addEventListener('click', () => setBuild(!bs.on));
$('bKind').addEventListener('click', () => {
  bs.kind = (bs.kind + 1) % BUILD_KINDS.length;
});
$('bRot').addEventListener('click', () => {
  bs.rot = (bs.rot + 1) % 4;
});
$('bLvU').addEventListener('click', () => {
  bs.level = Math.min(BUILD.MAX_LEVEL - 1, bs.level + 1);
});
$('bLvD').addEventListener('click', () => {
  bs.level = Math.max(0, bs.level - 1);
});
$('bPlace').addEventListener('click', () => {
  const c = aheadCell();
  toastResult(placePiece(world, player, BUILD_KINDS[bs.kind]!, c.gx, c.gz, bs.level, bs.rot, botEnv));
});
$('bUpg').addEventListener('click', () => {
  const c = aheadCell();
  let best: (typeof world.pieces)[number] | null = null;
  for (const p of world.pieces) {
    if (p.gx === c.gx && p.gz === c.gz && p.level === bs.level && (!best || p.kind === BUILD_KINDS[bs.kind])) best = p;
  }
  if (!best) {
    toast('Нечего улучшать');
    return;
  }
  const next = GRADE_ORDER[GRADE_ORDER.indexOf(best.grade) + 1];
  if (!next) {
    toast('Максимальный уровень');
    return;
  }
  toastResult(upgradePiece(world, player, best.id, next, botEnv));
});
function updateGhost(): void {
  if (!bs.on) return;
  updateBuildBtn();
  const kind = BUILD_KINDS[bs.kind]!;
  const key = `${kind}${bs.rot}`;
  if (key !== ghostKey || !ghost) {
    if (ghost) scene.remove(ghost);
    ghost = pieceVisual(kind, bs.rot, ghostMat);
    scene.add(ghost);
    ghostKey = key;
  }
  const c = aheadCell();
  ghost.position.set(c.cx, pieceBase(c.gx, c.gz, bs.level), c.cz);
}
const selIsMallet = (): boolean => getSelectedStack(player.inventory)?.id === 'mallet';

// ───────────── Респавн / смерть ─────────────
function respawn(tx?: number, tz?: number): void {
  const inv = respawnInventory();
  player.inventory = inv;
  player.armor = inv.armor;
  player.hp = PLAYER.MAX_HP;
  player.alive = true;
  player.pos = tx !== undefined && tz !== undefined ? { x: tx, y: getHeight(tx, tz) + 0.2, z: tz } : findSpawn();
  ctl.vy = 0;
  lastHp = player.hp;
  $('dead').style.display = 'none';
}
function checkDeath(): void {
  if (player.alive && player.hp <= 0) {
    player.alive = false;
    player.hp = 0;
    dropInventoryOnDeath(world, player);
    resetBotBrains();
    closePanel();
    setBag(false);
    $('dead').style.display = 'flex';
  }
}

// ───────────── Синхронизация визуала ─────────────
function syncVisuals(dt: number): void {
  const near = (p: { x: number; z: number }, r: number): boolean => Math.hypot(p.x - player.pos.x, p.z - player.pos.z) < r;
  syncList(world.bots.filter((b) => b.alive && near(b.pos, 260)), meshMaps.bots, layer.bots, (b) => makeHuman(b.id), (o, b) => updateBotMesh(o, b, dt));
  syncList(world.boars.filter((b) => b.alive && near(b.pos, 260)), meshMaps.boars, layer.boars, () => makeBoar(), (o, b) => updateBoarMesh(o, b, dt));
  syncList(world.carcasses, meshMaps.carcasses, layer.carcasses, () => {
    const b = makeBoar();
    b.rotation.z = Math.PI / 2;
    return b;
  }, (o, c) => {
    o.position.set(c.pos.x, c.pos.y + 0.5, c.pos.z);
  });
  syncList(world.bags, meshMaps.bags, layer.bags, () => {
    const g = new THREE.Group();
    const s = mk(gSphere, 0x8a6a3a, 0, 0.25, 0);
    s.scale.set(0.35, 0.28, 0.35);
    g.add(s);
    g.add(mk(new THREE.ConeGeometry(0.1, 0.2, 6), 0x6b4f2a, 0, 0.55, 0));
    return g;
  }, (o, b) => o.position.set(b.pos.x, b.pos.y, b.pos.z));
  syncList(world.pieces, meshMaps.pieces, layer.pieces, (p) => {
    const g = pieceVisual(p.kind, p.rot, mat(GRADE_COLOR[p.grade]));
    g.userData.grade = p.grade;
    return g;
  }, (o, p) => {
    if (o.userData.grade !== p.grade) {
      layer.pieces.remove(o);
      meshMaps.pieces.delete(p.id);
      return;
    }
    o.position.set(p.gx * G + G / 2, pieceBase(p.gx, p.gz, p.level), p.gz * G + G / 2);
  });
  syncList(world.doors, meshMaps.doors, layer.doors, (d) => mk(boxGeo(1.2, 2.2, 0.12), d.tier === 'wood' ? 0x7a5230 : d.tier === 'iron' ? 0x6d7782 : 0x7a56c8), (o, d) => {
    const p = world.pieces.find((q) => q.id === d.pieceId);
    o.visible = !d.open && !!p;
    if (!p) return;
    const f = EDGE[p.rot & 3]!;
    o.position.set(p.gx * G + G / 2 + f[0] * (G / 2 - 0.15), pieceBase(p.gx, p.gz, p.level) + 1.1, p.gz * G + G / 2 + f[1] * (G / 2 - 0.15));
    o.rotation.y = f[0] === 0 ? 0 : Math.PI / 2;
  });
  syncList(world.tcs, meshMaps.tcs, layer.deploy, () => {
    const g = new THREE.Group();
    g.add(mk(boxGeo(0.9, 1.8, 0.5), 0x5b4a3a, 0, 0.9, 0));
    g.add(mk(boxGeo(0.7, 0.3, 0.05), 0xd4a72c, 0, 1.4, 0.27));
    return g;
  }, (o, t) => o.position.set(t.pos.x, t.pos.y, t.pos.z));
  syncList(world.storages, meshMaps.storages, layer.deploy, () => {
    const g = new THREE.Group();
    g.add(mk(boxGeo(1.1, 0.7, 0.8), 0x9a6b3a, 0, 0.35, 0));
    g.add(mk(boxGeo(1.14, 0.12, 0.84), 0x6e4b27, 0, 0.74, 0));
    return g;
  }, (o, s) => o.position.set(s.pos.x, s.pos.y, s.pos.z));
  syncList(world.furnaces, meshMaps.furnaces, layer.deploy, () => {
    const g = new THREE.Group();
    g.add(mk(new THREE.CylinderGeometry(0.55, 0.65, 1.0, 8), 0x7f8186, 0, 0.5, 0));
    g.add(mk(new THREE.CylinderGeometry(0.15, 0.2, 0.8, 8), 0x55575b, 0.25, 1.3, 0));
    const fire = mk(boxGeo(0.4, 0.3, 0.05), 0xff7a1a, 0, 0.45, 0.6);
    fire.name = 'fire';
    g.add(fire);
    return g;
  }, (o, f) => {
    o.position.set(f.pos.x, f.pos.y, f.pos.z);
    const fire = o.getObjectByName('fire');
    if (fire) fire.visible = f.on;
  });
  syncList(world.projectiles, meshMaps.proj, layer.proj, (p) => {
    const g = new THREE.Group();
    if (p.kind === 'arrow') {
      g.add(mk(new THREE.CylinderGeometry(0.015, 0.015, 0.8, 5), 0x8a6a3a));
      g.add(mk(new THREE.ConeGeometry(0.04, 0.12, 5), 0x888888, 0, 0.45, 0));
    } else {
      g.add(mk(new THREE.CylinderGeometry(0.07, 0.07, 0.7, 8), 0x55603f));
      g.add(mk(new THREE.ConeGeometry(0.07, 0.2, 8), 0xc0392b, 0, 0.45, 0));
    }
    return g;
  }, (o, p) => {
    o.position.set(p.pos.x, p.pos.y, p.pos.z);
    const v = new THREE.Vector3(p.vel.x, p.vel.y, p.vel.z).normalize();
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), v);
  });
}

let streamT = 0;
function streamStatics(): void {
  stream(world.nodes, meshMaps.nodes, 260, (n) => n.alive, (n) => n.pos, makeNodeMesh, layer.nodes);
  stream(world.barrels, meshMaps.barrels, 200, (b) => b.alive, (b) => b.pos, makeBarrelMesh, layer.barrels);
  stream(world.crates, meshMaps.crates, 200, (c) => !c.opened, (c) => c.pos, makeCrateMesh, layer.crates);
}

function tickRespawns(dt: number): void {
  for (const [id, t] of nodeRespawn) {
    const n = world.nodes.find((x) => x.id === id);
    if (!n || n.alive) {
      nodeRespawn.delete(id);
      continue;
    }
    if (t - dt <= 0) {
      n.alive = true;
      n.hp = NODE_HP[n.kind];
      nodeRespawn.delete(id);
    } else nodeRespawn.set(id, t - dt);
  }
  for (const [id, t] of barrelRespawn) {
    const b = world.barrels.find((x) => x.id === id);
    if (!b) {
      barrelRespawn.delete(id);
      continue;
    }
    if (t - dt <= 0) {
      b.alive = true;
      b.hp = barrelMax.get(id) ?? 20;
      barrelRespawn.delete(id);
    } else barrelRespawn.set(id, t - dt);
  }
}

// ───────────── HUD ─────────────
let slowT = 0;
function updateHud(dt: number, phase: string, remaining: number): void {
  $('hpf').style.width = `${clamp((player.hp / PLAYER.MAX_HP) * 100, 0, 100)}%`;
  $('hpt').textContent = `${Math.max(0, Math.round(player.hp))}`;
  const m = Math.floor(remaining / 60);
  const s = Math.floor(remaining % 60);
  $('clock').textContent = `${phase === 'day' ? '☀ День' : '☾ Ночь'} ${m}:${String(s).padStart(2, '0')}${ctl.fly ? ' · полёт' : ''}`;
  toastT -= dt;
  if (toastT <= 0) $('toast').style.opacity = '0';
  hitT = Math.max(0, hitT - dt);
  $('hitm').style.opacity = hitT > 0 ? '1' : '0';
  if (player.hp < lastHp) hurtT = 0.5;
  lastHp = player.hp;
  hurtT = Math.max(0, hurtT - dt);
  $('hurt').style.opacity = String(hurtT * 1.6);
  hotbarEls.forEach((el, i) => paintSlot(el, { area: 'hotbar', index: i }));
  chatShowT = Math.max(0, chatShowT - dt);
  const log = $('chatlog');
  log.style.display = chatShowT > 0 || chatOpen ? 'block' : 'none';
  setHtml(log, chatMsgs.slice(-6).map((c) => `<div><b>${c.from.replace(/</g, '&lt;')}:</b> ${c.text.replace(/</g, '&lt;')}</div>`).join(''));
  if (bagOpen) {
    backpackEls.forEach((el, i) => paintSlot(el, { area: 'backpack', index: i }));
    armorEls.forEach((el, i) => paintSlot(el, { area: 'armor', index: i }));
    updatePanel();
  }
  slowT -= dt;
  if (slowT <= 0) {
    slowT = 0.25;
    if (mapOpen) drawMap();
  }
}

// ───────────── Главный цикл ─────────────
let lastT = performance.now();
function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  world.time += dt;
  rebuildColliders();

  atkCd = Math.max(0, atkCd - dt);
  splintCd = Math.max(0, splintCd - dt);
  launcherReload = Math.max(0, launcherReload - dt);
  launcherCheck = Math.max(0, launcherCheck - dt);
  const selId = getSelectedStack(player.inventory)?.id ?? '';
  if (selId !== lastSelId) {
    lastSelId = selId;
    if (selId === 'launcher') launcherCheck = LAUNCHER.CHECK_TIME;
    if (selId === 'mallet' && !bs.on) setBuild(true);
  }

  if (player.alive) {
    movePlayer(dt);
    if (ctl.attackHeld || ctl.keys.has('KeyF')) {
      const id = selId;
      if (id === 'ak' || !['bow', 'launcher', 'splint', 'tc', 'furnace', 'storage_box', 'revolver', 'rifle', 'door_wood', 'door_iron', 'door_mvk'].includes(id)) doAttack();
    }
  }
  tickBotsAndWildlife(world, botEnv, dt);
  tickFurnaces(world, dt);
  tickBags(world, dt);
  updateProjectiles(dt);
  tickRespawns(dt);
  checkDeath();

  streamT -= dt;
  if (streamT <= 0) {
    streamT = 0.4;
    streamStatics();
  }
  updateChunks();
  syncVisuals(dt);
  updateGhost();
  updateFx(dt);
  updateHeld(dt);
  void selIsMallet;

  camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
  water.position.x = Math.round(player.pos.x / 50) * 50;
  water.position.z = Math.round(player.pos.z / 50) * 50;

  const dn = applyDayNight();
  updateHud(dt, dn.phase, dn.remaining);
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
for (const [id, fn] of [
  ['bBag', () => setBag(!bagOpen)],
  ['bMap', () => setMap(!mapOpen)],
  ['bChat', () => setChat(!chatOpen)],
  ['bBuild', () => setBuild(!bs.on)],
  ['bResp', respawn],
] as const) {
  const old = $(id);
  const btn = old.cloneNode(true) as HTMLElement;
  old.replaceWith(btn);
  btn.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    fn();
  });
}
document.querySelectorAll<HTMLElement>('.drawer').forEach((d) => {
  d.style.position = 'fixed';
  d.style.zIndex = '30';
  d.style.touchAction = 'pan-y';
});
const showDrawer = (id: string, open: boolean, side: 'left' | 'right'): void => {
  const el = $(id);
  el.style.transform = 'none';
  el.style[side] = open ? '0px' : '-110vw';
};
$('bBag').addEventListener('pointerdown', () => showDrawer('dBag', bagOpen, 'left'));
$('bMap').addEventListener('pointerdown', () => showDrawer('dMap', mapOpen, 'right'));
for (const [id, side, close] of [
  ['dBag', 'left', () => setBag(false)],
  ['dMap', 'right', () => setMap(false)],
] as const) {
  const d = $(id);
  const x = document.createElement('button');
  x.textContent = '×';
  x.style.cssText = 'position:sticky;top:0;float:right;z-index:2;padding:4px 10px;font-size:18px;touch-action:manipulation';
  x.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    close();
    showDrawer(id, false, side);
  });
  d.prepend(x);
}
const bSet = document.createElement('button');
bSet.id = 'bSet';
bSet.className = 'pb';
bSet.textContent = 'Меню';
$('menu').appendChild(bSet);

const fpsEl = document.createElement('div');
fpsEl.style.cssText = 'position:fixed;left:10px;bottom:8px;z-index:12;font-size:11px;opacity:.85;display:none;text-shadow:0 1px 2px #000';
$('ui').appendChild(fpsEl);

const dSet = document.createElement('div');
dSet.id = 'dSet';
dSet.className = 'drawer';
dSet.style.cssText = 'position:fixed;top:0;bottom:0;right:-110vw;width:min(86vw,370px);z-index:30;touch-action:pan-y;-webkit-overflow-scrolling:touch;transform:none';
dSet.innerHTML = `
  <button id="xSet" style="position:sticky;top:0;float:right;padding:4px 10px;font-size:18px;touch-action:manipulation">×</button>
  <h3>Меню</h3>
  <div class="row"><button data-st="gfx">Графика</button><button data-st="hud">Кнопки</button><button data-st="adm">Админ</button></div>
  <div id="tabGfx">
    <div class="row"><button data-pr="1">PR 1</button><button data-pr="1.5">PR 1.5</button><button data-pr="2">PR 2</button></div>
    <div class="row"><button data-fog="260">Туман 260</button><button data-fog="400">400</button><button data-fog="550">550</button></div>
    <button id="tFps">FPS: выкл</button>
  </div>
  <div id="tabHud" style="display:none">
    <select id="hudTarget"><option value="bAttack">Удар</option><option value="bUse">E</option><option value="bJump">↑</option><option value="bSprint">Спринт</option><option value="menu">Меню</option></select>
    <div class="row"><button data-mv="-12,0">←</button><button data-mv="12,0">→</button><button data-mv="0,-12">↑</button><button data-mv="0,12">↓</button></div>
    <div class="row"><button data-sc="-0.1">Мельче</button><button data-sc="0.1">Крупнее</button><button id="hudReset">Сброс</button></div>
  </div>
  <div id="tabAdm" style="display:none">
    <div id="admAuth"><input id="admKey" type="password" placeholder="Ключ" style="touch-action:manipulation;-webkit-user-select:text;user-select:text"><button id="admLogin">Войти</button></div>
    <div id="admBody" style="display:none">
      <button id="admFly">Полёт</button>
      <div class="row"><select id="admItem"></select><button data-gv="1">+1</button><button data-gv="10">+10</button><button data-gv="64">+64</button></div>
      <div class="row"><input id="admX" type="number" placeholder="X" style="width:84px;touch-action:manipulation;-webkit-user-select:text;user-select:text"><input id="admZ" type="number" placeholder="Z" style="width:84px;touch-action:manipulation;-webkit-user-select:text;user-select:text"><button id="admTp">ТП</button></div>
      <div class="row"><select id="admBot"></select><button id="admToBot">К нему</button><button id="admBotHere">Ко мне</button></div>
    </div>
  </div>`;
$('ui').appendChild(dSet);

const openSet = (v: boolean): void => {
  if (v) {
    setBag(false);
    showDrawer('dBag', false, 'left');
    setMap(false);
    showDrawer('dMap', false, 'right');
    const sel = $<HTMLSelectElement>('admBot');
    sel.innerHTML = '';
    for (const b of world.bots) if (b.alive) sel.add(new Option(b.name, b.name));
  }
  showDrawer('dSet', v, 'right');
};
bSet.addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); openSet(dSet.style.right !== '0px'); });
$('xSet').addEventListener('pointerdown', (e) => { e.stopPropagation(); e.preventDefault(); openSet(false); });
const admItem = $<HTMLSelectElement>('admItem');
for (const id of Object.keys(STACK_SIZE) as ItemId[]) admItem.add(new Option(`${nameRu(id)} (${id})`, id));

const HUD_KEY = 'oxide_hud_v1';
type HudAdj = { x: number; y: number; s: number };
const hudAdj: Record<string, HudAdj> = JSON.parse(localStorage.getItem(HUD_KEY) || '{}');
const applyHud = (): void => {
  for (const id of ['bAttack', 'bUse', 'bJump', 'bSprint', 'menu']) {
    const a = hudAdj[id];
    $(id).style.transform = a ? `translate(${a.x}px,${a.y}px) scale(${a.s})` : '';
  }
};
applyHud();

let fpsOn = false;
let fpsN = 0;
let fpsT = performance.now();
const fpsTick = (now: number): void => {
  requestAnimationFrame(fpsTick);
  if (!fpsOn) return;
  fpsN++;
  if (now - fpsT >= 500) {
    fpsEl.textContent = `FPS: ${Math.round((fpsN * 1000) / (now - fpsT))}`;
    fpsN = 0;
    fpsT = now;
  }
};
requestAnimationFrame(fpsTick);

window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) e.stopImmediatePropagation();
}, true);

dSet.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  if (b.dataset.st) {
    $('tabGfx').style.display = b.dataset.st === 'gfx' ? 'block' : 'none';
    $('tabHud').style.display = b.dataset.st === 'hud' ? 'block' : 'none';
    $('tabAdm').style.display = b.dataset.st === 'adm' ? 'block' : 'none';
  } else if (b.dataset.pr) {
    renderer.setPixelRatio(Number(b.dataset.pr));
    renderer.setSize(window.innerWidth, window.innerHeight);
  } else if (b.dataset.fog) {
    const fog = scene.fog as THREE.Fog;
    fog.far = Number(b.dataset.fog);
    fog.near = Math.round(fog.far * 0.35);
  } else if (b.id === 'tFps') {
    fpsOn = !fpsOn;
    fpsEl.style.display = fpsOn ? 'block' : 'none';
    b.textContent = `FPS: ${fpsOn ? 'вкл' : 'выкл'}`;
  } else if (b.dataset.mv || b.dataset.sc) {
    const id = $<HTMLSelectElement>('hudTarget').value;
    const cur = hudAdj[id] ?? { x: 0, y: 0, s: 1 };
    if (b.dataset.mv) {
      const [dx, dy] = b.dataset.mv.split(',').map(Number) as [number, number];
      cur.x += dx;
      cur.y += dy;
    } else cur.s = clamp(+(cur.s + Number(b.dataset.sc)).toFixed(2), 0.6, 1.6);
    hudAdj[id] = cur;
    localStorage.setItem(HUD_KEY, JSON.stringify(hudAdj));
    applyHud();
  } else if (b.id === 'hudReset') {
    for (const k of Object.keys(hudAdj)) delete hudAdj[k];
    localStorage.removeItem(HUD_KEY);
    applyHud();
  } else if (b.id === 'admLogin') {
    const inp = $<HTMLInputElement>('admKey');
    toast(runCommand(`/admin ${inp.value.trim()}`));
    inp.value = '';
    if (!player.isAdmin) return;
    $('admAuth').style.display = 'none';
    $('admBody').style.display = 'block';
  } else if (b.id === 'admFly') toast(runCommand('/fly'));
  else if (b.dataset.gv) toast(runCommand(`/give ${admItem.value} ${b.dataset.gv}`));
  else if (b.id === 'admTp') toast(runCommand(`/tp ${$<HTMLInputElement>('admX').value} ${$<HTMLInputElement>('admZ').value}`));
  else if (b.id === 'admToBot') toast(runCommand(`/tp ${$<HTMLSelectElement>('admBot').value}`));
  else if (b.id === 'admBotHere') toast(runCommand(`/tphere ${$<HTMLSelectElement>('admBot').value}`));
});
const botWep = new Map<number, { w: string; mesh: THREE.Object3D }>();
const syncBotWeapons = (): void => {
  requestAnimationFrame(syncBotWeapons);
  for (const b of world.bots) {
    const g = meshMaps.bots.get(b.id);
    if (!g) continue;
    const w = b.inventory.hotbar[0]?.id ?? 'cobblestone';
    const cur = botWep.get(b.id);
    if (cur && cur.w === w) continue;
    if (cur) cur.mesh.removeFromParent();
    const m = makeHeld(w as ItemId);
        m.position.set(0.46, 1.18, -0.42);
    m.rotation.set(0, Math.PI * 0.5, 0);
    m.scale.setScalar(1.1);
    g.add(m);
    botWep.set(b.id, { w, mesh: m });
  }
};
requestAnimationFrame(syncBotWeapons);
type BagPoint = { id: number; x: number; z: number; cdUntil: number };
const sleepBags: BagPoint[] = [];
let lastDeath: { x: number; z: number } | null = null;
let wasAlive = true;

const bAddBag = document.createElement('button');
bAddBag.className = 'pb';
bAddBag.textContent = 'Спалка';
$('menu').appendChild(bAddBag);
bAddBag.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  if (sleepBags.length >= 3) sleepBags.shift();
  sleepBags.push({ id: Date.now(), x: player.pos.x, z: player.pos.z, cdUntil: 0 });
  toast(`Спалок: ${sleepBags.length}/3`);
});

const deadBox = document.createElement('div');
deadBox.style.cssText = 'position:fixed;inset:0;z-index:35;background:#000d;display:none;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:12px';
deadBox.innerHTML = `<canvas id="dMapDead" width="240" height="240" style="border:1px solid #555;background:#132638"></canvas><div id="dSpawns" class="row" style="flex-wrap:wrap;justify-content:center"></div>`;
$('ui').appendChild(deadBox);

const toDeadPx = (v: number): number => ((v + MAP_HALF) / (MAP_HALF * 2)) * 240;

const finishSpawn = (x?: number, z?: number): void => {
  respawn();
  if (x !== undefined && z !== undefined) {
    player.pos.x = x;
    player.pos.z = z;
    player.pos.y = getHeight(x, z) + 0.1;
  }
  deadBox.style.display = 'none';
};

const renderDead = (): void => {
  const c = $<HTMLCanvasElement>('dMapDead').getContext('2d')!;
  c.clearRect(0, 0, 240, 240);
  drawMap();
  c.drawImage($<HTMLCanvasElement>('mapc'), 0, 0, 240, 240);
  for (let i = 0; i < sleepBags.length; i++) {
    const b = sleepBags[i]!;
    c.fillStyle = performance.now() >= b.cdUntil ? '#4e6' : '#888';
    c.beginPath();
    c.arc(toDeadPx(b.x), toDeadPx(b.z), 5, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#fff';
    c.fillText(`${i + 1}`, toDeadPx(b.x) + 6, toDeadPx(b.z) + 3);
  }
  if (lastDeath) {
    const dx = toDeadPx(lastDeath.x);
    const dy = toDeadPx(lastDeath.z);
    c.strokeStyle = '#f44';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(dx - 5, dy - 5);
    c.lineTo(dx + 5, dy + 5);
    c.moveTo(dx + 5, dy - 5);
    c.lineTo(dx - 5, dy + 5);
    c.stroke();
  }
  const box = $('dSpawns');
  box.innerHTML = '';
  const beach = document.createElement('button');
  beach.textContent = 'Пляж';
      beach.onclick = () => doSpawn(null);
  box.appendChild(beach);
  const now = performance.now();
  sleepBags.forEach((b, i) => {
    const btn = document.createElement('button');
    const left = Math.max(0, Math.ceil((b.cdUntil - now) / 1000));
    btn.textContent = left > 0 ? `Спалка ${i + 1} (${left}с)` : `Спалка ${i + 1}`;
    btn.disabled = left > 0;
          btn.onclick = () => {
      if (performance.now() >= b.cdUntil) doSpawn(b);
    };  
    box.appendChild(btn);
  });
};

let deadTickT = 0;
const watchDeath = (now: number): void => {
  requestAnimationFrame(watchDeath);
  if (wasAlive && !player.alive) {
    lastDeath = { x: player.pos.x, z: player.pos.z };
    deadBox.style.display = 'flex';
    deadTickT = now;
    renderDead();
  }
  wasAlive = player.alive;
  if (deadBox.style.display === 'flex' && now - deadTickT >= 1000) {
    deadTickT = now;
    renderDead();
  }
};
// requestAnimationFrame(watchDeath);
const bSuicide = document.createElement('button');
bSuicide.textContent = 'Переродиться';
bSuicide.style.cssText = 'margin-top:8px;width:100%;touch-action:manipulation';
bSuicide.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  openSet(false);
  lastDeath = { x: player.pos.x, z: player.pos.z };
  player.hp = 0;
  player.alive = false;
  deadBox.style.display = 'flex';
  renderDead();
});
dSet.appendChild(bSuicide);
$('dSpawns').style.cssText = 'display:flex;flex-wrap:wrap;justify-content:center;gap:8px;pointer-events:auto';
deadBox.style.pointerEvents = 'auto';
deadBox.style.touchAction = 'manipulation';
$('dSpawns').style.touchAction = 'manipulation';
const SAVE_KEY = 'oxide_save_v1';
const saveSolo = (): void => {
  if (!player.alive) return;
  localStorage.setItem(SAVE_KEY, JSON.stringify({
    pos: player.pos,
    hp: player.hp,
    inventory: player.inventory,
    sleepBags,
    pieces: world.pieces,
    doors: world.doors,
    tcs: world.tcs,
    storages: world.storages,
  }));
};

const rawSave = localStorage.getItem(SAVE_KEY);
if (rawSave) {
  try {
    const s = JSON.parse(rawSave);
    if (s.pos) player.pos = s.pos;
    if (typeof s.hp === 'number') player.hp = s.hp;
    if (s.inventory) player.inventory = s.inventory;
        if (Array.isArray(s.learned)) player.learned = s.learned;
    if (Array.isArray(s.sleepBags)) sleepBags.splice(0, sleepBags.length, ...s.sleepBags);
    if (Array.isArray(s.pieces)) world.pieces.splice(0, world.pieces.length, ...s.pieces);
    if (Array.isArray(s.doors)) world.doors.splice(0, world.doors.length, ...s.doors);
    if (Array.isArray(s.tcs)) world.tcs.splice(0, world.tcs.length, ...s.tcs);
    if (Array.isArray(s.storages)) world.storages.splice(0, world.storages.length, ...s.storages);
    rebuildColliders();
  } catch {}
}

const saveTimer = setInterval(saveSolo, 8000);
window.addEventListener('pagehide', saveSolo);

const bWipe = document.createElement('button');
bWipe.textContent = 'Сбросить всё';
bWipe.style.cssText = 'margin-top:6px;width:100%;background:#611;touch-action:manipulation';
bWipe.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  clearInterval(saveTimer);
  window.removeEventListener('pagehide', saveSolo);
  localStorage.removeItem(SAVE_KEY);
  location.reload();
});
dSet.appendChild(bWipe);
let adsOn = false;
const baseFov = camera.fov;
const bAds = document.createElement('button');
bAds.id = 'bAds';
bAds.className = 'pb';
bAds.textContent = 'Прицел';
bAds.style.cssText = 'position:fixed;right:18px;bottom:168px;z-index:10;padding:8px 11px;touch-action:manipulation';
$('ui').appendChild(bAds);
bAds.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  e.preventDefault();
  adsOn = !adsOn;
  camera.fov = adsOn ? 46 : baseFov;
  camera.updateProjectionMatrix();
  bAds.style.background = adsOn ? '#c84b2a' : '';
});
const SENS_KEY = 'oxide_sens_v1';
const sens = { all: 1, hip: 1, ads: 0.6, ...JSON.parse(localStorage.getItem(SENS_KEY) || '{}') };
const saveSens = (): void => localStorage.setItem(SENS_KEY, JSON.stringify(sens));

const sensBox = document.createElement('div');
sensBox.style.cssText = 'margin-top:8px;display:flex;flex-direction:column;gap:4px';
$('tabHud').appendChild(sensBox);

const drawSens = (): void => {
  sensBox.innerHTML = (
    [
      ['all', 'Общая'],
      ['hip', 'Бедро'],
      ['ads', 'Прицел'],
    ] as const
  )
    .map(
      ([k, label]) =>
        `<div class="row"><span>${label}: ${sens[k].toFixed(1)}</span><button data-sk="${k}" data-sd="-0.1">-</button><button data-sk="${k}" data-sd="0.1">+</button></div>`,
    )
    .join('');
};
drawSens();

sensBox.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  const k = b?.dataset.sk as 'all' | 'hip' | 'ads' | undefined;
  if (!b || !k) return;
  sens[k] = clamp(+(sens[k] + Number(b.dataset.sd)).toFixed(1), 0.2, 3);
  saveSens();
  drawSens();
});

const lastTouch = new Map<number, { x: number; y: number }>();
let synthMove = false;
zoneR.addEventListener('pointerdown', (e) => lastTouch.set(e.pointerId, { x: e.clientX, y: e.clientY }), true);
zoneR.addEventListener('pointerup', (e) => lastTouch.delete(e.pointerId), true);
zoneR.addEventListener('pointercancel', (e) => lastTouch.delete(e.pointerId), true);
zoneR.addEventListener(
  'pointermove',
  (e) => {
    if (synthMove) return;
    const prev = lastTouch.get(e.pointerId);
    if (!prev) return;
    const mul = sens.all * (camera.fov < 60 ? sens.ads : sens.hip);
    const nx = prev.x + (e.clientX - prev.x) * mul;
    const ny = prev.y + (e.clientY - prev.y) * mul;
    lastTouch.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.stopImmediatePropagation();
    synthMove = true;
    zoneR.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        clientX: nx,
        clientY: ny,
        bubbles: true,
        cancelable: true,
      }),
    );
    synthMove = false;
  },
  true,
);
const GRASS_N = 260;
const grassGeo = new THREE.PlaneGeometry(0.18, 0.34);
grassGeo.translate(0, 0.17, 0);
const grassMat = new THREE.MeshLambertMaterial({ color: 0x4f7a38, side: THREE.DoubleSide });
const grass = new THREE.InstancedMesh(grassGeo, grassMat, GRASS_N);
grass.frustumCulled = false;
scene.add(grass);

const grassOff = Array.from({ length: GRASS_N }, (_, i) => {
  const a = i * 2.39996;
  const r = 2 + Math.sqrt(i / GRASS_N) * 26;
  return { x: Math.cos(a) * r, z: Math.sin(a) * r, ry: (i * 1.7) % Math.PI };
});
const grassDummy = new THREE.Object3D();
let lastGrassX = 1e9;
let lastGrassZ = 1e9;

const tickGrass = (): void => {
  requestAnimationFrame(tickGrass);
  if (Math.hypot(player.pos.x - lastGrassX, player.pos.z - lastGrassZ) < 2.5) return;
  lastGrassX = player.pos.x;
  lastGrassZ = player.pos.z;
  for (let i = 0; i < GRASS_N; i++) {
    const o = grassOff[i]!;
    const gx = player.pos.x + o.x;
    const gz = player.pos.z + o.z;
    const gy = getHeight(gx, gz);
    grassDummy.position.set(gx, gy, gz);
    grassDummy.rotation.set(0, o.ry, 0);
    grassDummy.scale.setScalar(gy < 2.2 ? 0.001 : 1);
    grassDummy.updateMatrix();
    grass.setMatrixAt(i, grassDummy.matrix);
  }
  grass.instanceMatrix.needsUpdate = true;
};
requestAnimationFrame(tickGrass);
document.querySelectorAll('#cross, #crosshair, .cross').forEach((el) => el.remove());
const plus = document.createElement('div');
plus.id = 'cross';
plus.style.cssText = 'position:fixed;left:50%;top:50%;width:12px;height:12px;transform:translate(-50%,-50%);pointer-events:none;z-index:15';
plus.innerHTML =
  '<div style="position:absolute;left:50%;top:0;width:1.5px;height:100%;transform:translateX(-50%);background:#fff;box-shadow:0 0 0 1px #000"></div>' +
  '<div style="position:absolute;top:50%;left:0;height:1.5px;width:100%;transform:translateY(-50%);background:#fff;box-shadow:0 0 0 1px #000"></div>';
$('ui').appendChild(plus);
for (const el of $('ui').querySelectorAll<HTMLElement>('*')) {
  if (el === plus || plus.contains(el)) continue;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || r.width > 24 || r.height > 24) continue;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  if (Math.hypot(cx - window.innerWidth / 2, cy - window.innerHeight / 2) < 12) el.remove();
}
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.BasicShadowMap;
let sunLight: THREE.DirectionalLight | null = null;
scene.traverse((o) => {
  if (o instanceof THREE.DirectionalLight && !sunLight) sunLight = o;
  if (o instanceof THREE.Mesh) {
    o.castShadow = true;
    o.receiveShadow = true;
  }
});
if (sunLight) {
  const sl = sunLight as THREE.DirectionalLight;
  sl.castShadow = true;
  sl.shadow.mapSize.set(512, 512);
  const sc = sl.shadow.camera;
  sc.left = -45;
  sc.right = 45;
  sc.top = 45;
  sc.bottom = -45;
  sc.near = 5;
  sc.far = 220;
  scene.add(sl.target);
  const tickSun = (): void => {
    requestAnimationFrame(tickSun);
    sl.target.position.set(player.pos.x, player.pos.y, player.pos.z);
    sl.position.set(player.pos.x + 55, player.pos.y + 85, player.pos.z + 35);
    sl.target.updateMatrixWorld();
  };
  requestAnimationFrame(tickSun);
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
scene.add(new THREE.HemisphereLight(0x9ecbff, 0x4f4634, 0.55));

const sunDir = new THREE.Vector3(55, 85, 35).normalize();
const sunDisc = new THREE.Mesh(
  new THREE.SphereGeometry(14, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xfff3c4, fog: false }),
);
const sunGlow = new THREE.Mesh(
  new THREE.SphereGeometry(28, 16, 12),
  new THREE.MeshBasicMaterial({ color: 0xffd27d, transparent: true, opacity: 0.28, fog: false, depthWrite: false }),
);
scene.add(sunDisc, sunGlow);

let shadowSweepT = 0;
const tickLook = (now: number): void => {
  requestAnimationFrame(tickLook);
  sunDisc.position.copy(camera.position).addScaledVector(sunDir, 420);
  sunGlow.position.copy(sunDisc.position);
  if (now - shadowSweepT < 1500) return;
  shadowSweepT = now;
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (!o.castShadow) o.castShadow = true;
    if (!o.receiveShadow) o.receiveShadow = true;
  });
};
requestAnimationFrame(tickLook);

const chatRow = $('chatrow');
chatRow.style.cssText =
  'position:fixed;left:10px;bottom:86px;width:min(82vw,340px);display:flex;gap:6px;align-items:center;padding:6px;border-radius:10px;background:#0b1018cc;border:1px solid #ffffff26;z-index:25;pointer-events:auto';
const chatInp = chatRow.querySelector('input');
if (chatInp) {
  chatInp.style.cssText =
    'flex:1;min-width:0;padding:7px 9px;border-radius:7px;border:1px solid #ffffff30;background:#141b26;color:#fff;font-size:16px;touch-action:manipulation;-webkit-user-select:text;user-select:text';
}
const chatLog = document.querySelector<HTMLElement>('#chat, #chatlog, .chat');
if (chatLog) {
  chatLog.style.cssText =
    'position:fixed;left:10px;bottom:136px;width:min(82vw,340px);max-height:130px;overflow-y:auto;padding:6px 8px;border-radius:10px;background:#0b101899;font-size:12px;line-height:1.35;text-shadow:0 1px 2px #000;pointer-events:none;z-index:18';
}
for (const [pr, label] of [
  ['1', 'Малое'],
  ['1.5', 'Среднее'],
  ['2', 'Большое'],
] as const) {
  const b = dSet.querySelector<HTMLButtonElement>(`button[data-pr="${pr}"]`);
  if (b) b.textContent = label;
}

const distWrap = document.createElement('div');
distWrap.style.cssText = 'margin-top:8px;display:flex;flex-direction:column;gap:4px';
distWrap.innerHTML = `<span id="distLbl">Дальность: 400 м</span><input id="distRng" type="range" min="180" max="800" step="20" value="400" style="width:100%;touch-action:pan-x">`;
$('tabGfx').appendChild(distWrap);

const distRng = $<HTMLInputElement>('distRng');
const applyDist = (v: number): void => {
  $('distLbl').textContent = `Дальность: ${v} м`;
  camera.far = v + 120;
  camera.updateProjectionMatrix();
  if (scene.fog instanceof THREE.Fog) {
    scene.fog.far = v;
    scene.fog.near = Math.round(v * 0.35);
  }
};
distRng.addEventListener('pointerdown', (e) => e.stopPropagation());
distRng.addEventListener('input', () => applyDist(Number(distRng.value)));

let fpsCap = 60;
let lastFrameT = 0;
const capRow = document.createElement('div');
capRow.className = 'row';
capRow.style.marginTop = '8px';
capRow.innerHTML = `<button data-cap="60">60 FPS</button><button data-cap="90">90 FPS</button><button data-cap="120">120 FPS</button>`;
$('tabGfx').appendChild(capRow);

const origRaf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (cb: FrameRequestCallback): number =>
  origRaf((now) => {
    if (fpsCap < 120 && now - lastFrameT < 1000 / fpsCap - 1.5) {
      window.requestAnimationFrame(cb);
      return;
    }
    lastFrameT = now;
    cb(now);
  });

capRow.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cap]');
  if (!b) return;
  fpsCap = Number(b.dataset.cap);
  capRow.querySelectorAll('button').forEach((x) => {
    x.style.background = x === b ? '#c84b2a' : '';
  });
});
dSet.style.background = 'linear-gradient(180deg,#151921f2,#0d1016f7)';
dSet.style.borderLeft = '1px solid #ffffff22';
dSet.style.padding = '12px';

const tabBar = dSet.querySelector<HTMLElement>('.row');
if (tabBar) {
  tabBar.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:8px 0 12px';
  const names: Record<string, string> = { gfx: 'Графика', hud: 'Управление', adm: 'Админ' };
  const paintTabs = (active: string): void => {
    tabBar.querySelectorAll<HTMLButtonElement>('button[data-st]').forEach((b) => {
      const k = b.dataset.st || '';
      if (names[k]) b.textContent = names[k];
      b.style.cssText = `padding:8px 6px;border-radius:8px;border:1px solid ${k === active ? '#e06d3b' : '#ffffff24'};background:${k === active ? '#c84b2a' : '#1d232e'};color:#fff;font-weight:600`;
    });
  };
  paintTabs('gfx');
  tabBar.addEventListener('click', (e) => {
    const k = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-st]')?.dataset.st;
    if (k) paintTabs(k);
  });
}

const addLbl = (parent: HTMLElement, before: Element | null, text: string): void => {
  if (!before) return;
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = 'margin:10px 0 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#9aa6b8';
  parent.insertBefore(el, before);
};

const tabGfx = $('tabGfx');
addLbl(tabGfx, tabGfx.querySelector('button[data-pr]')?.parentElement ?? null, 'Графика');
addLbl(tabGfx, tabGfx.querySelector('button[data-fog]')?.parentElement ?? null, 'Туман');
addLbl(tabGfx, $('tFps'), 'Счётчик кадров');
addLbl(tabGfx, distWrap, 'Прорисовка');
addLbl(tabGfx, capRow, 'Лимит FPS');

const tabHud = $('tabHud');
addLbl(tabHud, $('hudTarget'), 'Кнопка на экране');
addLbl(tabHud, tabHud.querySelector('button[data-mv]')?.parentElement ?? null, 'Сдвиг');
addLbl(tabHud, tabHud.querySelector('button[data-sc]')?.parentElement ?? null, 'Размер');
addLbl(tabHud, sensBox, 'Чувствительность');

const tabAdm = $('tabAdm');
addLbl(tabAdm, $('admAuth'), 'Доступ');
addLbl(tabAdm, $('admFly'), 'Режим');
addLbl(tabAdm, $('admItem').parentElement, 'Выдача предмета');
addLbl(tabAdm, $('admX').parentElement, 'Телепорт по координатам');
addLbl(tabAdm, $('admBot').parentElement, 'Боты');
fpsCap = 120;

const watchHpDeath = (): void => {
  origRaf(watchHpDeath);
    if (performance.now() < respawnBusyUntil) return;
  const deadNow = !player.alive || player.hp <= 0;
  if (deadNow && deadBox.style.display !== 'flex') {
    player.alive = false;
    lastDeath = { x: player.pos.x, z: player.pos.z };
    deadBox.style.display = 'flex';
    renderDead();
  }
};
origRaf(watchHpDeath);
const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
const actx = AudioCtx ? new AudioCtx() : null;
window.addEventListener('pointerdown', () => {
  if (actx && actx.state === 'suspended') void actx.resume();
});
const noiseShot = (dur: number, cutoff: number, vol: number): void => {
  if (!actx || actx.state !== 'running') return;
  const len = Math.floor(actx.sampleRate * dur);
  const buf = actx.createBuffer(1, len, actx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28));
  const src = actx.createBufferSource();
  src.buffer = buf;
  const flt = actx.createBiquadFilter();
  flt.type = 'lowpass';
  flt.frequency.setValueAtTime(cutoff, actx.currentTime);
  const gain = actx.createGain();
  gain.gain.setValueAtTime(vol, actx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, actx.currentTime + dur);
  src.connect(flt);
  flt.connect(gain);
  gain.connect(actx.destination);
  src.start();
};

$('bAttack').addEventListener('pointerdown', () => {
  const held = player.inventory.hotbar[player.inventory.selected]?.id;
  if (held === 'ak') noiseShot(0.14, 1500, 0.24);
  else if (held === 'rifle') noiseShot(0.2, 1100, 0.28);
  else if (held === 'revolver') noiseShot(0.12, 1900, 0.22);
});
const beep = (f0: number, f1: number, dur: number, type: OscillatorType, vol: number): void => {
  if (!actx || actx.state !== 'running') return;
  const t = actx.currentTime;
  const osc = actx.createOscillator();
  const gain = actx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(gain);
  gain.connect(actx.destination);
  osc.start(t);
  osc.stop(t + dur);
};
setInterval(() => {
  if (!actx || actx.state !== 'running' || !player.alive || Math.random() > 0.45) return;
  const base = 2400 + Math.random() * 1400;
  beep(base, base + 550, 0.06, 'sine', 0.025);
  setTimeout(() => beep(base + 400, base - 250, 0.08, 'sine', 0.022), 95);
}, 4200);
const unlockAudio = (): void => {
  if (!actx) return;
  if (actx.state !== 'running') void actx.resume();
};

let respawnBusyUntil = 0;
const doSpawn = (bag: BagPoint | null): void => {
  unlockAudio();
  if (bag) {
    const cd = performance.now() + 30000;
    for (const o of sleepBags) if (Math.hypot(o.x - bag.x, o.z - bag.z) <= 60) o.cdUntil = cd;
  }
  respawnBusyUntil = performance.now() + 1500;
  deadBox.style.display = 'none';
  if (bag) respawn(bag.x, bag.z);
  else respawn();
};

deadBox.addEventListener('pointerup', (e) => {
  const btn = (e.target as HTMLElement | null)?.closest('button');
  if (!btn || btn.disabled) return;
  const txt = (btn.textContent ?? '').trim();
  if (txt.toLowerCase() === 'пляж') {
    doSpawn(null);
    return;
  }
  const m = txt.match(/^Спалка (\d+)/);
  if (!m) return;
  const bag = sleepBags[Number(m[1]) - 1];
  if (!bag || performance.now() < bag.cdUntil) return;
  doSpawn(bag);
});
window.addEventListener('error', (e) => toast(`ERR:${e.lineno}:${e.message}`));
window.addEventListener('unhandledrejection', (e) => toast(`REJ:${String(e.reason)}`));
(() => {
  const cDeep = new THREE.Color(0x0b4870);     // глубокая вода
  const cShallow = new THREE.Color(0x22b5b5);  // бирюзовое мелководье у берега
  const cSand = new THREE.Color(0xe6cf95);     // мокрый/сухой песок пляжа
  const cGrass1 = new THREE.Color(0x3f7d2c);   // сочная трава у берега
  const cGrass2 = new THREE.Color(0x28541c);   // густая тёмная зелень в глубине
  const cRock = new THREE.Color(0x6e7378);     // скалы и вершины

  // Делаем мелкую траву (InstancedMesh) насыщеннее
  scene.traverse((o) => {
    if (o instanceof THREE.InstancedMesh && o.material instanceof THREE.MeshLambertMaterial) {
      if (o.material.color.g > o.material.color.r) {
        o.material.color.setHex(0x3b8026);
      }
    }
  });

  const paintChunk = (m: THREE.Mesh): void => {
    if (m.userData.painted) return;
    const pos = m.geometry.attributes.position;
    if (!pos || pos.count < 100) return;

    m.updateMatrixWorld(true);
    const cols = new Float32Array(pos.count * 3);
    const v = new THREE.Vector3();
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      const y = v.y;
      // Лёгкий шум по координатам, чтобы размыть прямую линию стыка песка и травы
      const n = Math.sin(v.x * 0.18) * Math.cos(v.z * 0.18) * 0.55 + Math.sin((v.x + v.z) * 0.07) * 0.35;
      const h = y + n;

      if (y < 0.25) {
        // Вода: переход от глубокого синего к бирюзовому у самого берега
        const t = THREE.MathUtils.clamp((y + 4.5) / 4.75, 0, 1);
        tmp.copy(cDeep).lerp(cShallow, t * t);
      } else if (h < 2.1) {
        // Пляж и плавный переход в траву
        const t = THREE.MathUtils.clamp((h - 1.1) / 1.0, 0, 1);
        tmp.copy(cSand).lerp(cGrass1, t * t * (3 - 2 * t));
      } else if (h < 14) {
        // Разные оттенки травы на холмах
        const t = THREE.MathUtils.clamp((h - 2.1) / 11.9, 0, 1);
        tmp.copy(cGrass1).lerp(cGrass2, t);
      } else {
        // Каменистые верхушки
        const t = THREE.MathUtils.clamp((h - 14) / 6, 0, 1);
        tmp.copy(cGrass2).lerp(cRock, t);
      }

      cols[i * 3] = tmp.r;
      cols[i * 3 + 1] = tmp.g;
      cols[i * 3 + 2] = tmp.b;
    }

    m.geometry.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    if (Array.isArray(m.material)) {
      m.material.forEach((mat) => { mat.vertexColors = true; mat.needsUpdate = true; });
    } else if (m.material) {
      if ('color' in m.material) (m.material as THREE.MeshLambertMaterial).color.setHex(0xffffff);
      m.material.vertexColors = true;
      m.material.needsUpdate = true;
    }
    m.userData.painted = true;
  };

  let lastPaint = 0;
  const tickPaint = (now: number): void => {
    requestAnimationFrame(tickPaint);
    if (now - lastPaint < 1200) return;
    lastPaint = now;
    scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.userData.painted) return;
      // Цепляем только широкие меши земли/воды (не деревья, ящики и постройки)
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const bb = o.geometry.boundingBox;
      if (bb && bb.max.x - bb.min.x > 16 && bb.max.z - bb.min.z > 16) {
        paintChunk(o);
      }
    });
  };
  requestAnimationFrame(tickPaint);
})();
(() => {
  const makeTex = (baseHex: string, specks: [string, number, number][], repeat: number): THREE.CanvasTexture => {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = baseHex;
    ctx.fillRect(0, 0, 128, 128);
    for (const [col, count, size] of specks) {
      ctx.fillStyle = col;
      for (let i = 0; i < count; i++) ctx.fillRect(Math.random() * 128, Math.random() * 128, size, size);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  const groundTex = makeTex('#ffffff', [['rgba(0,0,0,0.12)', 650, 2], ['rgba(255,255,255,0.16)', 400, 2]], 56);
  const waterTex = makeTex('#1484b8', [['#38d6e8', 350, 4], ['#094269', 350, 3], ['rgba(255,255,255,0.25)', 160, 2]], 72);

  let waterY = 0;
  scene.traverse((o) => {
    // Прячем старые плоские прямоугольники травы (PlaneGeometry 0.18x0.34)
    if (o instanceof THREE.InstancedMesh && o.geometry instanceof THREE.PlaneGeometry) {
      o.visible = false;
    }
    if (!(o instanceof THREE.Mesh)) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const bb = o.geometry.boundingBox;
    if (!bb || bb.max.x - bb.min.x <= 16) return;

    const mat = o.material as THREE.MeshLambertMaterial;
    if (!mat) return;
    if (mat.color && mat.color.b > mat.color.r * 1.15 && bb.max.y - bb.min.y < 2) {
      waterY = o.position.y + bb.max.y;
      o.material = new THREE.MeshPhongMaterial({
        map: waterTex,
        color: 0xffffff,
        specular: 0xfff0cc,
        shininess: 95,
        transparent: true,
        opacity: 0.92,
      });
    } else if ('map' in mat) {
      mat.map = groundTex;
      mat.needsUpdate = true;
    }
  });

  // Объёмные 3D-пучки травы
  const g1 = new THREE.PlaneGeometry(0.5, 0.48);
  g1.translate(0, 0.24, 0);
  const g2 = g1.clone().rotateY(Math.PI / 2);
  const tuftGeo = new THREE.BufferGeometry();
  const p1 = g1.attributes.position.array as Float32Array;
  const p2 = g2.attributes.position.array as Float32Array;
  const n1 = g1.attributes.normal.array as Float32Array;
  const n2 = g2.attributes.normal.array as Float32Array;
  const posArr = new Float32Array(p1.length + p2.length);
  const normArr = new Float32Array(n1.length + n2.length);
  posArr.set(p1, 0); posArr.set(p2, p1.length);
  normArr.set(n1, 0); normArr.set(n2, n1.length);
  tuftGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  tuftGeo.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  tuftGeo.setIndex([0, 2, 1, 2, 3, 1, 4, 6, 5, 6, 7, 5]);

  const TUFT_N = 900;
  const tufts = new THREE.InstancedMesh(tuftGeo, new THREE.MeshLambertMaterial({ color: 0x3b8026, side: THREE.DoubleSide }), TUFT_N);
  const ROCK_N = 180;
  const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(0.95, 0), new THREE.MeshLambertMaterial({ color: 0x767b80 }), ROCK_N);
  const FOAM_N = 180;
  const foamGeo = new THREE.PlaneGeometry(4.2, 1.4);
  foamGeo.rotateX(-Math.PI / 2);
  const foamMat = new THREE.MeshBasicMaterial({ color: 0xf0fbff, transparent: true, opacity: 0.55, depthWrite: false });
  const foam = new THREE.InstancedMesh(foamGeo, foamMat, FOAM_N);
  tufts.frustumCulled = rocks.frustumCulled = foam.frustumCulled = false;
  scene.add(tufts, rocks, foam);

  const off = Array.from({ length: TUFT_N }, (_, i) => {
    const a = i * 2.39996;
    const r = 1.5 + Math.sqrt(i / TUFT_N) * 52;
    return { x: Math.cos(a) * r, z: Math.sin(a) * r, ry: (i * 1.9) % Math.PI, sc: 0.8 + (i % 5) * 0.16 };
  });

  const dummy = new THREE.Object3D();
  let lastX = 1e9;
  let lastZ = 1e9;

  const tickEnv = (now: number): void => {
    requestAnimationFrame(tickEnv);
    waterTex.offset.x = (now * 0.00005) % 1;
    waterTex.offset.y = (now * 0.00003) % 1;
    foamMat.opacity = 0.35 + Math.sin(now * 0.003) * 0.22;

    if (Math.hypot(player.pos.x - lastX, player.pos.z - lastZ) < 2.5) return;
    lastX = player.pos.x;
    lastZ = player.pos.z;

    let rIdx = 0;
    let fIdx = 0;
    for (let i = 0; i < TUFT_N; i++) {
      const o = off[i]!;
      const gx = Math.round((player.pos.x + o.x) * 0.5) * 2 + Math.sin(i) * 0.6;
      const gz = Math.round((player.pos.z + o.z) * 0.5) * 2 + Math.cos(i) * 0.6;
      const relY = getHeight(gx, gz) - waterY;

      // Трава начинается там, где кончается песок (relY > 5.8)
      dummy.position.set(gx, waterY + relY - 0.03, gz);
      dummy.rotation.set(0, o.ry, 0);
      dummy.scale.setScalar(relY > 5.8 && relY < 22 ? o.sc : 0.0001);
      dummy.updateMatrix();
      tufts.setMatrixAt(i, dummy.matrix);

      // Валуны по всему пляжу (relY от 0.3 до 5.6)
      if (rIdx < ROCK_N && relY > 0.3 && relY < 5.6 && i % 4 === 0) {
        dummy.position.set(gx, waterY + relY - 0.18, gz);
        dummy.rotation.set(o.ry, o.ry * 1.3, o.ry * 0.7);
        dummy.scale.set(o.sc * 1.3, o.sc * 0.7, o.sc);
        dummy.updateMatrix();
        rocks.setMatrixAt(rIdx++, dummy.matrix);
      }

      // Пенный прибой у самой воды (relY от -0.2 до 0.8)
      if (fIdx < FOAM_N && relY >= -0.2 && relY <= 0.8 && i % 3 === 0) {
        dummy.position.set(gx, waterY + Math.max(0.05, relY + 0.05), gz);
        dummy.rotation.set(0, o.ry, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        foam.setMatrixAt(fIdx++, dummy.matrix);
      }
    }

    for (; rIdx < ROCK_N; rIdx++) { dummy.scale.setScalar(0.0001); dummy.updateMatrix(); rocks.setMatrixAt(rIdx, dummy.matrix); }
    for (; fIdx < FOAM_N; fIdx++) { dummy.scale.setScalar(0.0001); dummy.updateMatrix(); foam.setMatrixAt(fIdx, dummy.matrix); }

    tufts.instanceMatrix.needsUpdate = true;
    rocks.instanceMatrix.needsUpdate = true;
    foam.instanceMatrix.needsUpdate = true;
  };
  requestAnimationFrame(tickEnv);
})();
(() => {
  // 1. Отслеживаем урон, убийцу, дистанцию и время жизни
  let aliveSince = performance.now();
  let lastTrackHp = player.hp;
  let deathInfo = { killer: 'Неизвестно', weapon: '—', dist: 0 };

  const trackCombat = (): void => {
    requestAnimationFrame(trackCombat);
    if (player.alive && player.hp < lastTrackHp) {
      let bestBot: BotEntity | null = null;
      let bestBotD = 140;
      for (const b of world.bots) {
        if (!b.alive) continue;
        const d = Math.hypot(b.pos.x - player.pos.x, b.pos.z - player.pos.z);
        if (d < bestBotD) {
          bestBotD = d;
          bestBot = b;
        }
      }
      let bestBoarD = 5;
      for (const br of world.boars) {
        if (!br.alive) continue;
        const d = Math.hypot(br.pos.x - player.pos.x, br.pos.z - player.pos.z);
        if (d < bestBoarD) bestBoarD = d;
      }
      if (bestBoarD < 5 && bestBoarD < bestBotD) {
        deathInfo = { killer: 'Дикий кабан', weapon: 'Клыки', dist: bestBoarD };
      } else if (bestBot) {
        const wid = bestBot.inventory.hotbar[0]?.id;
        deathInfo = {
          killer: bestBot.name,
          weapon: wid ? nameRu(wid) : 'Кулаки',
          dist: bestBotD,
        };
      } else if (player.pos.y <= WATER_LEVEL + 0.1) {
        deathInfo = { killer: 'Утопление', weapon: 'Вода', dist: 0 };
      } else {
        deathInfo = { killer: 'Падение / Остров', weapon: '—', dist: 0 };
      }
    }
    lastTrackHp = player.hp;
  };
  requestAnimationFrame(trackCombat);

  // 2. Рендер карты с неровностями (hillshading по перепаду высот)
  const reliefBase = document.createElement('canvas');
  reliefBase.width = 512;
  reliefBase.height = 512;
  (() => {
    const c = reliefBase.getContext('2d')!;
    const img = c.createImageData(512, 512);
    const step = WORLD.SIZE / 512;
    for (let j = 0; j < 512; j++) {
      for (let i = 0; i < 512; i++) {
        const x = (i / 512) * WORLD.SIZE - MAP_HALF;
        const z = (j / 512) * WORLD.SIZE - MAP_HALF;
        const h = getHeight(x, z);
        const hx = getHeight(x + step, z);
        const hz = getHeight(x, z + step);
        const shade = clamp(1 + ((h - hx) * 0.65 + (h - hz) * 0.65) * 0.22, 0.52, 1.48);

        let r = 28, g = 88, b = 152;
        if (h <= WATER_LEVEL) {
          const depth = clamp(-h / 22, 0, 1);
          r = 46 - depth * 22;
          g = 135 - depth * 52;
          b = 185 - depth * 40;
        } else if (h < BEACH_MAX) {
          r = 226 * shade;
          g = 211 * shade;
          b = 152 * shade;
        } else if (h > 22) {
          const snow = clamp((h - 22) / 14, 0, 1);
          r = (110 + snow * 125) * shade;
          g = (115 + snow * 122) * shade;
          b = (120 + snow * 125) * shade;
        } else {
          const k = clamp(h / 22, 0, 1);
          r = (66 + k * 42) * shade;
          g = (124 - k * 24) * shade;
          b = (54 + k * 28) * shade;
        }
        const o = (j * 512 + i) * 4;
        img.data[o] = clamp(r, 0, 255);
        img.data[o + 1] = clamp(g, 0, 255);
        img.data[o + 2] = clamp(b, 0, 255);
        img.data[o + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
  })();

  // 3. Полноэкранная разметка окна смерти в стиле Oxide
  let selectedBagIdx = -1;
  deadBox.style.cssText =
    'position:fixed;inset:0;z-index:9500;background:#111419;display:none;flex-direction:row;align-items:stretch;justify-content:stretch;padding:0;gap:0;font-family:system-ui,-apple-system,sans-serif;color:#fff;pointer-events:auto;touch-action:manipulation';

  deadBox.innerHTML = `
    <div style="position:relative;flex:1;min-width:0;height:100%;background:#0e2236;overflow:hidden">
      <canvas id="oxDeadMap" style="width:100%;height:100%;display:block"></canvas>
    </div>
    <div style="width:min(38vw,310px);min-width:230px;height:100%;background:#181c22;border-left:1px solid #ffffff1f;display:flex;flex-direction:column;justify-content:space-between;padding:12px 14px;box-sizing:border-box;overflow-y:auto">
      <div>
        <div style="text-align:center;font-size:20px;font-weight:800;letter-spacing:.08em;margin-bottom:10px">ВЫ ПОГИБЛИ</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">КТО УБИЛ</div>
            <div id="oxKiller" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">—</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ОРУЖИЕ</div>
            <div id="oxWeapon" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">—</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ДИСТАНЦИЯ</div>
            <div id="oxDist" style="background:#9e3c2b;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0.0м</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ПРОЖИТО</div>
            <div id="oxAlive" style="background:#4b7832;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0м 0с</div>
          </div>
        </div>
        <div style="font-size:13px;font-weight:700;color:#cfd7e3;text-align:center;margin:6px 0">Выберите точку возрождения</div>
        <div id="oxSpawnList" style="display:flex;flex-direction:column;gap:6px;max-height:34vh;overflow-y:auto"></div>
      </div>
      <button id="oxRespawnBtn" style="width:100%;padding:13px;border-radius:6px;border:none;background:#568438;color:#fff;font-size:16px;font-weight:800;letter-spacing:.06em;margin-top:10px;touch-action:manipulation">ВОЗРОДИТЬСЯ</button>
    </div>
  `;
  const fmtAlive = (ms: number): string => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0 ? `${h}ч ${m}м ${sec}с` : `${m}м ${sec}с`;
  };

  const drawFullDeathScreen = (): void => {
    const cv = document.getElementById('oxDeadMap') as HTMLCanvasElement | null;
    if (!cv) return;
    const rect = cv.getBoundingClientRect();
    const W = Math.max(300, Math.round(rect.width || window.innerWidth * 0.65));
    const H = Math.max(240, Math.round(rect.height || window.innerHeight));
    cv.width = W;
    cv.height = H;
    const c = cv.getContext('2d')!;
    const size = Math.min(W, H);
    const ox = (W - size) / 2;
    const oy = (H - size) / 2;
    const toX = (wx: number): number => ox + ((wx + MAP_HALF) / WORLD.SIZE) * size;
    const toY = (wz: number): number => oy + ((wz + MAP_HALF) / WORLD.SIZE) * size;

    c.fillStyle = '#0e2236';
    c.fillRect(0, 0, W, H);
    c.drawImage(reliefBase, ox, oy, size, size);

    const cols = 8;
    const rows = 8;
    const letters = 'ABCDEFGH';
    c.strokeStyle = 'rgba(0,0,0,0.28)';
    c.lineWidth = 1;
    c.font = 'bold 10px sans-serif';
    for (let i = 0; i <= cols; i++) {
      const gx = ox + (i / cols) * size;
      c.beginPath();
      c.moveTo(gx, oy);
      c.lineTo(gx, oy + size);
      c.stroke();
      if (i < cols) {
        c.fillStyle = 'rgba(255,255,255,0.75)';
        c.fillText(letters[i]!, gx + 4, oy + 12);
      }
    }
    for (let j = 0; j <= rows; j++) {
      const gy = oy + (j / rows) * size;
      c.beginPath();
      c.moveTo(ox, gy);
      c.lineTo(ox + size, gy);
      c.stroke();
      if (j < rows) {
        c.fillStyle = 'rgba(255,255,255,0.75)';
        c.fillText(String(j + 1), ox + 4, gy + 24);
      }
    }

    c.strokeStyle = '#9e7346';
    c.lineWidth = 2.5;
    for (const r of world.roads) {
      c.beginPath();
      c.moveTo(toX(r.a.x), toY(r.a.z));
      c.lineTo(toX(r.b.x), toY(r.b.z));
      c.stroke();
    }

    c.font = 'bold 11px sans-serif';
    c.textAlign = 'center';
    for (const p of world.pois) {
      const px = toX(p.pos.x);
      const py = toY(p.pos.z);
      c.fillStyle = '#fff';
      c.fillRect(px - 3, py - 3, 6, 6);
      c.strokeStyle = '#000';
      c.lineWidth = 3;
      c.strokeText(p.name.toUpperCase(), px, py + 14);
      c.fillText(p.name.toUpperCase(), px, py + 14);
    }
    c.textAlign = 'left';

    const now = performance.now();
    sleepBags.forEach((b, i) => {
      const bx = toX(b.x);
      const by = toY(b.z);
      const ready = now >= b.cdUntil;
      c.fillStyle = selectedBagIdx === i ? '#ffd23a' : ready ? '#4caf50' : '#777';
      c.beginPath();
      c.arc(bx, by, 7, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = '#000';
      c.lineWidth = 2;
      c.stroke();
      c.fillStyle = '#fff';
      c.font = 'bold 10px sans-serif';
      c.fillText(`Спалка ${i + 1}`, bx + 9, by + 3);
    });

    const dp = lastDeath ?? { x: player.pos.x, z: player.pos.z };
    const dx = toX(dp.x);
    const dy = toY(dp.z);
    c.fillStyle = '#c83228';
    c.beginPath();
    c.arc(dx, dy, 10, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#fff';
    c.lineWidth = 2;
    c.stroke();
    c.beginPath();
    c.moveTo(dx - 4, dy - 4);
    c.lineTo(dx + 4, dy + 4);
    c.moveTo(dx + 4, dy - 4);
    c.lineTo(dx - 4, dy + 4);
    c.stroke();

    const kEl = document.getElementById('oxKiller');
    const wEl = document.getElementById('oxWeapon');
    const dEl = document.getElementById('oxDist');
    const aEl = document.getElementById('oxAlive');
    if (kEl) kEl.textContent = deathInfo.killer;
    if (wEl) wEl.textContent = deathInfo.weapon;
    if (dEl) dEl.textContent = `${deathInfo.dist.toFixed(1)}м`;
    if (aEl) aEl.textContent = fmtAlive(now - aliveSince);

    const listEl = document.getElementById('oxSpawnList');
    if (listEl) {
      let html = `<button data-sidx="-1" style="display:flex;align-items:center;gap:8px;padding:9px 10px;border-radius:6px;border:1px solid ${selectedBagIdx === -1 ? '#7cb342' : '#ffffff22'};background:${selectedBagIdx === -1 ? '#2a3326' : '#232830'};color:#fff;font-size:13px;font-weight:700;text-align:left;touch-action:manipulation"><span>↻</span><span>Случайная точка</span></button>`;
      sleepBags.forEach((b, i) => {
        const left = Math.max(0, Math.ceil((b.cdUntil - now) / 1000));
        const active = selectedBagIdx === i;
        html += `<button data-sidx="${i}" ${left > 0 ? 'disabled' : ''} style="display:flex;justify-content:space-between;align-items:center;padding:9px 10px;border-radius:6px;border:1px solid ${active ? '#7cb342' : '#ffffff22'};background:${active ? '#2a3326' : '#232830'};color:#fff;font-size:13px;font-weight:700;opacity:${left > 0 ? 0.5 : 1};touch-action:manipulation"><span>Спалка #${i + 1}</span><span style="font-size:11px;color:#9aa6b8">${left > 0 ? left + 'с' : 'Готово'}</span></button>`;
      });
      listEl.innerHTML = html;
    }
  };

  document.getElementById('oxSpawnList')?.addEventListener(
    'pointerdown',
    (e) => {
            const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-sidx]');
      if (!b || b.disabled) return;
      e.stopImmediatePropagation();
      selectedBagIdx = Number(b.dataset.sidx);
      drawFullDeathScreen();
    },
    true,
  );

  document.getElementById('oxRespawnBtn')?.addEventListener(
    'pointerdown',
    (e) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      unlockAudio();
      const bag = selectedBagIdx >= 0 ? sleepBags[selectedBagIdx] ?? null : null;
      if (bag && performance.now() < bag.cdUntil) {
        toast('Спалка на перезарядке');
        return;
      }
      if (bag) {
        const cd = performance.now() + 30000;
        for (const o of sleepBags) if (Math.hypot(o.x - bag.x, o.z - bag.z) <= 60) o.cdUntil = cd;
      }
      respawnBusyUntil = performance.now() + 2000;
      const oldDead = document.getElementById('dead');
      if (oldDead) oldDead.style.display = 'none';

      if (bag) respawn(bag.x, bag.z);
      else respawn();

      aliveSince = performance.now();
      lastTrackHp = player.hp;
      selectedBagIdx = -1;
      deadBox.style.display = 'none';
      toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
    },
    true,
  );

  let lastRedraw = 0;
  const watchFullDead = (now: number): void => {
    requestAnimationFrame(watchFullDead);
    const oldDead = document.getElementById('dead');
    if (oldDead && oldDead.style.display === 'flex') {
      oldDead.style.display = 'none';
      if (deadBox.style.display !== 'flex') {
        lastDeath = { x: player.pos.x, z: player.pos.z };
        deadBox.style.display = 'flex';
        drawFullDeathScreen();
      }
    }
    if (deadBox.style.display === 'flex' && now - lastRedraw > 900) {
      lastRedraw = now;
      drawFullDeathScreen();
    }
  };
  requestAnimationFrame(watchFullDead);
})();
// ───────────── АВТОФИКС: КАМЕРА, РЕНДЕР И ВОЗРОЖДЕНИЕ ─────────────
(() => {
  // 1. Снимаем тормозящий ограничитель FPS и перезапускаем рендер
  fpsCap = 120;

  // 2. Чиним поворот экрана (заменяем zoneR без сломанного synthMove)
  const oldR = document.getElementById('zoneR');
  if (oldR) {
    const newR = oldR.cloneNode(true) as HTMLElement;
    oldR.replaceWith(newR);
    let rId = -1;
    let rx = 0;
    let ry = 0;
    let moved = 0;
    newR.addEventListener('pointerdown', (e) => {
      if (rId !== -1) return;
      rId = e.pointerId;
      try { newR.setPointerCapture(e.pointerId); } catch {}
      rx = e.clientX;
      ry = e.clientY;
      moved = 0;
    });
    newR.addEventListener('pointermove', (e) => {
      if (e.pointerId !== rId) return;
      const mul = sens.all * (camera.fov < 60 ? sens.ads : sens.hip);
      const dx = (e.clientX - rx) * mul;
      const dy = (e.clientY - ry) * mul;
      rx = e.clientX;
      ry = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      player.yaw -= dx * 0.0045;
      player.pitch = clamp(player.pitch - dy * 0.0045, -1.5, 1.5);
    });
    const endR = (e: PointerEvent): void => {
      if (e.pointerId !== rId) return;
      rId = -1;
      if (e.pointerType === 'mouse' && moved < 4 && e.type === 'pointerup') doAttack();
    };
    newR.addEventListener('pointerup', endR);
    newR.addEventListener('pointercancel', endR);
  }

  // 3. Чиним выбор спалки и кнопку «ВОЗРОДИТЬСЯ»
  let pickedIdx = -1;
  const listEl = document.getElementById('oxSpawnList');
  const respBtn = document.getElementById('oxRespawnBtn');

  if (listEl) {
    const cleanList = listEl.cloneNode(true) as HTMLElement;
    listEl.replaceWith(cleanList);
    const pick = (e: Event): void => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-sidx]');
      if (!btn || btn.disabled) return;
      e.stopPropagation();
      pickedIdx = Number(btn.dataset.sidx);
      cleanList.querySelectorAll<HTMLButtonElement>('button[data-sidx]').forEach((b) => {
        const active = Number(b.dataset.sidx) === pickedIdx;
        b.style.borderColor = active ? '#7cb342' : '#ffffff22';
        b.style.background = active ? '#2a3326' : '#232830';
      });
    };
    cleanList.addEventListener('click', pick);
    cleanList.addEventListener('pointerup', pick);
  }

  if (respBtn) {
    const cleanResp = respBtn.cloneNode(true) as HTMLElement;
    respBtn.replaceWith(cleanResp);
    const doResp = (e: Event): void => {
      e.stopPropagation();
      e.preventDefault();
      unlockAudio();
      const bag = pickedIdx >= 0 ? (sleepBags[pickedIdx] ?? null) : null;
      if (bag && performance.now() < bag.cdUntil) {
        toast('Спалка на перезарядке');
        return;
      }
      if (bag) {
        const cd = performance.now() + 30000;
        for (const o of sleepBags) {
          if (Math.hypot(o.x - bag.x, o.z - bag.z) <= 60) o.cdUntil = cd;
        }
      }
      respawnBusyUntil = performance.now() + 3000;
      const oldDead = document.getElementById('dead');
      if (oldDead) oldDead.style.display = 'none';
      deadBox.style.display = 'none';

      if (bag) respawn(bag.x, bag.z);
      else respawn();

      camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
      updateChunks();
      streamStatics();
      saveSolo();

      pickedIdx = -1;
      toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
    };
    cleanResp.addEventListener('click', doResp);
    cleanResp.addEventListener('pointerup', doResp);
  }
})();
// ───────────── ФИКС ЗАВИСАНИЯ 3D-ЭКРАНА, КАМЕРЫ И ВОЗРОЖДЕНИЯ ─────────────
(() => {
  // 1. Возвращаем родной requestAnimationFrame (снимаем заморозку рендера)
  window.requestAnimationFrame = origRaf;
  lastT = performance.now();
  origRaf(frame);

  // 2. Чиним поворот камеры на iPhone Safari (убираем сломанный synthMove)
  const oldR = document.getElementById('zoneR');
  if (oldR) {
    const newR = oldR.cloneNode(true) as HTMLElement;
    oldR.replaceWith(newR);
    let rId = -1;
    let rx = 0;
    let ry = 0;
    let moved = 0;

    newR.addEventListener('pointerdown', (e) => {
      if (rId !== -1) return;
      rId = e.pointerId;
      try { newR.setPointerCapture(e.pointerId); } catch {}
      rx = e.clientX;
      ry = e.clientY;
      moved = 0;
    });

    newR.addEventListener('pointermove', (e) => {
      if (e.pointerId !== rId) return;
      const mul = sens.all * (camera.fov < 60 ? sens.ads : sens.hip);
      const dx = (e.clientX - rx) * mul;
      const dy = (e.clientY - ry) * mul;
      rx = e.clientX;
      ry = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      player.yaw -= dx * 0.0045;
      player.pitch = clamp(player.pitch - dy * 0.0045, -1.5, 1.5);
    });

    const endR = (e: PointerEvent): void => {
      if (e.pointerId !== rId) return;
      rId = -1;
      if (e.pointerType === 'mouse' && moved < 4 && e.type === 'pointerup') doAttack();
    };
    newR.addEventListener('pointerup', endR);
    newR.addEventListener('pointercancel', endR);
  }

  // 3. Гарантированный перенос на пляж или спалку при нажатии на любую кнопку возрождения
  let pickedBag = -1;

  const teleportRespawn = (bagIdx: number): void => {
    unlockAudio();
    const bag = bagIdx >= 0 ? (sleepBags[bagIdx] ?? null) : null;
    if (bag && performance.now() < bag.cdUntil) {
      toast('Спалка на перезарядке');
      return;
    }
    if (bag) {
      const cd = performance.now() + 30000;
      for (const o of sleepBags) {
        if (Math.hypot(o.x - bag.x, o.z - bag.z) <= 60) o.cdUntil = cd;
      }
    }

    respawnBusyUntil = performance.now() + 3000;
    const oldDead = document.getElementById('dead');
    if (oldDead) oldDead.style.display = 'none';
    deadBox.style.display = 'none';

    if (bag) respawn(bag.x, bag.z);
    else respawn();

    camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
    updateChunks();
    streamStatics();
    renderer.render(scene, camera);
    saveSolo();

    pickedBag = -1;
    toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
  };

  const handleDeadTap = (e: Event): void => {
    const btn = (e.target as HTMLElement | null)?.closest('button');
    if (!btn || btn.disabled) return;
    e.stopImmediatePropagation();
    e.preventDefault();

    const sidx = btn.dataset.sidx;
    if (sidx !== undefined) {
      pickedBag = Number(sidx);
      deadBox.querySelectorAll<HTMLButtonElement>('button[data-sidx]').forEach((b) => {
        const active = Number(b.dataset.sidx) === pickedBag;
        b.style.borderColor = active ? '#7cb342' : '#ffffff22';
        b.style.background = active ? '#2a3326' : '#232830';
      });
      return;
    }

    if (btn.id === 'oxRespawnBtn') {
      teleportRespawn(pickedBag);
      return;
    }

    const txt = (btn.textContent ?? '').trim();
    if (txt.toLowerCase().startsWith('пляж')) {
      teleportRespawn(-1);
      return;
    }
    const m = txt.match(/^Спалка\s*#?(\d+)/i);
    if (m) {
      teleportRespawn(Number(m[1]) - 1);
    }
  };

  deadBox.addEventListener('pointerup', handleDeadTap, true);
  deadBox.addEventListener('click', handleDeadTap, true);
})();
