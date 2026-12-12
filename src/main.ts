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

// Единые хитбоксы (сферы относительно pos сущности) — и для луча, и для снарядов
const HITBOX = {
  botHead: { y: 1.65, r: 0.28 },
  botTorso: { y: 1.1, r: 0.48 },
  botLegs: { y: 0.5, r: 0.45 },
  boar: { y: 0.65, r: 0.75 },
  barrel: { y: 0.5, r: 0.55 },
} as const;
const PROJ_STEP = 0.5;

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
function hash01(n: number): number {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}
const cellKey = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);
const nameRu = (id: ItemId): string => ITEM_NAME_RU[id] ?? id;
const escHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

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

// ───────────── Заправка: общие размеры для мешей и коллизий ─────────────
interface GasPart {
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  color: number;
  round?: boolean;
}
const GAS = {
  shopW: 8,
  shopD: 6,
  shopH: 3.2,
  shopZ: -10,
  wall: 0.3,
  doorW: 2,
  doorH: 2.4,
  canW: 12,
  canD: 8,
  canY: 4.5,
  canT: 0.4,
  colS: 0.4,
  colX: 5,
  colZ: 3,
};
function buildGasParts(): GasPart[] {
  const s = GAS;
  const out: GasPart[] = [];
  const add = (x: number, y: number, z: number, sx: number, sy: number, sz: number, color: number, round = false): void => {
    out.push({ x, y, z, sx, sy, sz, color, round });
  };
  const wallCol = 0xe3e0d0;
  const zf = s.shopZ + s.shopD / 2 - s.wall / 2;
  const zb = s.shopZ - s.shopD / 2 + s.wall / 2;
  const segW = (s.shopW - s.doorW) / 2;
  const segX = s.doorW / 2 + segW / 2;
  // магазин: стены с проёмом, перемычка, крыша
  add(0, s.shopH / 2, zb, s.shopW, s.shopH, s.wall, wallCol);
  add(-s.shopW / 2 + s.wall / 2, s.shopH / 2, s.shopZ, s.wall, s.shopH, s.shopD, wallCol);
  add(s.shopW / 2 - s.wall / 2, s.shopH / 2, s.shopZ, s.wall, s.shopH, s.shopD, wallCol);
  add(-segX, s.shopH / 2, zf, segW, s.shopH, s.wall, wallCol);
  add(segX, s.shopH / 2, zf, segW, s.shopH, s.wall, wallCol);
  add(0, s.doorH + (s.shopH - s.doorH) / 2, zf, s.doorW, s.shopH - s.doorH, s.wall, wallCol);
  add(0, s.shopH + 0.15, s.shopZ, s.shopW + 0.4, 0.3, s.shopD + 0.4, 0xb9b5a4);
  // прилавок и стеллажи
  add(2.6, 0.5, s.shopZ + 1, 2.6, 1.0, 0.8, 0x8a5a2b);
  add(2.6, 1.04, s.shopZ + 1, 2.8, 0.08, 1.0, 0x3d3d3d);
  add(-3.2, 0.9, s.shopZ, 0.7, 1.8, 3.2, 0x7a5230);
  add(0, 0.8, s.shopZ - 1.8, 3.0, 1.6, 0.6, 0x7a5230);
  // навес и колонны
  add(0, s.canY, 0, s.canW, s.canT, s.canD, 0xd8d8d8);
  const colH = s.canY - s.canT / 2;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) add(sx * s.colX, colH / 2, sz * s.colZ, s.colS, colH, s.colS, 0x888888, true);
  }
  // колонки (бензоколонки)
  for (const sx of [-1, 1]) {
    add(sx * 2, 0.75, 0, 1, 1.5, 0.8, 0xc0392b);
    add(sx * 2, 1.55, 0, 1.1, 0.1, 0.9, 0x333333);
  }
  return out;
}
const GAS_PARTS: GasPart[] = buildGasParts();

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

function addPoiSolids(): void {
  for (const p of world.pois) {
    if (p.kind !== 'gas_station') continue;
    const gy = getHeight(p.pos.x, p.pos.z);
    for (const g of GAS_PARTS) addSolid(boxAt(p.pos.x + g.x, gy + g.y, p.pos.z + g.z, g.sx, g.sy, g.sz));
  }
}

function rebuildColliders(): void {
  const last = world.pieces[world.pieces.length - 1];
  const sig = `${world.pieces.length}:${last ? last.id : 0}:${world.doors.length}`;
  if (sig === colliderSig) return;
  colliderSig = sig;
  solidGrid.clear();
  surfGrid.clear();
  addPoiSolids();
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

// Мелкий шаг вдоль отрезка снаряда (стены 0.2–0.3 м не пролетаются насквозь)
function solidAlong(o: THREE.Vector3, d: THREE.Vector3, len: number): number | null {
  const n = Math.max(1, Math.ceil(len / 0.1));
  for (let i = 1; i <= n; i++) {
    const t = (len * i) / n;
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    if (y < getHeight(x, z) || pointInSolid(x, y, z)) return t;
  }
  return null;
}

// ───────────── Рендер ─────────────
const dprNow = window.devicePixelRatio || 1;
const gfx = { pr: dprNow >= 2 ? 2 : dprNow >= 1.5 ? 1.5 : 1, view: 5, fog: true };

const renderer = new THREE.WebGLRenderer({ antialias: dprNow < 2, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = false;
renderer.setPixelRatio(gfx.pr);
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
const fog = new THREE.Fog(0x8ec9ff, 140, 380);
scene.fog = fog;
const hemi = new THREE.HemisphereLight(0xdfeaff, 0x5a5a44, 1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff2d6, 1);
sun.position.set(80, 150, 40);
scene.add(sun);

function applyGfx(): void {
  renderer.setPixelRatio(gfx.pr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  fog.near = gfx.view * 28;
  fog.far = gfx.view * 76;
  scene.fog = gfx.fog ? fog : null;
}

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
  fog.color.copy(sky);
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
      for (const part of GAS_PARTS) {
        const geo = part.round
          ? new THREE.CylinderGeometry(part.sx / 2, part.sx / 2, part.sy, 8)
          : boxGeo(part.sx, part.sy, part.sz);
        g.add(mk(geo, part.color, part.x, part.y, part.z));
      }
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

// ───────────── Модели оружия (общие для рук игрока и ботов) ─────────────
function buildWeapon(id: ItemId | null): THREE.Group {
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
    default: {
      const m = mk(gRockSm, id ? 0x8d9096 : 0xe0b48f, 0, 0, 0);
      m.scale.setScalar(0.18);
      g.add(m);
    }
  }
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
  weaponId: string;
  weapon: THREE.Object3D | null;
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
  const rig: HumanRig = { legL, legR, armL, armR, helm, chest, weaponId: '', weapon: null, phase: 0, last: new THREE.Vector3() };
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

// Кэш моделей оружия ботов: прототип строится один раз, на бота — клон (геометрия/материалы общие)
const RANGED_WEAPONS = new Set<string>(['ak', 'rifle', 'revolver', 'bow', 'launcher']);
const botWeaponProto = new Map<string, THREE.Object3D>();
function botWeaponModel(id: string): THREE.Object3D {
  let proto = botWeaponProto.get(id);
  if (!proto) {
    proto = new THREE.Group();
    const w = new THREE.Group();
    w.add(buildWeapon(id as ItemId));
    if (RANGED_WEAPONS.has(id)) {
      w.rotation.x = Math.PI / 2;
      w.position.set(0, -0.75, 0.05);
    } else {
      w.position.set(0, -0.5, 0.05);
    }
    proto.add(w);
    botWeaponProto.set(id, proto);
  }
  return proto.clone();
}
// Поле оружия бота читаем без привязки к типу (контракт ./types не меняем)
function botWeaponId(b: BotEntity): string {
  const r = b as unknown as { weapon?: string | null; held?: string | null };
  return r.weapon ?? r.held ?? '';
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
  const wid = botWeaponId(b);
  if (rig.weaponId !== wid) {
    if (rig.weapon) rig.armR.remove(rig.weapon);
    rig.weapon = wid ? botWeaponModel(wid) : null;
    if (rig.weapon) rig.armR.add(rig.weapon);
    rig.weaponId = wid;
  }
  if (rig.weapon && RANGED_WEAPONS.has(wid)) rig.armR.rotation.x = -1.35;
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
  const view = gfx.view;
  const pcx = Math.floor(player.pos.x / CHUNK);
  const pcz = Math.floor(player.pos.z / CHUNK);
  chunkBudget = 3;
  const wanted: [number, number, number][] = [];
  for (let dx = -view; dx <= view; dx++) {
    for (let dz = -view; dz <= view; dz++) {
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
    if (Math.abs(sx - pcx) > view + 2 || Math.abs(sz - pcz) > view + 2) {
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
  g.add(buildWeapon(id));
  g.position.set(0.32, -0.3, -0.55);
  g.rotation.y = -0.15;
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
let lastDeathPos: { x: number; z: number } | null = null;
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
#zoneL,#zoneR{position:absolute;top:0;bottom:0;z-index:1}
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
button.on{background:#2a8a3acc}
#menu{position:absolute;right:calc(10px + env(safe-area-inset-right));top:calc(10px + env(safe-area-inset-top));display:flex;flex-direction:row;flex-wrap:wrap;justify-content:flex-end;gap:6px;max-width:62vw}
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
.drawer{position:fixed;top:0;bottom:0;z-index:30;width:min(86vw,370px);background:#101820ee;padding:calc(12px + env(safe-area-inset-top)) 12px calc(12px + env(safe-area-inset-bottom));overflow:auto;transition:transform .2s;pointer-events:auto;touch-action:pan-y;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
#dBag{left:0;transform:translateX(-105%)}#dMap{right:0;transform:translateX(105%)}
#dSet{left:0;transform:translateX(-105%);width:min(74vw,340px)}
#ui .drawer.open{transform:none}
.drawer h3,.drawer h4{margin:8px 0 4px}
.drawer input,.drawer select{font-size:16px;padding:6px 8px;border-radius:8px;border:1px solid #fff5;background:#000c;color:#fff;min-width:0;-webkit-user-select:text;user-select:text}
#aKey{flex:1}#aX,#aZ{width:84px}#aItem,#aBot{flex:1}
.grid{display:grid;grid-template-columns:repeat(5,48px);gap:4px;margin:8px 0}
.row{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin:6px 0}
#craft button{display:block;width:100%;margin:3px 0;text-align:left;font-size:12px}
#craft button:disabled{opacity:.4}
#mapc{width:100%;background:#000;border-radius:8px}
#panel{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);background:#101820ee;padding:12px;border-radius:14px;display:none;pointer-events:auto;max-width:94vw;z-index:30;touch-action:pan-y;-webkit-overflow-scrolling:touch}
#bar{position:absolute;left:50%;transform:translateX(-50%);bottom:calc(64px + env(safe-area-inset-bottom));display:none;gap:5px;flex-wrap:wrap;justify-content:center;max-width:92vw}
#chatrow{position:absolute;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top));display:none;gap:6px}
#chatrow input{flex:1;font-size:16px;padding:8px;border-radius:8px;border:1px solid #fff5;background:#000c;color:#fff;-webkit-user-select:text;user-select:text}
#dead{position:absolute;inset:0;background:#400c;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;font-size:22px;pointer-events:auto}
#menu,#bar,#bSprint,#bAttack,#bUse,#bJump,#hotbar{z-index:10}
#ui #menu button{padding:6px 9px;font-size:12px;touch-action:manipulation}
#chatrow,#dead{z-index:20}
#chatrow input,#dead button{touch-action:manipulation}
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
<div id="menu"><button class="pb" id="bBag">Рюкзак</button><button class="pb" id="bMap">Карта</button><button class="pb" id="bChat">Чат</button><button class="pb" id="bBuild">Стройка</button><button class="pb" id="bSet">Меню</button></div>
<button class="pb" id="bSprint">Спринт: выкл</button>
<button class="pb" id="bAttack">Удар</button><button class="pb" id="bUse">E</button><button class="pb" id="bJump">↑</button>
<div id="bar"><button class="pb" id="bKind"></button><button class="pb" id="bRot">Поворот</button><button class="pb" id="bLvU">Этаж ▲</button><button class="pb" id="bLvD">Этаж ▼</button><button class="pb" id="bPlace">Поставить</button><button class="pb" id="bUpg">Улучшить</button></div>
<div id="hotbar"></div>
<div id="dBag" class="drawer"><h3>Рюкзак</h3><div class="row" id="armorRow"></div><div class="grid" id="bpGrid"></div><button id="bDrop">Выбросить выбранное</button><h3>Крафт</h3><div id="craft"></div></div>
<div id="dMap" class="drawer"><h3>Карта</h3><canvas id="mapc" width="320" height="320"></canvas></div>
<div id="dSet" class="drawer">
<h3>Меню</h3>
<div id="fpsT">FPS: —</div>
<h4>Графика</h4>
<div class="row" id="gPr"><span>Разрешение:</span><button data-pr="1">1×</button><button data-pr="1.5">1.5×</button><button data-pr="2">2×</button></div>
<div class="row" id="gView"><span>Дальность:</span><button data-view="3">3</button><button data-view="4">4</button><button data-view="5">5</button><button data-view="6">6</button></div>
<div class="row"><button id="gFog">Туман: вкл</button></div>
<h4>Кнопки</h4>
<div class="row"><select id="sBtn"></select></div>
<div class="row"><button data-k="l">←</button><button data-k="r">→</button><button data-k="u">↑</button><button data-k="d">↓</button></div>
<div class="row"><button data-k="m">Масштаб −</button><button data-k="p">Масштаб +</button></div>
<div class="row"><button id="kReset">Сброс</button></div>
<div id="kInfo"></div>
<h4>Админ</h4>
<div class="row" id="aLoginRow"><input id="aKey" type="password" placeholder="Ключ" autocomplete="off"><button id="aLogin">Войти</button></div>
<div id="aBox" style="display:none">
<div class="row"><button id="aFly">Полёт: выкл</button></div>
<div class="row"><select id="aItem"></select></div>
<div class="row"><button data-give="1">+1</button><button data-give="10">+10</button><button data-give="64">+64</button></div>
<div id="aPos"></div>
<div class="row"><input id="aX" type="number" inputmode="decimal" placeholder="X"><input id="aZ" type="number" inputmode="decimal" placeholder="Z"><button id="aTp">ТП</button></div>
<div class="row"><select id="aBot"></select></div>
<div class="row"><button id="aToBot">К нему</button><button id="aBotHere">Ко мне</button></div>
</div>
<div class="row"><button id="sClose">Закрыть</button></div>
</div>
<div id="panel"><h3 id="pTitle"></h3><div class="grid" id="pGrid"></div><div id="pInfo"></div><button id="pFur">Вкл/Выкл</button> <button id="pClose">Закрыть</button></div>
<div id="chatrow"><input id="chatIn" maxlength="120" placeholder="Сообщение или /команда"><button id="chatSend">→</button></div>
<div id="dead"><div>Вы погибли</div><button id="bResp">Возродиться</button></div>`;
document.body.appendChild(ui);
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// Тап через pointerdown (без дублирующего click) — надёжно на iPhone Safari и Android
function onTap(el: HTMLElement, fn: () => void): void {
  el.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
    fn();
  });
}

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
let setOpen = false;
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
    for (let i = 0; i < arr.length; i++) {
      const cur = arr[i];
      if (cur && canMerge(cur, s)) return { area, index: i };
    }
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
  for (let i = 0; i < arr.length; i++) {
    const cur = arr[i];
    if (cur && canMerge(cur, s)) return { area, index: i, containerId: id };
  }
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
    if (to) {
      toastResult(moveItem(world, player, ref, to));
      updateCraft();
    }
    return;
  }
  if (bagOpen || ref.area === 'armor') {
    if (!uiSel) {
      if (refStack(ref)) uiSel = ref;
    } else {
      if (!sameRef(uiSel, ref)) {
        toastResult(moveItem(world, player, uiSel, ref));
        updateCraft();
      }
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
  updateCraft();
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
  if (v) setSet(false);
  $('dBag').classList.toggle('open', v);
  if (v) updateCraft();
  if (!v) {
    uiSel = null;
    closePanel();
  }
}
function setMap(v: boolean): void {
  mapOpen = v;
  if (v) setSet(false);
  $('dMap').classList.toggle('open', v);
  if (v) drawMap();
}
onTap($('bBag'), () => setBag(!bagOpen));
onTap($('bMap'), () => setMap(!mapOpen));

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
  c.lineJoin = 'round';
  for (const p of world.pois) {
    c.fillRect(mx(p.pos.x) - 3, mx(p.pos.z) - 3, 6, 6);
    c.strokeStyle = '#000';
    c.lineWidth = 3;
    c.strokeText(p.name, mx(p.pos.x) + 5, mx(p.pos.z) - 4);
    c.fillText(p.name, mx(p.pos.x) + 5, mx(p.pos.z) - 4);
  }
  if (lastDeathPos) {
    const dx = mx(lastDeathPos.x);
    const dz = mx(lastDeathPos.z);
    const cross = (): void => {
      c.beginPath();
      c.moveTo(dx - 6, dz - 6);
      c.lineTo(dx + 6, dz + 6);
      c.moveTo(dx + 6, dz - 6);
      c.lineTo(dx - 6, dz + 6);
      c.stroke();
    };
    c.lineCap = 'round';
    c.strokeStyle = '#000';
    c.lineWidth = 5;
    cross();
    c.strokeStyle = '#ff3b3b';
    c.lineWidth = 3;
    cross();
    c.lineCap = 'butt';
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
onTap($('bChat'), () => {
  if (!chatOpen) setSet(false);
  setChat(!chatOpen);
});

function findNamed(name: string): BotEntity | null {
  const n = name.toLowerCase();
  return world.bots.find((b) => b.name.toLowerCase() === n) ?? null;
}
function tpToBot(b: BotEntity): void {
  player.pos = { x: b.pos.x + 1.5, y: b.pos.y + 0.1, z: b.pos.z };
  ctl.vy = 0;
}
function bringBot(b: BotEntity): void {
  b.pos = { x: player.pos.x + 1.5, y: player.pos.y, z: player.pos.z };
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
      tpToBot(b);
      return `Телепорт к ${b.name}`;
    }
    case 'tphere': {
      const b = findNamed(args.join(' '));
      if (!b) return 'Цель не найдена';
      bringBot(b);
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

// ───────────── Шторка «Меню» (#dSet) ─────────────
interface BtnLayout {
  x: number;
  y: number;
  s: number;
}
const BTN_OPTS: [string, string][] = [
  ['bAttack', 'Удар (bAttack)'],
  ['bUse', 'Действие E (bUse)'],
  ['bJump', 'Прыжок (bJump)'],
  ['bSprint', 'Спринт (bSprint)'],
  ['menu', 'Ряд меню (menu)'],
];
const LS_BTN = 'ui_btn_layout_v1';
let btnLayout: Record<string, BtnLayout> = {};
function loadLayout(): void {
  try {
    const raw = localStorage.getItem(LS_BTN);
    if (!raw) return;
    const o = JSON.parse(raw) as Record<string, Partial<BtnLayout>>;
    for (const [id] of BTN_OPTS) {
      const v = o[id];
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.s)) {
        btnLayout[id] = { x: clamp(v.x!, -800, 800), y: clamp(v.y!, -800, 800), s: clamp(v.s!, 0.5, 2) };
      }
    }
  } catch {
    btnLayout = {};
  }
}
function saveLayout(): void {
  try {
    localStorage.setItem(LS_BTN, JSON.stringify(btnLayout));
  } catch {
    /* localStorage недоступен — работаем без сохранения */
  }
}
function applyLayout(id: string): void {
  const el = $(id);
  const l = btnLayout[id];
  if (!l) {
    el.style.transform = '';
    el.style.transformOrigin = '';
    return;
  }
  el.style.transform = `translate(${l.x}px,${l.y}px) scale(${l.s})`;
  el.style.transformOrigin = id === 'menu' ? 'top right' : 'center';
}
function selBtnId(): string {
  return $<HTMLSelectElement>('sBtn').value || 'bAttack';
}
function updateBtnInfo(): void {
  const id = selBtnId();
  const l = btnLayout[id] ?? { x: 0, y: 0, s: 1 };
  const label = BTN_OPTS.find((o) => o[0] === id)?.[1] ?? id;
  $('kInfo').textContent = `${label}: X ${l.x}, Y ${l.y}, масштаб ${l.s.toFixed(1)}`;
}
function nudgeBtn(dx: number, dy: number, ds: number): void {
  const id = selBtnId();
  const l = btnLayout[id] ?? { x: 0, y: 0, s: 1 };
  l.x = clamp(l.x + dx, -800, 800);
  l.y = clamp(l.y + dy, -800, 800);
  l.s = clamp(Math.round((l.s + ds) * 10) / 10, 0.5, 2);
  btnLayout[id] = l;
  applyLayout(id);
  saveLayout();
  updateBtnInfo();
}

$('sBtn').innerHTML = BTN_OPTS.map(([id, label]) => `<option value="${id}">${label}</option>`).join('');
$('aItem').innerHTML = (Object.keys(STACK_SIZE) as ItemId[]).map((i) => `<option value="${i}">${escHtml(nameRu(i))}</option>`).join('');
loadLayout();
for (const [id] of BTN_OPTS) applyLayout(id);
$('sBtn').addEventListener('change', updateBtnInfo);

let botSig = '';
function refreshGfxUi(): void {
  document.querySelectorAll<HTMLElement>('#gPr button').forEach((b) => b.classList.toggle('on', Number(b.dataset.pr) === gfx.pr));
  document.querySelectorAll<HTMLElement>('#gView button').forEach((b) => b.classList.toggle('on', Number(b.dataset.view) === gfx.view));
  $('gFog').textContent = `Туман: ${gfx.fog ? 'вкл' : 'выкл'}`;
  $('gFog').classList.toggle('on', gfx.fog);
}
function refreshSetUi(): void {
  const adm = player.isAdmin;
  $('aLoginRow').style.display = adm ? 'none' : 'flex';
  $('aBox').style.display = adm ? 'block' : 'none';
  $('aFly').textContent = `Полёт: ${ctl.fly ? 'вкл' : 'выкл'}`;
  $('aFly').classList.toggle('on', ctl.fly);
  if (!adm) return;
  $('aPos').textContent = `Вы: X ${Math.round(player.pos.x)} · Z ${Math.round(player.pos.z)}`;
  const live = world.bots.filter((b) => b.alive);
  const sig = live.map((b) => `${b.id}:${b.name}`).join('|');
  if (sig !== botSig) {
    botSig = sig;
    const sel = $<HTMLSelectElement>('aBot');
    const prev = sel.value;
    sel.innerHTML = live.map((b) => `<option value="${b.id}">${escHtml(b.name)}</option>`).join('');
    if (prev && live.some((b) => String(b.id) === prev)) sel.value = prev;
  }
}
function setSet(v: boolean): void {
  if (setOpen === v) return;
  setOpen = v;
  $('dSet').classList.toggle('open', v);
  if (v) {
    setBag(false);
    setMap(false);
    ctl.keys.clear();
    ctl.joy.x = 0;
    ctl.joy.y = 0;
    ctl.attackHeld = false;
    ctl.jump = false;
    joyId = -1;
    lookId = -1;
    atkPtr = -1;
    $('joy').style.display = 'none';
    $('knob').style.transform = '';
    refreshGfxUi();
    updateBtnInfo();
    botSig = '\u0000';
    refreshSetUi();
  }
}
onTap($('bSet'), () => setSet(!setOpen));

function adminLogin(): void {
  const inp = $<HTMLInputElement>('aKey');
  const key = inp.value.trim();
  inp.value = '';
  if (!key) {
    toast('Введите ключ');
    return;
  }
  toast(runCommand(`/admin ${key}`));
  botSig = '\u0000';
  refreshSetUi();
}
const selBot = (): BotEntity | null => {
  const id = Number($<HTMLSelectElement>('aBot').value);
  return world.bots.find((b) => b.id === id && b.alive) ?? null;
};
$('aKey').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') adminLogin();
});
$('dSet').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button');
  if (!b) return;
  const d = b.dataset;
  if (d.pr) {
    gfx.pr = Number(d.pr);
    applyGfx();
    refreshGfxUi();
  } else if (d.view) {
    gfx.view = Number(d.view);
    applyGfx();
    refreshGfxUi();
  } else if (b.id === 'gFog') {
    gfx.fog = !gfx.fog;
    applyGfx();
    refreshGfxUi();
  } else if (d.k) {
    if (d.k === 'l') nudgeBtn(-8, 0, 0);
    else if (d.k === 'r') nudgeBtn(8, 0, 0);
    else if (d.k === 'u') nudgeBtn(0, -8, 0);
    else if (d.k === 'd') nudgeBtn(0, 8, 0);
    else if (d.k === 'm') nudgeBtn(0, 0, -0.1);
    else if (d.k === 'p') nudgeBtn(0, 0, 0.1);
  } else if (b.id === 'kReset') {
    btnLayout = {};
    saveLayout();
    for (const [id] of BTN_OPTS) applyLayout(id);
    updateBtnInfo();
  } else if (b.id === 'aLogin') {
    adminLogin();
  } else if (b.id === 'sClose') {
    setSet(false);
  } else if (!player.isAdmin) {
    toast('Нужны права администратора');
  } else if (b.id === 'aFly') {
    toast(runCommand('/fly'));
    refreshSetUi();
  } else if (d.give) {
    const id = $<HTMLSelectElement>('aItem').value as ItemId;
    toast(giveItem(world, player, id, Number(d.give)).msg ?? 'Готово');
  } else if (b.id === 'aTp') {
    const xs = $<HTMLInputElement>('aX').value.trim();
    const zs = $<HTMLInputElement>('aZ').value.trim();
    const x = Number(xs);
    const z = Number(zs);
    if (!xs || !zs || !Number.isFinite(x) || !Number.isFinite(z)) toast('Введите X и Z');
    else toast(runCommand(`/tp ${x} ${z}`));
    refreshSetUi();
  } else if (b.id === 'aToBot') {
    const bot = selBot();
    if (!bot) toast('Бот не выбран');
    else {
      tpToBot(bot);
      toast(`Телепорт к ${bot.name}`);
    }
  } else if (b.id === 'aBotHere') {
    const bot = selBot();
    if (!bot) toast('Бот не выбран');
    else {
      bringBot(bot);
      toast(`${bot.name} телепортирован к вам`);
    }
  }
});

// ───────────── Ввод ─────────────
let joyId = -1;
let joyOx = 0;
let joyOy = 0;
const zoneL = $('zoneL');
zoneL.addEventListener('pointerdown', (e) => {
  if (joyId !== -1 || setOpen) return;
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
  if (lookId !== -1 || setOpen) return;
  lookId = e.pointerId;
  zoneR.setPointerCapture(e.pointerId);
  lookX = e.clientX;
  lookY = e.clientY;
  lookMoved = 0;
});
zoneR.addEventListener('pointermove', (e) => {
  if (e.pointerId !== lookId || setOpen) return;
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
  if (atkPtr !== -1 || setOpen) return;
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
$('bUse').addEventListener('pointerdown', () => {
  if (!setOpen) interact();
});
$('bJump').addEventListener('pointerdown', () => {
  if (!setOpen) ctl.jump = true;
});
$('bSprint').addEventListener('click', () => {
  if (setOpen) return;
  ctl.sprint = !ctl.sprint;
  $('bSprint').classList.toggle('on', ctl.sprint);
  $('bSprint').textContent = `Спринт: ${ctl.sprint ? 'вкл' : 'выкл'}`;
});
onTap($('bResp'), respawn);

window.addEventListener('keydown', (e) => {
  if (chatOpen || (document.activeElement instanceof HTMLElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'SELECT'))) return;
  if (setOpen) {
    if (e.code === 'Escape') setSet(false);
    return;
  }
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
  const locked = chatOpen || setOpen;
  let jx = locked ? 0 : ctl.joy.x;
  let jy = locked ? 0 : ctl.joy.y;
  if (!locked) {
    if (k.has('KeyW') || k.has('ArrowUp')) jy += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) jy -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) jx += 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) jx -= 1;
  }
  if (setOpen) ctl.jump = false;
  const sprint = ctl.sprint || k.has('ShiftLeft') || k.has('ShiftRight');
  const speed = sprint ? PLAYER.SPRINT_SPEED : PLAYER.WALK_SPEED;
  const sy = Math.sin(player.yaw);
  const cy = Math.cos(player.yaw);
  const sp = Math.sin(player.pitch);
  const cp = ctl.fly ? Math.cos(player.pitch) : 1;
  let vx = -sy * cp * jy + cy * jx;
  let vz = -cy * cp * jy - sy * jx;
  let vyy = ctl.fly ? sp * jy : 0;
  if (ctl.fly && !locked) vyy += (k.has('Space') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);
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

// Единые хитбоксы: используются и лучом, и снарядами
function botHitT(o: THREE.Vector3, d: THREE.Vector3, b: BotEntity): { t: number; head: boolean } | null {
  const hb = HITBOX;
  const th = raySphere(o, d, b.pos.x, b.pos.y + hb.botHead.y, b.pos.z, hb.botHead.r);
  const tb = minT(
    raySphere(o, d, b.pos.x, b.pos.y + hb.botTorso.y, b.pos.z, hb.botTorso.r),
    raySphere(o, d, b.pos.x, b.pos.y + hb.botLegs.y, b.pos.z, hb.botLegs.r),
  );
  if (th !== null && (tb === null || th <= tb)) return { t: th, head: true };
  if (tb !== null) return { t: tb, head: false };
  return null;
}
function boarHitT(o: THREE.Vector3, d: THREE.Vector3, b: BoarEntity): number | null {
  return raySphere(o, d, b.pos.x, b.pos.y + HITBOX.boar.y, b.pos.z, HITBOX.boar.r);
}
function entityHitSeg(
  o: THREE.Vector3,
  d: THREE.Vector3,
  len: number,
): { t: number; kind: 'bot' | 'boar'; ent: BotEntity | BoarEntity; head: boolean } | null {
  let best: { t: number; kind: 'bot' | 'boar'; ent: BotEntity | BoarEntity; head: boolean } | null = null;
  const near = (x: number, z: number): boolean => Math.abs(x - o.x) < len + 2 && Math.abs(z - o.z) < len + 2;
  for (const b of world.bots) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const h = botHitT(o, d, b);
    if (h && h.t <= len && (!best || h.t < best.t)) best = { t: h.t, kind: 'bot', ent: b, head: h.head };
  }
  for (const b of world.boars) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const t = boarHitT(o, d, b);
    if (t !== null && t <= len && (!best || t < best.t)) best = { t, kind: 'boar', ent: b, head: false };
  }
  return best;
}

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
    const h = botHitT(o, d, b);
    if (h && h.t <= maxD) hits.push({ t: h.t, kind: 'bot', ref: b, head: h.head });
  }
  for (const b of world.boars) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const t = boarHitT(o, d, b);
    if (ok(t)) hits.push({ t, kind: 'boar', ref: b, head: false });
  }
  for (const b of world.barrels) {
    if (!b.alive || !near(b.pos.x, b.pos.z)) continue;
    const t = raySphere(o, d, b.pos.x, b.pos.y + HITBOX.barrel.y, b.pos.z, HITBOX.barrel.r);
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
  if (!player.alive || atkCd > 0 || bagOpen || chatOpen || setOpen) return;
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

const projO = new THREE.Vector3();
const projD = new THREE.Vector3();
function updateProjectiles(dt: number): void {
  for (let i = world.projectiles.length - 1; i >= 0; i--) {
    const pr = world.projectiles[i]!;
    pr.ttl -= dt;
    let done = pr.ttl <= 0;
    const speed = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
    const steps = Math.max(1, Math.ceil((speed * dt) / PROJ_STEP));
    const sdt = dt / steps;
    for (let s = 0; s < steps && !done; s++) {
      projO.set(pr.pos.x, pr.pos.y, pr.pos.z);
      if (pr.kind === 'arrow') pr.vel.y -= ARROW_GRAVITY * sdt;
      const dx = pr.vel.x * sdt;
      const dy = pr.vel.y * sdt;
      const dz = pr.vel.z * sdt;
      const len = Math.hypot(dx, dy, dz);
      pr.pos.x += dx;
      pr.pos.y += dy;
      pr.pos.z += dz;
      if (len < 1e-6) continue;
      projD.set(dx / len, dy / len, dz / len);
      const eh = entityHitSeg(projO, projD, len);
      const st = solidAlong(projO, projD, len);
      let tHit: number | null = null;
      let ent: { kind: 'bot' | 'boar'; ent: BotEntity | BoarEntity; head: boolean } | null = null;
      if (eh && (st === null || eh.t <= st)) {
        tHit = eh.t;
        ent = eh;
      } else if (st !== null) {
        tHit = st;
      }
      if (tHit === null) continue;
      done = true;
      pr.pos.x = projO.x + projD.x * tHit;
      pr.pos.y = projO.y + projD.y * tHit;
      pr.pos.z = projO.z + projD.z * tHit;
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
    if (done) world.projectiles.splice(i, 1);
  }
}

// ───────────── Взаимодействие ─────────────
function pieceCenter(pieceId: number): { x: number; z: number } | null {
  const p = world.pieces.find((q) => q.id === pieceId);
  return p ? { x: p.gx * G + G / 2, z: p.gz * G + G / 2 } : null;
}
function interact(): void {
  if (!player.alive || setOpen) return;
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
onTap($('bBuild'), () => {
  setSet(false);
  setBuild(!bs.on);
});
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
function respawn(): void {
  const inv = respawnInventory();
  player.inventory = inv;
  player.armor = inv.armor;
  player.hp = PLAYER.MAX_HP;
  player.alive = true;
  player.pos = findSpawn();
  ctl.vy = 0;
  lastHp = player.hp;
  $('dead').style.display = 'none';
}
function checkDeath(): void {
  if (player.alive && player.hp <= 0) {
    player.alive = false;
    player.hp = 0;
    lastDeathPos = { x: player.pos.x, z: player.pos.z };
    dropInventoryOnDeath(world, player);
    resetBotBrains();
    closePanel();
    setBag(false);
    setSet(false);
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
let fpsAcc = 0;
let fpsN = 0;
function frame(now: number): void {
  requestAnimationFrame(frame);
  const raw = (now - lastT) / 1000;
  const dt = Math.min(0.05, raw);
  lastT = now;
  world.time += dt;
  rebuildColliders();

  fpsAcc += raw;
  fpsN++;
  if (fpsAcc >= 0.5) {
    if (setOpen) {
      $('fpsT').textContent = `FPS: ${Math.round(fpsN / fpsAcc)}`;
      refreshSetUi();
    }
    fpsAcc = 0;
    fpsN = 0;
  }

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
    if (!setOpen && (ctl.attackHeld || ctl.keys.has('KeyF'))) {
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
applyGfx();
refreshGfxUi();
requestAnimationFrame(frame);
// ───────────── КРЕСТИКИ × НА ВСЕХ ОКНАХ ─────────────
(() => {
  const hideEl = (id: string): void => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('open');
    el.style.display = 'none';
  };

  const addCloseX = (box: HTMLElement | null, onClose: () => void): void => {
    if (!box || box.querySelector('.close-x')) return;
    const x = document.createElement('button');
    x.className = 'close-x';
    x.textContent = '×';
    x.style.cssText =
      'position:sticky;top:0;float:right;z-index:10;min-width:38px;min-height:38px;padding:4px 10px;font-size:22px;line-height:1;border-radius:9px;background:#232a36;border:1px solid #ffffff33;color:#fff;touch-action:manipulation';
    const close = (e: Event): void => {
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    x.addEventListener('pointerup', close);
    x.addEventListener('click', close);
    box.prepend(x);
  };

  addCloseX(document.getElementById('dBag'), () => {
    const el = document.getElementById('dBag');
    if (el) { el.classList.remove('open'); el.style.left = '-110vw'; }
  });
  addCloseX(document.getElementById('dMap'), () => {
    const el = document.getElementById('dMap');
    if (el) { el.classList.remove('open'); el.style.right = '-110vw'; }
  });
  addCloseX(document.getElementById('dSet'), () => {
    const el = document.getElementById('dSet');
    if (el) { el.classList.remove('open'); el.style.right = '-110vw'; }
  });
  addCloseX(document.getElementById('panel'), () => hideEl('panel'));
  addCloseX(document.getElementById('chatrow'), () => hideEl('chatrow'));
})();
// ───────────── ПОЛНОЭКРАННЫЕ НАСТРОЙКИ И НОРМАЛЬНЫЙ ЧАТ (ЧАСТЬ 1) ─────────────
(() => {
  const st = document.createElement('style');
  st.textContent = `
    #dSet.ox-full {
      position: fixed !important;
      inset: 0 !important;
      width: 100vw !important;
      height: 100vh !important;
      max-width: none !important;
      right: auto !important;
      left: 0 !important;
      top: 0 !important;
      bottom: 0 !important;
      transform: none !important;
      margin: 0 !important;
      padding: 0 !important;
      z-index: 9200 !important;
      background: linear-gradient(135deg, rgba(16, 24, 34, 0.94), rgba(10, 15, 22, 0.97)) !important;
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      display: none;
      flex-direction: row;
      color: #fff;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    #dSet.ox-full.open { display: flex !important; }
    .ox-nav {
      width: min(32vw, 230px);
      min-width: 155px;
      height: 100%;
      background: rgba(8, 12, 18, 0.55);
      border-right: 1px solid rgba(255, 255, 255, 0.1);
      padding: max(16px, env(safe-area-inset-top)) 0 max(16px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .ox-title {
      font-size: 20px;
      font-weight: 800;
      letter-spacing: 0.08em;
      padding: 4px 16px 18px;
      color: #fff;
    }
    .ox-tabs { display: flex; flex-direction: column; gap: 4px; }
    .ox-tab {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      text-align: left;
      padding: 12px 16px;
      border: none;
      border-left: 3px solid transparent;
      border-radius: 0;
      background: transparent;
      color: #9aa6b8;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.05em;
      touch-action: manipulation;
    }
    .ox-tab.active {
      background: linear-gradient(90deg, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0.03));
      border-left-color: #fff;
      color: #fff;
    }
    .ox-ver { padding: 8px 16px; font-size: 10px; color: #6f7c8f; }
    .ox-body {
      flex: 1;
      height: 100%;
      overflow-y: auto;
      -webkit-overflow-scrolling: touch;
      touch-action: pan-y;
      padding: max(56px, calc(env(safe-area-inset-top) + 46px)) max(20px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) 20px;
    }
    .ox-close {
      position: fixed;
      top: max(12px, env(safe-area-inset-top));
      right: max(14px, env(safe-area-inset-right));
      z-index: 9210;
      width: 40px;
      height: 40px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.25);
      background: rgba(15, 20, 28, 0.9);
      color: #fff;
      font-size: 22px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
      touch-action: manipulation;
    }
    .ox-sec {
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #8f9db2;
      margin: 14px 0 6px;
      text-transform: uppercase;
    }
    .ox-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: rgba(255, 255, 255, 0.07);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 4px;
      padding: 10px 14px;
      margin-bottom: 6px;
    }
    .ox-row-lbl { font-size: 13px; font-weight: 700; letter-spacing: 0.03em; color: #e6ecf5; }
    .ox-row-val { font-size: 13px; font-weight: 700; color: #fff; min-width: 44px; text-align: right; }
    .ox-slider-wrap { display: flex; align-items: center; gap: 12px; min-width: min(44vw, 240px); }
    .ox-slider {
      -webkit-appearance: none;
      appearance: none;
      flex: 1;
      height: 6px;
      border-radius: 3px;
      background: rgba(0, 0, 0, 0.55);
      outline: none;
      touch-action: pan-x;
    }
    .ox-slider::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      width: 28px;
      height: 18px;
      border-radius: 3px;
      background: #fff;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
    }
    .ox-seg { display: flex; gap: 4px; }
    .ox-seg button {
      padding: 6px 12px;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: rgba(0, 0, 0, 0.45);
      color: #b7c2d4;
      font-size: 11px;
      font-weight: 700;
      touch-action: manipulation;
    }
    .ox-seg button.active { background: #fff; color: #111; border-color: #fff; }
    #chatlog.ox-chatlog {
      position: fixed !important;
      left: max(12px, env(safe-area-inset-left)) !important;
      bottom: 132px !important;
      top: auto !important;
      width: min(76vw, 330px) !important;
      max-height: 145px !important;
      overflow-y: auto !important;
      padding: 8px 10px !important;
      border-radius: 10px !important;
      background: linear-gradient(180deg, rgba(10, 14, 20, 0.62), rgba(10, 14, 20, 0.82)) !important;
      border: 1px solid rgba(255, 255, 255, 0.12) !important;
      font-size: 12px !important;
      line-height: 1.4 !important;
      color: #f1f5fb !important;
      z-index: 22 !important;
    }
    #chatrow.ox-chatrow {
      position: fixed !important;
      left: max(12px, env(safe-area-inset-left)) !important;
      bottom: 82px !important;
      top: auto !important;
      right: auto !important;
      width: min(84vw, 350px) !important;
      padding: 6px !important;
      border-radius: 10px !important;
      background: rgba(12, 17, 25, 0.94) !important;
      border: 1px solid rgba(255, 255, 255, 0.22) !important;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55) !important;
      display: none;
      align-items: center !important;
      gap: 6px !important;
      z-index: 45 !important;
    }
    #chatrow.ox-chatrow input {
      flex: 1 !important;
      min-width: 0 !important;
      height: 36px !important;
      padding: 0 10px !important;
      border-radius: 7px !important;
      border: 1px solid rgba(255, 255, 255, 0.18) !important;
      background: rgba(255, 255, 255, 0.08) !important;
      color: #fff !important;
      font-size: 15px !important;
    }
    #chatrow.ox-chatrow button {
      height: 36px !important;
      min-width: 38px !important;
      padding: 0 10px !important;
      border-radius: 7px !important;
      font-weight: 700 !important;
      touch-action: manipulation !important;
    }
  `;
  document.head.appendChild(st);

  const cLog = document.getElementById('chatlog');
  const cRow = document.getElementById('chatrow');
  if (cLog) cLog.classList.add('ox-chatlog');
  if (cRow) {
    cRow.classList.add('ox-chatrow');
    cRow.querySelectorAll('.close-x').forEach((n) => n.remove());
    const xChat = document.createElement('button');
    xChat.textContent = '×';
    xChat.style.cssText = 'background:#283140;border:1px solid rgba(255,255,255,0.2);color:#fff;font-size:18px';
    const hideChat = (e: Event): void => {
      e.stopPropagation();
      e.preventDefault();
      cRow.style.display = 'none';
      const inp = cRow.querySelector('input');
      if (inp) inp.blur();
    };
    xChat.addEventListener('pointerup', hideChat);
    xChat.addEventListener('click', hideChat);
    cRow.appendChild(xChat);
  }
  // ───────────── ПОЛНОЭКРАННЫЕ НАСТРОЙКИ И НОРМАЛЬНЫЙ ЧАТ (ЧАСТЬ 2) ─────────────
  const dSet = document.getElementById('dSet');
  if (!dSet) return;
  dSet.classList.add('ox-full');
  dSet.style.right = 'auto';

  const savedSens = { all: 1, hip: 1, ads: 0.6, ...JSON.parse(localStorage.getItem('oxide_sens_v1') || '{}') };
  const saveS = (): void => localStorage.setItem('oxide_sens_v1', JSON.stringify(savedSens));

  dSet.innerHTML = `
    <button id="oxSetClose" class="ox-close">×</button>
    <div class="ox-nav">
      <div>
        <div class="ox-title">НАСТРОЙКИ</div>
        <div class="ox-tabs">
          <button class="ox-tab active" data-oxtab="sens">ЧУВСТВИТЕЛЬНОСТЬ</button>
          <button class="ox-tab" data-oxtab="gfx">ГРАФИКА</button>
          <button class="ox-tab" data-oxtab="hud">УПРАВЛЕНИЕ</button>
          <button class="ox-tab" data-oxtab="sys">СИСТЕМА</button>
        </div>
      </div>
      <div class="ox-ver">RELIZOXIDE v1.0</div>
    </div>
    <div class="ox-body">
      <div id="oxPane-sens">
        <div class="ox-sec">ЧУВСТВИТЕЛЬНОСТЬ КАМЕРЫ</div>
        <div class="ox-row">
          <span class="ox-row-lbl">ОБЩАЯ ЧУВСТВИТЕЛЬНОСТЬ</span>
          <div class="ox-slider-wrap">
            <span class="ox-row-val" id="val-all">${Math.round(savedSens.all * 100)}%</span>
            <input class="ox-slider" type="range" min="20" max="250" step="5" value="${Math.round(savedSens.all * 100)}" data-skey="all">
          </div>
        </div>
        <div class="ox-row">
          <span class="ox-row-lbl">ОТ БЕДРА</span>
          <div class="ox-slider-wrap">
            <span class="ox-row-val" id="val-hip">${Math.round(savedSens.hip * 100)}%</span>
            <input class="ox-slider" type="range" min="20" max="250" step="5" value="${Math.round(savedSens.hip * 100)}" data-skey="hip">
          </div>
        </div>
        <div class="ox-row">
          <span class="ox-row-lbl">В ПРИЦЕЛЕ (ADS)</span>
          <div class="ox-slider-wrap">
            <span class="ox-row-val" id="val-ads">${Math.round(savedSens.ads * 100)}%</span>
            <input class="ox-slider" type="range" min="15" max="200" step="5" value="${Math.round(savedSens.ads * 100)}" data-skey="ads">
          </div>
        </div>
      </div>
      <div id="oxPane-gfx" style="display:none">
        <div class="ox-sec">КАЧЕСТВО И ПРОРИСОВКА</div>
        <div class="ox-row">
          <span class="ox-row-lbl">КАЧЕСТВО ГРАФИКИ</span>
          <div class="ox-seg" id="oxPrSeg">
            <button data-pr="1">НИЗКОЕ</button>
            <button data-pr="1.5" class="active">СРЕДНЕЕ</button>
            <button data-pr="2">ВЫСОКОЕ</button>
          </div>
        </div>
        <div class="ox-row">
          <span class="ox-row-lbl">ДАЛЬНОСТЬ ПРОРИСОВКИ</span>
          <div class="ox-slider-wrap">
            <span class="ox-row-val" id="val-dist">400м</span>
            <input class="ox-slider" id="oxDistSlider" type="range" min="180" max="800" step="20" value="400">
          </div>
        </div>
      </div>
      <div id="oxPane-hud" style="display:none">
        <div class="ox-sec">РАСПОЛОЖЕНИЕ КНОПОК</div>
        <div class="ox-row">
          <span class="ox-row-lbl">КНОПКА</span>
          <select id="oxHudSel" style="background:#1c2330;color:#fff;border:1px solid #fff3;border-radius:5px;padding:6px 10px">
            <option value="bAttack">Удар / Огонь</option>
            <option value="bUse">Действие (E)</option>
            <option value="bJump">Прыжок</option>
            <option value="bSprint">Спринт</option>
            <option value="bAds">Прицел</option>
          </select>
        </div>
        <div class="ox-row">
          <span class="ox-row-lbl">СДВИГ И РАЗМЕР</span>
          <div class="ox-seg">
            <button data-hmv="-12,0">←</button>
            <button data-hmv="12,0">→</button>
            <button data-hmv="0,-12">↑</button>
            <button data-hmv="0,12">↓</button>
            <button data-hsc="-0.1">−</button>
            <button data-hsc="0.1">+</button>
            <button id="oxHudReset">СБРОС</button>
          </div>
        </div>
      </div>
      <div id="oxPane-sys" style="display:none">
        <div class="ox-sec">ДЕЙСТВИЯ ПЕРСОНАЖА</div>
        <div class="ox-row">
          <span class="ox-row-lbl">ПЕРЕРОДИТЬСЯ (СУИЦИД)</span>
          <div class="ox-seg"><button id="oxSysSuicide" style="background:#9e3c2b;color:#fff">УМЕРЕТЬ</button></div>
        </div>
        <div class="ox-row">
          <span class="ox-row-lbl">СБРОСИТЬ СОХРАНЕНИЕ МИРА</span>
          <div class="ox-seg"><button id="oxSysWipe" style="background:#611;color:#fff">СБРОСИТЬ ВСЁ</button></div>
        </div>
      </div>
    </div>
  `;

  dSet.querySelectorAll<HTMLButtonElement>('.ox-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      dSet.querySelectorAll('.ox-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const key = tab.dataset.oxtab;
      ['sens', 'gfx', 'hud', 'sys'].forEach((p) => {
        const el = document.getElementById(`oxPane-${p}`);
        if (el) el.style.display = p === key ? 'block' : 'none';
      });
    });
  });

  dSet.querySelectorAll<HTMLInputElement>('input[data-skey]').forEach((inp) => {
    inp.addEventListener('input', () => {
      const k = inp.dataset.skey as 'all' | 'hip' | 'ads';
      const pct = Number(inp.value);
      savedSens[k] = +(pct / 100).toFixed(2);
      const lbl = document.getElementById(`val-${k}`);
      if (lbl) lbl.textContent = `${pct}%`;
      saveS();
    });
  });

  document.getElementById('oxPrSeg')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-pr]');
    if (!b) return;
    document.querySelectorAll('#oxPrSeg button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    localStorage.setItem('oxide_pr_v1', b.dataset.pr || '1.5');
    window.dispatchEvent(new Event('resize'));
  });

  document.getElementById('oxDistSlider')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    const lbl = document.getElementById('val-dist');
    if (lbl) lbl.textContent = `${v}м`;
  });

  const hudStore: Record<string, { x: number; y: number; s: number }> = JSON.parse(localStorage.getItem('oxide_hud_v1') || '{}');
  const applyHudBtns = (): void => {
    for (const [id, a] of Object.entries(hudStore)) {
      const el = document.getElementById(id);
      if (el) el.style.transform = `translate(${a.x}px, ${a.y}px) scale(${a.s})`;
    }
  };

  dSet.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    const id = (document.getElementById('oxHudSel') as HTMLSelectElement | null)?.value || 'bAttack';
    if (b.dataset.hmv || b.dataset.hsc) {
      const cur = hudStore[id] ?? { x: 0, y: 0, s: 1 };
      if (b.dataset.hmv) {
        const [dx, dy] = b.dataset.hmv.split(',').map(Number) as [number, number];
        cur.x += dx;
        cur.y += dy;
      } else {
        cur.s = Math.min(1.6, Math.max(0.6, +(cur.s + Number(b.dataset.hsc)).toFixed(2)));
      }
      hudStore[id] = cur;
      localStorage.setItem('oxide_hud_v1', JSON.stringify(hudStore));
      applyHudBtns();
    } else if (b.id === 'oxHudReset') {
      localStorage.removeItem('oxide_hud_v1');
      for (const k of Object.keys(hudStore)) {
        const el = document.getElementById(k);
        if (el) el.style.transform = '';
        delete hudStore[k];
      }
    } else if (b.id === 'oxSysWipe') {
      localStorage.removeItem('oxide_save_v1');
      location.reload();
    } else if (b.id === 'oxSysSuicide') {
      dSet.classList.remove('open');
      dSet.style.display = 'none';
      const dead = document.getElementById('dead');
      if (dead) dead.style.display = 'flex';
    }
  });

  const openFullSet = (open: boolean): void => {
    dSet.classList.toggle('open', open);
    dSet.style.display = open ? 'flex' : 'none';
  };
  document.getElementById('oxSetClose')?.addEventListener('pointerup', (e) => {
    e.stopPropagation();
    e.preventDefault();
    openFullSet(false);
  });
  document.getElementById('bSet')?.addEventListener('pointerdown', (e) => {
    e.stopImmediatePropagation();
    e.preventDefault();
    openFullSet(!dSet.classList.contains('open'));
  }, true);
})();
// ───────────── OXIDE UI: ИСПРАВЛЕННЫЙ МОДУЛЬ (ЧАСТЬ 1) ─────────────
(() => {
  const st = document.createElement('style');
  st.textContent = `
    #dSet.ox-full{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;right:auto!important;left:0!important;top:0!important;bottom:0!important;transform:none!important;margin:0!important;padding:0!important;z-index:9200!important;background:linear-gradient(135deg,rgba(16,24,34,.96),rgba(10,15,22,.98))!important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:none;flex-direction:row;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    #dSet.ox-full.open{display:flex!important}
    .ox-nav{width:min(32vw,230px);min-width:155px;height:100%;background:rgba(8,12,18,.6);border-right:1px solid rgba(255,255,255,.1);padding:max(16px,env(safe-area-inset-top)) 0 max(16px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));display:flex;flex-direction:column;justify-content:space-between}
    .ox-title{font-size:20px;font-weight:800;letter-spacing:.08em;padding:4px 16px 18px}
    .ox-tabs{display:flex;flex-direction:column;gap:4px}
    .ox-tab{width:100%;text-align:left;padding:12px 16px;border:none;border-left:3px solid transparent;border-radius:0;background:transparent;color:#9aa6b8;font-size:13px;font-weight:700;letter-spacing:.05em;touch-action:manipulation}
    .ox-tab.active{background:linear-gradient(90deg,rgba(255,255,255,.16),rgba(255,255,255,.03));border-left-color:#fff;color:#fff}
    .ox-ver{padding:8px 16px;font-size:10px;color:#6f7c8f}
    .ox-body{flex:1;height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;padding:max(56px,calc(env(safe-area-inset-top) + 46px)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) 20px}
    .ox-close{position:fixed;top:max(12px,env(safe-area-inset-top));right:max(14px,env(safe-area-inset-right));z-index:9210;width:40px;height:40px;border-radius:6px;border:1px solid rgba(255,255,255,.25);background:rgba(15,20,28,.92);color:#fff;font-size:22px;font-weight:700;touch-action:manipulation}
    .ox-sec{font-size:11px;font-weight:700;letter-spacing:.08em;color:#8f9db2;margin:14px 0 6px;text-transform:uppercase}
    .ox-row{display:flex;align-items:center;justify-content:space-between;gap:12px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.06);border-radius:4px;padding:10px 14px;margin-bottom:6px}
    .ox-row-lbl{font-size:13px;font-weight:700;letter-spacing:.03em;color:#e6ecf5}
    .ox-row-val{font-size:13px;font-weight:700;color:#fff;min-width:44px;text-align:right}
    .ox-slider-wrap{display:flex;align-items:center;gap:12px;min-width:min(44vw,240px)}
    .ox-slider{-webkit-appearance:none;appearance:none;flex:1;height:6px;border-radius:3px;background:rgba(0,0,0,.55);outline:none;touch-action:pan-x}
    .ox-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:28px;height:18px;border-radius:3px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.6)}
    .ox-seg{display:flex;gap:4px}
    .ox-seg button{padding:6px 12px;border-radius:4px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.45);color:#b7c2d4;font-size:11px;font-weight:700;touch-action:manipulation}
    .ox-seg button.active{background:#fff;color:#111;border-color:#fff}
    #chatlog.ox-chatlog{position:fixed!important;left:max(12px,env(safe-area-inset-left))!important;bottom:132px!important;top:auto!important;width:min(76vw,330px)!important;max-height:145px!important;overflow-y:auto!important;padding:8px 10px!important;border-radius:10px!important;background:linear-gradient(180deg,rgba(10,14,20,.62),rgba(10,14,20,.82))!important;border:1px solid rgba(255,255,255,.12)!important;font-size:12px!important;line-height:1.4!important;color:#f1f5fb!important;z-index:22!important}
    #chatrow.ox-chatrow{position:fixed!important;left:max(12px,env(safe-area-inset-left))!important;bottom:82px!important;top:auto!important;right:auto!important;width:min(84vw,350px)!important;padding:6px!important;border-radius:10px!important;background:rgba(12,17,25,.94)!important;border:1px solid rgba(255,255,255,.22)!important;box-shadow:0 6px 20px rgba(0,0,0,.55)!important;display:none;align-items:center!important;gap:6px!important;z-index:45!important}
    #chatrow.ox-chatrow input{flex:1!important;min-width:0!important;height:36px!important;padding:0 10px!important;border-radius:7px!important;border:1px solid rgba(255,255,255,.18)!important;background:rgba(255,255,255,.08)!important;color:#fff!important;font-size:15px!important}
    #chatrow.ox-chatrow button{height:36px!important;min-width:38px!important;padding:0 10px!important;border-radius:7px!important;font-weight:700!important;touch-action:manipulation!important}
  `;
  document.head.appendChild(st);

  // Нормальный чат с крестиком
  const cLog = document.getElementById('chatlog');
  const cRow = document.getElementById('chatrow');
  if (cLog) cLog.classList.add('ox-chatlog');
  if (cRow) {
    cRow.classList.add('ox-chatrow');
    cRow.querySelectorAll('.close-x').forEach((n) => n.remove());
    const xChat = document.createElement('button');
    xChat.textContent = '×';
    xChat.style.cssText = 'background:#283140;border:1px solid rgba(255,255,255,.2);color:#fff;font-size:18px';
    const hideChat = (e: Event): void => {
      e.stopPropagation();
      e.preventDefault();
      cRow.style.display = 'none';
      const inp = cRow.querySelector('input');
      if (inp) inp.blur();
    };
    xChat.addEventListener('pointerup', hideChat);
    xChat.addEventListener('click', hideChat);
    cRow.appendChild(xChat);
  }

  // Полноэкранная карта (#dMap)
  const dMap = document.getElementById('dMap');
  if (dMap) {
    dMap.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;right:auto;left:0;top:0;bottom:0;transform:none;margin:0;padding:0;background:#0e2236;z-index:9100;display:none';
    dMap.innerHTML = `
      <button id="oxMapClose" style="position:fixed;top:max(12px,env(safe-area-inset-top));right:max(14px,env(safe-area-inset-right));z-index:9110;width:42px;height:42px;border-radius:7px;border:1px solid #ffffff38;background:#101620e6;color:#fff;font-size:22px;font-weight:700;touch-action:manipulation">×</button>
      <canvas id="mapc" style="width:100%;height:100%;display:block"></canvas>
    `;
    const toggleFullMap = (v: boolean): void => {
      dMap.classList.toggle('open', v);
      dMap.style.display = v ? 'block' : 'none';
      if (v) {
        const cv = document.getElementById('mapc') as HTMLCanvasElement | null;
        if (cv) {
          cv.width = window.innerWidth;
          cv.height = window.innerHeight;
        }
      }
    };
    document.getElementById('oxMapClose')?.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      e.preventDefault();
      toggleFullMap(false);
    });
    document.getElementById('bMap')?.addEventListener(
      'pointerdown',
      (e) => {
        e.stopImmediatePropagation();
        e.preventDefault();
        toggleFullMap(dMap.style.display !== 'block');
      },
      true,
    );
  }

  // Цветные брызги крови при попадании
  const hitColors: Record<string, string> = { red: '#e52525', black: '#1c1f24', cyan: '#19c8e6' };
  const spawnBloodSplash = (): void => {
    const mode = localStorage.getItem('oxide_hitcol_v1') || 'red';
    const col = hitColors[mode] || '#e52525';
    const splat = document.createElement('div');
    splat.style.cssText = `position:fixed;left:50%;top:50%;width:54px;height:54px;margin:-27px 0 0 -27px;border-radius:50%;background:radial-gradient(circle, ${col}dd 18%, ${col}66 50%, transparent 74%);pointer-events:none;z-index:16;transform:scale(0.6) rotate(${Math.random() * 360}deg);transition:transform 0.25s ease-out, opacity 0.3s ease-out`;
    document.body.appendChild(splat);
    requestAnimationFrame(() => {
      splat.style.transform = `scale(1.5) rotate(${Math.random() * 360}deg)`;
      splat.style.opacity = '0';
    });
    setTimeout(() => splat.remove(), 320);
  };

  const hitm = document.getElementById('hitm');
  if (hitm) {
    let wasHit = false;
    setInterval(() => {
      const active = hitm.style.opacity === '1';
      if (active && !wasHit) spawnBloodSplash();
      wasHit = active;
    }, 40);
  }
  // ───────────── OXIDE UI: ФИНАЛЬНЫЙ МОДУЛЬ (ЧАСТЬ 2) ─────────────
  const dSet = document.getElementById('dSet');
  const openFullSet = (open: boolean): void => {
    if (!dSet) return;
    dSet.classList.toggle('open', open);
    dSet.style.display = open ? 'flex' : 'none';
  };

  if (dSet) {
    dSet.classList.add('ox-full');
    dSet.style.right = 'auto';

    dSet.innerHTML = `
      <button id="oxSetClose" class="ox-close">×</button>
      <div class="ox-nav">
        <div>
          <div class="ox-title">НАСТРОЙКИ</div>
          <div class="ox-tabs">
            <button class="ox-tab active" data-oxtab="sens">ЧУВСТВИТЕЛЬНОСТЬ</button>
            <button class="ox-tab" data-oxtab="gfx">ГРАФИКА</button>
            <button class="ox-tab" data-oxtab="hud">УПРАВЛЕНИЕ</button>
            <button class="ox-tab" data-oxtab="sys">СИСТЕМА</button>
          </div>
        </div>
        <div class="ox-ver">RELIZOXIDE v1.0</div>
      </div>
      <div class="ox-body">
        <div id="oxPane-sens">
          <div class="ox-sec">ЧУВСТВИТЕЛЬНОСТЬ КАМЕРЫ</div>
          <div class="ox-row">
            <span class="ox-row-lbl">ОБЩАЯ ЧУВСТВИТЕЛЬНОСТЬ</span>
            <div class="ox-slider-wrap">
              <span class="ox-row-val" id="val-all">100%</span>
              <input class="ox-slider" type="range" min="20" max="250" step="5" value="100" data-skey="all">
            </div>
          </div>
          <div class="ox-row">
            <span class="ox-row-lbl">ОТ БЕДРА</span>
            <div class="ox-slider-wrap">
              <span class="ox-row-val" id="val-hip">100%</span>
              <input class="ox-slider" type="range" min="20" max="250" step="5" value="100" data-skey="hip">
            </div>
          </div>
          <div class="ox-row">
            <span class="ox-row-lbl">В ПРИЦЕЛЕ (ADS)</span>
            <div class="ox-slider-wrap">
              <span class="ox-row-val" id="val-ads">60%</span>
              <input class="ox-slider" type="range" min="15" max="200" step="5" value="60" data-skey="ads">
            </div>
          </div>
        </div>

        <div id="oxPane-gfx" style="display:none">
          <div class="ox-sec">КАЧЕСТВО И ПРОРИСОВКА</div>
          <div class="ox-row">
            <span class="ox-row-lbl">КАЧЕСТВО ГРАФИКИ</span>
            <div class="ox-seg" id="oxPrSeg">
              <button data-pr="1">НИЗКОЕ</button>
              <button data-pr="1.5" class="active">СРЕДНЕЕ</button>
              <button data-pr="2">ВЫСОКОЕ</button>
            </div>
          </div>
          <div class="ox-row">
            <span class="ox-row-lbl">УГОЛ ОБЗОРА (FOV)</span>
            <div class="ox-slider-wrap">
              <span class="ox-row-val" id="val-fov">72</span>
              <input class="ox-slider" id="oxFovSlider" type="range" min="60" max="95" step="1" value="72">
            </div>
          </div>
          <div class="ox-sec">ЦВЕТ КРОВИ ПРИ ПОПАДАНИИ</div>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:6px" id="oxBloodCards">
            <button data-hcol="red" style="padding:10px;border-radius:6px;border:2px solid #fff;background:#1c222b;color:#fff;font-weight:700;font-size:11px;display:flex;flex-direction:column;align-items:center;gap:6px">
              <span style="width:36px;height:36px;border-radius:50%;background:radial-gradient(circle,#ff2e2e,#7a0c0c)"></span>
              <span>КРАСНЫЙ</span>
            </button>
            <button data-hcol="black" style="padding:10px;border-radius:6px;border:2px solid #ffffff22;background:#1c222b;color:#fff;font-weight:700;font-size:11px;display:flex;flex-direction:column;align-items:center;gap:6px">
              <span style="width:36px;height:36px;border-radius:50%;background:radial-gradient(circle,#383c42,#090a0c)"></span>
              <span>ЧЁРНЫЙ</span>
            </button>
            <button data-hcol="cyan" style="padding:10px;border-radius:6px;border:2px solid #ffffff22;background:#1c222b;color:#fff;font-weight:700;font-size:11px;display:flex;flex-direction:column;align-items:center;gap:6px">
              <span style="width:36px;height:36px;border-radius:50%;background:radial-gradient(circle,#24e5ff,#0a5b6e)"></span>
              <span>ГОЛУБОЙ</span>
            </button>
          </div>
        </div>

        <div id="oxPane-hud" style="display:none">
          <div class="ox-sec">РАСПОЛОЖЕНИЕ КНОПОК</div>
          <div class="ox-row">
            <span class="ox-row-lbl">НАСТРОИТЬ КНОПКИ ПАЛЬЦЕМ НА ЭКРАНЕ</span>
            <div class="ox-seg"><button id="oxOpenHudEditor" style="background:#568438;color:#fff;padding:8px 14px">ОТКРЫТЬ РЕДАКТОР</button></div>
          </div>
        </div>

        <div id="oxPane-sys" style="display:none">
          <div class="ox-sec">ДЕЙСТВИЯ ПЕРСОНАЖА</div>
          <div class="ox-row">
            <span class="ox-row-lbl">ПЕРЕРОДИТЬСЯ (СУИЦИД)</span>
            <div class="ox-seg"><button id="oxSysSuicide" style="background:#9e3c2b;color:#fff">УМЕРЕТЬ</button></div>
          </div>
          <div class="ox-row">
            <span class="ox-row-lbl">СБРОСИТЬ СОХРАНЕНИЕ МИРА</span>
            <div class="ox-seg"><button id="oxSysWipe" style="background:#611;color:#fff">СБРОСИТЬ ВСЁ</button></div>
          </div>
          <div class="ox-sec">КОМАНДЫ</div>
          <div class="ox-row">
            <input id="oxAdmCmdInp" placeholder="Введите команду..." style="flex:1;padding:8px;border-radius:5px;border:1px solid #fff3;background:#141b26;color:#fff;font-size:14px;-webkit-user-select:text;user-select:text">
            <div class="ox-seg"><button id="oxAdmCmdRun" style="background:#c84b2a;color:#fff">ВЫПОЛНИТЬ</button></div>
          </div>
        </div>
      </div>
    `;
    // ───────────── OXIDE UI: ФИНАЛЬНЫЙ МОДУЛЬ (ЧАСТЬ 3) ─────────────
    const syncGameSettingsUI = (): void => {
      const s = { all: 1, hip: 1, ads: 0.6, ...JSON.parse(localStorage.getItem('oxide_sens_v1') || '{}') };
      (['all', 'hip', 'ads'] as const).forEach((k) => {
        const pct = Math.round(s[k] * 100);
        const inp = dSet.querySelector<HTMLInputElement>(`input[data-skey="${k}"]`);
        const lbl = document.getElementById(`val-${k}`);
        if (inp) inp.value = String(pct);
        if (lbl) lbl.textContent = `${pct}%`;
      });
      const curPr = localStorage.getItem('oxide_pr_v1') || '1.5';
      document.querySelectorAll<HTMLButtonElement>('#oxPrSeg button').forEach((b) => b.classList.toggle('active', b.dataset.pr === curPr));
      const curFov = localStorage.getItem('oxide_fov_v1') || '72';
      const fovInp = document.getElementById('oxFovSlider') as HTMLInputElement | null;
      const fovLbl = document.getElementById('val-fov');
      if (fovInp) fovInp.value = curFov;
      if (fovLbl) fovLbl.textContent = curFov;
      const curCol = localStorage.getItem('oxide_hitcol_v1') || 'red';
      document.querySelectorAll<HTMLButtonElement>('#oxBloodCards button').forEach((b) => {
        b.style.borderColor = b.dataset.hcol === curCol ? '#fff' : '#ffffff22';
      });
    };
    syncGameSettingsUI();

    dSet.querySelectorAll<HTMLButtonElement>('.ox-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        dSet.querySelectorAll('.ox-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const key = tab.dataset.oxtab;
        ['sens', 'gfx', 'hud', 'sys'].forEach((p) => {
          const el = document.getElementById(`oxPane-${p}`);
          if (el) el.style.display = p === key ? 'block' : 'none';
        });
      });
    });

    dSet.querySelectorAll<HTMLInputElement>('input[data-skey]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.skey as 'all' | 'hip' | 'ads';
        const pct = Number(inp.value);
        const s = { all: 1, hip: 1, ads: 0.6, ...JSON.parse(localStorage.getItem('oxide_sens_v1') || '{}') };
        s[k] = +(pct / 100).toFixed(2);
        localStorage.setItem('oxide_sens_v1', JSON.stringify(s));
        const lbl = document.getElementById(`val-${k}`);
        if (lbl) lbl.textContent = `${pct}%`;
      });
    });

    document.getElementById('oxPrSeg')?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-pr]');
      if (!b) return;
      localStorage.setItem('oxide_pr_v1', b.dataset.pr || '1.5');
      syncGameSettingsUI();
      window.dispatchEvent(new Event('resize'));
    });

    document.getElementById('oxFovSlider')?.addEventListener('input', (e) => {
      const v = (e.target as HTMLInputElement).value;
      localStorage.setItem('oxide_fov_v1', v);
      const lbl = document.getElementById('val-fov');
      if (lbl) lbl.textContent = v;
    });

    document.getElementById('oxBloodCards')?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-hcol]');
      if (!b) return;
      localStorage.setItem('oxide_hitcol_v1', b.dataset.hcol || 'red');
      syncGameSettingsUI();
    });

    document.getElementById('oxAdmCmdRun')?.addEventListener('click', () => {
      const cmdInp = document.getElementById('oxAdmCmdInp') as HTMLInputElement | null;
      const chatInp = document.getElementById('chatIn') as HTMLInputElement | null;
      const chatSend = document.getElementById('chatSend');
      if (cmdInp && chatInp && chatSend && cmdInp.value.trim()) {
        chatInp.value = cmdInp.value.trim();
        cmdInp.value = '';
        chatSend.click();
      }
    });

    document.getElementById('oxSysWipe')?.addEventListener('click', () => {
      localStorage.removeItem('oxide_save_v1');
      location.reload();
    });

    document.getElementById('oxSetClose')?.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      e.preventDefault();
      openFullSet(false);
    });

    document.getElementById('bSet')?.addEventListener(
      'pointerdown',
      (e) => {
        e.stopImmediatePropagation();
        e.preventDefault();
        const opening = !dSet.classList.contains('open');
        if (opening) syncGameSettingsUI();
        openFullSet(opening);
      },
      true,
    );

    const uiRoot = document.getElementById('ui') || document.body;
    const hudOverlay = document.createElement('div');
    hudOverlay.id = 'oxHudEditor';
    hudOverlay.style.cssText =
      'position:fixed;inset:0;z-index:45;background:rgba(10,16,24,.55);display:none;pointer-events:auto;touch-action:none';
    hudOverlay.innerHTML = `
      <div style="position:fixed;top:max(14px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);z-index:70;background:#141a24f0;border:1px solid #ffffff33;border-radius:8px;padding:8px 14px;font-size:12px;font-weight:700;color:#fff;text-align:center;pointer-events:auto">
        Нажмите на любую кнопку и перетащите пальцем
        <div id="oxHudSizeBar" style="display:flex;gap:8px;justify-content:center;margin-top:6px">
          <button data-sz="-0.1" style="padding:5px 14px;border-radius:5px;background:#263040;color:#fff;border:1px solid #fff3">Меньше −</button>
          <button data-sz="0.1" style="padding:5px 14px;border-radius:5px;background:#263040;color:#fff;border:1px solid #fff3">Больше +</button>
        </div>
      </div>
      <div style="position:fixed;bottom:max(16px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);z-index:70;display:flex;gap:10px;padding:8px;background:#10151ef0;border:2px dashed #e53935;border-radius:10px;pointer-events:auto">
        <button id="hudEdCancel" style="min-width:92px;padding:11px 12px;border:none;border-radius:6px;background:#e5483b;color:#fff;font-weight:800;font-size:13px">ОТМЕНА</button>
        <button id="hudEdDefault" style="min-width:92px;padding:11px 12px;border:none;border-radius:6px;background:#699eb8;color:#fff;font-weight:800;font-size:13px">СБРОС</button>
        <button id="hudEdSave" style="min-width:92px;padding:11px 12px;border:none;border-radius:6px;background:#68b832;color:#fff;font-weight:800;font-size:13px">СОХРАНИТЬ</button>
      </div>
    `;
    uiRoot.appendChild(hudOverlay);
    // ───────────── OXIDE UI: ФИНАЛЬНЫЙ МОДУЛЬ (ЧАСТЬ 4) ─────────────
    const editableIds = ['bAttack', 'bUse', 'bJump', 'bSprint', 'bAds', 'hotbar', 'menu'];
    let draftAdj: Record<string, { x: number; y: number; s: number }> = JSON.parse(localStorage.getItem('oxide_hud_v1') || '{}');
    let selectedBtnId = 'bAttack';

    const applyDraft = (map: Record<string, { x: number; y: number; s: number }>): void => {
      for (const id of editableIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        const a = map[id];
        if (id === 'hotbar') {
          el.style.transform = a ? `translate(calc(-50% + ${a.x}px), ${a.y}px) scale(${a.s})` : 'translateX(-50%)';
        } else {
          el.style.transform = a ? `translate(${a.x}px, ${a.y}px) scale(${a.s})` : '';
        }
      }
    };
    applyDraft(draftAdj);

    const setEditing = (on: boolean): void => {
      hudOverlay.style.display = on ? 'block' : 'none';
      openFullSet(!on);
      for (const id of editableIds) {
        const el = document.getElementById(id);
        if (!el) continue;
        el.style.zIndex = on ? '60' : '';
        el.style.pointerEvents = on ? 'auto' : '';
        el.style.outline = on ? (id === selectedBtnId ? '2px solid #ffd23a' : '2px dashed #ffffff99') : '';
      }
    };

    let dragId = '';
    let dragStartX = 0;
    let dragStartY = 0;
    let baseX = 0;
    let baseY = 0;

    for (const id of editableIds) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.addEventListener(
        'pointerdown',
        (e) => {
          if (hudOverlay.style.display !== 'block') return;
          e.stopImmediatePropagation();
          e.preventDefault();
          selectedBtnId = id;
          dragId = id;
          dragStartX = e.clientX;
          dragStartY = e.clientY;
          const cur = draftAdj[id] ?? { x: 0, y: 0, s: 1 };
          baseX = cur.x;
          baseY = cur.y;
          for (const oid of editableIds) {
            const oel = document.getElementById(oid);
            if (oel) oel.style.outline = oid === selectedBtnId ? '2px solid #ffd23a' : '2px dashed #ffffff99';
          }
        },
        true,
      );
    }

    window.addEventListener('pointermove', (e) => {
      if (!dragId || hudOverlay.style.display !== 'block') return;
      const cur = draftAdj[dragId] ?? { x: 0, y: 0, s: 1 };
      cur.x = Math.round(baseX + (e.clientX - dragStartX));
      cur.y = Math.round(baseY + (e.clientY - dragStartY));
      draftAdj[dragId] = cur;
      applyDraft(draftAdj);
    });
    window.addEventListener('pointerup', () => {
      dragId = '';
    });

    document.getElementById('oxHudSizeBar')?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-sz]');
      if (!b) return;
      const cur = draftAdj[selectedBtnId] ?? { x: 0, y: 0, s: 1 };
      cur.s = Math.min(1.6, Math.max(0.6, +(cur.s + Number(b.dataset.sz)).toFixed(2)));
      draftAdj[selectedBtnId] = cur;
      applyDraft(draftAdj);
    });

    document.getElementById('oxOpenHudEditor')?.addEventListener('click', () => {
      draftAdj = JSON.parse(localStorage.getItem('oxide_hud_v1') || '{}');
      setEditing(true);
    });
    document.getElementById('hudEdCancel')?.addEventListener('click', () => {
      applyDraft(JSON.parse(localStorage.getItem('oxide_hud_v1') || '{}'));
      setEditing(false);
    });
    document.getElementById('hudEdDefault')?.addEventListener('click', () => {
      draftAdj = {};
      applyDraft(draftAdj);
    });
    document.getElementById('hudEdSave')?.addEventListener('click', () => {
      localStorage.setItem('oxide_hud_v1', JSON.stringify(draftAdj));
      setEditing(false);
    });
  }

  // Полноэкранное окно смерти с картой, статистикой и спалками
  type BagItem = { x: number; z: number; cdUntil: number };
  const bags: BagItem[] = JSON.parse(localStorage.getItem('oxide_bags_v1') || '[]');
  const saveBags = (): void => localStorage.setItem('oxide_bags_v1', JSON.stringify(bags));

  const menuEl = document.getElementById('menu');
  if (menuEl && !document.getElementById('bAddBag')) {
    const bBagBtn = document.createElement('button');
    bBagBtn.id = 'bAddBag';
    bBagBtn.className = 'pb';
    bBagBtn.textContent = 'Спалка';
    bBagBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (bags.length >= 3) bags.shift();
      bags.push({ x: player.pos.x, z: player.pos.z, cdUntil: 0 });
      saveBags();
      toast(`Спалка поставлена (${bags.length}/3)`);
    });
    menuEl.appendChild(bBagBtn);
  }
  // ───────────── OXIDE UI: ФИНАЛЬНЫЙ МОДУЛЬ (ЧАСТЬ 5) ─────────────
  let aliveStart = performance.now();
  let deathPlace = { x: player.pos.x, z: player.pos.z };
  let pickedIdx = -1;

  const deathScreen = document.createElement('div');
  deathScreen.id = 'oxFullDeath';
  deathScreen.style.cssText =
    'position:fixed;inset:0;z-index:9700;background:#111419;display:none;flex-direction:row;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:auto;touch-action:manipulation';
  deathScreen.innerHTML = `
    <div style="position:relative;flex:1;min-width:0;height:100%;background:#0e2236;overflow:hidden">
      <canvas id="oxFullDeathMap" style="width:100%;height:100%;display:block"></canvas>
    </div>
    <div style="width:min(38vw,310px);min-width:230px;height:100%;background:#181c22;border-left:1px solid #ffffff1f;display:flex;flex-direction:column;justify-content:space-between;padding:12px 14px;overflow-y:auto">
      <div>
        <div style="text-align:center;font-size:20px;font-weight:800;letter-spacing:.08em;margin-bottom:10px">ВЫ ПОГИБЛИ</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">КТО УБИЛ</div>
            <div id="oxDKiller" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700">Остров / Бот</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ОРУЖИЕ</div>
            <div id="oxDWeapon" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700">—</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ДИСТАНЦИЯ</div>
            <div id="oxDDist" style="background:#9e3c2b;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0.0м</div>
          </div>
          <div>
            <div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ПРОЖИТО</div>
            <div id="oxDAlive" style="background:#4b7832;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0м 0с</div>
          </div>
        </div>
        <div style="font-size:13px;font-weight:700;color:#cfd7e3;text-align:center;margin:6px 0">Выберите точку возрождения</div>
        <div id="oxDList" style="display:flex;flex-direction:column;gap:6px"></div>
      </div>
      <button id="oxDRespBtn" style="width:100%;padding:13px;border-radius:6px;border:none;background:#568438;color:#fff;font-size:16px;font-weight:800;letter-spacing:.06em;margin-top:10px;touch-action:manipulation">ВОЗРОДИТЬСЯ</button>
    </div>
  `;
  document.body.appendChild(deathScreen);

  const mapCache = document.createElement('canvas');
  mapCache.width = 360;
  mapCache.height = 360;
  (() => {
    const c = mapCache.getContext('2d')!;
    const img = c.createImageData(360, 360);
    const half = WORLD.SIZE / 2;
    for (let j = 0; j < 360; j++) {
      for (let i = 0; i < 360; i++) {
        const x = (i / 360) * WORLD.SIZE - half;
        const z = (j / 360) * WORLD.SIZE - half;
        const h = getHeight(x, z);
        let r = 34, g = 104, b = 168;
        if (h > 0) {
          if (h < 2.2) { r = 230; g = 215; b = 155; }
          else if (h > 22) { r = 165; g = 168; b = 172; }
          else { const k = Math.min(1, h / 22); r = 68 + k * 42; g = 128 - k * 24; b = 56 + k * 28; }
        }
        const o = (j * 360 + i) * 4;
        img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
  })();

  const renderDeathMapAndList = (): void => {
    const cv = document.getElementById('oxFullDeathMap') as HTMLCanvasElement | null;
    if (cv) {
      const rect = cv.getBoundingClientRect();
      const W = Math.max(280, Math.round(rect.width || window.innerWidth * 0.62));
      const H = Math.max(220, Math.round(rect.height || window.innerHeight));
      cv.width = W;
      cv.height = H;
      const c = cv.getContext('2d')!;
      const size = Math.min(W, H);
      const ox = (W - size) / 2;
      const oy = (H - size) / 2;
      const half = WORLD.SIZE / 2;
      const toX = (wx: number): number => ox + ((wx + half) / WORLD.SIZE) * size;
      const toY = (wz: number): number => oy + ((wz + half) / WORLD.SIZE) * size;

      c.fillStyle = '#0e2236';
      c.fillRect(0, 0, W, H);
      c.drawImage(mapCache, ox, oy, size, size);

      const letters = 'ABCDEFGH';
      c.strokeStyle = 'rgba(0,0,0,0.3)';
      c.lineWidth = 1;
      c.font = 'bold 10px sans-serif';
      for (let i = 0; i <= 8; i++) {
        const gx = ox + (i / 8) * size;
        const gy = oy + (i / 8) * size;
        c.beginPath(); c.moveTo(gx, oy); c.lineTo(gx, oy + size); c.stroke();
        c.beginPath(); c.moveTo(ox, gy); c.lineTo(ox + size, gy); c.stroke();
        if (i < 8) {
          c.fillStyle = '#ffffffcc';
          c.fillText(letters[i]!, gx + 4, oy + 12);
          c.fillText(String(i + 1), ox + 4, gy + 22);
        }
      }

      c.strokeStyle = '#9e7346';
      c.lineWidth = 2;
      for (const r of world.roads) {
        c.beginPath(); c.moveTo(toX(r.a.x), toY(r.a.z)); c.lineTo(toX(r.b.x), toY(r.b.z)); c.stroke();
      }

      const now = performance.now();
      bags.forEach((b, i) => {
        const bx = toX(b.x);
        const by = toY(b.z);
        c.fillStyle = pickedIdx === i ? '#ffd23a' : now >= b.cdUntil ? '#4caf50' : '#777';
        c.beginPath(); c.arc(bx, by, 7, 0, Math.PI * 2); c.fill();
        c.fillStyle = '#fff';
        c.fillText(`Спалка ${i + 1}`, bx + 9, by + 3);
      });

      const dx = toX(deathPlace.x);
      const dy = toY(deathPlace.z);
      c.fillStyle = '#c83228';
      c.beginPath(); c.arc(dx, dy, 9, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(dx - 4, dy - 4); c.lineTo(dx + 4, dy + 4);
      c.moveTo(dx + 4, dy - 4); c.lineTo(dx - 4, dy + 4);
      c.stroke();
    }

    const sec = Math.max(0, Math.floor((performance.now() - aliveStart) / 1000));
    const aEl = document.getElementById('oxDAlive');
    if (aEl) aEl.textContent = `${Math.floor(sec / 60)}м ${sec % 60}с`;

    let nearestBot: BotEntity | null = null;
    let bestD = 120;
    for (const b of world.bots) {
      if (!b.alive) continue;
      const d = Math.hypot(b.pos.x - deathPlace.x, b.pos.z - deathPlace.z);
      if (d < bestD) { bestD = d; nearestBot = b; }
    }
    const kEl = document.getElementById('oxDKiller');
    const dEl = document.getElementById('oxDDist');
    if (kEl) kEl.textContent = nearestBot ? nearestBot.name : 'Остров / Суицид';
    if (dEl) dEl.textContent = nearestBot ? `${bestD.toFixed(1)}м` : '0.0м';

    const list = document.getElementById('oxDList');
    if (list) {
      const now = performance.now();
      let html = `<button data-bidx="-1" style="padding:10px;border-radius:6px;border:1px solid ${pickedIdx === -1 ? '#7cb342' : '#ffffff22'};background:${pickedIdx === -1 ? '#2a3326' : '#232830'};color:#fff;font-weight:700;text-align:left">↻ Пляж (случайная точка)</button>`;
      bags.forEach((b, i) => {
        const left = Math.max(0, Math.ceil((b.cdUntil - now) / 1000));
        html += `<button data-bidx="${i}" ${left > 0 ? 'disabled' : ''} style="display:flex;justify-content:space-between;padding:10px;border-radius:6px;border:1px solid ${pickedIdx === i ? '#7cb342' : '#ffffff22'};background:${pickedIdx === i ? '#2a3326' : '#232830'};color:#fff;font-weight:700;opacity:${left > 0 ? 0.5 : 1}"><span>Спалка #${i + 1}</span><span>${left > 0 ? left + 'с' : 'Готово'}</span></button>`;
      });
      list.innerHTML = html;
    }
  };

  const openFullDeath = (): void => {
    deathPlace = { x: player.pos.x, z: player.pos.z };
    deathScreen.style.display = 'flex';
    renderDeathMapAndList();
  };

  document.getElementById('oxSysSuicide')?.addEventListener('click', () => {
    openFullSet(false);
    player.hp = 0;
    player.alive = false;
    openFullDeath();
  });

  document.getElementById('oxDList')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-bidx]');
    if (!b || b.disabled) return;
    pickedIdx = Number(b.dataset.bidx);
    renderDeathMapAndList();
  });

  document.getElementById('oxDRespBtn')?.addEventListener('click', () => {
    const bag = pickedIdx >= 0 ? (bags[pickedIdx] ?? null) : null;
    if (bag && performance.now() < bag.cdUntil) {
      toast('Спалка на перезарядке');
      return;
    }
    if (bag) {
      bag.cdUntil = performance.now() + 30000;
      saveBags();
    }
    deathScreen.style.display = 'none';
    const oldDead = document.getElementById('dead');
    if (oldDead) oldDead.style.display = 'none';

    document.getElementById('bResp')?.click();
    if (bag) {
      player.pos.x = bag.x;
      player.pos.z = bag.z;
      player.pos.y = getHeight(bag.x, bag.z) + 0.2;
    }
    aliveStart = performance.now();
    pickedIdx = -1;
    toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
  });

  setInterval(() => {
    const oldDead = document.getElementById('dead');
    if (oldDead && oldDead.style.display === 'flex' && deathScreen.style.display !== 'flex') {
      oldDead.style.display = 'none';
      openFullDeath();
    }
  }, 200);
})();
// ───────────── OXIDE UI + FIX РЕСПАВНА + КРАСНАЯ АДМИНКА (ЧАСТЬ 1) ─────────────
(() => {
  const oxStyle = document.createElement('style');
  oxStyle.textContent = `
    #hpw{left:calc(12px + env(safe-area-inset-left))!important;top:calc(12px + env(safe-area-inset-top))!important;width:176px!important;height:22px!important;background:rgba(14,18,24,.72)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:4px!important}
    #hpf{background:linear-gradient(90deg,#68a832,#82c942)!important}
    #hpt{font-size:12px!important;font-weight:800!important;line-height:20px!important;text-shadow:0 1px 2px #000!important}
    #clock{left:calc(12px + env(safe-area-inset-left))!important;top:calc(40px + env(safe-area-inset-top))!important;background:rgba(14,18,24,.65)!important;border:1px solid rgba(255,255,255,.12)!important;border-radius:4px!important;font-size:11px!important;font-weight:700!important;padding:3px 8px!important}
    #toLobby{left:calc(12px + env(safe-area-inset-left))!important;top:calc(68px + env(safe-area-inset-top))!important;background:rgba(14,18,24,.65)!important;border:1px solid rgba(255,255,255,.14)!important;border-radius:4px!important;padding:5px 10px!important;font-size:11px!important}
    #menu{right:calc(12px + env(safe-area-inset-right))!important;top:calc(12px + env(safe-area-inset-top))!important;gap:6px!important}
    #ui #menu button{background:rgba(14,18,24,.68)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:5px!important;padding:7px 10px!important;font-size:11px!important;font-weight:700!important;letter-spacing:.03em!important}
    #ui #menu button#bAdminRed{background:linear-gradient(135deg,#d92b2b,#8f1414)!important;border:1px solid #ff7a7a!important;color:#fff!important;box-shadow:0 0 12px rgba(229,45,45,.55)!important}
    #bSprint{left:calc(16px + env(safe-area-inset-left))!important;bottom:calc(96px + env(safe-area-inset-bottom))!important;background:rgba(14,18,24,.62)!important;border:1px solid rgba(255,255,255,.16)!important;border-radius:5px!important;padding:7px 11px!important;font-size:11px!important;font-weight:700!important}
    #bSprint.on{background:rgba(86,132,56,.85)!important;border-color:#a4e86b!important}
    #bAttack{right:calc(22px + env(safe-area-inset-right))!important;bottom:calc(88px + env(safe-area-inset-bottom))!important;width:78px!important;height:78px!important;background:rgba(180,42,42,.58)!important;border:2px solid rgba(255,255,255,.28)!important;font-size:13px!important;font-weight:800!important}
    #bUse{right:calc(112px + env(safe-area-inset-right))!important;bottom:calc(134px + env(safe-area-inset-bottom))!important;width:52px!important;height:52px!important;background:rgba(14,18,24,.62)!important;border:1px solid rgba(255,255,255,.24)!important;font-weight:800!important}
    #bJump{right:calc(26px + env(safe-area-inset-right))!important;bottom:calc(180px + env(safe-area-inset-bottom))!important;width:50px!important;height:50px!important;background:rgba(14,18,24,.62)!important;border:1px solid rgba(255,255,255,.24)!important;font-weight:800!important}
    #hotbar{bottom:calc(10px + env(safe-area-inset-bottom))!important;gap:5px!important}
    .slot{width:50px!important;height:50px!important;background:rgba(14,18,24,.68)!important;border:1px solid rgba(255,255,255,.18)!important;border-radius:4px!important}
    .slot.sel{border:2px solid #e8b938!important;background:rgba(65,58,28,.72)!important}
    #cross{width:6px!important;height:6px!important;margin:-3px!important;background:rgba(255,255,255,.85)!important;border:none!important;border-radius:50%!important;box-shadow:0 0 3px #000!important}
    #dSet.ox-full{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;right:auto!important;left:0!important;top:0!important;bottom:0!important;transform:none!important;margin:0!important;padding:0!important;z-index:9200!important;background:linear-gradient(135deg,rgba(16,24,34,.96),rgba(10,15,22,.98))!important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);display:none;flex-direction:row;color:#fff}
    #dSet.ox-full.open{display:flex!important}
    .ox-nav{width:min(32vw,230px);min-width:155px;height:100%;background:rgba(8,12,18,.6);border-right:1px solid rgba(255,255,255,.1);padding:max(16px,env(safe-area-inset-top)) 0 max(16px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left));display:flex;flex-direction:column;justify-content:space-between}
    .ox-title{font-size:20px;font-weight:800;letter-spacing:.08em;padding:4px 16px 18px}
    .ox-tabs{display:flex;flex-direction:column;gap:4px}
    .ox-tab{width:100%;text-align:left;padding:12px 16px;border:none;border-left:3px solid transparent;border-radius:0;background:transparent;color:#9aa6b8;font-size:13px;font-weight:700;letter-spacing:.05em}
    .ox-tab.active{background:linear-gradient(90deg,rgba(255,255,255,.16),rgba(255,255,255,.03));border-left-color:#fff;color:#fff}
    .ox-ver{padding:8px 16px;font-size:10px;color:#6f7c8f}
    .ox-body{flex:1;height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;padding:max(56px,calc(env(safe-area-inset-top) + 46px)) max(20px,env(safe-area-inset-right)) max(24px,env(safe-area-inset-bottom)) 20px}
    .ox-close{position:fixed;top:max(12px,env(safe-area-inset-top));right:max(14px,env(safe-area-inset-right));z-index:9210;width:40px;height:40px;border-radius:6px;border:1px solid rgba(255,255,255,.25);background:rgba(15,20,28,.92);color:#fff;font-size:22px;font-weight:700}
    .ox-sec{font-size:11px;font-weight:700;letter-spacing:.08em;color:#8f9db2;margin:14px 0 6px;text-transform:uppercase}
    .ox-row{display:flex;align-items:center;justify-content:space-between;gap:12px;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.06);border-radius:4px;padding:10px 14px;margin-bottom:6px}
    .ox-row-lbl{font-size:13px;font-weight:700;letter-spacing:.03em;color:#e6ecf5}
    .ox-row-val{font-size:13px;font-weight:700;color:#fff;min-width:44px;text-align:right}
    .ox-slider-wrap{display:flex;align-items:center;gap:12px;min-width:min(44vw,240px)}
    .ox-slider{-webkit-appearance:none;appearance:none;flex:1;height:6px;border-radius:3px;background:rgba(0,0,0,.55);outline:none;touch-action:pan-x}
    .ox-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:28px;height:18px;border-radius:3px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.6)}
    .ox-seg{display:flex;gap:4px;flex-wrap:wrap}
    .ox-seg button{padding:6px 12px;border-radius:4px;border:1px solid rgba(255,255,255,.16);background:rgba(0,0,0,.45);color:#b7c2d4;font-size:11px;font-weight:700}
    .ox-seg button.active{background:#fff;color:#111;border-color:#fff}
    #chatlog.ox-chatlog{position:fixed!important;left:max(12px,env(safe-area-inset-left))!important;bottom:138px!important;top:auto!important;width:min(76vw,330px)!important;max-height:145px!important;overflow-y:auto!important;padding:8px 10px!important;border-radius:6px!important;background:rgba(10,14,20,.72)!important;border:1px solid rgba(255,255,255,.12)!important;font-size:12px!important;z-index:22!important}
    #chatrow.ox-chatrow{position:fixed!important;left:max(12px,env(safe-area-inset-left))!important;bottom:88px!important;top:auto!important;right:auto!important;width:min(84vw,350px)!important;padding:6px!important;border-radius:6px!important;background:rgba(12,17,25,.94)!important;border:1px solid rgba(255,255,255,.22)!important;display:none;align-items:center!important;gap:6px!important;z-index:45!important}
    #chatrow.ox-chatrow input{flex:1!important;min-width:0!important;height:36px!important;padding:0 10px!important;border-radius:5px!important;border:1px solid rgba(255,255,255,.18)!important;background:rgba(255,255,255,.08)!important;color:#fff!important;font-size:15px!important}
    #chatrow.ox-chatrow button{height:36px!important;min-width:38px!important;padding:0 10px!important;border-radius:5px!important}
    #oxAdminModal{position:fixed;inset:0;z-index:9500;background:rgba(8,10,14,.78);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);display:none;align-items:center;justify-content:center;padding:16px;pointer-events:auto}
    .ox-adm-card{width:min(92vw,440px);max-height:88vh;overflow-y:auto;background:linear-gradient(160deg,#241013,#13161d);border:1px solid #e53935;border-radius:10px;padding:16px;box-shadow:0 10px 30px rgba(229,57,53,.35);color:#fff}
    .ox-adm-head{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid rgba(255,90,90,.25);padding-bottom:10px;margin-bottom:12px}
    .ox-adm-title{font-size:16px;font-weight:800;letter-spacing:.08em;color:#ff6b6b}
    .ox-adm-btn{background:#b82525;border:1px solid #ff6b6b55;color:#fff;border-radius:5px;padding:8px 12px;font-size:12px;font-weight:700}
  `;
  document.head.appendChild(oxStyle);
  const addCloseX = (box: HTMLElement | null, onClose: () => void): void => {
    if (!box || box.querySelector('.close-x')) return;
    const x = document.createElement('button');
    x.className = 'close-x';
    x.textContent = '×';
    x.style.cssText = 'position:sticky;top:0;float:right;z-index:10;min-width:36px;min-height:36px;padding:4px 10px;font-size:20px;line-height:1;border-radius:6px;background:#232a36;border:1px solid #ffffff33;color:#fff';
    x.addEventListener('pointerup', (e) => { e.stopPropagation(); e.preventDefault(); onClose(); });
    box.prepend(x);
  };
  addCloseX(document.getElementById('dBag'), () => setBag(false));
  addCloseX(document.getElementById('panel'), () => closePanel());

  const cLog = document.getElementById('chatlog');
  const cRow = document.getElementById('chatrow');
  if (cLog) cLog.classList.add('ox-chatlog');
  if (cRow) {
    cRow.classList.add('ox-chatrow');
    const xChat = document.createElement('button');
    xChat.textContent = '×';
    xChat.style.cssText = 'background:#283140;border:1px solid rgba(255,255,255,.2);color:#fff;font-size:18px';
    xChat.addEventListener('pointerup', (e) => { e.stopPropagation(); e.preventDefault(); setChat(false); });
    cRow.appendChild(xChat);
  }

  const dMap = document.getElementById('dMap');
  if (dMap) {
    dMap.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;max-width:none;right:auto;left:0;top:0;bottom:0;transform:none;margin:0;padding:0;background:#0e2236;z-index:9100;display:none';
    dMap.innerHTML = `<button id="oxMapClose" style="position:fixed;top:max(12px,env(safe-area-inset-top));right:max(14px,env(safe-area-inset-right));z-index:9110;width:42px;height:42px;border-radius:6px;border:1px solid #ffffff38;background:#101620e6;color:#fff;font-size:22px;font-weight:700">×</button><canvas id="mapc" style="width:100%;height:100%;display:block"></canvas>`;
    const toggleFullMap = (v: boolean): void => {
      mapOpen = v;
      dMap.classList.toggle('open', v);
      dMap.style.display = v ? 'block' : 'none';
      if (v) {
        const cv = document.getElementById('mapc') as HTMLCanvasElement | null;
        if (cv) { cv.width = window.innerWidth; cv.height = window.innerHeight; }
        drawMap();
      }
    };
    document.getElementById('oxMapClose')?.addEventListener('pointerup', (e) => { e.stopPropagation(); e.preventDefault(); toggleFullMap(false); });
    document.getElementById('bMap')?.addEventListener('pointerdown', (e) => { e.stopImmediatePropagation(); e.preventDefault(); toggleFullMap(dMap.style.display !== 'block'); }, true);
  }

  const menuEl = document.getElementById('menu');
  const adminModal = document.createElement('div');
  adminModal.id = 'oxAdminModal';
  adminModal.innerHTML = `
    <div class="ox-adm-card">
      <div class="ox-adm-head">
        <div class="ox-adm-title">★ АДМИН ПАНЕЛЬ</div>
        <button id="oxAdmModalClose" style="background:#3a181c;border:1px solid #ff6b6b55;color:#fff;width:34px;height:34px;border-radius:5px;font-size:20px">×</button>
      </div>
      <div class="ox-row"><span class="ox-row-lbl">РЕЖИМ ПОЛЁТА (FLY)</span><button id="oxAdmFlyBtn" class="ox-adm-btn">ВЫКЛ</button></div>
      <div class="ox-row"><span class="ox-row-lbl">ВОССТАНОВИТЬ 100 ХП</span><button id="oxAdmHealBtn" class="ox-adm-btn">ЛЕЧИТЬ</button></div>
      <div class="ox-sec" style="color:#ff8a8a">ВЫДАЧА ПРЕДМЕТОВ</div>
      <div class="ox-row">
        <select id="oxAdmItemSel" style="flex:1;background:#1a1e26;color:#fff;border:1px solid #ff6b6b44;border-radius:5px;padding:7px">
          ${(Object.keys(STACK_SIZE) as ItemId[]).map((i) => `<option value="${i}">${escHtml(nameRu(i))}</option>`).join('')}
        </select>
        <div class="ox-seg">
          <button class="ox-adm-btn" data-agive="1">+1</button>
          <button class="ox-adm-btn" data-agive="10">+10</button>
          <button class="ox-adm-btn" data-agive="100">+100</button>
        </div>
      </div>
      <div class="ox-sec" style="color:#ff8a8a">ТЕЛЕПОРТ ПО КООРДИНАТАМ</div>
      <div class="ox-row">
        <input id="oxAdmTpX" type="number" placeholder="X" style="width:84px;background:#1a1e26;color:#fff;border:1px solid #ff6b6b44;border-radius:5px;padding:7px">
        <input id="oxAdmTpZ" type="number" placeholder="Z" style="width:84px;background:#1a1e26;color:#fff;border:1px solid #ff6b6b44;border-radius:5px;padding:7px">
        <button id="oxAdmTpGo" class="ox-adm-btn">ТП</button>
      </div>
      <div class="ox-sec" style="color:#ff8a8a">ТЕЛЕПОРТ БОТОВ</div>
      <div class="ox-row">
        <select id="oxAdmBotSel" style="flex:1;background:#1a1e26;color:#fff;border:1px solid #ff6b6b44;border-radius:5px;padding:7px"></select>
        <div class="ox-seg">
          <button id="oxAdmToBot" class="ox-adm-btn">К нему</button>
          <button id="oxAdmBotHere" class="ox-adm-btn">Ко мне</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(adminModal);
  const openAdminModal = (show: boolean): void => {
    adminModal.style.display = show ? 'flex' : 'none';
    if (show) {
      const flyBtn = document.getElementById('oxAdmFlyBtn');
      if (flyBtn) flyBtn.textContent = ctl.fly ? 'ВКЛ' : 'ВЫКЛ';
      const botSel = document.getElementById('oxAdmBotSel') as HTMLSelectElement | null;
      if (botSel) {
        const live = world.bots.filter((b) => b.alive);
        botSel.innerHTML = live.map((b) => `<option value="${b.id}">${escHtml(b.name)}</option>`).join('');
      }
    }
  };

  const ensureRedAdminBtn = (): void => {
    if (!player.isAdmin || !menuEl || document.getElementById('bAdminRed')) return;
    const btn = document.createElement('button');
    btn.id = 'bAdminRed';
    btn.className = 'pb';
    btn.textContent = '★ АДМИН';
    btn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      openAdminModal(adminModal.style.display !== 'flex');
    });
    menuEl.prepend(btn);
  };
  ensureRedAdminBtn();

  document.getElementById('oxAdmModalClose')?.addEventListener('click', () => openAdminModal(false));
  document.getElementById('oxAdmFlyBtn')?.addEventListener('click', () => {
    toast(runCommand('/fly'));
    const flyBtn = document.getElementById('oxAdmFlyBtn');
    if (flyBtn) flyBtn.textContent = ctl.fly ? 'ВКЛ' : 'ВЫКЛ';
  });
  document.getElementById('oxAdmHealBtn')?.addEventListener('click', () => {
    player.hp = PLAYER.MAX_HP;
    lastHp = player.hp;
    toast('Здоровье восстановлено (100 HP)');
  });
  adminModal.querySelectorAll<HTMLButtonElement>('button[data-agive]').forEach((b) => {
    b.addEventListener('click', () => {
      const id = (document.getElementById('oxAdmItemSel') as HTMLSelectElement).value as ItemId;
      toast(giveItem(world, player, id, Number(b.dataset.agive)).msg ?? 'Выдано');
    });
  });
  document.getElementById('oxAdmTpGo')?.addEventListener('click', () => {
    const x = Number((document.getElementById('oxAdmTpX') as HTMLInputElement).value);
    const z = Number((document.getElementById('oxAdmTpZ') as HTMLInputElement).value);
    if (Number.isFinite(x) && Number.isFinite(z)) toast(runCommand(`/tp ${x} ${z}`));
  });
  document.getElementById('oxAdmToBot')?.addEventListener('click', () => {
    const id = Number((document.getElementById('oxAdmBotSel') as HTMLSelectElement).value);
    const bot = world.bots.find((b) => b.id === id && b.alive);
    if (bot) { tpToBot(bot); toast(`Телепорт к ${bot.name}`); }
  });
  document.getElementById('oxAdmBotHere')?.addEventListener('click', () => {
    const id = Number((document.getElementById('oxAdmBotSel') as HTMLSelectElement).value);
    const bot = world.bots.find((b) => b.id === id && b.alive);
    if (bot) { bringBot(bot); toast(`${bot.name} телепортирован к вам`); }
  });
  const dSet = document.getElementById('dSet');
  const openFullSet = (open: boolean): void => {
    if (!dSet) return;
    setOpen = open;
    dSet.classList.toggle('open', open);
    dSet.style.display = open ? 'flex' : 'none';
  };

  if (dSet) {
    dSet.classList.add('ox-full');
    dSet.style.right = 'auto';
    dSet.innerHTML = `
      <button id="oxSetClose" class="ox-close">×</button>
      <div class="ox-nav">
        <div>
          <div class="ox-title">НАСТРОЙКИ</div>
          <div class="ox-tabs">
            <button class="ox-tab active" data-oxtab="sens">ЧУВСТВИТЕЛЬНОСТЬ</button>
            <button class="ox-tab" data-oxtab="gfx">ГРАФИКА</button>
            <button class="ox-tab" data-oxtab="sys">СИСТЕМА</button>
          </div>
        </div>
        <div class="ox-ver">RELIZOXIDE v1.0</div>
      </div>
      <div class="ox-body">
        <div id="oxPane-sens">
          <div class="ox-sec">ЧУВСТВИТЕЛЬНОСТЬ КАМЕРЫ</div>
          <div class="ox-row"><span class="ox-row-lbl">ОБЩАЯ ЧУВСТВИТЕЛЬНОСТЬ</span><div class="ox-slider-wrap"><span class="ox-row-val" id="val-all">100%</span><input class="ox-slider" type="range" min="20" max="250" step="5" value="100" data-skey="all"></div></div>
          <div class="ox-row"><span class="ox-row-lbl">ОТ БЕДРА</span><div class="ox-slider-wrap"><span class="ox-row-val" id="val-hip">100%</span><input class="ox-slider" type="range" min="20" max="250" step="5" value="100" data-skey="hip"></div></div>
          <div class="ox-row"><span class="ox-row-lbl">В ПРИЦЕЛЕ (ADS)</span><div class="ox-slider-wrap"><span class="ox-row-val" id="val-ads">60%</span><input class="ox-slider" type="range" min="15" max="200" step="5" value="60" data-skey="ads"></div></div>
        </div>
        <div id="oxPane-gfx" style="display:none">
          <div class="ox-sec">КАЧЕСТВО И ПРОРИСОВКА</div>
          <div class="ox-row"><span class="ox-row-lbl">КАЧЕСТВО ГРАФИКИ</span><div class="ox-seg" id="oxPrSeg"><button data-pr="1">НИЗКОЕ</button><button data-pr="1.5" class="active">СРЕДНЕЕ</button><button data-pr="2">ВЫСОКОЕ</button></div></div>
          <div class="ox-row"><span class="ox-row-lbl">УГОЛ ОБЗОРА (FOV)</span><div class="ox-slider-wrap"><span class="ox-row-val" id="val-fov">72</span><input class="ox-slider" id="oxFovSlider" type="range" min="60" max="95" step="1" value="72"></div></div>
        </div>
        <div id="oxPane-sys" style="display:none">
          <div class="ox-sec">ДЕЙСТВИЯ ПЕРСОНАЖА</div>
          <div class="ox-row"><span class="ox-row-lbl">ПЕРЕРОДИТЬСЯ (СУИЦИД)</span><div class="ox-seg"><button id="oxSysSuicide" style="background:#9e3c2b;color:#fff">УМЕРЕТЬ</button></div></div>
          <div class="ox-row"><span class="ox-row-lbl">СБРОСИТЬ СОХРАНЕНИЕ МИРА</span><div class="ox-seg"><button id="oxSysWipe" style="background:#611;color:#fff">СБРОСИТЬ ВСЁ</button></div></div>
          <div class="ox-sec">КОМАНДНАЯ СТРОКА</div>
          <div class="ox-row">
            <input id="oxAdmCmdInp" value="/admin " style="flex:1;padding:8px;border-radius:5px;border:1px solid #fff3;background:#141b26;color:#fff;font-size:14px;-webkit-user-select:text;user-select:text">
            <div class="ox-seg"><button id="oxAdmCmdRun" style="background:#c84b2a;color:#fff">ВЫПОЛНИТЬ</button></div>
          </div>
        </div>
      </div>
    `;

    dSet.querySelectorAll<HTMLButtonElement>('.ox-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        dSet.querySelectorAll('.ox-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const key = tab.dataset.oxtab;
        ['sens', 'gfx', 'sys'].forEach((p) => {
          const el = document.getElementById(`oxPane-${p}`);
          if (el) el.style.display = p === key ? 'block' : 'none';
        });
      });
    });

    dSet.querySelectorAll<HTMLInputElement>('input[data-skey]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const k = inp.dataset.skey as 'all' | 'hip' | 'ads';
        const pct = Number(inp.value);
        const s = { all: 1, hip: 1, ads: 0.6, ...JSON.parse(localStorage.getItem('oxide_sens_v1') || '{}') };
        s[k] = +(pct / 100).toFixed(2);
        localStorage.setItem('oxide_sens_v1', JSON.stringify(s));
        const lbl = document.getElementById(`val-${k}`);
        if (lbl) lbl.textContent = `${pct}%`;
      });
    });

    document.getElementById('oxPrSeg')?.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-pr]');
      if (!b) return;
      gfx.pr = Number(b.dataset.pr || '1.5');
      applyGfx();
      document.querySelectorAll('#oxPrSeg button').forEach((x) => x.classList.toggle('active', x === b));
    });

    document.getElementById('oxFovSlider')?.addEventListener('input', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      camera.fov = v;
      camera.updateProjectionMatrix();
      const lbl = document.getElementById('val-fov');
      if (lbl) lbl.textContent = String(v);
    });

    document.getElementById('oxAdmCmdRun')?.addEventListener('click', () => {
      const cmdInp = document.getElementById('oxAdmCmdInp') as HTMLInputElement | null;
      if (!cmdInp) return;
      const line = cmdInp.value.trim();
      if (!line) return;
      const resMsg = runCommand(line.startsWith('/') ? line : `/admin ${line}`);
      toast(resMsg);
      cmdInp.value = '/admin ';
      if (player.isAdmin) { ensureRedAdminBtn(); openFullSet(false); openAdminModal(true); }
    });

    document.getElementById('oxSysWipe')?.addEventListener('click', () => { localStorage.removeItem('oxide_save_v1'); location.reload(); });
    document.getElementById('oxSetClose')?.addEventListener('pointerup', (e) => { e.stopPropagation(); e.preventDefault(); openFullSet(false); });
    document.getElementById('bSet')?.addEventListener('pointerdown', (e) => {
      e.stopImmediatePropagation();
      e.preventDefault();
      const opening = !dSet.classList.contains('open');
      if (opening) {
        const cmdInp = document.getElementById('oxAdmCmdInp') as HTMLInputElement | null;
        if (cmdInp && !cmdInp.value.trim()) cmdInp.value = '/admin ';
      }
      openFullSet(opening);
    }, true);
  }
  type BagItem = { x: number; z: number; cdUntil: number };
  const bags: BagItem[] = JSON.parse(localStorage.getItem('oxide_bags_v1') || '[]');
  const saveBags = (): void => localStorage.setItem('oxide_bags_v1', JSON.stringify(bags));

  if (menuEl && !document.getElementById('bAddBag')) {
    const bBagBtn = document.createElement('button');
    bBagBtn.id = 'bAddBag';
    bBagBtn.className = 'pb';
    bBagBtn.textContent = 'Спалка';
    bBagBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (bags.length >= 3) bags.shift();
      bags.push({ x: player.pos.x, z: player.pos.z, cdUntil: 0 });
      saveBags();
      toast(`Спалка поставлена (${bags.length}/3)`);
    });
    menuEl.appendChild(bBagBtn);
  }

  let aliveStart = performance.now();
  let deathPlace = { x: player.pos.x, z: player.pos.z };
  let pickedIdx = -1;

  const deathScreen = document.createElement('div');
  deathScreen.id = 'oxFullDeath';
  deathScreen.style.cssText = 'position:fixed;inset:0;z-index:9700;background:#111419;display:none;flex-direction:row;color:#fff;pointer-events:auto;touch-action:manipulation';
  deathScreen.innerHTML = `
    <div style="position:relative;flex:1;min-width:0;height:100%;background:#0e2236;overflow:hidden"><canvas id="oxFullDeathMap" style="width:100%;height:100%;display:block"></canvas></div>
    <div style="width:min(38vw,310px);min-width:230px;height:100%;background:#181c22;border-left:1px solid #ffffff1f;display:flex;flex-direction:column;justify-content:space-between;padding:12px 14px;overflow-y:auto">
      <div>
        <div style="text-align:center;font-size:20px;font-weight:800;letter-spacing:.08em;margin-bottom:10px">ВЫ ПОГИБЛИ</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">
          <div><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">КТО УБИЛ</div><div id="oxDKiller" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700">Остров / Бот</div></div>
          <div><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ДИСТАНЦИЯ</div><div id="oxDDist" style="background:#9e3c2b;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0.0м</div></div>
          <div style="grid-column:1 / -1"><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ПРОЖИТО</div><div id="oxDAlive" style="background:#4b7832;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0м 0с</div></div>
        </div>
        <div style="font-size:13px;font-weight:700;color:#cfd7e3;text-align:center;margin:6px 0">Выберите точку возрождения</div>
        <div id="oxDList" style="display:flex;flex-direction:column;gap:6px"></div>
      </div>
      <button id="oxDRespBtn" style="width:100%;padding:13px;border-radius:6px;border:none;background:#568438;color:#fff;font-size:16px;font-weight:800;letter-spacing:.06em;margin-top:10px">ВОЗРОДИТЬСЯ</button>
    </div>
  `;
  document.body.appendChild(deathScreen);

  const renderDeathList = (): void => {
    const sec = Math.max(0, Math.floor((performance.now() - aliveStart) / 1000));
    const aEl = document.getElementById('oxDAlive');
    if (aEl) aEl.textContent = `${Math.floor(sec / 60)}м ${sec % 60}с`;

    let nearestBot: BotEntity | null = null;
    let bestD = 120;
    for (const b of world.bots) {
      if (!b.alive) continue;
      const d = Math.hypot(b.pos.x - deathPlace.x, b.pos.z - deathPlace.z);
      if (d < bestD) { bestD = d; nearestBot = b; }
    }
    const kEl = document.getElementById('oxDKiller');
    const dEl = document.getElementById('oxDDist');
    if (kEl) kEl.textContent = nearestBot ? nearestBot.name : 'Остров / Суицид';
    if (dEl) dEl.textContent = nearestBot ? `${bestD.toFixed(1)}м` : '0.0м';

    const list = document.getElementById('oxDList');
    if (list) {
      const now = performance.now();
      let html = `<button data-bidx="-1" style="padding:10px;border-radius:6px;border:1px solid ${pickedIdx === -1 ? '#7cb342' : '#ffffff22'};background:${pickedIdx === -1 ? '#2a3326' : '#232830'};color:#fff;font-weight:700;text-align:left">↻ Пляж (случайная точка)</button>`;
      bags.forEach((b, i) => {
        const left = Math.max(0, Math.ceil((b.cdUntil - now) / 1000));
        html += `<button data-bidx="${i}" ${left > 0 ? 'disabled' : ''} style="display:flex;justify-content:space-between;padding:10px;border-radius:6px;border:1px solid ${pickedIdx === i ? '#7cb342' : '#ffffff22'};background:${pickedIdx === i ? '#2a3326' : '#232830'};color:#fff;font-weight:700;opacity:${left > 0 ? 0.5 : 1}"><span>Спалка #${i + 1}</span><span>${left > 0 ? left + 'с' : 'Готово'}</span></button>`;
      });
      list.innerHTML = html;
    }

    const cv = document.getElementById('oxFullDeathMap') as HTMLCanvasElement | null;
    if (cv) {
      const rect = cv.getBoundingClientRect();
      cv.width = Math.max(260, Math.round(rect.width || window.innerWidth * 0.6));
      cv.height = Math.max(220, Math.round(rect.height || window.innerHeight));
      const c = cv.getContext('2d')!;
      const size = Math.min(cv.width, cv.height);
      const ox = (cv.width - size) / 2;
      const oy = (cv.height - size) / 2;
      c.fillStyle = '#0e2236';
      c.fillRect(0, 0, cv.width, cv.height);
      c.drawImage(mapBase, ox, oy, size, size);
      c.fillStyle = '#ff3b3b';
      c.beginPath();
      c.arc(ox + ((deathPlace.x + MAP_HALF) / WORLD.SIZE) * size, oy + ((deathPlace.z + MAP_HALF) / WORLD.SIZE) * size, 8, 0, Math.PI * 2);
      c.fill();
    }
  };

  const openFullDeath = (): void => { deathPlace = { x: player.pos.x, z: player.pos.z }; deathScreen.style.display = 'flex'; renderDeathList(); };
  document.getElementById('oxSysSuicide')?.addEventListener('click', () => { openFullSet(false); player.hp = 0; checkDeath(); openFullDeath(); });
  document.getElementById('oxDList')?.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-bidx]');
    if (!b || b.disabled) return;
    pickedIdx = Number(b.dataset.bidx);
    renderDeathList();
  });

  document.getElementById('oxDRespBtn')?.addEventListener('click', () => {
    const bag = pickedIdx >= 0 ? (bags[pickedIdx] ?? null) : null;
    if (bag && performance.now() < bag.cdUntil) { toast('Спалка на перезарядке'); return; }
    if (bag) { bag.cdUntil = performance.now() + 30000; saveBags(); }

    deathScreen.style.display = 'none';
    const oldDead = document.getElementById('dead');
    if (oldDead) oldDead.style.display = 'none';

    respawn();
    player.hp = PLAYER.MAX_HP;
    player.alive = true;
    lastHp = PLAYER.MAX_HP;
    setOpen = false;
    bagOpen = false;
    chatOpen = false;
    ctl.keys.clear();
    ctl.joy.x = 0;
    ctl.joy.y = 0;
    ctl.vy = 0;

    if (bag) { player.pos.x = bag.x; player.pos.z = bag.z; player.pos.y = getHeight(bag.x, bag.z) + 0.2; }
    aliveStart = performance.now();
    pickedIdx = -1;
    toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
  });

  setInterval(() => {
    const oldDead = document.getElementById('dead');
    if (oldDead && oldDead.style.display === 'flex' && deathScreen.style.display !== 'flex') {
      oldDead.style.display = 'none';
      openFullDeath();
    }
  }, 150);
})();
// ───────────── ЧАСТЬ 1: КНОПКА ЛОББИ В МЕНЮ + ЭКРАН СМЕРТИ И КАРТА ─────────────
  const sysPane = document.getElementById('oxPane-sys');
  const origLobbyBtn = document.getElementById('toLobby');
  if (origLobbyBtn) {
    origLobbyBtn.style.cssText = 'display:none!important';
  }
  if (sysPane && !document.getElementById('oxGoLobbyBtn')) {
    const lobbyRow = document.createElement('div');
    lobbyRow.className = 'ox-row';
    lobbyRow.innerHTML =
      '<span class="ox-row-lbl">ВЫЙТИ В ГЛАВНОЕ МЕНЮ</span>' +
      '<div class="ox-seg"><button id="oxGoLobbyBtn" style="background:#38465c;color:#fff;padding:8px 14px">В ЛОББИ</button></div>';
    sysPane.appendChild(lobbyRow);
    document.getElementById('oxGoLobbyBtn')?.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      e.preventDefault();
      openFullSet(false);
      origLobbyBtn?.click();
    });
  }

  type BagItem = { x: number; z: number; cdUntil: number };
  const bags: BagItem[] = JSON.parse(localStorage.getItem('oxide_bags_v1') || '[]');
  const saveBags = (): void => localStorage.setItem('oxide_bags_v1', JSON.stringify(bags));

  if (menuEl && !document.getElementById('bAddBag')) {
    const bBagBtn = document.createElement('button');
    bBagBtn.id = 'bAddBag';
    bBagBtn.className = 'pb';
    bBagBtn.textContent = 'Спалка';
    bBagBtn.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (bags.length >= 3) bags.shift();
      bags.push({ x: player.pos.x, z: player.pos.z, cdUntil: 0 });
      saveBags();
      toast(`Спалка поставлена (${bags.length}/3)`);
    });
    menuEl.appendChild(bBagBtn);
  }

  let aliveStart = performance.now();
  let deathPlace = { x: player.pos.x, z: player.pos.z };
  let pickedIdx = -1;
  let mapBounds = { ox: 0, oy: 0, size: 300 };

  const deathScreen = document.createElement('div');
  deathScreen.id = 'oxFullDeath';
  deathScreen.style.cssText =
    'position:fixed;inset:0;z-index:9700;background:#111419;display:none;flex-direction:row;color:#fff;pointer-events:auto;touch-action:manipulation';
  deathScreen.innerHTML = [
    '<div style="position:relative;flex:1;min-width:0;height:100%;background:#0e2236;overflow:hidden"><canvas id="oxFullDeathMap" style="width:100%;height:100%;display:block;touch-action:manipulation"></canvas></div>',
    '<div style="width:min(38vw,310px);min-width:230px;height:100%;background:#181c22;border-left:1px solid #ffffff1f;display:flex;flex-direction:column;justify-content:space-between;padding:12px 14px;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y">',
    '<div><div style="text-align:center;font-size:20px;font-weight:800;letter-spacing:.08em;margin-bottom:10px">ВЫ ПОГИБЛИ</div>',
    '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px">',
    '<div><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">КТО УБИЛ</div><div id="oxDKiller" style="background:#232830;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:700">Остров / Бот</div></div>',
    '<div><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ДИСТАНЦИЯ</div><div id="oxDDist" style="background:#9e3c2b;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0.0м</div></div>',
    '<div style="grid-column:1 / -1"><div style="font-size:10px;color:#8e98a8;margin-bottom:3px">ПРОЖИТО</div><div id="oxDAlive" style="background:#4b7832;padding:6px 8px;border-radius:5px;font-size:12px;font-weight:800;text-align:center">0м 0с</div></div>',
    '</div><div style="font-size:13px;font-weight:700;color:#cfd7e3;text-align:center;margin:6px 0">Выберите точку возрождения</div>',
    '<div id="oxDList" style="display:flex;flex-direction:column;gap:6px"></div></div>',
    '<button id="oxDRespBtn" style="width:100%;padding:14px;border-radius:6px;border:none;background:#568438;color:#fff;font-size:16px;font-weight:800;letter-spacing:.06em;margin-top:10px;touch-action:manipulation">ВОЗРОДИТЬСЯ</button>',
    '</div>',
  ].join('');
  document.body.appendChild(deathScreen);
// ───────────── ЧАСТЬ 2: КАРТА СМЕРТИ С ТОЧКАМИ СПАЛОК И ВЫБОРОМ ─────────────
  const renderDeathList = (): void => {
    const sec = Math.max(0, Math.floor((performance.now() - aliveStart) / 1000));
    const aEl = document.getElementById('oxDAlive');
    if (aEl) aEl.textContent = `${Math.floor(sec / 60)}м ${sec % 60}с`;

    let nearestBot: BotEntity | null = null;
    let bestD = 120;
    for (const b of world.bots) {
      if (!b.alive) continue;
      const d = Math.hypot(b.pos.x - deathPlace.x, b.pos.z - deathPlace.z);
      if (d < bestD) { bestD = d; nearestBot = b; }
    }
    const kEl = document.getElementById('oxDKiller');
    const dEl = document.getElementById('oxDDist');
    if (kEl) kEl.textContent = nearestBot ? nearestBot.name : 'Остров / Суицид';
    if (dEl) dEl.textContent = nearestBot ? `${bestD.toFixed(1)}м` : '0.0м';

    const list = document.getElementById('oxDList');
    if (list) {
      const now = performance.now();
      let html = `<button data-bidx="-1" style="padding:11px;border-radius:6px;border:2px solid ${pickedIdx === -1 ? '#8bc34a' : '#ffffff22'};background:${pickedIdx === -1 ? '#2e3d28' : '#232830'};color:#fff;font-weight:700;text-align:left;touch-action:manipulation">↻ Пляж (случайная точка)</button>`;
      bags.forEach((b, i) => {
        const left = Math.max(0, Math.ceil((b.cdUntil - now) / 1000));
        html += `<button data-bidx="${i}" style="display:flex;justify-content:space-between;padding:11px;border-radius:6px;border:2px solid ${pickedIdx === i ? '#8bc34a' : '#ffffff22'};background:${pickedIdx === i ? '#2e3d28' : '#232830'};color:#fff;font-weight:700;opacity:${left > 0 ? 0.55 : 1};touch-action:manipulation"><span>Спалка #${i + 1}</span><span>${left > 0 ? left + 'с' : 'Готово'}</span></button>`;
      });
      list.innerHTML = html;
    }

    const cv = document.getElementById('oxFullDeathMap') as HTMLCanvasElement | null;
    if (cv) {
      const rect = cv.getBoundingClientRect();
      const W = Math.max(260, Math.round(rect.width || window.innerWidth * 0.6));
      const H = Math.max(220, Math.round(rect.height || window.innerHeight));
      cv.width = W;
      cv.height = H;
      const c = cv.getContext('2d')!;
      const size = Math.min(W, H);
      const ox = (W - size) / 2;
      const oy = (H - size) / 2;
      mapBounds = { ox, oy, size };
      const toX = (wx: number): number => ox + ((wx + MAP_HALF) / WORLD.SIZE) * size;
      const toY = (wz: number): number => oy + ((wz + MAP_HALF) / WORLD.SIZE) * size;

      c.fillStyle = '#0e2236';
      c.fillRect(0, 0, W, H);
      c.drawImage(mapBase, ox, oy, size, size);

      const letters = 'ABCDEFGH';
      c.strokeStyle = 'rgba(0,0,0,0.32)';
      c.lineWidth = 1;
      c.font = 'bold 10px sans-serif';
      for (let i = 0; i <= 8; i++) {
        const gx = ox + (i / 8) * size;
        const gy = oy + (i / 8) * size;
        c.beginPath(); c.moveTo(gx, oy); c.lineTo(gx, oy + size); c.stroke();
        c.beginPath(); c.moveTo(ox, gy); c.lineTo(ox + size, gy); c.stroke();
        if (i < 8) {
          c.fillStyle = '#ffffffcc';
          c.fillText(letters[i]!, gx + 4, oy + 12);
          c.fillText(String(i + 1), ox + 4, gy + 22);
        }
      }

      c.strokeStyle = '#9e7346';
      c.lineWidth = 2;
      for (const r of world.roads) {
        c.beginPath(); c.moveTo(toX(r.a.x), toY(r.a.z)); c.lineTo(toX(r.b.x), toY(r.b.z)); c.stroke();
      }

      const now = performance.now();
      bags.forEach((b, i) => {
        const bx = toX(b.x);
        const by = toY(b.z);
        c.fillStyle = pickedIdx === i ? '#ffd23a' : now >= b.cdUntil ? '#4caf50' : '#888';
        c.beginPath(); c.arc(bx, by, 8, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#fff';
        c.lineWidth = 2;
        c.stroke();
        c.fillStyle = '#fff';
        c.fillText(`Спалка ${i + 1}`, bx + 11, by + 4);
      });

      const dx = toX(deathPlace.x);
      const dy = toY(deathPlace.z);
      c.fillStyle = '#d93025';
      c.beginPath(); c.arc(dx, dy, 9, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#fff';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(dx - 4, dy - 4); c.lineTo(dx + 4, dy + 4);
      c.moveTo(dx + 4, dy - 4); c.lineTo(dx - 4, dy + 4);
      c.stroke();
    }
  };
// ───────────── ЧАСТЬ 3: ЛОГИКА ПЕРЕРОЖДЕНИЯ И СБРОС БЛОКИРОВОК ─────────────
  const openFullDeath = (): void => {
    deathPlace = { x: player.pos.x, z: player.pos.z };
    deathScreen.style.display = 'flex';
    renderDeathList();
  };

  document.getElementById('oxSysSuicide')?.addEventListener('pointerup', (e) => {
    e.stopPropagation();
    e.preventDefault();
    openFullSet(false);
    player.hp = 0;
    checkDeath();
    openFullDeath();
  });

  document.getElementById('oxFullDeathMap')?.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;
    const { ox, oy, size } = mapBounds;
    const toX = (wx: number): number => ox + ((wx + MAP_HALF) / WORLD.SIZE) * size;
    const toY = (wz: number): number => oy + ((wz + MAP_HALF) / WORLD.SIZE) * size;
    bags.forEach((b, i) => {
      if (Math.hypot(cx - toX(b.x), cy - toY(b.z)) <= 24) {
        pickedIdx = i;
        renderDeathList();
      }
    });
  });

  document.getElementById('oxDList')?.addEventListener('pointerdown', (e) => {
    const b = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('button[data-bidx]');
    if (!b) return;
    e.stopPropagation();
    const idx = Number(b.dataset.bidx);
    if (idx >= 0 && bags[idx] && performance.now() < bags[idx]!.cdUntil) {
      toast('Спалка на перезарядке');
      return;
    }
    pickedIdx = idx;
    renderDeathList();
  });

  const doFullRespawn = (e: Event): void => {
    e.stopPropagation();
    e.preventDefault();
    const bag = pickedIdx >= 0 ? (bags[pickedIdx] ?? null) : null;
    if (bag && performance.now() < bag.cdUntil) {
      toast('Спалка на перезарядке');
      return;
    }
    if (bag) {
      bag.cdUntil = performance.now() + 30000;
      saveBags();
    }

    deathScreen.style.display = 'none';
    const oldDead = document.getElementById('dead');
    if (oldDead) oldDead.style.display = 'none';

    respawn();
    player.hp = PLAYER.MAX_HP;
    player.alive = true;
    lastHp = PLAYER.MAX_HP;
    setOpen = false;
    bagOpen = false;
    chatOpen = false;
    ctl.keys.clear();
    ctl.joy.x = 0;
    ctl.joy.y = 0;
    ctl.vy = 0;

    if (bag) {
      player.pos.x = bag.x;
      player.pos.z = bag.z;
      player.pos.y = getHeight(bag.x, bag.z) + 0.25;
    }

    aliveStart = performance.now();
    pickedIdx = -1;
    toast(bag ? 'Возрождение на спалке' : 'Возрождение на пляже');
  };

  document.getElementById('oxDRespBtn')?.addEventListener('pointerdown', doFullRespawn);

  setInterval(() => {
    const oldDead = document.getElementById('dead');
    if (oldDead && oldDead.style.display === 'flex' && deathScreen.style.display !== 'flex') {
      oldDead.style.display = 'none';
      openFullDeath();
    }
    if (deathScreen.style.display === 'flex') renderDeathList();
  }, 300);
})();
