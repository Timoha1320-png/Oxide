// src/bots.ts — боты, кабаны, туши, урон, взрывные события

import {
  BOAR,
  BOT,
  BOW_DAMAGE,
  BUILD,
  GUN_DAMAGE,
  INVENTORY,
  PLAYER,
  REVOLVER_DAMAGE,
  WORLD,
  armorTierForZone,
  type ArmorSlot,
  type BoarEntity,
  type BotEntity,
  type Carcass,
  type DamageSource,
  type EntityId,
  type HitZone,
  type ItemId,
  type ItemStack,
  type LootBag,
  type Vec3,
} from './types';
import { createRng, randomBeachPoint, randomLandPoint } from './world';
import { addItemOrDrop } from './inventory';
import { inSafeZone } from './build';

// ───────────── Типы окружения ─────────────
export interface BotsWorld {
  players: any[];
  bots: BotEntity[];
  boars: BoarEntity[];
  carcasses: Carcass[];
  bags: LootBag[];
  pieces: any[];
  doors: any[];
  nodes?: any[];
  pois: any[];
  nextId: number;
  time?: number;
  [key: string]: any;
}

export interface BotEnv {
  mapHalf: number;
  groundY: (x: number, z: number) => number;
  isLand: (x: number, z: number) => boolean;
  isBeach: (x: number, z: number) => boolean;
  isBuildable: (x: number, z: number) => boolean;
  requireTools: boolean;
}

// ───────────── Константы ─────────────
const G: number = BUILD.GRID;
const H: number = BUILD.HEIGHT;
const WL = 0;
const SLAB = 0.2;
const BOT_RADIUS = 0.35;
const BOAR_RADIUS = 0.5;
const BOAR_HEIGHT = 0.95;
const BOAR_COUNT = 30;
const BOT_RESPAWN = 30;
const BOAR_RESPAWN = 90;
const BOAR_AGGRO = 10;
const BOAR_LEASH = 45;
const BOAR_REACH = 1.7;
const CARCASS_REACH = 4;
const CARCASS_CHUNK = 5;
const MAX_HP: number = PLAYER.MAX_HP;

type BotWeapon = 'melee' | 'bow' | 'revolver' | 'ak' | 'rifle';
const WEAPON_STAT: Record<BotWeapon, { range: number; cd: number; hit: number }> = {
  melee: { range: 2.0, cd: 1.25, hit: 0.9 },
  bow: { range: 24, cd: 2.3, hit: 0.35 },
  revolver: { range: 20, cd: 1.35, hit: 0.38 },
  ak: { range: 28, cd: 0.55, hit: 0.25 },
  rifle: { range: 36, cd: 2.0, hit: 0.42 },
};
const MELEE_DMG = 12;

interface BotBrain {
  weapon: BotWeapon;
  atkCd: number;
  wanderT: number;
  wx: number;
  wz: number;
  stuck: number;
  side: number;
}
interface BoarBrain {
  wanderT: number;
  wx: number;
  wz: number;
  stuck: number;
}

const botBrains = new Map<number, BotBrain>();
const boarBrains = new Map<number, BoarBrain>();
let rng: () => number = createRng(1337);
let botCounter = 0;
let curEnv: BotEnv | null = null;

export function resetBotBrains(): void {
  botBrains.clear();
  boarBrains.clear();
  botCounter = 0;
  rng = createRng(1337);
}

function useEnv(env: BotEnv): void {
  curEnv = env;
}
const ground = (x: number, z: number): number => (curEnv ? curEnv.groundY(x, z) : 0);

const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const rint = (a: number, b: number): number => a + Math.floor(rng() * (b - a + 1));
const stack = (id: ItemId, count: number): ItemStack => ({ id, count });

function ensure(world: BotsWorld): void {
  world.players ??= [];
  world.bots ??= [];
  world.boars ??= [];
  world.carcasses ??= [];
  world.bags ??= [];
  world.pieces ??= [];
  world.doors ??= [];
  world.pois ??= [];
  world.nextId ??= 1;
}

// ───────────── Постройки: индекс и коллизии ─────────────
type Box = [number, number, number, number, number, number];
const idx = new Map<string, any[]>();
const doorByPiece = new Map<number, any>();
const baseCache = new Map<string, number>();

function baseY(gx: number, gz: number): number {
  const k = gx + ',' + gz;
  let v = baseCache.get(k);
  if (v === undefined) {
    v = Math.round(Math.max(ground((gx + 0.5) * G, (gz + 0.5) * G), WL + 0.1) * 10) / 10;
    baseCache.set(k, v);
  }
  return v;
}

function buildIndex(world: BotsWorld): void {
  idx.clear();
  doorByPiece.clear();
  for (const d of world.doors) doorByPiece.set(d.pieceId, d);
  for (const p of world.pieces) {
    const k = p.gx + ',' + p.gz;
    let a = idx.get(k);
    if (!a) {
      a = [];
      idx.set(k, a);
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
      const a = idx.get(cx + i + ',' + (cz + j));
      if (a) for (const p of a) out.push(p);
    }
  }
  return out;
}

function pieceBoxes(p: any): Box[] {
  const b = baseY(p.gx, p.gz) + (p.level | 0) * G;
  const cx = (p.gx + 0.5) * G;
  const cz = (p.gz + 0.5) * G;
  const h = G / 2;
  const t = 0.1;
  if (p.kind === 'foundation') return [[cx - h, cx + h, b, b + SLAB, cz - h, cz + h]];
  if (p.kind === 'roof') return [[cx - h, cx + h, b + H - SLAB, b + H, cz - h, cz + h]];
  if (p.kind === 'wall' || p.kind === 'doorway') {
    const alongX = (p.rot & 1) === 0;
    const ex = p.gx * G;
    const ez = p.gz * G;
    const c = alongX ? cx : cz;
    const mk = (a0: number, a1: number, y0: number, y1: number): Box =>
      alongX ? [a0, a1, y0, y1, ez - t, ez + t] : [ex - t, ex + t, y0, y1, a0, a1];
    if (p.kind === 'wall') return [mk(c - h, c + h, b, b + H)];
    const d = doorByPiece.get(p.id);
    if (d && !d.open) return [mk(c - h, c + h, b, b + H)];
    return [mk(c - h, c - 0.6, b, b + H), mk(c + 0.6, c + h, b, b + H), mk(c - 0.6, c + 0.6, b + 2.2, b + H)];
  }
  return [];
}

function collides(x: number, y: number, z: number, r: number, height: number): boolean {
  const lo = y + 0.35;
  const hi = y + height;
  for (const p of nearPieces(x, z)) {
    for (const b of pieceBoxes(p)) {
      if (x > b[0] - r && x < b[1] + r && z > b[4] - r && z < b[5] + r && lo < b[3] && hi > b[2]) return true;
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

function groundAt(x: number, z: number, py: number): number {
  let best = ground(x, z);
  const list = idx.get(Math.floor(x / G) + ',' + Math.floor(z / G));
  if (!list) return best;
  for (const p of list) {
    const b = baseY(p.gx, p.gz) + (p.level | 0) * G;
    let top = -Infinity;
    if (p.kind === 'foundation') top = b + SLAB;
    else if (p.kind === 'roof') top = b + H;
    else if (p.kind === 'stairs') {
      const lx = (x - p.gx * G) / G;
      const lz = (z - p.gz * G) / G;
      const r = p.rot & 3;
      const u = r === 0 ? lz : r === 1 ? lx : r === 2 ? 1 - lz : 1 - lx;
      top = b + SLAB + clamp(u, 0, 1) * (H - SLAB);
    }
    if (top <= py + 0.6 && top > best) best = top;
  }
  return best;
}

function hasLos(a: Vec3, b: Vec3): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const d = Math.hypot(dx, dy, dz);
  const n = Math.max(1, Math.ceil(d / 0.6));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const x = a.x + dx * t;
    const y = a.y + dy * t;
    const z = a.z + dz * t;
    if (y < ground(x, z)) return false;
    if (solidAt(x, y, z)) return false;
  }
  return true;
}

// ───────────── Движение ─────────────
function canStand(x: number, y: number, z: number, r: number, h: number): boolean {
  const env = curEnv!;
  if (Math.abs(x) > env.mapHalf - 2 || Math.abs(z) > env.mapHalf - 2) return false;
  if (!env.isLand(x, z)) return false;
  if (collides(x, y, z, r, h)) return false;
  return groundAt(x, z, y) - y <= 0.6;
}

function stepEntity(e: { pos: Vec3 }, ux: number, uz: number, dist: number, r: number, h: number): number {
  const p = e.pos;
  const sx = p.x;
  const sz = p.z;
  const n = Math.max(1, Math.ceil(dist / 0.2));
  const step = dist / n;
  for (let i = 0; i < n; i++) {
    if (canStand(p.x + ux * step, p.y, p.z, r, h)) p.x += ux * step;
    if (canStand(p.x, p.y, p.z + uz * step, r, h)) p.z += uz * step;
    p.y = groundAt(p.x, p.z, p.y);
  }
  return Math.hypot(p.x - sx, p.z - sz);
}

/** Шаг к точке. Возвращает пройденное расстояние. */
function moveToward(
  e: { pos: Vec3; yaw: number },
  tx: number,
  tz: number,
  speed: number,
  dt: number,
  r: number,
  h: number,
  sideways = 0,
): number {
  const dx = tx - e.pos.x;
  const dz = tz - e.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) return 0;
  let ux = dx / d;
  let uz = dz / d;
  e.yaw = Math.atan2(ux, uz);
  if (sideways !== 0) {
    const px = -uz * sideways;
    const pz = ux * sideways;
    ux = px;
    uz = pz;
  }
  return stepEntity(e, ux, uz, Math.min(speed * dt, d), r, h);
}

function faceTo(e: { pos: Vec3; yaw: number }, tx: number, tz: number): void {
  const dx = tx - e.pos.x;
  const dz = tz - e.pos.z;
  if (Math.hypot(dx, dz) > 0.01) e.yaw = Math.atan2(dx, dz);
}

// ───────────── Утилиты сущностей ─────────────
function makeArmor(head: ItemId | null, body: ItemId | null): Record<ArmorSlot, ItemId | null> {
  const a: any = { head, body };
  Object.defineProperty(a, 'helmet', { get: () => a.head, enumerable: false });
  Object.defineProperty(a, 'chest', { get: () => a.body, enumerable: false });
  return a as Record<ArmorSlot, ItemId | null>;
}

function findPlayer(world: BotsWorld, id: number | null): any | null {
  if (id === null) return null;
  return world.players.find((p) => p.id === id) ?? null;
}

function nearestPlayer(world: BotsWorld, pos: Vec3, maxD: number): any | null {
  let best: any = null;
  let bd = maxD;
  for (const p of world.players) {
    if (!p || p.alive === false) continue;
    if (inSafeZone(world, p.pos.x, p.pos.z)) continue;
    const d = Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z);
    if (d < bd && Math.abs(p.pos.y - pos.y) < 8) {
      bd = d;
      best = p;
    }
  }
  return best;
}

function dropBag(world: BotsWorld, pos: Vec3, items: ItemStack[]): void {
  if (!items.length) return;
  const bag: LootBag = {
    id: world.nextId++,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    items,
    ttl: WORLD.BAG_TTL,
  };
  world.bags.push(bag);
}

function spawnPoint(env: BotEnv, beach: boolean, minR = 0): Vec3 {
  for (let i = 0; i < 60; i++) {
    const p = beach ? randomBeachPoint(rng) : randomLandPoint(rng, 3, minR);
    if (!env.isLand(p.x, p.z)) continue;
    if (Math.abs(p.x) > env.mapHalf - 5 || Math.abs(p.z) > env.mapHalf - 5) continue;
    if (inSafeZone({ pois: curPois } as any, p.x, p.z)) continue;
    return { x: p.x, y: env.groundY(p.x, p.z), z: p.z };
  }
  const p = randomLandPoint(rng, 3, minR);
  return { x: p.x, y: env.groundY(p.x, p.z), z: p.z };
}
let curPois: any[] = [];

// ───────────── Боты ─────────────
function weaponOf(bot: BotEntity): BotWeapon {
  const s = bot.inventory.hotbar[0];
  const id = s?.id;
  if (id === 'bow' || id === 'revolver' || id === 'ak' || id === 'rifle') return id;
  return 'melee';
}

function equipBot(bot: BotEntity): void {
  const hotbar: (ItemStack | null)[] = Array(INVENTORY.HOTBAR_SLOTS).fill(null);
  const backpack: (ItemStack | null)[] = Array(INVENTORY.BACKPACK_SLOTS).fill(null);
    const r = rng();
  const inland = Math.hypot(bot.pos.x, bot.pos.z) < 750;
  const w: BotWeapon = !inland
    ? r < 0.65 ? 'melee' : 'bow'
    : r < 0.35 ? 'melee' : r < 0.6 ? 'bow' : r < 0.85 ? 'revolver' : r < 0.96 ? 'ak' : 'rifle';
  if (w !== 'melee') hotbar[0] = stack(w as ItemId, 1);
  const loot: [ItemId, number, number, number][] = [
    ['wood', 10, 40, 0.7],
    ['stone', 10, 30, 0.5],
    ['cloth', 3, 10, 0.4],
    ['leather', 2, 8, 0.3],
    ['scrap', 3, 12, 0.3],
    ['ammo', 6, 20, w === 'ak' || w === 'rifle' || w === 'revolver' ? 0.9 : 0],
    ['arrow', 6, 16, w === 'bow' ? 0.9 : 0],
  ];
  let slot = 0;
  for (const [id, lo, hi, ch] of loot) {
    if (rng() < ch && slot < backpack.length) backpack[slot++] = stack(id, rint(lo, hi));
  }
  const pick = (leather: ItemId, iron: ItemId): ItemId | null => {
    const q = rng();
    return q < 0.1 ? iron : q < 0.4 ? leather : null;
  };
  const armor = makeArmor(pick('leather_helmet', 'iron_helmet'), pick('leather_chest', 'iron_chest'));
  bot.armor = armor;
  bot.inventory = { hotbar, backpack, armor, selected: 0 };
}

export function createBot(world: BotsWorld, env: BotEnv, pos?: Vec3, name?: string): BotEntity {
  useEnv(env);
  const p = pos ?? spawnPoint(env, false);
  const n = ++botCounter;
  const bot: BotEntity = {
    id: world.nextId++,
    name: name ?? 'Bot' + n,
    pos: { x: p.x, y: p.y, z: p.z },
    yaw: rng() * Math.PI * 2,
    hp: BOT.MAX_HP,
    alive: true,
    armor: makeArmor(null, null),
    inventory: { hotbar: [], backpack: [], armor: makeArmor(null, null), selected: 0 },
    state: {
      mode: 'idle',
      targetId: null,
      home: { x: p.x, z: p.z },
      timer: 0,
      aggro: BOT.AGGRO_MIN + rng() * (BOT.AGGRO_MAX - BOT.AGGRO_MIN),
    },
  };
  equipBot(bot);
  botBrains.set(bot.id, newBrain(bot));
  return bot;
}

function newBrain(bot: BotEntity): BotBrain {
  return {
    weapon: weaponOf(bot),
    atkCd: 1 + rng(),
    wanderT: rng() * 3,
    wx: bot.pos.x,
    wz: bot.pos.z,
    stuck: 0,
    side: rng() < 0.5 ? -1 : 1,
  };
}

function brainOf(bot: BotEntity): BotBrain {
  let b = botBrains.get(bot.id);
  if (!b) {
    b = newBrain(bot);
    botBrains.set(bot.id, b);
  }
  return b;
}

export function spawnBots(world: BotsWorld, env: BotEnv, count: number = BOT.COUNT): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  const beachN = Math.round(count * BOT.BEACH_SPAWN_SHARE);
  for (let i = 0; i < count; i++) {
    const p = spawnPoint(env, i < beachN);
    world.bots.push(createBot(world, env, p));
  }
}

function respawnBot(world: BotsWorld, env: BotEnv, bot: BotEntity): void {
  const p = spawnPoint(env, rng() < BOT.BEACH_SPAWN_SHARE);
  bot.pos.x = p.x;
  bot.pos.y = p.y;
  bot.pos.z = p.z;
  bot.hp = BOT.MAX_HP;
  bot.alive = true;
  bot.respawnIn = undefined;
  bot.state = {
    mode: 'idle',
    targetId: null,
    home: { x: p.x, z: p.z },
    timer: 0,
    aggro: BOT.AGGRO_MIN + rng() * (BOT.AGGRO_MAX - BOT.AGGRO_MIN),
  };
  equipBot(bot);
  botBrains.set(bot.id, newBrain(bot));
}

function botAttack(world: BotsWorld, bot: BotEntity, brain: BotBrain, target: any): void {
  const w = brain.weapon;
  const st = WEAPON_STAT[w];
  brain.atkCd = st.cd;
  if (rng() > st.hit) return;
  let dmg = 0;
  if (w === 'melee') dmg = MELEE_DMG;
  else if (w === 'bow') dmg = BOW_DAMAGE;
  else if (w === 'revolver') dmg = REVOLVER_DAMAGE;
  else {
    const zone: HitZone = rng() < 0.15 ? 'head' : 'body';
    const tier = armorTierForZone(target.armor, zone);
    dmg = GUN_DAMAGE[w][tier][zone === 'head' ? 0 : 1];
  }
  damageEntity(world, 'player', target.id, dmg, { kind: 'bot', id: bot.id });
}

function pickWander(e: { pos: Vec3 }, home: { x: number; z: number }, brain: { wanderT: number; wx: number; wz: number; stuck: number }, radius: number): void {
  const a = rng() * Math.PI * 2;
  const r = 3 + rng() * radius;
  brain.wx = home.x + Math.cos(a) * r;
  brain.wz = home.z + Math.sin(a) * r;
  brain.wanderT = 4 + rng() * 6;
  brain.stuck = 0;
}

export function updateBots(world: BotsWorld, env: BotEnv, dt: number): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  for (const bot of world.bots) {
    if (!bot.alive) {
      bot.respawnIn = (bot.respawnIn ?? BOT_RESPAWN) - dt;
      if (bot.respawnIn <= 0) respawnBot(world, env, bot);
      continue;
    }
    const brain = brainOf(bot);
    const s = bot.state;
    brain.atkCd -= dt;
    brain.wanderT -= dt;
    const inSafe = inSafeZone(world, bot.pos.x, bot.pos.z);
    const home = s.home;
    const homeD = Math.hypot(bot.pos.x - home.x, bot.pos.z - home.z);

    // цель
    let target = findPlayer(world, s.targetId);
    if (target && (target.alive === false || inSafeZone(world, target.pos.x, target.pos.z))) target = null;
    if (target && Math.hypot(target.pos.x - bot.pos.x, target.pos.z - bot.pos.z) > s.aggro * 2) target = null;
    if (!target && s.mode !== 'return') target = nearestPlayer(world, bot.pos, s.aggro);
    s.targetId = target ? target.id : null;

    if (homeD > BOT.LEASH) {
      s.mode = 'return';
      s.targetId = null;
      target = null;
    }

    const speed = BOT.SPEED;
    if (s.mode === 'return') {
      const moved = moveToward(bot, home.x, home.z, speed, dt, BOT_RADIUS, PLAYER.HEIGHT);
      if (homeD < 4 || moved < speed * dt * 0.1) {
        if (homeD < 4) {
          s.mode = 'idle';
          brain.wanderT = 1;
        }
      }
      continue;
    }

    if (target) {
      const tp = target.pos as Vec3;
      const d = Math.hypot(tp.x - bot.pos.x, tp.z - bot.pos.z);
      const st = WEAPON_STAT[brain.weapon];
      const eye: Vec3 = { x: bot.pos.x, y: bot.pos.y + PLAYER.HEIGHT * 0.9, z: bot.pos.z };
      const tgt: Vec3 = { x: tp.x, y: tp.y + PLAYER.HEIGHT * 0.7, z: tp.z };
      const los = brain.weapon === 'melee' ? true : hasLos(eye, tgt);
      if (d > st.range * 0.9 || !los) {
        s.mode = 'chase';
        const moved = moveToward(bot, tp.x, tp.z, speed, dt, BOT_RADIUS, PLAYER.HEIGHT, brain.stuck > 0.5 ? brain.side : 0);
        if (moved < speed * dt * 0.3) brain.stuck += dt;
        else brain.stuck = Math.max(0, brain.stuck - dt);
        if (brain.stuck > 2) {
          brain.stuck = 0;
          brain.side = -brain.side;
        }
      } else {
                if (s.mode !== 'attack') brain.atkCd = Math.max(brain.atkCd, 0.55);
        s.mode = 'attack';
        faceTo(bot, tp.x, tp.z);
        if (brain.atkCd <= 0 && !inSafe) botAttack(world, bot, brain, target);
      }
      continue;
    }

    // блуждание
    if (brain.wanderT <= 0) {
      if (s.mode === 'wander') {
        s.mode = 'idle';
        brain.wanderT = 1 + rng() * 3;
      } else {
        pickWander(bot, home, brain, 15);
        s.mode = 'wander';
      }
    }
    if (s.mode === 'wander') {
      const moved = moveToward(bot, brain.wx, brain.wz, speed * 0.5, dt, BOT_RADIUS, PLAYER.HEIGHT);
      const d = Math.hypot(brain.wx - bot.pos.x, brain.wz - bot.pos.z);
      if (moved < speed * 0.5 * dt * 0.3) brain.stuck += dt;
      if (d < 1 || brain.stuck > 1) {
        s.mode = 'idle';
        brain.wanderT = 1 + rng() * 3;
        brain.stuck = 0;
      }
    }
  }
}

// ───────────── Кабаны, туши ─────────────
export function createBoar(world: BotsWorld, env: BotEnv, pos?: Vec3): BoarEntity {
  useEnv(env);
  const p = pos ?? spawnPoint(env, false, 100);
  const boar: BoarEntity = {
    id: world.nextId++,
    pos: { x: p.x, y: p.y, z: p.z },
    yaw: rng() * Math.PI * 2,
    hp: BOAR.MAX_HP,
    alive: true,
    home: { x: p.x, z: p.z },
    targetId: null,
    attackCd: 0,
  };
  boarBrains.set(boar.id, { wanderT: rng() * 4, wx: p.x, wz: p.z, stuck: 0 });
  return boar;
}

export function spawnBoars(world: BotsWorld, env: BotEnv, count: number = BOAR_COUNT): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  for (let i = 0; i < count; i++) {
    world.boars.push(createBoar(world, env, spawnPoint(env, false, 100)));
  }
}

function respawnBoar(world: BotsWorld, env: BotEnv, boar: BoarEntity): void {
  const p = spawnPoint(env, false, 100);
  boar.pos.x = p.x;
  boar.pos.y = p.y;
  boar.pos.z = p.z;
  boar.home = { x: p.x, z: p.z };
  boar.hp = BOAR.MAX_HP;
  boar.alive = true;
  boar.targetId = null;
  boar.attackCd = 0;
  boar.respawnIn = undefined;
  boarBrains.set(boar.id, { wanderT: rng() * 4, wx: p.x, wz: p.z, stuck: 0 });
}

export function updateBoars(world: BotsWorld, env: BotEnv, dt: number): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  for (const boar of world.boars) {
    if (!boar.alive) {
      boar.respawnIn = (boar.respawnIn ?? BOAR_RESPAWN) - dt;
      if (boar.respawnIn <= 0) respawnBoar(world, env, boar);
      continue;
    }
    let brain = boarBrains.get(boar.id);
    if (!brain) {
      brain = { wanderT: rng() * 4, wx: boar.pos.x, wz: boar.pos.z, stuck: 0 };
      boarBrains.set(boar.id, brain);
    }
    boar.attackCd = Math.max(0, boar.attackCd - dt);
    brain.wanderT -= dt;

    let target = findPlayer(world, boar.targetId);
    if (target && (target.alive === false || inSafeZone(world, target.pos.x, target.pos.z))) target = null;
    if (target && Math.hypot(target.pos.x - boar.home.x, target.pos.z - boar.home.z) > BOAR_LEASH) target = null;
    if (!target) target = nearestPlayer(world, boar.pos, BOAR_AGGRO);
    if (target && Math.hypot(target.pos.x - boar.home.x, target.pos.z - boar.home.z) > BOAR_LEASH) target = null;
    boar.targetId = target ? target.id : null;

    if (target) {
      const tp = target.pos as Vec3;
      const d = Math.hypot(tp.x - boar.pos.x, tp.z - boar.pos.z);
      if (d > BOAR_REACH) {
        const moved = moveToward(boar, tp.x, tp.z, BOAR.SPEED, dt, BOAR_RADIUS, BOAR_HEIGHT, brain.stuck > 0.5 ? 1 : 0);
        if (moved < BOAR.SPEED * dt * 0.3) brain.stuck += dt;
        else brain.stuck = 0;
        if (brain.stuck > 2) brain.stuck = 0;
      } else {
        faceTo(boar, tp.x, tp.z);
        if (boar.attackCd <= 0 && Math.abs(tp.y - boar.pos.y) < 2) {
          boar.attackCd = BOAR.ATTACK_INTERVAL;
          damageEntity(world, 'player', target.id, BOAR.DAMAGE, { kind: 'boar', id: boar.id });
        }
      }
      continue;
    }

    if (brain.wanderT <= 0) {
      pickWander(boar, boar.home, brain, 20);
    }
    const d = Math.hypot(brain.wx - boar.pos.x, brain.wz - boar.pos.z);
    if (d > 1) {
      const moved = moveToward(boar, brain.wx, brain.wz, 1.8, dt, BOAR_RADIUS, BOAR_HEIGHT);
      if (moved < 1.8 * dt * 0.3) brain.stuck += dt;
      if (brain.stuck > 1) {
        brain.wanderT = 0;
        brain.wx = boar.pos.x;
        brain.wz = boar.pos.z;
        brain.stuck = 0;
      }
    }
  }
}

export function updateCarcasses(world: BotsWorld, dt: number): void {
  ensure(world);
  for (let i = world.carcasses.length - 1; i >= 0; i--) {
    const c = world.carcasses[i]!;
    c.ttl -= dt;
    if (c.ttl <= 0 || (c.clothLeft <= 0 && c.leatherLeft <= 0)) world.carcasses.splice(i, 1);
  }
}

export function harvestCarcass(
  world: BotsWorld,
  player: any,
  carcassId: EntityId,
): { ok: boolean; error?: string; cloth?: number; leather?: number } {
  ensure(world);
  if (!player || player.alive === false) return { ok: false, error: 'Вы мертвы' };
  const c = world.carcasses.find((q) => q.id === carcassId);
  if (!c) return { ok: false, error: 'Туша не найдена' };
  if (Math.hypot(c.pos.x - player.pos.x, c.pos.z - player.pos.z) > CARCASS_REACH) {
    return { ok: false, error: 'Слишком далеко' };
  }
  const cloth = Math.min(CARCASS_CHUNK, c.clothLeft);
  const leather = Math.min(CARCASS_CHUNK, c.leatherLeft);
  if (cloth <= 0 && leather <= 0) {
    const i = world.carcasses.indexOf(c);
    if (i >= 0) world.carcasses.splice(i, 1);
    return { ok: false, error: 'Туша пуста' };
  }
  c.clothLeft -= cloth;
  c.leatherLeft -= leather;
  if (cloth > 0) (addItemOrDrop as any)(world, player, stack('cloth', cloth));
  if (leather > 0) (addItemOrDrop as any)(world, player, stack('leather', leather));
  if (c.clothLeft <= 0 && c.leatherLeft <= 0) {
    const i = world.carcasses.indexOf(c);
    if (i >= 0) world.carcasses.splice(i, 1);
  }
  return { ok: true, cloth, leather };
}

// ───────────── Урон ─────────────
function killEntity(world: BotsWorld, kind: 'player' | 'bot' | 'boar', ent: any, attacker: DamageSource): void {
  ent.hp = 0;
  ent.alive = false;
  if (kind === 'bot') {
    ent.respawnIn = BOT_RESPAWN;
    ent.state.targetId = null;
    const stacks: ItemStack[] = [];
    const inv = ent.inventory;
    for (const arr of [inv.hotbar, inv.backpack] as (ItemStack | null)[][]) {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i]) stacks.push(arr[i]!);
        arr[i] = null;
      }
    }
    for (const k of ['head', 'body'] as ArmorSlot[]) {
      const id = ent.armor[k] as ItemId | null;
      if (id) stacks.push(stack(id, 1));
      ent.armor[k] = null;
    }
    dropBag(world, ent.pos, stacks);
  } else if (kind === 'boar') {
    ent.respawnIn = BOAR_RESPAWN;
    ent.targetId = null;
    world.carcasses.push({
      id: world.nextId++,
      pos: { x: ent.pos.x, y: ent.pos.y, z: ent.pos.z },
      clothLeft: BOAR.CARCASS_CLOTH,
      leatherLeft: BOAR.CARCASS_LEATHER,
      ttl: BOAR.CARCASS_TTL,
    });
  }
  if (attacker.kind === 'player' && kind !== 'boar') {
    const killer = findPlayer(world, attacker.id);
    if (killer && killer.alive !== false) killer.hp = Math.min(MAX_HP, killer.hp + PLAYER.KILL_HEAL);
  }
}

/** Наносит урон. Возвращает true, если цель погибла. */
export function damageEntity(
  world: BotsWorld,
  kind: 'player' | 'bot' | 'boar',
  id: EntityId,
  amount: number,
  attacker: DamageSource,
): boolean {
  ensure(world);
  const list: any[] = kind === 'player' ? world.players : kind === 'bot' ? world.bots : world.boars;
  const ent = list.find((e) => e.id === id);
  if (!ent || ent.alive === false || !(amount > 0)) return false;
  if (kind === 'player' && inSafeZone(world, ent.pos.x, ent.pos.z)) return false;

  ent.hp -= amount;

  if (attacker.kind === 'player') {
    if (kind === 'bot') {
      ent.state.targetId = attacker.id;
      ent.state.mode = 'chase';
      ent.state.aggro = Math.max(ent.state.aggro, BOT.AGGRO_MAX + 10);
    } else if (kind === 'boar') {
      ent.targetId = attacker.id;
    }
  }

  if (ent.hp <= 0) {
    killEntity(world, kind, ent, attacker);
    return true;
  }
  return false;
}

export function applyExplosionEvents(
  world: BotsWorld,
  events: any[] | undefined,
  owner: { kind: 'player'; id: EntityId },
): void {
  if (!events) return;
  for (const ev of events) {
    const kind = (ev.kind ?? ev.targetKind) as 'player' | 'bot' | 'boar' | undefined;
    const id = (ev.id ?? ev.targetId) as number | undefined;
    const amount = Number(ev.amount ?? ev.damage);
    if (!kind || id === undefined || !(amount > 0)) continue;
    damageEntity(world, kind, id, amount, owner);
  }
}

// ───────────── Общий тик ─────────────
export function tickBotsAndWildlife(world: BotsWorld, env: BotEnv, dt: number): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  buildIndex(world);
  updateBots(world, env, dt);
  updateBoars(world, env, dt);
  updateCarcasses(world, dt);
  for (let i = world.bags.length - 1; i >= 0; i--) {
    const b = world.bags[i]!;
    b.ttl -= dt;
    if (b.ttl <= 0 || !b.items || b.items.length === 0) world.bags.splice(i, 1);
  }
  world.time = (world.time ?? 0) + dt;
}

export function initBotsAndWildlife(world: BotsWorld, env: BotEnv): void {
  ensure(world);
  useEnv(env);
  curPois = world.pois;
  world.bots.length = 0;
  world.boars.length = 0;
  buildIndex(world);
  spawnBots(world, env);
  spawnBoars(world, env);
}
