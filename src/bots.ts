// src/bots.ts — боты, кабаны, туши, бой, развитие (чистая логика, без THREE)

import {
  BOAR,
  BOT,
  BOW_DAMAGE,
  BUILD,
  BUILD_COST_WOOD,
  CRAFT_RECIPES,
  DOOR_ITEM,
  EXPLOSION,
  GATHER_COOLDOWN,
  GRADE_ORDER,
  GUN_DAMAGE,
  LEARN_RECIPES,
  PLAYER,
  REVOLVER_DAMAGE,
  armorTierForZone,
  type ArmorSlots,
  type BoarEntity,
  type BotEntity,
  type BuildGrade,
  type BuildKind,
  type Carcass,
  type Cost,
  type EntityId,
  type ItemId,
  type ItemStack,
  type PlayerState,
  type ResourceNode,
  type Vec2,
  type Vec3,
  type WeaponId,
} from './types';
import { addItemOrDrop, dropStacks, makeStack, type ActionResult } from './inventory';
import {
  explode,
  inSafeZone,
  normalizeEdge,
  placeDoor,
  placePiece,
  upgradePiece,
  type BuildEnv,
  type BuildWorld,
} from './build';
import { harvestNode } from './world';

// ───────────── Константы ─────────────
const G = BUILD.GRID;

const BOT_BEACH_COUNT = Math.round(BOT.COUNT * BOT.BEACH_SPAWN_SHARE);
const BOT_MIN_SEPARATION = 45;
const BOT_RESPAWN_S = 10;
const LEASH = BOT.LEASH;

const BOAR_COUNT = 6;
const BOAR_AGGRO = 10;
const BOAR_LEASH = 20;
const BOAR_REACH = 1.6;
const BOAR_RESPAWN_S = 60;

const CARCASS_HIT_CLOTH = 4;
const CARCASS_HIT_LEATHER = 6;
const CARCASS_REACH = 3;
const SAFE_MARGIN = 1;

// ───────────── Типы ─────────────
export type LivingKind = 'player' | 'bot' | 'boar';

interface Living {
  id: EntityId;
  pos: Vec3;
  hp: number;
  alive: boolean;
  armor?: ArmorSlots;
}

export interface BotsWorld extends BuildWorld {
  carcasses: Carcass[];
  nodes: ResourceNode[];
}

export interface BotEnv extends BuildEnv {
  mapHalf: number;
  groundY(x: number, z: number): number;
  isLand(x: number, z: number): boolean;
  isBeach(x: number, z: number): boolean;
  rng?: () => number;
}

export interface Attacker {
  kind: LivingKind;
  id: EntityId;
}

interface BoarBrain {
  atkCd: number;
  wanderT: number;
  wx: number;
  wz: number;
  targetKind: 'player' | 'bot' | null;
  targetId: EntityId | null;
  respawnT: number;
}

const boarBrains = new Map<EntityId, BoarBrain>();

// ───────────── Утилиты ─────────────
const rnd = (env: BotEnv): number => (env.rng ? env.rng() : Math.random());
const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
const dist2 = (a: { x: number; z: number }, b: { x: number; z: number }): number =>
  Math.hypot(a.x - b.x, a.z - b.z);

function findLiving(world: BotsWorld, kind: LivingKind, id: EntityId): Living | undefined {
  if (kind === 'player') {
    const p = world.players.find((x) => x.id === id);
    return p ? { id: p.id, pos: p.pos, hp: p.hp, alive: p.alive, armor: p.inventory.armor } : undefined;
  }
  if (kind === 'bot') return world.bots.find((b) => b.id === id);
  return world.boars.find((b) => b.id === id);
}

function syncLivingHp(world: BotsWorld, kind: LivingKind, id: EntityId, hp: number, alive: boolean): void {
  if (kind === 'player') {
    const p = world.players.find((x) => x.id === id);
    if (p) {
      p.hp = hp;
      p.alive = alive;
    }
  } else if (kind === 'bot') {
    const b = world.bots.find((x) => x.id === id);
    if (b) {
      b.hp = hp;
      b.alive = alive;
    }
  } else {
    const b = world.boars.find((x) => x.id === id);
    if (b) {
      b.hp = hp;
      b.alive = alive;
    }
  }
}

// ───────────── Создание сущностей ─────────────
function emptyArmor(): ArmorSlots {
  return { head: null, body: null };
}

export function createBot(id: EntityId, name: string, pos: Vec3): BotEntity {
  return {
    id,
    name,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    yaw: 0,
    hp: BOT.MAX_HP,
    state: 'idle',
    targetId: null,
    spawnPos: { x: pos.x, z: pos.z },
    weapon: null,
    armor: emptyArmor(),
    inventory: [],
    level: 0,
    alive: true,
  };
}

export function createBoar(id: EntityId, pos: Vec3): BoarEntity {
  return {
    id,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    yaw: 0,
    hp: BOAR.MAX_HP,
    alive: true,
    targetId: null,
    attackTimer: 0,
  };
}

// ───────────── Инвентарь бота ─────────────
export function botCount(bot: BotEntity, id: ItemId): number {
  let n = 0;
  for (const s of bot.inventory) if (s.id === id) n += s.count;
  return n;
}

export function botHas(bot: BotEntity, id: ItemId): boolean {
  return botCount(bot, id) > 0;
}

export function botAdd(bot: BotEntity, id: ItemId, amount: number, hp?: number): void {
  if (amount <= 0) return;
  if (hp === undefined) {
    const s = bot.inventory.find((x) => x.id === id && x.hp === undefined);
    if (s) {
      s.count += amount;
      return;
    }
  }
  bot.inventory.push(makeStack(id, amount, hp));
}

export function botSpend(bot: BotEntity, cost: Cost): boolean {
  for (const [id, n] of Object.entries(cost)) {
    if ((n ?? 0) > botCount(bot, id as ItemId)) return false;
  }
  for (const [id, n] of Object.entries(cost)) {
    let left = n ?? 0;
    for (let i = bot.inventory.length - 1; i >= 0 && left > 0; i--) {
      const s = bot.inventory[i]!;
      if (s.id !== id) continue;
      const take = Math.min(left, s.count);
      s.count -= take;
      left -= take;
      if (s.count <= 0) bot.inventory.splice(i, 1);
    }
  }
  return true;
}

function equipArmor(bot: BotEntity, id: ItemId): void {
  if (id === 'leather_helmet' || id === 'iron_helmet') bot.armor.head = makeStack(id, 1);
  else if (id === 'leather_chest' || id === 'iron_chest') bot.armor.body = makeStack(id, 1);
}

function withPlayerView<T>(bot: BotEntity, fn: (view: PlayerState) => T): T {
  const backpack: (ItemStack | null)[] = bot.inventory.slice();
  const view = {
    id: bot.id,
    pos: bot.pos,
    alive: bot.alive,
    hp: bot.hp,
    inventory: { hotbar: [] as (ItemStack | null)[], backpack, armor: bot.armor, selected: 0 },
  } as unknown as PlayerState;
  const res = fn(view);
  bot.inventory.length = 0;
  for (const arr of [view.inventory.hotbar, view.inventory.backpack]) {
    for (const s of arr) if (s && s.count > 0) bot.inventory.push(s);
  }
  return res;
}

// ───────────── Рецепты ─────────────
function craftCost(id: ItemId): Cost | null {
  const basic = CRAFT_RECIPES.find((r) => r.result === id);
  if (basic) return basic.cost;
  const learned = LEARN_RECIPES.find((r) => r.item === id);
  return learned ? learned.craftCost : null;
}

function learnScrapCost(id: ItemId): number {
  const lr = LEARN_RECIPES.find((r) => r.item === id);
  return lr ? lr.scrapCost : 0;
}

// ───────────── Сейв-зона и движение ─────────────
function ejectFromSafeZone(world: BotsWorld, e: { pos: Vec3 }): void {
  for (const poi of world.pois) {
    if (!poi.safeZone) continue;
    const dx = e.pos.x - poi.pos.x;
    const dz = e.pos.z - poi.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > poi.flatRadius) continue;
    const nx = d < 0.01 ? 1 : dx / d;
    const nz = d < 0.01 ? 0 : dz / d;
    e.pos.x = poi.pos.x + nx * (poi.flatRadius + SAFE_MARGIN);
    e.pos.z = poi.pos.z + nz * (poi.flatRadius + SAFE_MARGIN);
  }
}

function tryMove(world: BotsWorld, env: BotEnv, e: { pos: Vec3 }, nx: number, nz: number): boolean {
  const tries: [number, number][] = [[nx, nz], [nx, e.pos.z], [e.pos.x, nz]];
  for (const [x, z] of tries) {
    if (x === e.pos.x && z === e.pos.z) continue;
    if (Math.abs(x) > env.mapHalf || Math.abs(z) > env.mapHalf) continue;
    if (inSafeZone(world, x, z)) continue;
    if (!env.isLand(x, z)) continue;
    e.pos.x = x;
    e.pos.z = z;
    e.pos.y = env.groundY(x, z);
    return true;
  }
  return false;
}

function stepToward(
  world: BotsWorld,
  env: BotEnv,
  e: { pos: Vec3; yaw?: number },
  tx: number,
  tz: number,
  speed: number,
  dt: number,
): boolean {
  const dx = tx - e.pos.x;
  const dz = tz - e.pos.z;
  const d = Math.hypot(dx, dz);
  if (d < 1e-4) return true;
  const step = Math.min(d, speed * dt);
  const moved = tryMove(world, env, e, e.pos.x + (dx / d) * step, e.pos.z + (dz / d) * step);
  if ('yaw' in e) e.yaw = Math.atan2(dx, dz);
  return moved;
}

function randomPoint(
  world: BotsWorld,
  env: BotEnv,
  mode: 'beach' | 'land' | 'any',
  avoid: Vec3[],
  minSep: number,
): Vec3 {
  let last: Vec3 | null = null;
  const R = env.mapHalf * 0.95;
  for (let i = 0; i < 300; i++) {
    const x = (rnd(env) * 2 - 1) * R;
    const z = (rnd(env) * 2 - 1) * R;
    if (!env.isLand(x, z)) continue;
    if (inSafeZone(world, x, z)) continue;
    const beach = env.isBeach(x, z);
    if (mode === 'beach' && !beach) continue;
    if (mode === 'land' && beach) continue;
    const p: Vec3 = { x, y: env.groundY(x, z), z };
    last = p;
    if (avoid.every((a) => dist2(a, p) >= minSep)) return p;
  }
  return last ?? { x: 0, y: env.groundY(0, 0), z: 0 };
}

// ───────────── Урон, смерть, награда ─────────────
function spawnCarcass(world: BotsWorld, pos: Vec3): void {
  world.carcasses.push({
    id: world.nextId++,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    clothLeft: BOAR.CARCASS_CLOTH,
    leatherLeft: BOAR.CARCASS_LEATHER,
    ttl: BOAR.CARCASS_TTL,
  });
}

function rewardKill(world: BotsWorld, killer: Attacker, victimKind: LivingKind): void {
  if (killer.kind === 'boar' || victimKind === 'boar') return;
  const k = findLiving(world, killer.kind, killer.id);
  if (!k || !k.alive || k.hp <= 0) return;
  syncLivingHp(world, killer.kind, killer.id, Math.min(PLAYER.MAX_HP, k.hp + PLAYER.KILL_HEAL), true);
}

export function damageEntity(
  world: BotsWorld,
  kind: LivingKind,
  id: EntityId,
  amount: number,
  attacker: Attacker,
): boolean {
  if (!(amount > 0)) return false;
  const e = findLiving(world, kind, id);
  if (!e || !e.alive) return false;
  const nextHp = e.hp - amount;
  if (nextHp > 0) {
    syncLivingHp(world, kind, id, nextHp, true);
    return false;
  }
  syncLivingHp(world, kind, id, 0, false);

  if (kind === 'boar') {
    spawnCarcass(world, e.pos);
    const bb = boarBrain(id);
    bb.respawnT = BOAR_RESPAWN_S;
    bb.targetId = null;
    bb.targetKind = null;
} else if (kind === 'bot') {
const bot = world.bots.find((b) => b.id === id);
if (bot) {
const loot = bot.inventory.splice(0, bot.inventory.length);
if (bot.armor.head) loot.push(bot.armor.head);
if (bot.armor.body) loot.push(bot.armor.body);
dropStacks(world, bot.pos, loot);
bot.armor = emptyArmor();
bot.state = 'dead';
}
}
rewardKill(world, attacker, kind);
return true;
}
export function applyExplosionEvents(
world: BotsWorld,
events: { targetKind: string; targetId: EntityId; amount: number }[],
owner: Attacker,
): void {
for (const ev of events) {
if (ev.targetKind === 'player' || ev.targetKind === 'bot' || ev.targetKind === 'boar') {
damageEntity(world, ev.targetKind, ev.targetId, ev.amount, owner);
}
}
}
// ───────────── Туши и кабаны ─────────────
export function updateCarcasses(world: BotsWorld, dt: number): void {
for (let i = world.carcasses.length - 1; i >= 0; i--) {
const c = world.carcasses[i]!;
c.ttl -= dt;
if (c.ttl <= 0 || (c.clothLeft <= 0 && c.leatherLeft <= 0)) world.carcasses.splice(i, 1);
}
}
export function harvestCarcass(
world: BotsWorld,
who: PlayerState | BotEntity,
carcassId: EntityId,
): ActionResult {
if (!who.alive) return { ok: false, reason: 'dead' };
const c = world.carcasses.find((x) => x.id === carcassId);
if (!c) return { ok: false, reason: 'no carcass' };
if (dist2(who.pos, c.pos) > CARCASS_REACH) return { ok: false, reason: 'too far' };
const cloth = Math.min(c.clothLeft, CARCASS_HIT_CLOTH);
const leather = Math.min(c.leatherLeft, CARCASS_HIT_LEATHER);
if (cloth <= 0 && leather <= 0) {
world.carcasses.splice(world.carcasses.indexOf(c), 1);
return { ok: false, reason: 'empty' };
}
c.clothLeft -= cloth;
c.leatherLeft -= leather;
const isBot = world.bots.some((b) => b.id === who.id);
const give = (id: ItemId, n: number): void => {
if (n <= 0) return;
if (isBot) botAdd(who as BotEntity, id, n);
else addItemOrDrop(world, who as PlayerState, makeStack(id, n));
};
give('cloth', cloth);
give('leather', leather);
if (c.clothLeft <= 0 && c.leatherLeft <= 0) world.carcasses.splice(world.carcasses.indexOf(c), 1);
return { ok: true };
}
function boarBrain(id: EntityId): BoarBrain {
let b = boarBrains.get(id);
if (!b) {
b = { atkCd: 0, wanderT: 0, wx: 0, wz: 0, targetKind: null, targetId: null, respawnT: 0 };
boarBrains.set(id, b);
}
return b;
}
export function spawnBoars(world: BotsWorld, env: BotEnv): void {
const taken: Vec3[] = world.boars.map((b) => b.pos);
while (world.boars.filter((b) => b.alive).length < BOAR_COUNT) {
const pos = randomPoint(world, env, 'land', taken, 30);
const boar = createBoar(world.nextId++, pos);
world.boars.push(boar);
boarBrain(boar.id);
taken.push(pos);
}
}
function respawnBoar(world: BotsWorld, env: BotEnv, boar: BoarEntity, brain: BoarBrain): void {
const fresh = createBoar(boar.id, randomPoint(world, env, 'land', world.boars.map((b) => b.pos), 20));
boar.pos = fresh.pos;
boar.hp = fresh.hp;
boar.alive = true;
brain.atkCd = 0;
brain.targetId = null;
brain.targetKind = null;
}
function nearestPrey(
world: BotsWorld,
from: Vec3,
radius: number,
selfBotId?: EntityId,
): { kind: 'player' | 'bot'; ent: Living; d: number } | null {
let best: { kind: 'player' | 'bot'; ent: Living; d: number } | null = null;
const consider = (kind: 'player' | 'bot', e: Living): void => {
if (!e.alive) return;
if (kind === 'bot' && e.id === selfBotId) return;
if (inSafeZone(world, e.pos.x, e.pos.z)) return;
const d = dist2(from, e.pos);
if (d <= radius && (!best || d < best.d)) best = { kind, ent: e, d };
};
for (const p of world.players) {
consider('player', { id: p.id, pos: p.pos, hp: p.hp, alive: p.alive, armor: p.inventory.armor });
}
for (const b of world.bots) consider('bot', b);
return best;
}
export function updateBoars(world: BotsWorld, env: BotEnv, dt: number): void {
for (const boar of world.boars) {
const br = boarBrain(boar.id);
if (!boar.alive) {
br.respawnT -= dt;
if (br.respawnT <= 0) respawnBoar(world, env, boar, br);
continue;
}
br.atkCd = Math.max(0, br.atkCd - dt);
ejectFromSafeZone(world, boar);
let target: { kind: 'player' | 'bot'; ent: Living } | null = null;
if (br.targetId !== null && br.targetKind) {
const t = findLiving(world, br.targetKind, br.targetId);
if (t && t.alive && !inSafeZone(world, t.pos.x, t.pos.z) && dist2(boar.pos, t.pos) <= BOAR_LEASH) {
target = { kind: br.targetKind, ent: t };
}
}
if (!target) {
const n = nearestPrey(world, boar.pos, BOAR_AGGRO);
if (n) target = { kind: n.kind, ent: n.ent };
}
br.targetKind = target ? target.kind : null;
br.targetId = target ? target.ent.id : null;
if (target) {
const d = dist2(boar.pos, target.ent.pos);
if (d > BOAR_REACH) {
stepToward(world, env, boar, target.ent.pos.x, target.ent.pos.z, BOAR.SPEED, dt);
} else if (br.atkCd <= 0) {
br.atkCd = BOAR.ATTACK_INTERVAL;
damageEntity(world, target.kind, target.ent.id, BOAR.DAMAGE, { kind: 'boar', id: boar.id });
}
continue;
}
br.wanderT -= dt;
if (br.wanderT <= 0) {
br.wanderT = 3 + rnd(env) * 5;
const a = rnd(env) * Math.PI * 2;
const r = 5 + rnd(env) * 15;
br.wx = boar.pos.x + Math.cos(a) * r;
br.wz = boar.pos.z + Math.sin(a) * r;
}
if (!stepToward(world, env, boar, br.wx, br.wz, BOAR.SPEED * 0.4, dt)) br.wanderT = 0;
}
}
// ───────────── Боты: мозг ─────────────
type BotTarget = { kind: LivingKind; ent: Living; d: number };

interface BotBrain {
  aggroR: number;
  targetKind: LivingKind | null;
  targetId: EntityId | null;
  fireCd: number;
  rocketCd: number;
  aimT: number;
  wanderT: number;
  wx: number;
  wz: number;
  stuckT: number;
  actCd: number;
  harvestCd: number;
  craftCd: number;
  baseGx: number;
  baseGz: number;
  hasBase: boolean;
  buildStep: number;
  buildFails: number;
  doorDone: boolean;
  upgradesDone: boolean;
  badNodeId: EntityId | null;
  badNodeT: number;
  respawnT: number;
  crafted: Set<ItemId>;
  learned: Set<ItemId>;
}

const botBrains = new Map<EntityId, BotBrain>();

function newBrain(env: BotEnv): BotBrain {
  return {
    aggroR: BOT.AGGRO_MIN + rnd(env) * (BOT.AGGRO_MAX - BOT.AGGRO_MIN),
    targetKind: null,
    targetId: null,
    fireCd: 0,
    rocketCd: 0,
    aimT: 0,
    wanderT: 0,
    wx: 0,
    wz: 0,
    stuckT: 0,
    actCd: 0,
    harvestCd: 0,
    craftCd: 0,
    baseGx: 0,
    baseGz: 0,
    hasBase: false,
    buildStep: 0,
    buildFails: 0,
    doorDone: false,
    upgradesDone: false,
    badNodeId: null,
    badNodeT: 0,
    respawnT: 0,
    crafted: new Set<ItemId>(),
    learned: new Set<ItemId>(),
  };
}

export function resetBotBrains(): void {
  botBrains.clear();
  boarBrains.clear();
}

// ───────────── Спавн ботов ─────────────
export function spawnBots(world: BotsWorld, env: BotEnv): void {
  const taken: Vec3[] = world.bots.map((b) => b.pos);
  for (let i = world.bots.length; i < BOT.COUNT; i++) {
    const mode = i < BOT_BEACH_COUNT ? 'beach' : 'land';
    const pos = randomPoint(world, env, mode, taken, BOT_MIN_SEPARATION);
    const bot = createBot(world.nextId++, `Bot${i + 1}`, pos);
    world.bots.push(bot);
    botBrains.set(bot.id, newBrain(env));
    taken.push(pos);
  }
}

function respawnBot(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain): void {
  const mode = rnd(env) < BOT.BEACH_SPAWN_SHARE ? 'beach' : 'land';
  const pos = randomPoint(
    world,
    env,
    mode,
    world.bots.filter((b) => b.alive).map((b) => b.pos),
    BOT_MIN_SEPARATION,
  );
  bot.pos.x = pos.x;
  bot.pos.y = pos.y;
  bot.pos.z = pos.z;
  bot.hp = BOT.MAX_HP;
  bot.state = 'idle';
  bot.targetId = null;
  bot.spawnPos = { x: pos.x, z: pos.z };
  bot.weapon = null;
  bot.alive = true;
  bot.inventory.length = 0;
  bot.armor = emptyArmor();
  const fresh = newBrain(env);
  fresh.aggroR = br.aggroR;
  botBrains.set(bot.id, fresh);
}

// ───────────── Оружие ─────────────
type BotWeapon = WeaponId | 'melee';

const WEAPON_STATS: Record<BotWeapon, { range: number; cd: number; pref: number }> = {
  rocket_launcher: { range: 45, cd: 0, pref: 25 },
  ak: { range: 40, cd: 0.12, pref: 20 },
  rifle: { range: 60, cd: 1.1, pref: 35 },
  revolver: { range: 28, cd: 0.5, pref: 14 },
  bow: { range: 32, cd: 1.0, pref: 16 },
  melee: { range: 2.2, cd: 0.6, pref: 1.5 },
};

const MELEE_DAMAGE = 15;
const HEAD_CHANCE = 0.18;

function owns(bot: BotEntity, w: BotWeapon): boolean {
  return w === 'melee' || botHas(bot, w);
}

function chooseWeapon(bot: BotEntity, d: number): BotWeapon {
  const safeRocket = d >= EXPLOSION.SPLASH_RADIUS + 1.5 && d <= WEAPON_STATS.rocket_launcher.range;
  if (owns(bot, 'rocket_launcher') && safeRocket) return 'rocket_launcher';
  if (owns(bot, 'rifle') && d > 25 && d <= WEAPON_STATS.rifle.range) return 'rifle';
  if (owns(bot, 'ak') && d <= WEAPON_STATS.ak.range) return 'ak';
  if (owns(bot, 'rifle') && d <= WEAPON_STATS.rifle.range) return 'rifle';
  if (owns(bot, 'revolver') && d <= WEAPON_STATS.revolver.range) return 'revolver';
  if (owns(bot, 'bow') && d <= WEAPON_STATS.bow.range) return 'bow';
  return 'melee';
}

function resolveShot(world: BotsWorld, env: BotEnv, bot: BotEntity, weapon: BotWeapon, t: BotTarget): void {
  const acc = weapon === 'melee' ? 1 : clamp(0.8 - t.d * 0.012, 0.2, 0.8);
  if (rnd(env) > acc) return;
  const zone: 'head' | 'body' = rnd(env) < HEAD_CHANCE ? 'head' : 'body';
  let amount = 0;
  if (weapon === 'ak' || weapon === 'rifle') {
    const tier = t.kind === 'boar' || !t.ent.armor ? 'none' : armorTierForZone(t.ent.armor, zone);
    amount = GUN_DAMAGE[weapon][tier][zone === 'head' ? 0 : 1];
  } else if (weapon === 'bow') {
    amount = BOW_DAMAGE;
  } else if (weapon === 'revolver') {
    amount = REVOLVER_DAMAGE;
  } else {
    amount = MELEE_DAMAGE;
  }
  damageEntity(world, t.kind, t.ent.id, amount, { kind: 'bot', id: bot.id });
}

function fireRocket(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, t: BotTarget): void {
  const height = t.kind === 'boar' ? 0.9 : PLAYER.HEIGHT;
  const chest: Vec3 = { x: t.ent.pos.x, y: t.ent.pos.y + height / 2, z: t.ent.pos.z };
  if (rnd(env) > 0.75) {
    chest.x += (rnd(env) * 2 - 1) * 1.5;
    chest.z += (rnd(env) * 2 - 1) * 1.5;
  }
  if (inSafeZone(world, chest.x, chest.z)) return;
  const muzzle: Vec3 = { x: bot.pos.x, y: bot.pos.y + PLAYER.HEIGHT * 0.8, z: bot.pos.z };
  const dx = chest.x - muzzle.x;
  const dy = chest.y - muzzle.y;
  const dz = chest.z - muzzle.z;
  const l = Math.hypot(dx, dy, dz) || 1;
  const dir: Vec3 = { x: dx / l, y: dy / l, z: dz / l };
  const res = explode(world, chest, bot.id, dir);
  applyExplosionEvents(world, res.events, { kind: 'bot', id: bot.id });
  br.rocketCd = LAUNCHER.RELOAD_TIME;
  br.aimT = 0;
}

// ───────────── Восприятие ─────────────
function acquireTarget(world: BotsWorld, bot: BotEntity, br: BotBrain): BotTarget | null {
  if (br.targetId !== null && br.targetKind) {
    const e = findLiving(world, br.targetKind, br.targetId);
    if (e && e.alive && !inSafeZone(world, e.pos.x, e.pos.z)) {
      const d = dist2(bot.pos, e.pos);
      if (d <= LEASH) return { kind: br.targetKind, ent: e, d };
    }
    br.targetId = null;
    br.targetKind = null;
  }
  const n = nearestPrey(world, bot.pos, br.aggroR, bot.id);
  if (n) {
    br.targetKind = n.kind;
    br.targetId = n.ent.id;
    return { kind: n.kind, ent: n.ent, d: n.d };
  }
  let best: BotTarget | null = null;
  for (const b of world.boars) {
    if (!b.alive) continue;
    const d = dist2(bot.pos, b.pos);
    if (d <= 8 && (!best || d < best.d)) best = { kind: 'boar', ent: b, d };
  }
  if (best) {
    br.targetKind = 'boar';
    br.targetId = best.ent.id;
  }
  return best;
}

// ───────────── Бой ─────────────
function combat(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, t: BotTarget, dt: number): void {
  const weapon = chooseWeapon(bot, t.d);
  bot.weapon = weapon === 'melee' ? null : weapon;
  const st = WEAPON_STATS[weapon];
  if (weapon !== 'rocket_launcher') br.aimT = 0;

  if (t.d > st.pref + 3) {
    stepToward(world, env, bot, t.ent.pos.x, t.ent.pos.z, BOT.SPEED, dt);
  } else if (t.d < st.pref - 3 && weapon !== 'melee') {
    const ax = bot.pos.x + (bot.pos.x - t.ent.pos.x);
    const az = bot.pos.z + (bot.pos.z - t.ent.pos.z);
    stepToward(world, env, bot, ax, az, BOT.SPEED, dt);
  }

  if (t.d > st.range) return;

  if (weapon === 'rocket_launcher') {
    if (br.rocketCd > 0) return;
    br.aimT += dt;
    if (br.aimT >= LAUNCHER.CHECK_TIME) fireRocket(world, env, bot, br, t);
    return;
  }
  if (br.fireCd > 0) return;
  br.fireCd = st.cd;
  resolveShot(world, env, bot, weapon, t);
}

// ───────────── Развитие: стройка / крафт / броня / стволы ─────────────
const BUILD_PLAN: { kind: BuildKind; rot: number }[] = [
  { kind: 'foundation', rot: 0 },
  { kind: 'wall', rot: 0 },
  { kind: 'wall', rot: 1 },
  { kind: 'wall', rot: 2 },
  { kind: 'doorway', rot: 3 },
  { kind: 'roof', rot: 0 },
];

const CRAFT_ORDER: ItemId[] = [
  'bow',
  'leather_helmet',
  'leather_chest',
  'revolver',
  'iron_helmet',
  'iron_chest',
  'ak',
  'rifle',
  'rocket_launcher',
];

const ARMOR_IDS = new Set<ItemId>([
  'leather_helmet',
  'leather_chest',
  'iron_helmet',
  'iron_chest',
]);

const SMELT: [ItemId, ItemId][] = [
  ['iron_ore', 'iron_ingot'],
  ['mvk_ore', 'mvk_ingot'],
];

function nextCraft(br: BotBrain): ItemId | null {
  for (const id of CRAFT_ORDER) if (!br.crafted.has(id)) return id;
  return null;
}

function buildEnvOf(env: BotEnv): BuildEnv {
  return { isBuildable: env.isBuildable, groundY: env.groundY, requireTools: false };
}

function remainingPlanWood(step: number): number {
  let sum = 0;
  for (let i = step; i < BUILD_PLAN.length; i++) sum += BUILD_COST_WOOD[BUILD_PLAN[i]!.kind];
  return sum;
}

function baseCenter(br: BotBrain): Vec2 {
  return { x: (br.baseGx + 0.5) * G, z: (br.baseGz + 0.5) * G };
}

function buildTick(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, dt: number): boolean {
  if (br.buildStep >= BUILD_PLAN.length) return false;
  if (!br.hasBase) {
    if (botCount(bot, 'wood') < remainingPlanWood(0)) return false;
    br.baseGx = Math.floor(bot.pos.x / G);
    br.baseGz = Math.floor(bot.pos.z / G);
    br.hasBase = true;
  }
  const c = baseCenter(br);
  if (dist2(bot.pos, c) > 8) {
    stepToward(world, env, bot, c.x, c.z, BOT.SPEED, dt);
    return true;
  }
  if (br.actCd > 0) return true;
  br.actCd = 0.6;

  const step = BUILD_PLAN[br.buildStep]!;
  const r = withPlayerView(bot, (v) =>
    placePiece(world, v, step.kind, br.baseGx, br.baseGz, 0, step.rot, buildEnvOf(env)),
  );
  if (r.ok) {
    br.buildStep++;
    br.buildFails = 0;
    return true;
  }
  const reason = r.reason ?? '';
  if (reason === 'not enough wood') return false;
  if (reason === 'occupied' || reason === 'edge occupied') {
    br.buildStep++;
    return true;
  }
  br.buildFails++;
  if (br.buildFails > 6) {
    br.buildStep = BUILD_PLAN.length;
    br.doorDone = true;
    br.upgradesDone = true;
    return false;
  }
  br.baseGx += br.buildFails % 2 === 0 ? 2 : 0;
  br.baseGz += br.buildFails % 2 === 1 ? 2 : 0;
  br.buildStep = 0;
  return true;
}

function doorTick(world: BotsWorld, bot: BotEntity, br: BotBrain): boolean {
  if (br.doorDone) return false;
const e = normalizeEdge(br.baseGx, br.baseGz, 3);
const piece = world.pieces.find(
(p) => p.kind === 'doorway' && p.gx === e.gx && p.gz === e.gz && p.level === 0 && p.rot === e.rot,
);
if (!piece || world.doors.some((d) => d.pieceId === piece.id)) {
br.doorDone = true;
return false;
}
const doorItem = DOOR_ITEM.wood;
const doorCost = craftCost(doorItem) ?? { wood: 60 };
if (!botHas(bot, doorItem)) {
if (!botSpend(bot, doorCost)) return false;
botAdd(bot, doorItem, 1);
}
const r = withPlayerView(bot, (v) => {
const idx = v.inventory.backpack.findIndex((s) => s && s.id === doorItem && s.count > 0);
if (idx < 0) return { ok: false, reason: 'no door item' } as ActionResult;
return placeDoor(world, v, piece.id, { area: 'backpack', index: idx });
});
if (r.ok || r.reason === 'door exists') br.doorDone = true;
return true;
}
function upgradeTick(world: BotsWorld, bot: BotEntity, br: BotBrain): boolean {
if (br.upgradesDone) return false;
const target = GRADE_ORDER[1] as Exclude<BuildGrade, 'wood'> | undefined;
if (!target) {
br.upgradesDone = true;
return false;
}
for (const p of world.pieces) {
if (p.ownerId !== bot.id || p.kind === 'stairs' || p.grade !== 'wood') continue;
const r = withPlayerView(bot, (v) => upgradePiece(world, v, p.id, target, { requireTools: false }));
if (r.ok) return true;
if (r.reason === 'not enough resources') return false;
}
br.upgradesDone = true;
return false;
}
function smelt(bot: BotEntity): void {
for (const [ore, ingot] of SMELT) {
const n = botCount(bot, ore);
if (n > 0 && botSpend(bot, { [ore]: n })) botAdd(bot, ingot, n);
}
}
function craftTick(bot: BotEntity, br: BotBrain): boolean {
if (br.craftCd > 0) return false;
const id = nextCraft(br);
if (!id) return false;
br.craftCd = 1;
smelt(bot);
const craft = craftCost(id);
if (!craft) {
br.crafted.add(id);
return false;
}
if (!br.learned.has(id)) {
const scrap = learnScrapCost(id);
if (scrap > 0) {
const total: Cost = { ...craft, scrap: (craft.scrap ?? 0) + scrap };
if (!botSpend(bot, total)) return false;
br.learned.add(id);
br.crafted.add(id);
if (ARMOR_IDS.has(id)) equipArmor(bot, id);
else botAdd(bot, id, 1);
return true;
}
br.learned.add(id);
}
if (!botSpend(bot, craft)) return false;
br.crafted.add(id);
if (ARMOR_IDS.has(id)) equipArmor(bot, id);
else botAdd(bot, id, 1);
return true;
}
// ───────────── Фарм ─────────────
function nearestNode(world: BotsWorld, br: BotBrain, from: Vec3): ResourceNode | null {
let best: ResourceNode | null = null;
let bestD = 120;
for (const n of world.nodes) {
if (!n.alive) continue;
if (br.badNodeId === n.id && br.badNodeT > 0) continue;
if (inSafeZone(world, n.pos.x, n.pos.z)) continue;
const d = dist2(from, n.pos);
if (d < bestD) {
bestD = d;
best = n;
}
}
return best;
}
function farmTick(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, dt: number): boolean {
const n = nearestNode(world, br, bot.pos);
if (!n) return false;
const d = dist2(bot.pos, n.pos);
if (d > 2.5) {
if (!stepToward(world, env, bot, n.pos.x, n.pos.z, BOT.SPEED, dt)) {
br.stuckT += dt;
if (br.stuckT > 1.5) {
br.badNodeId = n.id;
br.badNodeT = 20;
br.stuckT = 0;
}
} else {
br.stuckT = 0;
}
return true;
}
if (br.harvestCd <= 0) {
br.harvestCd = GATHER_COOLDOWN.cobblestone;
const res = harvestNode(n, 'cobblestone');
if (res && res.amount > 0) botAdd(bot, res.item, res.amount);
}
return true;
}
function carcassTick(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, dt: number): boolean {
const want = nextCraft(br);
const cost = want ? craftCost(want) : null;
const needsHide = !!cost && ('leather' in cost || 'cloth' in cost);
const radius = needsHide ? 70 : 20;
let best: Carcass | null = null;
let bestD = radius;
for (const c of world.carcasses) {
if (c.clothLeft <= 0 && c.leatherLeft <= 0) continue;
const d = dist2(bot.pos, c.pos);
if (d < bestD) {
bestD = d;
best = c;
}
}
if (!best) return false;
if (bestD > CARCASS_REACH - 0.5) {
stepToward(world, env, bot, best.pos.x, best.pos.z, BOT.SPEED, dt);
return true;
}
if (br.harvestCd <= 0) {
br.harvestCd = GATHER_COOLDOWN.cobblestone;
harvestCarcass(world, bot, best.id);
}
return true;
}
function wanderTick(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, dt: number): void {
br.wanderT -= dt;
if (br.wanderT <= 0) {
br.wanderT = 3 + rnd(env) * 4;
const a = rnd(env) * Math.PI * 2;
const r = 8 + rnd(env) * 20;
br.wx = bot.pos.x + Math.cos(a) * r;
br.wz = bot.pos.z + Math.sin(a) * r;
}
if (!stepToward(world, env, bot, br.wx, br.wz, BOT.SPEED * 0.6, dt)) br.wanderT = 0;
}
function develop(world: BotsWorld, env: BotEnv, bot: BotEntity, br: BotBrain, dt: number): void {
if (carcassTick(world, env, bot, br, dt)) return;
if (buildTick(world, env, bot, br, dt)) return;
if (br.buildStep >= BUILD_PLAN.length) {
if (doorTick(world, bot, br)) return;
upgradeTick(world, bot, br);
}
if (br.buildStep >= BUILD_PLAN.length || br.hasBase) craftTick(bot, br);
if (farmTick(world, env, bot, br, dt)) return;
wanderTick(world, env, bot, br, dt);
}
// ───────────── Тик ботов ─────────────
function updateBot(world: BotsWorld, env: BotEnv, bot: BotEntity, dt: number): void {
let br = botBrains.get(bot.id);
if (!br) {
br = newBrain(env);
botBrains.set(bot.id, br);
}
if (!bot.alive) {
if (br.respawnT <= 0) {
br.respawnT = BOT_RESPAWN_S;
br.targetId = null;
br.targetKind = null;
return;
}
br.respawnT -= dt;
if (br.respawnT <= 0) respawnBot(world, env, bot, br);
return;
}
br.fireCd = Math.max(0, br.fireCd - dt);
br.rocketCd = Math.max(0, br.rocketCd - dt);
br.actCd = Math.max(0, br.actCd - dt);
br.harvestCd = Math.max(0, br.harvestCd - dt);
br.craftCd = Math.max(0, br.craftCd - dt);
br.badNodeT = Math.max(0, br.badNodeT - dt);
ejectFromSafeZone(world, bot);
const target = acquireTarget(world, bot, br);
if (target) {
bot.state = 'attack';
bot.targetId = target.ent.id;
combat(world, env, bot, br, target, dt);
return;
}
bot.targetId = null;
bot.state = 'wander';
br.aimT = 0;
develop(world, env, bot, br, dt);
}
export function updateBots(world: BotsWorld, env: BotEnv, dt: number): void {
for (const bot of world.bots) updateBot(world, env, bot, dt);
}
/** Один общий тик: туши, кабаны, боты. */
export function tickBotsAndWildlife(world: BotsWorld, env: BotEnv, dt: number): void {
updateCarcasses(world, dt);
updateBoars(world, env, dt);
updateBots(world, env, dt);
}
/** Начальный спавн: боты и кабаны. */
export function initBotsAndWildlife(world: BotsWorld, env: BotEnv): void {
spawnBots(world, env);
spawnBoars(world, env);
}
