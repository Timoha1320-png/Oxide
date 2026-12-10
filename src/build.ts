// src/build.ts — стройка 3×3×3 м, грейды, обрушение, TC, двери, устройства, взрывы

import {
  BUILD,
  BUILD_COST_WOOD,
  BUILD_HP,
  STAIRS_HP,
  UPGRADE_COST,
  DOOR_HP,
  DOOR_ITEM,
  GRADE_ORDER,
  EXPLOSION,
  PLAYER,
} from './types';
import {
  addItemOrDrop,
  canAccessTc,
  containerContents,
  createFurnace,
  createStorageBox,
  createTc,
  dropStacks,
  furnaceContents,
  makeStack,
  type ActionResult,
  type InventoryWorld,
} from './inventory';

// ───────────── Константы ─────────────
const G: number = BUILD.GRID;
const H: number = BUILD.HEIGHT;
const MAX_LEVEL: number = BUILD.MAX_LEVEL;
const TC_R: number = BUILD.TC_RADIUS;
const WL = 0;
const SLAB = 0.2;
const REACH = 12;
const DOOR_REACH = 5;
const MAX_SLOPE = 1.5;
const GRADES = GRADE_ORDER as unknown as string[];
const DOOR_TIERS = ['wood', 'iron', 'mvk'];
const HAMMER_IDS = ['mallet', 'hammer', 'sledgehammer', 'kiyanka'];
const UPGRADE_ITEM: Record<string, string> = { stone: 'stone', iron: 'iron_ingot', mvk: 'mvk_ingot' };
const DEVICE_ITEMS: Record<string, string[]> = {
  tc: ['tc', 'tool_cupboard', 'cupboard'],
  furnace: ['furnace'],
  storage: ['storage_box', 'storage', 'box', 'chest'],
};
const DEVICE_LIST: Record<string, string> = { tc: 'tcs', furnace: 'furnaces', storage: 'storages' };

type Box = [number, number, number, number, number, number]; // x0,x1,y0,y1,z0,z1
type V3 = { x: number; y: number; z: number };

let groundFn: (x: number, z: number) => number = () => 0;
function useEnv(env: any): void {
  if (env && typeof env.groundY === 'function') groundFn = env.groundY;
}

const fail = (error: string): ActionResult =>
  ({ ok: false, error, reason: error, message: error }) as unknown as ActionResult;
const done = (extra: Record<string, unknown> = {}): ActionResult => ({ ok: true, ...extra }) as unknown as ActionResult;

// ───────────── Таблицы (гибкий доступ) ─────────────
function descend(t: any, keys: string[]): any {
  let cur = t;
  let rest = keys.slice();
  while (cur !== null && typeof cur === 'object' && rest.length) {
    let moved = false;
    for (const k of rest) {
      const v = Array.isArray(cur) ? cur[GRADES.indexOf(k)] : cur[k];
      if (v !== undefined) {
        cur = v;
        rest = rest.filter((x) => x !== k);
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return cur;
}
function num(t: any, keys: string[]): number {
  const v = descend(t, keys);
  return typeof v === 'number' ? v : 0;
}
function costMap(t: any, keys: string[], defItem: string): Record<string, number> {
  const v = descend(t, keys);
  const out: Record<string, number> = {};
  if (typeof v === 'number') {
    if (v > 0) out[defItem] = v;
  } else if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, n] of Object.entries(v)) if (typeof n === 'number' && n > 0) out[k] = n;
  }
  return out;
}
function pieceMaxHp(kind: string, grade: string): number {
  const v = kind === 'stairs' ? num(STAIRS_HP, [grade]) : num(BUILD_HP, [grade, kind]);
  return v > 0 ? v : 100;
}
function doorHpFor(tier: string): number {
  const t: any = DOOR_HP;
  if (typeof t === 'number') return t;
  if (Array.isArray(t)) return Number(t[DOOR_TIERS.indexOf(tier)]) || 200;
  return Number(t?.[tier]) || 200;
}
function itemOfTier(tier: string): string | null {
  const d: any = DOOR_ITEM;
  if (typeof d === 'string') return d;
  return d?.[tier] ?? null;
}
function tierOfItem(id: string): string | null {
  const d: any = DOOR_ITEM;
  if (typeof d === 'string') return d === id ? 'wood' : null;
  if (d && typeof d === 'object') {
    for (const [k, v] of Object.entries(d)) if (v === id) return k;
  }
  return null;
}

// ───────────── Инвентарь (локальные хелперы) ─────────────
const invArrays = (player: any): (any | null)[][] => [player.inventory.hotbar, player.inventory.backpack];
function countItem(player: any, id: string): number {
  let n = 0;
  for (const arr of invArrays(player)) for (const s of arr) if (s && s.id === id) n += s.count;
  return n;
}
function takeItem(player: any, id: string, n: number): void {
  for (const arr of invArrays(player)) {
    for (let i = 0; i < arr.length && n > 0; i++) {
      const s = arr[i];
      if (!s || s.id !== id) continue;
      const k = Math.min(s.count, n);
      s.count -= k;
      n -= k;
      if (s.count <= 0) arr[i] = null;
    }
  }
}
function spendItems(player: any, cost: Record<string, number>): boolean {
  for (const [id, n] of Object.entries(cost)) if (countItem(player, id) < n) return false;
  for (const [id, n] of Object.entries(cost)) takeItem(player, id, n);
  return true;
}
const selectedStack = (player: any): any | null => player.inventory.hotbar[player.inventory.selected] ?? null;
function takeOneFrom(player: any, stack: any): void {
  for (const arr of invArrays(player)) {
    const i = arr.indexOf(stack);
    if (i >= 0) {
      stack.count -= 1;
      if (stack.count <= 0) arr[i] = null;
      return;
    }
  }
}

// ───────────── Зоны, TC ─────────────
export function inSafeZone(world: InventoryWorld | any, x: number, z: number): boolean {
  for (const poi of ((world as any).pois ?? []) as any[]) {
    if (!poi.safeZone) continue;
    const r = Number(poi.safeRadius ?? poi.flatRadius ?? poi.radius ?? 0);
    if (Math.hypot(x - poi.pos.x, z - poi.pos.z) <= r) return true;
  }
  return false;
}

const tcPos = (tc: any): { x: number; z: number } => ({ x: tc.pos?.x ?? tc.x ?? 0, z: tc.pos?.z ?? tc.z ?? 0 });
function hasTcAccess(world: any, player: any, tc: any): boolean {
  if (tc.ownerId === player.id) return true;
  try {
    return !!(canAccessTc as any)(world, player, tc);
  } catch {
    return false;
  }
}
/** Чужой TC (без доступа) в радиусе TC_RADIUS от точки. */
function foreignTc(world: any, player: any, x: number, z: number): any | null {
  for (const tc of (world.tcs ?? []) as any[]) {
    const p = tcPos(tc);
    if (Math.hypot(p.x - x, p.z - z) > TC_R) continue;
    if (!hasTcAccess(world, player, tc)) return tc;
  }
  return null;
}
/** Доступ к объекту в точке: владелец или доступ к TC, покрывающему точку. */
function hasAreaAccess(world: any, player: any, x: number, z: number, ownerId: number): boolean {
  if (ownerId === player.id) return true;
  for (const tc of (world.tcs ?? []) as any[]) {
    const p = tcPos(tc);
    if (Math.hypot(p.x - x, p.z - z) <= TC_R && hasTcAccess(world, player, tc)) return true;
  }
  return false;
}

// ───────────── Геометрия ─────────────
function baseY(gx: number, gz: number): number {
  return Math.round(Math.max(groundFn((gx + 0.5) * G, (gz + 0.5) * G), WL + 0.1) * 10) / 10;
}

export function normalizeEdge(
  kind: string,
  gx: number,
  gz: number,
  rot: number,
): { gx: number; gz: number; rot: number } {
  const r = rot & 3;
  if (kind !== 'wall' && kind !== 'doorway') return { gx, gz, rot: r };
  if (r === 2) return { gx, gz: gz + 1, rot: 0 };
  if (r === 3) return { gx: gx + 1, gz, rot: 1 };
  return { gx, gz, rot: r };
}

const isEdge = (p: any): boolean => p.kind === 'wall' || p.kind === 'doorway';

function pieceCenter(p: any): { x: number; z: number } {
  if (isEdge(p)) {
    return (p.rot & 1) === 0 ? { x: (p.gx + 0.5) * G, z: p.gz * G } : { x: p.gx * G, z: (p.gz + 0.5) * G };
  }
  return { x: (p.gx + 0.5) * G, z: (p.gz + 0.5) * G };
}

function pieceBoxes(p: any, door: any | null): Box[] {
  const L = p.level | 0;
  const b = baseY(p.gx, p.gz) + L * G;
  const cx = (p.gx + 0.5) * G;
  const cz = (p.gz + 0.5) * G;
  const h = G / 2;
  const t = 0.1;
  if (p.kind === 'foundation') return [[cx - h, cx + h, b, b + SLAB, cz - h, cz + h]];
  if (p.kind === 'roof') return [[cx - h, cx + h, b + H - SLAB, b + H, cz - h, cz + h]];
  if (p.kind === 'stairs') {
    const out: Box[] = [];
    const r = p.rot & 3;
    const n = 4;
    for (let i = 0; i < n; i++) {
      const u0 = i / n;
      const u1 = (i + 1) / n;
      const top = b + SLAB + u1 * (H - SLAB);
      const x0 = p.gx * G;
      const z0 = p.gz * G;
      if (r === 0) out.push([x0, x0 + G, b, top, z0 + u0 * G, z0 + u1 * G]);
      else if (r === 1) out.push([x0 + u0 * G, x0 + u1 * G, b, top, z0, z0 + G]);
      else if (r === 2) out.push([x0, x0 + G, b, top, z0 + (1 - u1) * G, z0 + (1 - u0) * G]);
      else out.push([x0 + (1 - u1) * G, x0 + (1 - u0) * G, b, top, z0, z0 + G]);
    }
    return out;
  }
  if (isEdge(p)) {
    const alongX = (p.rot & 1) === 0;
    const ex = p.gx * G;
    const ez = p.gz * G;
    const c = alongX ? cx : cz;
    const mk = (a0: number, a1: number, y0: number, y1: number): Box =>
      alongX ? [a0, a1, y0, y1, ez - t, ez + t] : [ex - t, ex + t, y0, y1, a0, a1];
    if (p.kind === 'wall') return [mk(c - h, c + h, b, b + H)];
    if (door && !door.open) return [mk(c - h, c + h, b, b + H)];
    return [mk(c - h, c - 0.6, b, b + H), mk(c + 0.6, c + h, b, b + H), mk(c - 0.6, c + 0.6, b + 2.2, b + H)];
  }
  return [];
}

// ───────────── Индекс и опоры ─────────────
type Idx = Map<string, any[]>;
const ck = (gx: number, gz: number, level: number): string => gx + ',' + gz + ',' + level;
function buildIndex(world: any): Idx {
  const m: Idx = new Map();
  for (const p of world.pieces as any[]) {
    const k = ck(p.gx, p.gz, p.level | 0);
    let a = m.get(k);
    if (!a) {
      a = [];
      m.set(k, a);
    }
    a.push(p);
  }
  return m;
}
const at = (idx: Idx, gx: number, gz: number, level: number): any[] => idx.get(ck(gx, gz, level)) ?? [];

function edgeCells(p: any): { gx: number; gz: number }[] {
  return (p.rot & 1) === 0
    ? [
        { gx: p.gx, gz: p.gz - 1 },
        { gx: p.gx, gz: p.gz },
      ]
    : [
        { gx: p.gx - 1, gz: p.gz },
        { gx: p.gx, gz: p.gz },
      ];
}

function isSupported(p: any, idx: Idx): boolean {
  const L = p.level | 0;
  if (p.kind === 'foundation') return L === 0;
  if (isEdge(p)) {
    const cells = edgeCells(p);
    if (L === 0) return cells.some((c) => at(idx, c.gx, c.gz, 0).some((q) => q.kind === 'foundation'));
    const below = at(idx, p.gx, p.gz, L - 1).some((q) => isEdge(q) && (q.rot & 1) === (p.rot & 1));
    return below || cells.some((c) => at(idx, c.gx, c.gz, L - 1).some((q) => q.kind === 'roof'));
  }
  if (p.kind === 'roof') {
    const e = [
      { gx: p.gx, gz: p.gz, r: 0 },
      { gx: p.gx, gz: p.gz + 1, r: 0 },
      { gx: p.gx, gz: p.gz, r: 1 },
      { gx: p.gx + 1, gz: p.gz, r: 1 },
    ];
    return e.some((x) => at(idx, x.gx, x.gz, L).some((q) => isEdge(q) && (q.rot & 1) === x.r));
  }
  if (p.kind === 'stairs') {
    return L === 0
      ? at(idx, p.gx, p.gz, 0).some((q) => q.kind === 'foundation')
      : at(idx, p.gx, p.gz, L - 1).some((q) => q.kind === 'roof');
  }
  return false;
}

function removePieceRaw(world: any, p: any, doorIds: number[]): void {
  const i = (world.pieces as any[]).indexOf(p);
  if (i >= 0) world.pieces.splice(i, 1);
  const doors = world.doors as any[];
  for (let j = doors.length - 1; j >= 0; j--) {
    if (doors[j].pieceId === p.id) {
      doorIds.push(doors[j].id);
      doors.splice(j, 1);
    }
  }
}

function pruneDevices(world: any): void {
  const idx = buildIndex(world);
  for (const key of Object.values(DEVICE_LIST)) {
    const list = world[key] as any[] | undefined;
    if (!list) continue;
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      const L = d.level | 0;
      if (L <= 0) continue;
      if (at(idx, d.gx, d.gz, L - 1).some((q) => q.kind === 'roof')) continue;
      try {
        let stacks: any[] = [];
        if (key === 'storages') stacks = (containerContents as any)(d) ?? [];
        else if (key === 'furnaces') stacks = (furnaceContents as any)(d) ?? [];
        if (stacks.length) (dropStacks as any)(world, { ...d.pos }, stacks);
      } catch {
        /* содержимое потеряно */
      }
      list.splice(i, 1);
    }
  }
}

/** Каскад: удаляет всё без опоры. */
function collapseUnsupported(world: any): { pieceIds: number[]; doorIds: number[] } {
  const pieceIds: number[] = [];
  const doorIds: number[] = [];
  for (;;) {
    const idx = buildIndex(world);
    const bad = (world.pieces as any[]).filter((p) => !isSupported(p, idx));
    if (!bad.length) break;
    for (const p of bad) {
      pieceIds.push(p.id);
      removePieceRaw(world, p, doorIds);
    }
  }
  pruneDevices(world);
  return { pieceIds, doorIds };
}

// ───────────── Общие проверки ─────────────
function precheck(world: any, player: any): ActionResult | null {
  if (!world || !player) return fail('Нет данных');
  if (player.alive === false) return fail('Вы мертвы');
  world.pieces ??= [];
  world.doors ??= [];
  return null;
}

// ───────────── Постройка ─────────────
export function placePiece(
  world: InventoryWorld,
  player: any,
  kind: string,
  gx: number,
  gz: number,
  level: number,
  rot: number,
  env: any,
): ActionResult {
  const w = world as any;
  const pre = precheck(w, player);
  if (pre) return pre;
  useEnv(env);
  if (!['foundation', 'wall', 'doorway', 'roof', 'stairs'].includes(kind)) return fail('Неизвестный элемент');
  level = level | 0;
  if (level < 0 || level > MAX_LEVEL) return fail('Неверный этаж');
  if (kind === 'foundation' && level !== 0) return fail('Фундамент только на 1 этаже');

  const e = normalizeEdge(kind, gx | 0, gz | 0, rot);
  const p: any = {
    id: 0,
    kind,
    gx: e.gx,
    gz: e.gz,
    level,
    rot: e.rot,
    grade: 'wood',
    ownerId: player.id,
    hp: 0,
    maxHp: 0,
  };
  const c = pieceCenter(p);
  const half = Number(env?.mapHalf ?? 1e9);
  if (Math.abs(c.x) > half - 2 || Math.abs(c.z) > half - 2) return fail('За границей карты');
  if (Math.hypot(c.x - player.pos.x, c.z - player.pos.z) > REACH) return fail('Слишком далеко');
  if (inSafeZone(w, c.x, c.z)) return fail('В безопасной зоне строить нельзя');
  if (foreignTc(w, player, c.x, c.z)) return fail('Территория чужого шкафа');

  const idx = buildIndex(w);
  const same = at(idx, p.gx, p.gz, level);
  if (kind === 'foundation') {
    if (same.some((q) => q.kind === 'foundation')) return fail('Здесь уже есть фундамент');
    const ground = (x: number, z: number): number => groundFn(x, z);
    const x0 = p.gx * G;
    const z0 = p.gz * G;
    const pts: [number, number][] = [
      [x0 + G / 2, z0 + G / 2],
      [x0, z0],
      [x0 + G, z0],
      [x0, z0 + G],
      [x0 + G, z0 + G],
    ];
    let lo = Infinity;
    let hi = -Infinity;
    for (const [x, z] of pts) {
      if (typeof env?.isBuildable === 'function' && !env.isBuildable(x, z)) return fail('Нельзя строить на этом месте');
      const h = ground(x, z);
      if (h <= WL + 0.3) return fail('Нельзя строить в воде');
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    if (hi - lo > MAX_SLOPE) return fail('Слишком крутой склон');
  } else if (isEdge(p)) {
    if (same.some((q) => isEdge(q) && (q.rot & 1) === (p.rot & 1))) return fail('Здесь уже есть стена');
  } else if (kind === 'roof') {
    if (same.some((q) => q.kind === 'roof' || q.kind === 'stairs')) return fail('Клетка занята');
  } else if (kind === 'stairs') {
    if (same.some((q) => q.kind === 'stairs' || q.kind === 'roof')) return fail('Клетка занята');
  }
  if (!isSupported(p, idx)) return fail('Нет опоры');

  const cost = costMap(BUILD_COST_WOOD, [kind], 'wood');
  if (!spendItems(player, cost)) return fail('Не хватает ресурсов');

  p.id = w.nextId++;
  p.maxHp = pieceMaxHp(kind, 'wood');
  p.hp = p.maxHp;
  w.pieces.push(p);
  return done({ piece: p, pieceId: p.id });
}

export function upgradePiece(
  world: InventoryWorld,
  player: any,
  pieceId: number,
  grade: string,
  env: any,
): ActionResult {
  const w = world as any;
  const pre = precheck(w, player);
  if (pre) return pre;
  useEnv(env);
  const p = (w.pieces as any[]).find((q) => q.id === pieceId);
  if (!p) return fail('Постройка не найдена');
  const cur = GRADES.indexOf(p.grade);
  const nxt = GRADES.indexOf(grade);
  if (nxt < 1 || nxt !== cur + 1) return fail('Неверный грейд');
  const c = pieceCenter(p);
  if (Math.hypot(c.x - player.pos.x, c.z - player.pos.z) > REACH) return fail('Слишком далеко');
  if (foreignTc(w, player, c.x, c.z)) return fail('Территория чужого шкафа');

  const cost = costMap(UPGRADE_COST, [grade, p.kind], UPGRADE_ITEM[grade] ?? grade);
  if (!spendItems(player, cost)) return fail('Не хватает ресурсов');

  const ratio = p.maxHp > 0 ? clamp01(p.hp / p.maxHp) : 1;
  p.grade = grade;
  p.maxHp = pieceMaxHp(p.kind, grade);
  p.hp = Math.max(1, p.maxHp * ratio);
  return done({ piece: p, pieceId: p.id });
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

// ───────────── Устройства (TC, печь, ящик) ─────────────
export function placeDevice(
  world: InventoryWorld,
  player: any,
  kind: 'tc' | 'furnace' | 'storage' | string,
  gx: number,
  gz: number,
  level: number,
  env: any,
): ActionResult {
  const w = world as any;
  const pre = precheck(w, player);
  if (pre) return pre;
  useEnv(env);
  const items = DEVICE_ITEMS[kind];
  if (!items) return fail('Неизвестное устройство');
  level = level | 0;
  if (level < 0 || level > MAX_LEVEL) return fail('Неверный этаж');
  gx |= 0;
  gz |= 0;
  const stack = selectedStack(player);
  if (!stack || !items.includes(stack.id)) return fail('Возьмите предмет в руку');

  const cx = (gx + 0.5) * G;
  const cz = (gz + 0.5) * G;
  if (Math.hypot(cx - player.pos.x, cz - player.pos.z) > REACH) return fail('Слишком далеко');
  if (inSafeZone(w, cx, cz)) return fail('В безопасной зоне строить нельзя');
  if (foreignTc(w, player, cx, cz)) return fail('Территория чужого шкафа');

  const idx = buildIndex(w);
  let y: number;
  if (level === 0) {
    const found = at(idx, gx, gz, 0).some((q) => q.kind === 'foundation');
    if (found) y = baseY(gx, gz) + SLAB;
    else {
      if (typeof env?.isBuildable === 'function' && !env.isBuildable(cx, cz)) return fail('Нельзя ставить здесь');
      const h = groundFn(cx, cz);
      if (h <= WL + 0.3) return fail('Нельзя ставить в воде');
      y = h;
    }
  } else {
    if (!at(idx, gx, gz, level - 1).some((q) => q.kind === 'roof')) return fail('Нет перекрытия');
    y = baseY(gx, gz) + level * G;
  }
  for (const key of Object.values(DEVICE_LIST)) {
    for (const d of (w[key] ?? []) as any[]) {
      if (d.gx === gx && d.gz === gz && (d.level | 0) === level) return fail('Клетка занята');
    }
  }

  const pos = { x: cx, y, z: cz };
  let dev: any;
  try {
    if (kind === 'tc') dev = (createTc as any)(w, player, pos);
    else if (kind === 'furnace') dev = (createFurnace as any)(w, player, pos);
    else dev = (createStorageBox as any)(w, player, pos);
  } catch {
    return fail('Не удалось создать');
  }
  if (!dev || typeof dev !== 'object') return fail('Не удалось создать');
  dev.id ??= w.nextId++;
  dev.ownerId ??= player.id;
  dev.pos ??= pos;
  dev.gx = gx;
  dev.gz = gz;
  dev.level = level;
  const key = DEVICE_LIST[kind]!;
  w[key] ??= [];
  if (!(w[key] as any[]).includes(dev)) w[key].push(dev);
  takeOneFrom(player, stack);
  return done({ device: dev, deviceId: dev.id });
}

// ───────────── Двери ─────────────
const doorCenter = (piece: any): { x: number; z: number } => pieceCenter(piece);

export function placeDoor(world: InventoryWorld, player: any, pieceId: number, from?: any): ActionResult {
  const w = world as any;
  const pre = precheck(w, player);
  if (pre) return pre;
  const piece = (w.pieces as any[]).find((q) => q.id === pieceId);
  if (!piece || piece.kind !== 'doorway') return fail('Нужен дверной проём');
  if ((w.doors as any[]).some((d) => d.pieceId === pieceId)) return fail('Дверь уже стоит');
  const c = doorCenter(piece);
  if (Math.hypot(c.x - player.pos.x, c.z - player.pos.z) > DOOR_REACH) return fail('Слишком далеко');
  if (foreignTc(w, player, c.x, c.z)) return fail('Территория чужого шкафа');

  const stack = from && typeof from === 'object' && from.id ? from : selectedStack(player);
  if (!stack) return fail('Возьмите дверь в руку');
  const tier = tierOfItem(stack.id as string);
  if (!tier) return fail('Это не дверь');
  const maxHp = doorHpFor(tier);
  const hp = typeof stack.hp === 'number' && stack.hp > 0 ? Math.min(stack.hp, maxHp) : maxHp;

  const door = {
    id: w.nextId++,
    pieceId,
    tier,
    grade: tier,
    hp,
    maxHp,
    open: false,
    locked: false,
    ownerId: player.id,
  };
  takeOneFrom(player, stack);
  w.doors.push(door);
  return done({ door, doorId: door.id });
}

export function doorAction(
  world: InventoryWorld,
  player: any,
  doorId: number,
  action: 'open' | 'close' | 'lock' | 'unlock' | 'remove',
): ActionResult {
  const w = world as any;
  const pre = precheck(w, player);
  if (pre) return pre;
  const door = (w.doors as any[]).find((d) => d.id === doorId);
  if (!door) return fail('Дверь не найдена');
  const piece = (w.pieces as any[]).find((q) => q.id === door.pieceId);
  if (!piece) return fail('Дверь не найдена');
  const c = doorCenter(piece);
  if (Math.hypot(c.x - player.pos.x, c.z - player.pos.z) > DOOR_REACH) return fail('Слишком далеко');
  const access = hasAreaAccess(w, player, c.x, c.z, door.ownerId);

  switch (action) {
    case 'open':
      if (door.locked && !access) return fail('Заперто');
      door.open = true;
      return done({ door });
    case 'close':
      door.open = false;
      return done({ door });
    case 'lock':
      if (!access) return fail('Нет доступа');
      if (door.open) return fail('Сначала закройте дверь');
      door.locked = true;
      return done({ door });
    case 'unlock':
      if (!access) return fail('Нет доступа');
      door.locked = false;
      return done({ door });
    case 'remove': {
      const st = selectedStack(player);
      if (!st || !HAMMER_IDS.includes(st.id as string)) return fail('Нужна киянка');
      if (!door.open) return fail('Дверь должна быть открыта');
      if (door.locked) return fail('Сначала снимите замок');
      if (!access) return fail('Нет доступа');
      const itemId = itemOfTier(door.tier ?? door.grade ?? 'wood');
      if (!itemId) return fail('Неизвестная дверь');
      const out: any = makeStack(itemId as any, 1);
      out.hp = door.hp;
      const i = (w.doors as any[]).indexOf(door);
      if (i >= 0) w.doors.splice(i, 1);
      (addItemOrDrop as any)(w, player, out);
      return done({ item: out });
    }
    default:
      return fail('Неизвестное действие');
  }
}

/** Совместимость с main.ts: переключает открыто/закрыто по id двери или постройки. */
export function toggleDoor(world: InventoryWorld, player: any, id: number): ActionResult {
  const w = world as any;
  const d = ((w.doors ?? []) as any[]).find((x) => x.id === id || x.pieceId === id);
  if (!d) return fail('Дверь не найдена');
  return doorAction(world, player, d.id, d.open ? 'close' : 'open');
}

// ───────────── Взрывы ─────────────
function segHitsBox(a: V3, b: V3, bx: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const o = [a.x, a.y, a.z];
  const d = [b.x - a.x, b.y - a.y, b.z - a.z];
  for (let i = 0; i < 3; i++) {
    const lo = bx[i * 2]!;
    const hi = bx[i * 2 + 1]!;
    if (Math.abs(d[i]!) < 1e-9) {
      if (o[i]! < lo || o[i]! > hi) return false;
    } else {
      let ta = (lo - o[i]!) / d[i]!;
      let tb = (hi - o[i]!) / d[i]!;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return false;
    }
  }
  return t1 > 0.001 && t0 < 0.999;
}

function nearestOnBox(c: V3, bx: Box): V3 {
  return {
    x: Math.min(bx[1], Math.max(bx[0], c.x)),
    y: Math.min(bx[3], Math.max(bx[2], c.y)),
    z: Math.min(bx[5], Math.max(bx[4], c.z)),
  };
}
const dist3 = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function explode(
  world: InventoryWorld,
  center: V3,
  sourceId: number,
  travelDir?: V3,
): { events: any[]; removedPieceIds: number[]; removedDoorIds: number[] } {
  const w = world as any;
  w.pieces ??= [];
  w.doors ??= [];
  const R: number = EXPLOSION.SPLASH_RADIUS;
  const BASE: number = EXPLOSION.BASE_DAMAGE;
  const events: any[] = [];
  const removedPieceIds: number[] = [];
  const removedDoorIds: number[] = [];

  // смещаем центр от поверхности попадания назад по траектории
  const c: V3 = { x: center.x, y: center.y, z: center.z };
  if (travelDir) {
    const l = Math.hypot(travelDir.x, travelDir.y, travelDir.z) || 1;
    c.x -= (travelDir.x / l) * 0.3;
    c.y -= (travelDir.y / l) * 0.3;
    c.z -= (travelDir.z / l) * 0.3;
  }

  const doorByPiece = new Map<number, any>();
  for (const d of w.doors as any[]) doorByPiece.set(d.pieceId, d);

  // ближние постройки и их боксы (состояние ДО разрушений)
  const lim = R + G * 2;
  const near: { p: any; door: any | null; boxes: Box[] }[] = [];
  for (const p of w.pieces as any[]) {
    const pc = pieceCenter(p);
    if (Math.abs(pc.x - c.x) > lim || Math.abs(pc.z - c.z) > lim) continue;
    const door = doorByPiece.get(p.id) ?? null;
    near.push({ p, door, boxes: pieceBoxes(p, door) });
  }

  const blocked = (to: V3, excludePieceId: number): boolean => {
    for (const n of near) {
      if (n.p.id === excludePieceId) continue;
      for (const bx of n.boxes) if (segHitsBox(c, to, bx)) return true;
    }
    return false;
  };

  type Hit = { type: 'piece' | 'door'; ref: any; dmg: number };
  const hits: Hit[] = [];

  for (const n of near) {
    let best = Infinity;
    let bestPt: V3 | null = null;
    for (const bx of n.boxes) {
      const q = nearestOnBox(c, bx);
      const dd = dist3(c, q);
      if (dd < best) {
        best = dd;
        bestPt = q;
      }
    }
    if (!bestPt || best >= R) continue;
    if (blocked(bestPt, n.p.id)) continue;
    const dmg = BASE * (1 - best / R);
    if (dmg <= 0) continue;
    if (n.door && !n.door.open) hits.push({ type: 'door', ref: n.door, dmg });
    else hits.push({ type: 'piece', ref: n.p, dmg });
  }

  // сущности
  const ents: [string, any[], number][] = [
    ['player', (w.players ?? []) as any[], PLAYER.HEIGHT],
    ['bot', (w.bots ?? []) as any[], PLAYER.HEIGHT],
    ['boar', (w.boars ?? []) as any[], 0.95],
  ];
  for (const [kind, list, h] of ents) {
    for (const e of list) {
      if (!e || e.alive === false || !e.pos) continue;
      const q: V3 = {
        x: e.pos.x,
        y: Math.min(e.pos.y + h, Math.max(e.pos.y, c.y)),
        z: e.pos.z,
      };
      const dd = dist3(c, q);
      if (dd >= R) continue;
      const mid: V3 = { x: e.pos.x, y: e.pos.y + h * 0.5, z: e.pos.z };
      if (blocked(mid, -1)) continue;
      const dmg = BASE * (1 - dd / R);
      if (dmg <= 0) continue;
      events.push({
        type: 'damage',
        kind,
        targetKind: kind,
        id: e.id,
        targetId: e.id,
        amount: dmg,
        damage: dmg,
        dist: dd,
        sourceId,
        pos: { x: e.pos.x, y: e.pos.y, z: e.pos.z },
        center: { x: c.x, y: c.y, z: c.z },
      });
    }
  }

  // применяем урон по постройкам и дверям
  const deadPieces: any[] = [];
  for (const h of hits) {
    if (h.type === 'door') {
      h.ref.hp -= h.dmg;
      if (h.ref.hp <= 0) {
        const i = (w.doors as any[]).indexOf(h.ref);
        if (i >= 0) {
          w.doors.splice(i, 1);
          removedDoorIds.push(h.ref.id);
        }
      }
    } else {
      h.ref.hp -= h.dmg;
      if (h.ref.hp <= 0) deadPieces.push(h.ref);
    }
  }
  for (const p of deadPieces) {
    removedPieceIds.push(p.id);
    removePieceRaw(w, p, removedDoorIds);
  }
  if (deadPieces.length) {
    const col = collapseUnsupported(w);
    removedPieceIds.push(...col.pieceIds);
    removedDoorIds.push(...col.doorIds);
  }

  return { events, removedPieceIds, removedDoorIds };
}
