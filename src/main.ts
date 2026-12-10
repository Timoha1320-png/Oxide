// src/main.ts — сцена, террейн, сутки, меши, ввод, UI, движение, бой, стройка, чат, игровой цикл

import * as THREE from 'three';
import {
  BOW_DAMAGE,
  BUILD,
  GATHER_COOLDOWN,
  GRADE_ORDER,
  GUN_DAMAGE,
  PLAYER,
  REVOLVER_DAMAGE,
  WORLD,
  armorTierForZone,
  type BuildKind,
  type ItemId,
  type ItemStack,
} from './types';
import { getHeight, getTerrainColor, harvestNode } from './world';
import * as WorldMod from './world';
import { addItemOrDrop, dropStacks, makeStack } from './inventory';
import { explode, inSafeZone, placePiece, upgradePiece } from './build';
import * as BuildMod from './build';
import {
  applyExplosionEvents,
  damageEntity,
  harvestCarcass,
  initBotsAndWildlife,
  resetBotBrains,
  tickBotsAndWildlife,
  type BotEnv,
  type BotsWorld,
} from './bots';

// ───────────── Константы ─────────────
const WM = WorldMod as any;
const BM = BuildMod as any;
const G: number = BUILD.GRID;
const WL = 0;
const MAP_HALF: number = WORLD.SIZE / 2;
const PH: number = PLAYER.HEIGHT;
const EYE = PH * 0.92;
const PR = 0.35;
const WALK = 5.4;
const SPRINT = 10.8;
const MAX_SUBSTEP = 0.2;
const MAX_DT = 0.05;
const DAY_S = 600;
const NIGHT_S = 240;
const CYCLE = DAY_S + NIGHT_S;
const FADE = 40;
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const GCD: number = (() => {
  const g = GATHER_COOLDOWN as unknown;
  if (typeof g === 'number') return g;
  if (g && typeof g === 'object') {
    const v = Object.values(g as Record<string, unknown>).filter((x): x is number => typeof x === 'number');
    if (v.length) return Math.min(...v);
  }
  return 0.8;
})();

// ───────────── Мир ─────────────
const isLand = (x: number, z: number): boolean => getHeight(x, z) > WL + 0.05;
const isBeach = (x: number, z: number): boolean => {
  const h = getHeight(x, z);
  return h > WL + 0.05 && h < WL + 1.2;
};
const isBuildable = (x: number, z: number): boolean =>
  WM.isBuildable ? WM.isBuildable(x, z) : getHeight(x, z) > WL + 0.5;

const world: any = WM.generateWorld(); // pois, roads, barrels, crates, nodes, nextId
world.players ??= [];
world.bots ??= [];
world.boars ??= [];
world.carcasses ??= [];
world.nodes ??= [];
world.pois ??= [];
world.pieces ??= [];
world.doors ??= [];
world.bags ??= [];
world.nextId ??= 1;
const W = world as BotsWorld;

const env = {
  mapHalf: MAP_HALF,
  groundY: (x: number, z: number): number => getHeight(x, z),
  isLand,
  isBeach,
  isBuildable,
  requireTools: false,
} as unknown as BotEnv;

const player: any = {
  id: world.nextId++,
  name: 'Игрок',
  pos: { x: 0, y: 0, z: 0 },
  yaw: 0,
  pitch: 0,
  hp: 100,
  alive: true,
  inventory: {
    hotbar: Array(6).fill(null) as (ItemStack | null)[],
    backpack: Array(10).fill(null) as (ItemStack | null)[],
    selected: 0,
  },
  armor: { helmet: null, chest: null },
};
world.players.push(player);

// ───────────── Рендерер / сцена ─────────────
if (!document.querySelector('meta[name=viewport]')) {
  const m = document.createElement('meta');
  m.name = 'viewport';
  m.content = 'width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover';
  document.head.appendChild(m);
}
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = false;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 500);
camera.rotation.order = 'YXZ';
scene.add(camera);
const hemi = new THREE.HemisphereLight(0xffffff, 0x5a6650, 1);
const sun = new THREE.DirectionalLight(0xfff2d6, 1.1);
scene.add(hemi, sun, sun.target);
scene.fog = new THREE.Fog(0x87ceeb, 90, 320);

// ───────────── Сутки ─────────────
let clock = 100;
const DAY_SKY = new THREE.Color(0x87ceeb);
const NIGHT_SKY = new THREE.Color(0x2a3b66);
const skyC = new THREE.Color();

function dayFactor(t: number): number {
  const u = t % CYCLE;
  if (u >= DAY_S) return 0;
  return smooth(0, FADE, u) * (1 - smooth(DAY_S - FADE, DAY_S, u));
}

function applyDayNight(): void {
  const f = dayFactor(clock);
  const L = 0.5 + 0.5 * f; // ночью ровно 0.5 света
  hemi.intensity = 1.0 * L;
  sun.intensity = 1.1 * L;
  skyC.copy(NIGHT_SKY).lerp(DAY_SKY, f);
  scene.background = skyC;
  (scene.fog as THREE.Fog).color.copy(skyC);
  const u = clock % CYCLE;
  const a = (u < DAY_S ? u / DAY_S : 0.5) * Math.PI;
  sun.position.set(
    player.pos.x + Math.cos(a) * 80,
    player.pos.y + (0.35 + 0.65 * Math.sin(a)) * 100,
    player.pos.z + 40,
  );
  sun.target.position.set(player.pos.x, player.pos.y, player.pos.z);
}

// ───────────── Террейн ─────────────
function toColor(v: any, c: THREE.Color): void {
  if (typeof v === 'number') c.setHex(v);
  else if (typeof v === 'string') c.set(v);
  else if (Array.isArray(v)) {
    const k = v[0] > 1 || v[1] > 1 || v[2] > 1 ? 1 / 255 : 1;
    c.setRGB(v[0] * k, v[1] * k, v[2] * k);
  } else if (v && typeof v === 'object' && 'r' in v) {
    const k = v.r > 1 || v.g > 1 || v.b > 1 ? 1 / 255 : 1;
    c.setRGB(v.r * k, v.g * k, v.b * k);
  } else c.setHex(0x7a9a4a);
}

// дороги: [x0, z0, x1, z1, полуширина]
const roadSegs: [number, number, number, number, number][] = [];
function collectRoads(): void {
  for (const r of (world.roads ?? []) as any[]) {
    const pts: any[] | null =
      r.points ?? r.pts ?? r.path ?? r.nodes ?? (r.a && r.b ? [r.a, r.b] : r.from && r.to ? [r.from, r.to] : null);
    const hw = Math.max(Number(r.width ?? r.w ?? 6) / 2, 5);
    if (!pts) continue;
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      roadSegs.push([a.x, a.z ?? a.y, b.x, b.z ?? b.y, hw]);
    }
  }
}
function onRoad(x: number, z: number): boolean {
  for (const s of roadSegs) {
    const vx = s[2] - s[0];
    const vz = s[3] - s[1];
    const l2 = vx * vx + vz * vz || 1;
    const t = clamp(((x - s[0]) * vx + (z - s[1]) * vz) / l2, 0, 1);
    const dx = x - (s[0] + vx * t);
    const dz = z - (s[1] + vz * t);
    if (dx * dx + dz * dz < s[4] * s[4]) return true;
  }
  return false;
}

const BEACH_COL = new THREE.Color(0xeee2a0); // светло-жёлтый пляж
const ROAD_COL = new THREE.Color(0xb08a24); // тёмно-жёлтая дорога

function terrainColor(x: number, z: number, h: number, c: THREE.Color): void {
  toColor((getTerrainColor as any)(x, z, h), c);
  if (h > WL + 0.05 && h < WL + 1.2) c.copy(BEACH_COL);
  else if (h >= WL + 1.2 && onRoad(x, z)) c.copy(ROAD_COL);
}

function buildTerrain(): void {
  collectRoads();
  const size = MAP_HALF * 2;
  const seg = Math.max(64, Math.min(256, Math.round(size / 4)));
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = getHeight(x, z);
    pos.setY(i, h);
    terrainColor(x, z, h, c);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  scene.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true })));

  const water = new THREE.Mesh(
    new THREE.PlaneGeometry(size * 1.3, size * 1.3).rotateX(-Math.PI / 2),
    new THREE.MeshLambertMaterial({ color: 0x2a6fb0, transparent: true, opacity: 0.55 }),
  );
  water.position.y = WL;
  scene.add(water);

  for (const poi of world.pois as any[]) {
    if (!poi.safeZone) continue;
    const ring = new THREE.Mesh(
      new THREE.CylinderGeometry(poi.flatRadius, poi.flatRadius, 30, 40, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x44ff88,
        transparent: true,
        opacity: 0.12,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    );
    ring.position.set(poi.pos.x, getHeight(poi.pos.x, poi.pos.z) + 15, poi.pos.z);
    scene.add(ring);
  }
}

// ───────────── Материалы и геометрии ─────────────
const lam = (color: number, flat = false): THREE.MeshLambertMaterial =>
  new THREE.MeshLambertMaterial({ color, flatShading: flat });
const M = {
  trunk: lam(0x6b4a2b),
  leafA: lam(0x2f7a3a, true),
  leafB: lam(0x3d9148, true),
  leafC: lam(0x276a33, true),
  bushT: lam(0x8a7a5a),
  bushA: lam(0xe8e2c8, true),
  bushB: lam(0xd8d0b0, true),
  bushC: lam(0xf2eed8, true),
  stone: lam(0x8d9096, true),
  stone2: lam(0x7a7d83, true),
  iron: lam(0xa0705a, true),
  mvk: lam(0x5a78d8, true),
  skin: lam(0xe0b890),
  pants: lam(0x34383f),
  boar: lam(0x6b4a32),
  boarDark: lam(0x4a3322),
  tusk: lam(0xf0ead8),
  carcass: lam(0x6a3030),
  drop: lam(0xd9b23a),
};
const gTrunk = new THREE.CylinderGeometry(0.22, 0.32, 3.2, 6);
const gIco = new THREE.IcosahedronGeometry(1, 0);
const gDode = new THREE.DodecahedronGeometry(1, 0);
const gOct = new THREE.OctahedronGeometry(1, 0);
const gCone = new THREE.ConeGeometry(0.06, 0.28, 5);

function mesh(
  g: THREE.BufferGeometry,
  m: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
  parent?: THREE.Object3D,
): THREE.Mesh {
  const o = new THREE.Mesh(g, m);
  o.position.set(x, y, z);
  if (parent) parent.add(o);
  return o;
}

// ───────────── Ресурсы (instanced) ─────────────
type Part = { g: THREE.BufferGeometry; m: THREE.Material; p: [number, number, number]; s: [number, number, number] };
const P = (
  g: THREE.BufferGeometry,
  m: THREE.Material,
  x: number,
  y: number,
  z: number,
  sx = 1,
  sy = 1,
  sz = 1,
): Part => ({ g, m, p: [x, y, z], s: [sx, sy, sz] });
const treeParts = (t: THREE.Material, a: THREE.Material, b: THREE.Material, c: THREE.Material): Part[] => [
  P(gTrunk, t, 0, 1.6, 0),
  P(gIco, a, 0, 4.0, 0, 1.7, 1.5, 1.7),
  P(gDode, b, 0.6, 5.1, 0.2, 1.2, 1.1, 1.2),
  P(gIco, c, -0.7, 3.3, 0.3, 1.1, 1.0, 1.1),
];
const NODE_PARTS: Record<string, { parts: Part[]; scale: number }> = {
  tree: { parts: treeParts(M.trunk, M.leafA, M.leafB, M.leafC), scale: 1 },
  bush: { parts: treeParts(M.bushT, M.bushA, M.bushB, M.bushC), scale: 1 / 3 },
  stone: {
    parts: [P(gDode, M.stone, 0, 0.55, 0, 1.1, 0.75, 0.95), P(gDode, M.stone2, 0.9, 0.3, 0.4, 0.5, 0.4, 0.5)],
    scale: 1,
  },
  iron: {
    parts: [P(gIco, M.iron, 0, 0.6, 0, 0.9, 0.7, 0.9), P(gIco, M.iron, 0.7, 0.25, 0.3, 0.4, 0.3, 0.4)],
    scale: 1,
  },
  mvk: {
    parts: [P(gOct, M.mvk, 0, 0.7, 0, 0.7, 1.0, 0.7), P(gOct, M.mvk, 0.6, 0.3, 0.2, 0.35, 0.5, 0.35)],
    scale: 1,
  },
};

function nodeKind(n: any): string {
  const k = String(n.kind ?? n.type ?? n.resource ?? '').toLowerCase();
  if (k.includes('tree') || k.includes('wood')) return 'tree';
  if (k.includes('cloth') || k.includes('bush') || k.includes('plant')) return 'bush';
  if (k.includes('mvk')) return 'mvk';
  if (k.includes('iron')) return 'iron';
  return 'stone';
}

const nodeSlots = new Map<number, { type: string; idx: number }>();
const nodeInst: Record<string, THREE.InstancedMesh[]> = {};
const nodeAlive = new Map<number, boolean>();
const _base = new THREE.Matrix4();
const _loc = new THREE.Matrix4();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qI = new THREE.Quaternion();
const _Y = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _p2 = new THREE.Vector3();
const _s2 = new THREE.Vector3();

function writeNode(n: any, type: string, idx: number, alive: boolean): void {
  const def = NODE_PARTS[type]!;
  const yaw = (n.id * 2.399) % (Math.PI * 2);
  const k = alive ? def.scale : 0;
  _base.compose(_p.set(n.pos.x, getHeight(n.pos.x, n.pos.z), n.pos.z), _q.setFromAxisAngle(_Y, yaw), _s.set(k, k, k));
  def.parts.forEach((pt, i) => {
    _loc.compose(_p2.set(pt.p[0], pt.p[1], pt.p[2]), _qI, _s2.set(pt.s[0], pt.s[1], pt.s[2]));
    _m.multiplyMatrices(_base, _loc);
    nodeInst[type]![i]!.setMatrixAt(idx, _m);
  });
}

function buildNodes(): void {
  const groups: Record<string, any[]> = {};
  for (const n of world.nodes as any[]) (groups[nodeKind(n)] ??= []).push(n);
  for (const [type, list] of Object.entries(groups)) {
    const def = NODE_PARTS[type]!;
    nodeInst[type] = def.parts.map((pt) => {
      const im = new THREE.InstancedMesh(pt.g, pt.m, list.length);
      im.frustumCulled = false;
      scene.add(im);
      return im;
    });
    list.forEach((n, idx) => {
      nodeSlots.set(n.id, { type, idx });
      const alive = n.alive !== false;
      nodeAlive.set(n.id, alive);
      writeNode(n, type, idx, alive);
    });
    nodeInst[type]!.forEach((im) => (im.instanceMatrix.needsUpdate = true));
  }
}

function updateNodes(): void {
  const dirty = new Set<string>();
  for (const n of world.nodes as any[]) {
    const alive = n.alive !== false;
    if (nodeAlive.get(n.id) === alive) continue;
    const s = nodeSlots.get(n.id);
    if (!s) continue;
    nodeAlive.set(n.id, alive);
    writeNode(n, s.type, s.idx, alive);
    dirty.add(s.type);
  }
  for (const t of dirty) nodeInst[t]!.forEach((im) => (im.instanceMatrix.needsUpdate = true));
}

// ───────────── Стройка: геометрия и коллизии ─────────────
type Box = [number, number, number, number, number, number]; // x0,x1,y0,y1,z0,z1
const baseCache = new Map<string, number>();
function baseY(gx: number, gz: number): number {
  const k = gx + ',' + gz;
  let v = baseCache.get(k);
  if (v === undefined) {
    v = Math.round(Math.max(getHeight((gx + 0.5) * G, (gz + 0.5) * G), WL + 0.1) * 10) / 10;
    baseCache.set(k, v);
  }
  return v;
}

const doorOf = (pieceId: number): any => (world.doors as any[]).find((d) => d.pieceId === pieceId);
const doorOpen = (d: any): boolean => !!(d && (d.open ?? d.isOpen));

function pieceBoxes(p: any): Box[] {
  const L = p.level | 0;
  const b = baseY(p.gx, p.gz) + L * G;
  const cx = (p.gx + 0.5) * G;
  const cz = (p.gz + 0.5) * G;
  const h = G / 2;
  const t = 0.1;
  if (p.kind === 'foundation') return [[cx - h, cx + h, b, b + 0.2, cz - h, cz + h]];
  if (p.kind === 'roof') return [[cx - h, cx + h, b + G - 0.2, b + G, cz - h, cz + h]];
  if (p.kind === 'wall' || p.kind === 'doorway') {
    const alongX = (p.rot & 1) === 0;
    const ex = p.gx * G;
    const ez = p.gz * G;
    const c = alongX ? cx : cz;
    const mk = (a0: number, a1: number, y0: number, y1: number): Box =>
      alongX ? [a0, a1, y0, y1, ez - t, ez + t] : [ex - t, ex + t, y0, y1, a0, a1];
    if (p.kind === 'wall') return [mk(c - h, c + h, b, b + G)];
    const d = doorOf(p.id);
    if (d && !doorOpen(d)) return [mk(c - h, c + h, b, b + G)];
    return [mk(c - h, c - 0.6, b, b + G), mk(c + 0.6, c + h, b, b + G), mk(c - 0.6, c + 0.6, b + 2.2, b + G)];
  }
  return [];
}

const cellIdx = new Map<string, any[]>();
function rebuildIndex(): void {
  cellIdx.clear();
  for (const p of world.pieces as any[]) {
    const k = p.gx + ',' + p.gz;
    let a = cellIdx.get(k);
    if (!a) {
      a = [];
      cellIdx.set(k, a);
    }
    a.push(p);
  }
}

function nearPieces(x: number, z: number): any[] {
  const cx = Math.floor(x / G);
  const cz = Math.floor(z / G);
  const out: any[] = [];
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const a = cellIdx.get(cx + i + ',' + (cz + j));
      if (a) for (const p of a) out.push(p);
    }
  }
  return out;
}

/** Бокс игрока (радиус PR, от y+0.35 до y+PH) пересекает постройку? */
function collides(x: number, y: number, z: number): boolean {
  const lo = y + 0.35;
  const hi = y + PH;
  for (const p of nearPieces(x, z)) {
    for (const b of pieceBoxes(p)) {
      if (x > b[0] - PR && x < b[1] + PR && z > b[4] - PR && z < b[5] + PR && lo < b[3] && hi > b[2]) return true;
    }
  }
  return false;
}

function solidAt(x: number, y: number, z: number): boolean {
  for (const p of nearPieces(x, z)) {
    for (const b of pieceBoxes(p)) {
      if (x >= b[0] && x <= b[1] && y >= b[2] && y <= b[3] && z >= b[4] && z <= b[5]) return true;
    }
  }
  return false;
}

/** Высота опоры под (x,z): террейн, плиты фундамента/крыши и ступени, достижимые с высоты py. */
function groundAt(x: number, z: number, py: number): number {
  let best = getHeight(x, z);
  const cx = Math.floor(x / G);
  const cz = Math.floor(z / G);
  const list = cellIdx.get(cx + ',' + cz);
  if (!list) return best;
  for (const p of list) {
    const b = baseY(p.gx, p.gz) + (p.level | 0) * G;
    let top = -Infinity;
    if (p.kind === 'foundation') top = b + 0.2;
    else if (p.kind === 'roof') top = b + G;
    else if (p.kind === 'stairs') {
      const lx = (x - p.gx * G) / G;
      const lz = (z - p.gz * G) / G;
      const r = p.rot & 3;
      const u = r === 0 ? lz : r === 1 ? lx : r === 2 ? 1 - lz : 1 - lx;
      top = b + 0.2 + clamp(u, 0, 1) * (G - 0.2);
    }
    if (top <= py + 0.6 && top > best) best = top;
  }
  return best;
}

// ───────────── Меши сущностей ─────────────
function makeBot(id: number): THREE.Group {
  const g = new THREE.Group();
  const shirt = lam(new THREE.Color().setHSL((id * 0.137) % 1, 0.55, 0.5).getHex());
  mesh(new THREE.CapsuleGeometry(0.28, 0.55, 4, 8), shirt, 0, 0.9, 0, g);
  mesh(new THREE.SphereGeometry(0.2, 10, 8), M.skin, 0, 1.6, 0, g);
  const legGeo = new THREE.CylinderGeometry(0.1, 0.09, 0.4, 8);
  const armGeo = new THREE.CylinderGeometry(0.08, 0.07, 0.55, 8);
  const mkLimb = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, off: number): THREE.Group => {
    const pv = new THREE.Group();
    pv.position.set(x, y, 0);
    mesh(geo, m, 0, off, 0, pv);
    g.add(pv);
    return pv;
  };
  const legL = mkLimb(legGeo, M.pants, -0.14, 0.4, -0.2);
  const legR = mkLimb(legGeo, M.pants, 0.14, 0.4, -0.2);
  const armL = mkLimb(armGeo, shirt, -0.38, 1.4, -0.27);
  const armR = mkLimb(armGeo, shirt, 0.38, 1.4, -0.27);
  const helm = mesh(new THREE.SphereGeometry(0.235, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), lam(0x8a5a2b), 0, 1.62, 0, g);
  const chestMat = lam(0x8a5a2b);
  const chest = mesh(new THREE.CapsuleGeometry(0.31, 0.3, 4, 8), chestMat, 0, 1.0, 0, g);
  g.userData = { legL, legR, armL, armR, helm, chest, chestMat, ph: 0, lx: 0, lz: 0 };
  return g;
}

function makeBoar(): THREE.Group {
  const g = new THREE.Group();
  mesh(new THREE.CapsuleGeometry(0.38, 0.8, 4, 8).rotateX(Math.PI / 2), M.boar, 0, 0.7, 0, g);
  mesh(new THREE.SphereGeometry(0.3, 10, 8), M.boar, 0, 0.68, 0.85, g);
  mesh(new THREE.CylinderGeometry(0.12, 0.14, 0.22, 8).rotateX(Math.PI / 2), M.boarDark, 0, 0.62, 1.12, g);
  for (const sx of [-1, 1]) {
    const tusk = mesh(gCone, M.tusk, sx * 0.14, 0.55, 1.08, g);
    tusk.rotation.x = -0.6;
    mesh(new THREE.ConeGeometry(0.09, 0.2, 5), M.boarDark, sx * 0.18, 0.95, 0.8, g);
  }
  const legGeo = new THREE.CylinderGeometry(0.07, 0.06, 0.4, 6);
  const legs: THREE.Mesh[] = [];
  for (const [lx, lz] of [[-0.22, 0.4], [0.22, 0.4], [-0.22, -0.4], [0.22, -0.4]] as [number, number][]) {
    legs.push(mesh(legGeo, M.boarDark, lx, 0.2, lz, g));
  }
  g.userData = { legs, ph: 0, lx: 0, lz: 0 };
  return g;
}

function makeCarcass(): THREE.Group {
  const g = new THREE.Group();
  const b = mesh(new THREE.CapsuleGeometry(0.38, 0.8, 4, 8).rotateX(Math.PI / 2), M.carcass, 0, 0.35, 0, g);
  b.scale.set(1.1, 0.7, 1);
  b.rotation.z = 0.25;
  mesh(new THREE.SphereGeometry(0.28, 8, 6), M.carcass, 0, 0.3, 0.85, g);
  return g;
}

const GRADE_COL = [0x9a6b3c, 0x8c8c8c, 0x6d7a88, 0x4a5560, 0x3a4048];
function makePiece(p: any): THREE.Group {
  const g = new THREE.Group();
  const gi = Math.max(0, (GRADE_ORDER as unknown as string[]).indexOf(p.grade));
  const mat = lam(GRADE_COL[Math.min(gi, GRADE_COL.length - 1)]!);
  if (p.kind === 'stairs') {
    const L = p.level | 0;
    const b = baseY(p.gx, p.gz) + L * G;
    const s = new THREE.Group();
    s.position.set((p.gx + 0.5) * G, b + G / 2, (p.gz + 0.5) * G);
    s.rotation.y = (p.rot & 3) * (Math.PI / 2);
    const ramp = mesh(new THREE.BoxGeometry(G, 0.2, Math.hypot(G, G - 0.2)), mat, 0, 0.1, 0, s);
    ramp.rotation.x = -Math.atan2(G - 0.2, G);
    g.add(s);
    return g;
  }
  for (const b of pieceBoxes(p)) {
    mesh(
      new THREE.BoxGeometry(b[1] - b[0], b[3] - b[2], b[5] - b[4]),
      mat,
      (b[0] + b[1]) / 2,
      (b[2] + b[3]) / 2,
      (b[4] + b[5]) / 2,
      g,
    );
  }
  if (p.kind === 'doorway') {
    const d = doorOf(p.id);
    if (d) {
      const L = p.level | 0;
      const b0 = baseY(p.gx, p.gz) + L * G;
      const alongX = (p.rot & 1) === 0;
      const open = doorOpen(d);
      const door = mesh(new THREE.BoxGeometry(1.2, 2.2, 0.1), lam(0x7a5230), 0, 1.1, 0);
      const pv = new THREE.Group();
      pv.add(door);
      pv.position.set(alongX ? (p.gx + 0.5) * G : p.gx * G, b0, alongX ? p.gz * G : (p.gz + 0.5) * G);
      pv.rotation.y = (alongX ? 0 : Math.PI / 2) + (open ? Math.PI / 2 : 0);
      g.add(pv);
    }
  }
  return g;
}

// ───────────── Синхронизация визуала ─────────────
const botMeshes = new Map<number, THREE.Group>();
const boarMeshes = new Map<number, THREE.Group>();
const carcMeshes = new Map<number, THREE.Group>();
const pieceMeshes = new Map<number, THREE.Group>();
const dropMeshes = new Map<number, THREE.Mesh>();
const dropGeo = new THREE.BoxGeometry(0.4, 0.3, 0.4);

function syncMap<T extends { id: number }, O extends THREE.Object3D>(
  map: Map<number, O>,
  list: T[],
  make: (t: T) => O,
  upd?: (o: O, t: T) => void,
): void {
  const seen = new Set<number>();
  for (const t of list) {
    seen.add(t.id);
    let o = map.get(t.id);
    if (!o) {
      o = make(t);
      scene.add(o);
      map.set(t.id, o);
    }
    if (upd) upd(o, t);
  }
  for (const [id, o] of map) {
    if (!seen.has(id)) {
      scene.remove(o);
      map.delete(id);
    }
  }
}

function updBot(o: THREE.Group, b: any, dt: number): void {
  o.visible = !!b.alive;
  if (!b.alive) return;
  const u = o.userData as any;
  o.position.set(b.pos.x, b.pos.y, b.pos.z);
  o.rotation.y = b.yaw;
  if (u.lx === 0 && u.lz === 0) {
    u.lx = b.pos.x;
    u.lz = b.pos.z;
  }
  const mv = Math.hypot(b.pos.x - u.lx, b.pos.z - u.lz);
  u.lx = b.pos.x;
  u.lz = b.pos.z;
  u.ph += mv * 2.2;
  const sw = mv > 0.002 && dt > 0 ? Math.sin(u.ph) * 0.7 : 0;
  u.legL.rotation.x = sw;
  u.legR.rotation.x = -sw;
  u.armL.rotation.x = -sw;
  u.armR.rotation.x = sw;
  const hel = b.armor?.helmet as string | null;
  const che = b.armor?.chest as string | null;
  u.helm.visible = !!hel;
  u.chest.visible = !!che;
  if (hel) (u.helm.material as THREE.MeshLambertMaterial).color.setHex(hel.includes('iron') ? 0x9aa4ad : 0x8a5a2b);
  if (che) u.chestMat.color.setHex(che.includes('iron') ? 0x9aa4ad : 0x8a5a2b);
}

function updBoar(o: THREE.Group, b: any): void {
  o.visible = !!b.alive;
  if (!b.alive) return;
  const u = o.userData as any;
  o.position.set(b.pos.x, b.pos.y, b.pos.z);
  o.rotation.y = b.yaw;
  if (u.lx === 0 && u.lz === 0) {
    u.lx = b.pos.x;
    u.lz = b.pos.z;
  }
  const mv = Math.hypot(b.pos.x - u.lx, b.pos.z - u.lz);
  u.lx = b.pos.x;
  u.lz = b.pos.z;
  u.ph += mv * 3;
  const sw = mv > 0.002 ? Math.sin(u.ph) * 0.6 : 0;
  (u.legs as THREE.Mesh[]).forEach((l, i) => (l.rotation.x = i % 2 === 0 ? sw : -sw));
}

function syncStructures(): void {
  rebuildIndex();
  const seen = new Set<number>();
  for (const p of world.pieces as any[]) {
    seen.add(p.id);
    const d = doorOf(p.id);
    const key = `${p.grade}|${d ? (doorOpen(d) ? 'o' : 'c') : 'n'}`;
    let o = pieceMeshes.get(p.id);
    if (o && o.userData.key !== key) {
      scene.remove(o);
      o = undefined;
    }
    if (!o) {
      o = makePiece(p);
      o.userData.key = key;
      scene.add(o);
      pieceMeshes.set(p.id, o);
    }
  }
  for (const [id, o] of pieceMeshes) {
    if (!seen.has(id)) {
      scene.remove(o);
      pieceMeshes.delete(id);
    }
  }
  syncMap(carcMeshes, W.carcasses as any[], () => makeCarcass(), (o, c: any) => {
    o.position.set(c.pos.x, c.pos.y, c.pos.z);
    const k = 0.4 + 0.6 * Math.min(1, (c.clothLeft + c.leatherLeft) / 50);
    o.scale.setScalar(k);
  });
  syncMap(dropMeshes, world.bags as any[], () => new THREE.Mesh(dropGeo, M.drop), (o, d: any) => {
    o.position.set(d.pos.x, d.pos.y + 0.2, d.pos.z);
  });
  updateNodes();
}

function syncEntities(dt: number): void {
  syncMap(botMeshes, W.bots as any[], (b: any) => makeBot(b.id), (o, b) => updBot(o, b, dt));
  syncMap(boarMeshes, W.boars as any[], () => makeBoar(), (o, b) => updBoar(o, b));
}

buildTerrain();
buildNodes();

// ───────────── Предметы ─────────────
const ITEM_RU: Record<string, string> = {
  wood: 'Дерево',
  stone: 'Камень',
  cloth: 'Ткань',
  leather: 'Кожа',
  iron_ore: 'Жел. руда',
  iron_ingot: 'Жел. слиток',
  mvk_ore: 'МВК руда',
  mvk_ingot: 'МВК слиток',
  bow: 'Лук',
  revolver: 'Револьвер',
  ak: 'АК',
  rifle: 'Винтовка',
  launcher: 'Ракетница',
  leather_helmet: 'Кож. шлем',
  leather_chest: 'Кож. нагрудник',
  iron_helmet: 'Жел. шлем',
  iron_chest: 'Жел. нагрудник',
};
const ARMOR_SLOT_OF: Record<string, 'helmet' | 'chest'> = {
  leather_helmet: 'helmet',
  iron_helmet: 'helmet',
  leather_chest: 'chest',
  iron_chest: 'chest',
};
const itemName = (id: string): string => ITEM_RU[id] ?? id;
const slotText = (s: ItemStack | null): string =>
  s ? `${itemName(s.id as string)}${s.count > 1 ? ' ×' + s.count : ''}${(s as any).hp !== undefined ? ' ' + Math.round((s as any).hp) + '%' : ''}` : '';

type Weapon = 'launcher' | 'ak' | 'rifle' | 'revolver' | 'bow' | 'melee';
const WEAPON_OF: Record<string, Weapon> = { launcher: 'launcher', ak: 'ak', rifle: 'rifle', revolver: 'revolver', bow: 'bow' };
const WSTAT: Record<Weapon, { range: number; cd: number }> = {
  launcher: { range: 60, cd: 3 },
  rifle: { range: 80, cd: 1.1 },
  ak: { range: 45, cd: 0.12 },
  revolver: { range: 30, cd: 0.5 },
  bow: { range: 35, cd: 1.0 },
  melee: { range: 2.5, cd: 0.6 },
};
const BOW_DMG = Number(BOW_DAMAGE) || 50;
const REV_DMG = Number(REVOLVER_DAMAGE) || 35;
const MELEE_DMG = 15;
const CARCASS_REACH = 3;

// ───────────── DOM / стили ─────────────
const css = `
html,body{margin:0;height:100%;overflow:hidden;background:#000;overscroll-behavior:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent;touch-action:none;font:13px -apple-system,system-ui,sans-serif;color:#fff}
canvas{position:fixed;inset:0;width:100%;height:100%;display:block;z-index:0;touch-action:none}
.zone{position:fixed;top:0;height:100%;z-index:1;touch-action:none}
#sz{left:0;width:45%}#lz{right:0;width:55%}
.sbase{position:absolute;width:100px;height:100px;border-radius:50%;background:rgba(255,255,255,.12);border:2px solid rgba(255,255,255,.35);display:none;pointer-events:none}
.sknob{position:absolute;left:30px;top:30px;width:40px;height:40px;border-radius:50%;background:rgba(255,255,255,.5)}
.b{background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.35);color:#fff;border-radius:10px;padding:8px 10px;font-size:13px;touch-action:manipulation;-webkit-appearance:none}
.b.on{background:rgba(60,160,90,.75)}
#hud{position:fixed;left:calc(env(safe-area-inset-left) + 10px);top:calc(env(safe-area-inset-top) + 8px);z-index:3;pointer-events:none}
#hpbar{width:140px;height:10px;background:rgba(0,0,0,.5);border-radius:5px;overflow:hidden}
#hpfill{height:100%;background:#d24a4a;width:100%}
#tbtns{position:fixed;right:calc(env(safe-area-inset-right) + 8px);top:calc(env(safe-area-inset-top) + 8px);z-index:3;display:flex;flex-direction:column;gap:6px}
#hotbar{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 8px);z-index:3;display:flex;gap:4px}
.slot{min-width:52px;height:44px;box-sizing:border-box;background:rgba(0,0,0,.5);border:2px solid rgba(255,255,255,.3);border-radius:8px;color:#fff;font-size:10px;padding:2px;display:flex;align-items:center;justify-content:center;text-align:center;overflow:hidden;touch-action:manipulation}
.slot.sel{border-color:#ffd24a}
#act{position:fixed;right:calc(env(safe-area-inset-right) + 18px);bottom:calc(env(safe-area-inset-bottom) + 70px);width:84px;height:84px;border-radius:50%;z-index:3;font-size:15px;background:rgba(210,70,70,.6)}
.drawer{position:fixed;top:0;bottom:0;width:min(80vw,330px);box-sizing:border-box;background:rgba(14,17,23,.94);z-index:6;padding:calc(env(safe-area-inset-top) + 10px) 12px 12px;transition:transform .2s;overflow:auto}
#dbag{right:0;transform:translateX(100%)}#dmap{left:0;transform:translateX(-100%)}
.drawer.open{transform:none}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin:8px 0}
.grid .slot{min-width:0;height:54px;font-size:11px}
.arow{display:flex;gap:8px;margin:6px 0}.arow .slot{flex:1;height:54px;font-size:11px}
#chat{position:fixed;left:calc(env(safe-area-inset-left) + 10px);top:calc(env(safe-area-inset-top) + 48px);width:min(60vw,360px);z-index:3;pointer-events:none;font-size:12px;text-shadow:0 1px 2px #000}
#chatrow{position:fixed;left:calc(env(safe-area-inset-left) + 10px);right:calc(env(safe-area-inset-right) + 100px);top:calc(env(safe-area-inset-top) + 200px);z-index:7;display:none;gap:6px}
#chatin{flex:1;font-size:16px;padding:8px;border-radius:8px;border:1px solid #888;background:rgba(0,0,0,.75);color:#fff;-webkit-user-select:text;user-select:text}
#build{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(env(safe-area-inset-bottom) + 62px);z-index:4;display:none;gap:6px;flex-wrap:wrap;justify-content:center;width:min(92vw,420px)}
#toast{position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 100px);z-index:8;background:rgba(0,0,0,.7);padding:6px 12px;border-radius:8px;display:none;pointer-events:none}
#dead{position:fixed;inset:0;background:rgba(120,0,0,.55);z-index:9;display:none;align-items:center;justify-content:center;font-size:22px;pointer-events:none}
#hit{position:fixed;inset:0;background:rgba(255,0,0,.25);z-index:2;opacity:0;pointer-events:none;transition:opacity .3s}
#cross{position:fixed;left:50%;top:50%;width:6px;height:6px;margin:-3px;border-radius:50%;background:rgba(255,255,255,.8);z-index:2;pointer-events:none}
`;
const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.appendChild(styleEl);

const $ = (tag: string, cls = '', parent: HTMLElement = document.body, text = ''): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  parent.appendChild(e);
  return e;
};

const stickZone = $('div', 'zone');
stickZone.id = 'sz';
const lookZone = $('div', 'zone');
lookZone.id = 'lz';
const stickBase = $('div', 'sbase', stickZone);
const stickKnob = $('div', 'sknob', stickBase);
$('div').id = 'cross';
const hitFx = $('div');
hitFx.id = 'hit';

const hud = $('div');
hud.id = 'hud';
const hpBar = $('div', '', hud);
hpBar.id = 'hpbar';
const hpFill = $('div', '', hpBar);
hpFill.id = 'hpfill';
const hudInfo = $('div', '', hud);
hudInfo.style.cssText = 'margin-top:4px;text-shadow:0 1px 2px #000';

const chatLog = $('div');
chatLog.id = 'chat';
const chatRow = $('div');
chatRow.id = 'chatrow';
const chatIn = $('input', '', chatRow) as HTMLInputElement;
chatIn.id = 'chatin';
chatIn.placeholder = 'Сообщение или /команда';
chatIn.autocomplete = 'off';
const chatSend = $('button', 'b', chatRow, 'OK');

const tbtns = $('div');
tbtns.id = 'tbtns';
const btnSprint = $('button', 'b', tbtns, 'Спринт: выкл');
const btnBag = $('button', 'b', tbtns, 'Рюкзак');
const btnMap = $('button', 'b', tbtns, 'Карта');
const btnChat = $('button', 'b', tbtns, 'Чат');
const btnBuild = $('button', 'b', tbtns, 'Стройка');

const hotbarEl = $('div');
hotbarEl.id = 'hotbar';
const hotSlots: HTMLElement[] = [];
for (let i = 0; i < 6; i++) {
  const s = $('button', 'slot', hotbarEl);
  s.addEventListener('click', () => {
    player.inventory.selected = i;
    refreshHotbar(true);
  });
  hotSlots.push(s);
}

const btnAct = $('button', 'b', document.body, 'Удар');
btnAct.id = 'act';

const buildEl = $('div');
buildEl.id = 'build';
const bKind = $('button', 'b', buildEl);
const bRot = $('button', 'b', buildEl);
const bLvl = $('button', 'b', buildEl);
const bPlace = $('button', 'b', buildEl, 'Поставить');
const bUp = $('button', 'b', buildEl, 'Улучшить');

const toastEl = $('div');
toastEl.id = 'toast';
const deadEl = $('div');
deadEl.id = 'dead';
deadEl.textContent = 'Вы погибли';

// шторки
const dBag = $('div', 'drawer');
dBag.id = 'dbag';
const dMap = $('div', 'drawer');
dMap.id = 'dmap';
const bagHead = $('div', '', dBag);
bagHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center';
$('b', '', bagHead, 'Рюкзак');
const bagClose = $('button', 'b', bagHead, '✕');
const armorRow = $('div', 'arow', dBag);
const armorSlots: Record<'helmet' | 'chest', HTMLElement> = {
  helmet: $('button', 'slot', armorRow),
  chest: $('button', 'slot', armorRow),
};
const bagGrid = $('div', 'grid', dBag);
const bagSlots: HTMLElement[] = [];
for (let i = 0; i < 10; i++) {
  const s = $('button', 'slot', bagGrid);
  s.addEventListener('click', () => {
    onBackpackSlot(i);
    refreshBag();
    refreshHotbar(true);
  });
  bagSlots.push(s);
}
const bagHint = $('div', '', dBag, 'Тап по слоту рюкзака меняет его с выбранным слотом хотбара. Броня надевается тапом.');
bagHint.style.cssText = 'font-size:11px;opacity:.7;margin-top:6px';

const mapHead = $('div', '', dMap);
mapHead.style.cssText = 'display:flex;justify-content:space-between;align-items:center';
$('b', '', mapHead, 'Карта');
const mapClose = $('button', 'b', mapHead, '✕');
const MAPS = 280;
const mapCv = $('canvas', '', dMap) as HTMLCanvasElement;
mapCv.width = MAPS;
mapCv.height = MAPS;
mapCv.style.cssText = 'position:static;width:100%;height:auto;margin-top:8px;border-radius:8px;touch-action:none';
const mapCtx = mapCv.getContext('2d')!;
let terrainCv: HTMLCanvasElement | null = null;

function toast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.style.display = 'block';
  clearTimeout((toast as any)._t);
  (toast as any)._t = setTimeout(() => (toastEl.style.display = 'none'), 2200);
}

// ───────────── Состояние ввода ─────────────
let sprint = false;
let fly = false;
let isAdmin = false;
let vy = 0;
let actCd = 0;
let actHeld = false;
let respawnT = 0;
let deathHandled = false;
let lastHp = 100;
let stickId = -1;
let lookId = -1;
let lookX = 0;
let lookY = 0;
const stickV = { x: 0, y: 0 };
const keys = new Set<string>();
const SR = 50;

stickZone.addEventListener('pointerdown', (e) => {
  if (stickId !== -1) return;
  stickId = e.pointerId;
  stickZone.setPointerCapture(e.pointerId);
  stickBase.style.display = 'block';
  stickBase.style.left = e.clientX - 50 + 'px';
  stickBase.style.top = e.clientY - 50 + 'px';
  (stickZone as any)._ox = e.clientX;
  (stickZone as any)._oy = e.clientY;
  stickKnob.style.left = '30px';
  stickKnob.style.top = '30px';
});
stickZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== stickId) return;
  let dx = e.clientX - (stickZone as any)._ox;
  let dy = e.clientY - (stickZone as any)._oy;
  const l = Math.hypot(dx, dy);
  if (l > SR) {
    dx = (dx / l) * SR;
    dy = (dy / l) * SR;
  }
  stickV.x = dx / SR;
  stickV.y = dy / SR;
  stickKnob.style.left = 30 + dx + 'px';
  stickKnob.style.top = 30 + dy + 'px';
});
const stickEnd = (e: PointerEvent): void => {
  if (e.pointerId !== stickId) return;
  stickId = -1;
  stickV.x = 0;
  stickV.y = 0;
  stickBase.style.display = 'none';
};
stickZone.addEventListener('pointerup', stickEnd);
stickZone.addEventListener('pointercancel', stickEnd);

lookZone.addEventListener('pointerdown', (e) => {
  if (lookId !== -1) return;
  lookId = e.pointerId;
  lookZone.setPointerCapture(e.pointerId);
  lookX = e.clientX;
  lookY = e.clientY;
});
lookZone.addEventListener('pointermove', (e) => {
  if (e.pointerId !== lookId) return;
  player.yaw -= (e.clientX - lookX) * 0.005;
  player.pitch = clamp(player.pitch - (e.clientY - lookY) * 0.005, -1.5, 1.5);
  lookX = e.clientX;
  lookY = e.clientY;
});
const lookEnd = (e: PointerEvent): void => {
  if (e.pointerId === lookId) lookId = -1;
};
lookZone.addEventListener('pointerup', lookEnd);
lookZone.addEventListener('pointercancel', lookEnd);

btnAct.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  btnAct.setPointerCapture(e.pointerId);
  actHeld = true;
});
const actEnd = (): void => {
  actHeld = false;
};
btnAct.addEventListener('pointerup', actEnd);
btnAct.addEventListener('pointercancel', actEnd);

function setSprint(v: boolean): void {
  sprint = v;
  btnSprint.textContent = 'Спринт: ' + (v ? 'вкл' : 'выкл');
  btnSprint.classList.toggle('on', v);
}
btnSprint.addEventListener('click', () => setSprint(!sprint));

function toggleDrawer(which: 'bag' | 'map', force?: boolean): void {
  const d = which === 'bag' ? dBag : dMap;
  const open = force ?? !d.classList.contains('open');
  dBag.classList.remove('open');
  dMap.classList.remove('open');
  if (open) {
    d.classList.add('open');
    if (which === 'bag') refreshBag();
    else drawMap();
  }
}
btnBag.addEventListener('click', () => toggleDrawer('bag'));
btnMap.addEventListener('click', () => toggleDrawer('map'));
bagClose.addEventListener('click', () => toggleDrawer('bag', false));
mapClose.addEventListener('click', () => toggleDrawer('map', false));

function showChat(v: boolean): void {
  chatRow.style.display = v ? 'flex' : 'none';
  if (v) chatIn.focus();
  else chatIn.blur();
}
btnChat.addEventListener('click', () => showChat(chatRow.style.display !== 'flex'));
chatSend.addEventListener('click', () => sendChat());
chatIn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendChat();
  if (e.key === 'Escape') showChat(false);
});
function sendChat(): void {
  const t = chatIn.value;
  chatIn.value = '';
  submitChat(t);
  showChat(false);
}

window.addEventListener('keydown', (e) => {
  if (document.activeElement === chatIn) return;
  if (e.code === 'Enter') {
    e.preventDefault();
    showChat(true);
    return;
  }
  keys.add(e.code);
  if (e.code === 'KeyF') setSprint(!sprint);
  if (e.code === 'KeyB') toggleDrawer('bag');
  if (e.code === 'KeyM') toggleDrawer('map');
  if (e.code === 'KeyE') actHeld = true;
  if (e.code === 'Space' && !fly && vy === 0) vy = 7;
  if (/^Digit[1-6]$/.test(e.code)) {
    player.inventory.selected = Number(e.code.slice(5)) - 1;
    refreshHotbar(true);
  }
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyE') actHeld = false;
});
window.addEventListener('wheel', (e) => {
  const n = 6;
  player.inventory.selected = (player.inventory.selected + (e.deltaY > 0 ? 1 : n - 1)) % n;
  refreshHotbar(true);
});
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('contextmenu', (e) => e.preventDefault());

// ───────────── Инвентарь UI ─────────────
function onBackpackSlot(i: number): void {
  const inv = player.inventory;
  const st: ItemStack | null = inv.backpack[i];
  const hs: ItemStack | null = inv.hotbar[inv.selected];
  if (!st) {
    if (hs) {
      inv.backpack[i] = hs;
      inv.hotbar[inv.selected] = null;
    }
    return;
  }
  const slot = ARMOR_SLOT_OF[st.id as string];
  if (slot) {
    const old = player.armor[slot] as ItemId | null;
    player.armor[slot] = st.id;
    if (st.count > 1) {
      st.count -= 1;
      if (old) addItemOrDrop(W, player, makeStack(old, 1));
    } else inv.backpack[i] = old ? makeStack(old, 1) : null;
    return;
  }
  inv.hotbar[inv.selected] = st;
  inv.backpack[i] = hs;
}

function onArmorSlot(slot: 'helmet' | 'chest'): void {
  const id = player.armor[slot] as ItemId | null;
  if (!id) return;
  const free = (player.inventory.backpack as (ItemStack | null)[]).findIndex((s) => !s);
  if (free < 0) {
    toast('Рюкзак полон');
    return;
  }
  player.inventory.backpack[free] = makeStack(id, 1);
  player.armor[slot] = null;
  refreshBag();
}
armorSlots.helmet.addEventListener('click', () => onArmorSlot('helmet'));
armorSlots.chest.addEventListener('click', () => onArmorSlot('chest'));

function refreshBag(): void {
  bagSlots.forEach((el, i) => (el.textContent = slotText(player.inventory.backpack[i])));
  armorSlots.helmet.textContent = 'Шлем: ' + (player.armor.helmet ? itemName(player.armor.helmet) : '—');
  armorSlots.chest.textContent = 'Нагрудн.: ' + (player.armor.chest ? itemName(player.armor.chest) : '—');
}

let hotSig = '';
function refreshHotbar(force = false): void {
  const inv = player.inventory;
  const sig = JSON.stringify(inv.hotbar.map((s: ItemStack | null) => (s ? [s.id, s.count] : 0))) + inv.selected;
  if (!force && sig === hotSig) return;
  hotSig = sig;
  hotSlots.forEach((el, i) => {
    el.textContent = slotText(inv.hotbar[i]) || String(i + 1);
    el.classList.toggle('sel', i === inv.selected);
    el.style.opacity = inv.hotbar[i] ? '1' : '0.6';
  });
}

// ───────────── Карта ─────────────
function drawMap(): void {
  if (!terrainCv) {
    terrainCv = document.createElement('canvas');
    const N = 140;
    terrainCv.width = N;
    terrainCv.height = N;
    const c = terrainCv.getContext('2d')!;
    const img = c.createImageData(N, N);
    const col = new THREE.Color();
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const x = ((i + 0.5) / N) * MAP_HALF * 2 - MAP_HALF;
        const z = ((j + 0.5) / N) * MAP_HALF * 2 - MAP_HALF;
        terrainColor(x, z, getHeight(x, z), col);
        const k = (j * N + i) * 4;
        img.data[k] = col.r * 255;
        img.data[k + 1] = col.g * 255;
        img.data[k + 2] = col.b * 255;
        img.data[k + 3] = 255;
      }
    }
    c.putImageData(img, 0, 0);
  }
  mapCtx.imageSmoothingEnabled = false;
  mapCtx.drawImage(terrainCv, 0, 0, MAPS, MAPS);
  const mx = (x: number): number => ((x + MAP_HALF) / (MAP_HALF * 2)) * MAPS;
  for (const poi of world.pois as any[]) {
    mapCtx.beginPath();
    mapCtx.arc(mx(poi.pos.x), mx(poi.pos.z), Math.max(3, (poi.flatRadius / (MAP_HALF * 2)) * MAPS), 0, Math.PI * 2);
    mapCtx.strokeStyle = poi.safeZone ? '#44ff88' : '#ffffff';
    mapCtx.lineWidth = 2;
    mapCtx.stroke();
  }
  const px = mx(player.pos.x);
  const pz = mx(player.pos.z);
  const fx = Math.sin(player.yaw);
  const fz = Math.cos(player.yaw);
  mapCtx.beginPath();
  mapCtx.moveTo(px + fx * 9, pz + fz * 9);
  mapCtx.lineTo(px - fz * 5 - fx * 5, pz + fx * 5 - fz * 5);
  mapCtx.lineTo(px + fz * 5 - fx * 5, pz - fx * 5 - fz * 5);
  mapCtx.closePath();
  mapCtx.fillStyle = '#ff3a3a';
  mapCtx.fill();
}

// ───────────── Движение игрока ─────────────
function tryPos(x: number, y: number, z: number): boolean {
  if (Math.abs(x) > MAP_HALF - 1 || Math.abs(z) > MAP_HALF - 1) return false;
  if (collides(x, y, z)) return false;
  if (fly) return y >= getHeight(x, z) + 0.05;
  if (getHeight(x, z) < WL - 1.0) return false;
  return groundAt(x, z, player.pos.y) - player.pos.y <= 0.6;
}

function moveInput(): { fw: number; sd: number; up: number } {
  let fw = -stickV.y;
  let sd = stickV.x;
  if (keys.has('KeyW') || keys.has('ArrowUp')) fw += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) fw -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) sd += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) sd -= 1;
  const l = Math.hypot(fw, sd);
  if (l > 1) {
    fw /= l;
    sd /= l;
  }
  const up = (keys.has('Space') ? 1 : 0) - (keys.has('KeyC') || keys.has('ShiftLeft') ? 1 : 0);
  return { fw, sd, up };
}

function movePlayer(dt: number): void {
  const { fw, sd, up } = moveInput();
  const sp = sprint ? SPRINT : WALK;
  const sy = Math.sin(player.yaw);
  const cy = Math.cos(player.yaw);
  const cp = fly ? Math.cos(player.pitch) : 1;
  const dx = sy * cp * fw + -cy * sd;
  const dz = cy * cp * fw + sy * sd;
  const dy = fly ? Math.sin(player.pitch) * fw + up : 0;
  const len = Math.hypot(dx, dy, dz);
  const p = player.pos as { x: number; y: number; z: number };
  if (len > 1e-4) {
    const dist = sp * Math.min(1, len) * dt;
    const n = Math.max(1, Math.ceil(dist / MAX_SUBSTEP));
    const step = dist / n;
    const ux = dx / len;
    const uy = dy / len;
    const uz = dz / len;
    for (let i = 0; i < n; i++) {
      if (tryPos(p.x + ux * step, p.y, p.z)) p.x += ux * step;
      if (tryPos(p.x, p.y, p.z + uz * step)) p.z += uz * step;
      if (fly && uy !== 0 && tryPos(p.x, p.y + uy * step, p.z)) p.y += uy * step;
      if (!fly) {
        const g = groundAt(p.x, p.z, p.y);
        if (g > p.y) p.y = g;
      }
    }
  }
  if (!fly) {
    const g = groundAt(p.x, p.z, p.y);
    if (p.y > g + 0.02 || vy > 0) {
      vy -= 25 * dt;
      p.y += vy * dt;
      if (p.y <= g) {
        p.y = g;
        vy = 0;
      }
    } else {
      p.y = g;
      vy = 0;
    }
  } else vy = 0;
}

// ───────────── Бой и взаимодействие ─────────────
const tracers: { o: THREE.Line; ttl: number }[] = [];
function addTracer(a: THREE.Vector3, b: THREE.Vector3): void {
  const o = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([a, b]),
    new THREE.LineBasicMaterial({ color: 0xffe080 }),
  );
  scene.add(o);
  tracers.push({ o, ttl: 0.08 });
}

function lookDir(): { x: number; y: number; z: number } {
  const cp = Math.cos(player.pitch);
  return { x: Math.sin(player.yaw) * cp, y: Math.sin(player.pitch), z: Math.cos(player.yaw) * cp };
}

interface Hit {
  t: number;
  pt: { x: number; y: number; z: number };
  kind: 'bot' | 'boar' | 'terrain' | 'build' | null;
  ent?: any;
}

function rayCast(o: { x: number; y: number; z: number }, d: { x: number; y: number; z: number }, maxD: number): Hit {
  for (let t = 0.3; t <= maxD; t += 0.4) {
    const x = o.x + d.x * t;
    const y = o.y + d.y * t;
    const z = o.z + d.z * t;
    const pt = { x, y, z };
    if (y < getHeight(x, z)) return { t, pt, kind: 'terrain' };
    if (solidAt(x, y, z)) return { t, pt, kind: 'build' };
    for (const [list, kind, h] of [
      [W.bots as any[], 'bot', PH],
      [W.boars as any[], 'boar', 0.95],
    ] as [any[], 'bot' | 'boar', number][]) {
      for (const e of list) {
        if (!e.alive) continue;
        if (Math.hypot(e.pos.x - x, e.pos.z - z) < 0.5 && y >= e.pos.y && y <= e.pos.y + h) {
          return { t, pt, kind, ent: e };
        }
      }
    }
  }
  return { t: maxD, pt: { x: o.x + d.x * maxD, y: o.y + d.y * maxD, z: o.z + d.z * maxD }, kind: null };
}

function toggleNearDoor(): boolean {
  for (const d of world.doors as any[]) {
    const p = (world.pieces as any[]).find((q) => q.id === d.pieceId);
    if (!p) continue;
    const cx = (p.rot & 1) === 0 ? (p.gx + 0.5) * G : p.gx * G;
    const cz = (p.rot & 1) === 0 ? p.gz * G : (p.gz + 0.5) * G;
    if (Math.hypot(cx - player.pos.x, cz - player.pos.z) > 3) continue;
    if (BM.toggleDoor) BM.toggleDoor(world, player, d.id ?? d.pieceId);
    else if ('open' in d || !('isOpen' in d)) d.open = !d.open;
    else d.isOpen = !d.isOpen;
    return true;
  }
  return false;
}

function attack(): void {
  if (!player.alive || actCd > 0) return;
  const inv = player.inventory;
  const st: ItemStack | null = inv.hotbar[inv.selected];
  const weapon: Weapon = (st && WEAPON_OF[st.id as string]) || 'melee';
  const stat = WSTAT[weapon];
  const pos = player.pos;
  const safe = inSafeZone(W, pos.x, pos.z);
  if (weapon !== 'melee' && safe) {
    toast('В безопасной зоне нельзя стрелять');
    actCd = 0.5;
    return;
  }
  actCd = stat.cd;
  const o = { x: pos.x, y: pos.y + EYE, z: pos.z };
  const d = lookDir();

  if (weapon === 'melee') {
    // туша
    let bc: any = null;
    let bd = CARCASS_REACH;
    for (const c of W.carcasses as any[]) {
      const dd = Math.hypot(c.pos.x - pos.x, c.pos.z - pos.z);
      if (dd < bd) {
        bd = dd;
        bc = c;
      }
    }
    if (bc) {
      harvestCarcass(W, player, bc.id);
      actCd = GCD;
      return;
    }
    // ресурс
    let bn: any = null;
    let nd = 3;
    for (const n of world.nodes as any[]) {
      if (n.alive === false) continue;
      const dx = n.pos.x - pos.x;
      const dz = n.pos.z - pos.z;
      const dd = Math.hypot(dx, dz);
      if (dd < nd && (dx * d.x + dz * d.z) / (dd || 1) > 0.2) {
        nd = dd;
        bn = n;
      }
    }
    if (bn) {
      const res = (harvestNode as any)(bn, st ? st.id : 'hand') as {
        item: ItemId;
        amount: number;
        depleted: boolean;
      } | null;
      if (res && res.amount > 0) addItemOrDrop(W, player, makeStack(res.item, res.amount));
      actCd = GCD;
      return;
    }
    if (toggleNearDoor()) return;

    // ближний бой по сущностям
    const mh = rayCast(o, d, stat.range);
    if (mh.ent && (mh.kind === 'bot' || mh.kind === 'boar')) {
      (damageEntity as any)(W, mh.kind, mh.ent.id, MELEE_DMG, { kind: 'player', id: player.id });
    }
    return;
  }

  // ───── Дальний бой ─────
  const hit = rayCast(o, d, stat.range);
  const from = new THREE.Vector3(o.x + d.x * 0.6, o.y - 0.15, o.z + d.z * 0.6);
  const to = new THREE.Vector3(hit.pt.x, hit.pt.y, hit.pt.z);

  if (weapon === 'launcher') {
    addTracer(from, to);
    const res = (explode as any)(W, hit.pt, player.id, d);
    (applyExplosionEvents as any)(W, res.events, { kind: 'player', id: player.id });
    return;
  }

  addTracer(from, to);
  if (!hit.ent || (hit.kind !== 'bot' && hit.kind !== 'boar')) return;

  let dmg = 0;
  if (weapon === 'ak' || weapon === 'rifle') {
    const zone: 'head' | 'body' = hit.pt.y >= hit.ent.pos.y + PH * 0.72 ? 'head' : 'body';
    const tier: 'none' | 'leather' | 'iron' =
      hit.kind === 'boar' ? 'none' : (armorTierForZone as any)(hit.ent.armor, zone);
    dmg = (GUN_DAMAGE as any)[weapon][tier][zone === 'head' ? 0 : 1];
  } else if (weapon === 'bow') dmg = BOW_DMG;
  else if (weapon === 'revolver') dmg = REV_DMG;

  (damageEntity as any)(W, hit.kind, hit.ent.id, dmg, { kind: 'player', id: player.id });
}

// ───────────── Режим стройки ─────────────
const BUILD_KINDS = ['foundation', 'wall', 'doorway', 'roof', 'stairs'] as unknown as BuildKind[];
const KIND_RU: Record<string, string> = {
  foundation: 'Фундамент',
  wall: 'Стена',
  doorway: 'Дверной проём',
  roof: 'Крыша',
  stairs: 'Лестница',
};
const MAX_LEVEL: number = (BUILD as any).MAX_LEVEL ?? 4;
const bs: { on: boolean; kind: BuildKind; rot: number; level: number } = {
  on: false,
  kind: BUILD_KINDS[0]!,
  rot: 0,
  level: 0,
};

function buildCell(): { gx: number; gz: number } {
  const reach = 3;
  const x = player.pos.x + Math.sin(player.yaw) * reach;
  const z = player.pos.z + Math.cos(player.yaw) * reach;
  return { gx: Math.floor(x / G), gz: Math.floor(z / G) };
}

const ghost = new THREE.Mesh(
  new THREE.BoxGeometry(G, G, G),
  new THREE.MeshBasicMaterial({ color: 0x66ccff, wireframe: true, transparent: true, opacity: 0.6 }),
);
ghost.visible = false;
scene.add(ghost);

function refreshBuildUi(): void {
  buildEl.style.display = bs.on ? 'flex' : 'none';
  btnBuild.classList.toggle('on', bs.on);
  bKind.textContent = KIND_RU[bs.kind as string] ?? String(bs.kind);
  bRot.textContent = 'Поворот: ' + bs.rot * 90 + '°';
  bLvl.textContent = 'Этаж: ' + (bs.level + 1);
}

function buildReport(res: any, okMsg: string): void {
  if (res === false || res === null || res === undefined) {
    toast('Нельзя здесь');
    return;
  }
  if (typeof res === 'string') {
    toast(res);
    return;
  }
  if (typeof res === 'object') {
    if (res.ok === false || res.success === false) {
      toast(String(res.error ?? res.reason ?? res.message ?? 'Нельзя здесь'));
      return;
    }
  }
  toast(okMsg);
}

btnBuild.addEventListener('click', () => {
  bs.on = !bs.on;
  refreshBuildUi();
});
bKind.addEventListener('click', () => {
  const i = BUILD_KINDS.indexOf(bs.kind);
  bs.kind = BUILD_KINDS[(i + 1) % BUILD_KINDS.length]!;
  refreshBuildUi();
});
bRot.addEventListener('click', () => {
  bs.rot = (bs.rot + 1) & 3;
  refreshBuildUi();
});
bLvl.addEventListener('click', () => {
  bs.level = (bs.level + 1) % (MAX_LEVEL + 1);
  refreshBuildUi();
});
bPlace.addEventListener('click', () => {
  if (!player.alive) return;
  const c = buildCell();
  const res = (placePiece as any)(W, player, bs.kind, c.gx, c.gz, bs.level, bs.rot, env);
  buildReport(res, 'Построено');
  syncStructures();
});
bUp.addEventListener('click', () => {
  if (!player.alive) return;
  const c = buildCell();
  const cell = (world.pieces as any[]).filter(
    (p) => p.gx === c.gx && p.gz === c.gz && (p.level | 0) === bs.level,
  );
  const target = cell.find((p) => p.kind === bs.kind && (p.rot & 3) === bs.rot) ?? cell.find((p) => p.kind === bs.kind) ?? cell[0];
  if (!target) {
    toast('Здесь нет постройки');
    return;
  }
  const order = GRADE_ORDER as unknown as string[];
  const nextGrade = order[order.indexOf(target.grade) + 1];
  if (!nextGrade) {
    toast('Максимальный уровень');
    return;
  }
  const res = (upgradePiece as any)(W, player, target.id, nextGrade, env);
  buildReport(res, 'Улучшено');
  syncStructures();
});

// ───────────── Чат и команды ─────────────
const chatLines: string[] = [];
function addChat(line: string): void {
  const body = line.slice(line.indexOf(':') + 1).trim();
  if (line.trim().startsWith('/') || body.startsWith('/')) return; // команды не попадают в чат и историю
  chatLines.push(line);
  if (chatLines.length > 50) chatLines.shift();
  chatLog.textContent = '';
  for (const l of chatLines.slice(-6)) $('div', '', chatLog, l);
}

function submitChat(raw: string): void {
  const text = raw.trim();
  if (!text) return;
  if (text.startsWith('/')) {
    runCommand(text);
    return;
  }
  addChat(`${player.name}: ${text}`);
}

function findBot(name: string): any {
  const n = name.toLowerCase();
  return (W.bots as any[]).find((b) => String(b.name).toLowerCase() === n);
}

function runCommand(text: string): void {
  const [cmd, ...a] = text.slice(1).split(/\s+/);
  const c = (cmd ?? '').toLowerCase();
  if (c === 'admin') {
    if (a[0] === 'admin1' || a[0] === 'admin2') {
      isAdmin = true;
      toast('Режим админа: ' + a[0]);
    } else toast('Неверный код');
    return;
  }
  if (!isAdmin) {
    toast('Нет прав');
    return;
  }
  const p = player.pos;
  if (c === 'tp') {
    let x: number;
    let z: number;
    if (a.length >= 2 && !isNaN(Number(a[0])) && !isNaN(Number(a[1]))) {
      x = Number(a[0]);
      z = Number(a[1]);
    } else {
      const b = a[0] ? findBot(a[0]) : null;
      if (!b) {
        toast('Использование: /tp x z | /tp Bot1');
        return;
      }
      x = b.pos.x;
      z = b.pos.z;
    }
    p.x = clamp(x, -MAP_HALF + 2, MAP_HALF - 2);
    p.z = clamp(z, -MAP_HALF + 2, MAP_HALF - 2);
    p.y = groundAt(p.x, p.z, 1e9);
    vy = 0;
    toast(`Телепорт: ${p.x.toFixed(0)}, ${p.z.toFixed(0)}`);
  } else if (c === 'tphere') {
    const b = a[0] ? findBot(a[0]) : null;
    if (!b) {
      toast('Использование: /tphere Bot1');
      return;
    }
    b.pos.x = p.x + Math.sin(player.yaw) * 2;
    b.pos.z = p.z + Math.cos(player.yaw) * 2;
    b.pos.y = getHeight(b.pos.x, b.pos.z);
    toast(`${b.name} телепортирован`);
  } else if (c === 'give') {
    const id = a[0];
    const n = Math.max(1, Math.min(9999, Math.floor(Number(a[1] ?? 1)) || 1));
    if (!id) {
      toast('Использование: /give item [кол-во]');
      return;
    }
    addItemOrDrop(W, player, makeStack(id as ItemId, n));
    toast(`Выдано: ${id} ×${n}`);
  } else if (c === 'fly') {
    fly = !fly;
    vy = 0;
    toast('Полёт: ' + (fly ? 'вкл (с коллизиями)' : 'выкл'));
  } else toast('Неизвестная команда');
}

// ───────────── Смерть / респаун / подбор ─────────────
function randomSpawn(): { x: number; y: number; z: number } {
  const R = MAP_HALF * 0.9;
  for (let i = 0; i < 300; i++) {
    const x = (Math.random() * 2 - 1) * R;
    const z = (Math.random() * 2 - 1) * R;
    if (isBeach(x, z) && !inSafeZone(W, x, z)) return { x, y: getHeight(x, z), z };
  }
  return { x: 0, y: getHeight(0, 0), z: 0 };
}

function handleDeath(): void {
  deathHandled = true;
  fly = false;
  const stacks: ItemStack[] = [];
  const inv = player.inventory;
  for (const arr of [inv.hotbar, inv.backpack] as (ItemStack | null)[][]) {
    for (let i = 0; i < arr.length; i++) {
      if (arr[i]) stacks.push(arr[i]!);
      arr[i] = null;
    }
  }
  for (const k of ['helmet', 'chest'] as const) {
    if (player.armor[k]) stacks.push(makeStack(player.armor[k], 1));
    player.armor[k] = null;
  }
  if (stacks.length) dropStacks(W, { ...player.pos }, stacks);
  respawnT = 5;
  deadEl.style.display = 'flex';
}

function respawn(): void {
  const s = randomSpawn();
  player.pos.x = s.x;
  player.pos.y = s.y;
  player.pos.z = s.z;
  player.hp = 100;
  player.alive = true;
  lastHp = 100;
  vy = 0;
  deathHandled = false;
  deadEl.style.display = 'none';
}

function hasFreeSlot(): boolean {
  const inv = player.inventory;
  return (inv.backpack as (ItemStack | null)[]).some((s) => !s) || (inv.hotbar as (ItemStack | null)[]).some((s) => !s);
}

function pickupDrops(): void {
  const list = world.bags as any[];
  for (let i = list.length - 1; i >= 0; i--) {
    const d = list[i];
    if (Math.hypot(d.pos.x - player.pos.x, d.pos.z - player.pos.z) > 2.2) continue;
    if (!hasFreeSlot()) return;
    const stacks: ItemStack[] = d.items ?? [];
    list.splice(i, 1);
    for (const s of stacks) addItemOrDrop(W, player, s);
  }
}

// ───────────── Игровой цикл ─────────────
let last = performance.now();
let structT = 0;
let uiT = 0;

function update(dt: number): void {
  clock += dt;
  actCd = Math.max(0, actCd - dt);

  if (player.alive) {
    movePlayer(dt);
    if (actHeld) attack();
    pickupDrops();
  } else {
    if (!deathHandled) handleDeath();
    respawnT -= dt;
    if (respawnT <= 0) respawn();
  }

  tickBotsAndWildlife(W, env, dt);
  if (!player.alive && !deathHandled) handleDeath();

  if (player.hp < lastHp - 0.5) {
    hitFx.style.opacity = '1';
    setTimeout(() => (hitFx.style.opacity = '0'), 120);
  }
  lastHp = player.hp;

  structT -= dt;
  if (structT <= 0) {
    structT = 0.25;
    syncStructures();
  }
  syncEntities(dt);

  for (let i = tracers.length - 1; i >= 0; i--) {
    tracers[i]!.ttl -= dt;
    if (tracers[i]!.ttl <= 0) {
      scene.remove(tracers[i]!.o);
      tracers[i]!.o.geometry.dispose();
      tracers.splice(i, 1);
    }
  }

  if (bs.on) {
    const c = buildCell();
    ghost.visible = true;
    ghost.position.set((c.gx + 0.5) * G, baseY(c.gx, c.gz) + bs.level * G + G / 2, (c.gz + 0.5) * G);
  } else ghost.visible = false;

  uiT -= dt;
  if (uiT <= 0) {
    uiT = 0.2;
    hpFill.style.width = clamp(player.hp, 0, 100) + '%';
    const u = clock % CYCLE;
    const day = u < DAY_S;
    const left = Math.ceil(day ? DAY_S - u : CYCLE - u);
    hudInfo.textContent = `${day ? 'День' : 'Ночь'} ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}${fly ? ' · полёт' : ''}`;
    refreshHotbar();
    if (dBag.classList.contains('open')) refreshBag();
    if (dMap.classList.contains('open')) drawMap();
  }
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  let dt = (now - last) / 1000;
  last = now;
  if (!(dt > 0)) return;
  if (dt > MAX_DT) dt = MAX_DT;
  update(dt);
  camera.position.set(player.pos.x, player.pos.y + EYE, player.pos.z);
  camera.rotation.set(player.pitch, player.yaw + Math.PI, 0);
  applyDayNight();
  renderer.render(scene, camera);
}

// ───────────── Старт ─────────────
resetBotBrains();
initBotsAndWildlife(W, env);
respawn();
rebuildIndex();
syncStructures();
refreshHotbar(true);
refreshBuildUi();
addChat('Система: добро пожаловать!');
requestAnimationFrame((t) => {
  last = t;
  frame(t);
});
