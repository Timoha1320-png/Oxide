// src/inventory.ts — инвентарь, крафт/изучение, мешки лута, печка, контейнеры (чистая логика, без THREE)

import {
  BUILD,
  CRAFT_RECIPES,
  DOOR_HP,
  DOOR_ITEM,
  FURNACE,
  INVENTORY,
  LEARN_RECIPES,
  SMELT_RECIPES,
  STACK_SIZE,
  WORLD,
  canMerge,
  isHpItem,
  type ArmorSlot,
  type Carcass,
  type Cost,
  type DoorGrade,
  type EntityId,
  type FurnaceState,
  type Inventory,
  type ItemId,
  type ItemStack,
  type LootBag,
  type PlayerState,
  type SlotRef,
  type StorageBoxState,
  type TcState,
  type Vec3,
} from './types';

// ───────────── Константы и общие типы ─────────────
export type Slots = (ItemStack | null)[];

/** Радиус, в котором выброшенные предметы сливаются в ближайший мешок. */
export const BAG_MERGE_RADIUS = 2.5;
/** Радиус, в котором игрок может подобрать мешок. */
export const BAG_PICKUP_RADIUS = 3.5;

export interface ActionResult {
  ok: boolean;
  reason?: string;
}
const ok = (): ActionResult => ({ ok: true });
const fail = (reason: string): ActionResult => ({ ok: false, reason });

/** Подмножество мира, нужное инвентарю. WorldState удовлетворяет ему структурно. */
export interface InventoryWorld {
  tcs: TcState[];
  boxes: StorageBoxState[];
  furnaces: FurnaceState[];
  carcasses: Carcass[];
  bags: LootBag[];
  nextId: EntityId;
}

export const ARMOR_ORDER: readonly ArmorSlot[] = ['head', 'body']; // index 0 — голова, 1 — тело
export const ARMOR_ITEMS: Record<ArmorSlot, readonly ItemId[]> = {
  head: ['leather_helmet', 'iron_helmet'],
  body: ['leather_chest', 'iron_chest'],
};

const DOOR_GRADES: readonly DoorGrade[] = ['wood', 'iron', 'mvk'];

// ───────────── Стаки ─────────────
export function cloneStack(s: ItemStack): ItemStack {
  const c: ItemStack = { id: s.id, count: s.count };
  if (s.hp !== undefined) c.hp = s.hp;
  return c;
}

function defaultDoorHp(id: ItemId): number {
  for (const g of DOOR_GRADES) {
    if (DOOR_ITEM[g] === id) return DOOR_HP[g];
  }
  return 1;
}

/** Создаёт стак; для дверей hp задаётся (по умолчанию — полное hp грейда). */
export function makeStack(id: ItemId, count = 1, hp?: number): ItemStack {
  const s: ItemStack = { id, count: Math.max(0, Math.floor(count)) };
  if (isHpItem(id)) s.hp = hp ?? defaultDoorHp(id);
  return s;
}

export function emptySlots(n: number): Slots {
  const a: Slots = [];
  for (let i = 0; i < n; i++) a.push(null);
  return a;
}

function cloneSlots(slots: Slots): Slots {
  return slots.map((s) => (s ? cloneStack(s) : null));
}

export function stacksOf(slots: Slots): ItemStack[] {
  const out: ItemStack[] = [];
  for (const s of slots) if (s && s.count > 0) out.push(cloneStack(s));
  return out;
}

/**
 * Кладёт стак в набор областей: сначала доливает в существующие (только mergeable),
 * затем занимает пустые слоты. Предметы с hp не сливаются и сохраняют hp.
 * Возвращает остаток, который не влез (или null).
 */
function addToAreas(areas: Slots[], stack: ItemStack): ItemStack | null {
  let left = Math.floor(stack.count);
  if (left <= 0) return null;
  const max = STACK_SIZE[stack.id];

  if (canMerge(stack, stack)) {
    for (const area of areas) {
      for (let i = 0; i < area.length; i++) {
        const s = area[i];
        if (s && s.id === stack.id && canMerge(s, stack) && s.count < max) {
          const add = Math.min(max - s.count, left);
          s.count += add;
          left -= add;
          if (left <= 0) return null;
        }
      }
    }
  }

  for (const area of areas) {
    for (let i = 0; i < area.length; i++) {
      if (!area[i]) {
        const put = Math.min(max, left);
        const n = cloneStack(stack);
        n.count = put;
        area[i] = n;
        left -= put;
        if (left <= 0) return null;
      }
    }
  }

  const rest = cloneStack(stack);
  rest.count = left;
  return rest;
}

export function addToSlots(slots: Slots, stack: ItemStack): ItemStack | null {
  return addToAreas([slots], stack);
}

function fitsAll(areas: Slots[], stacks: ItemStack[]): boolean {
  const sim = areas.map(cloneSlots);
  for (const st of stacks) {
    if (addToAreas(sim, st) !== null) return false;
  }
  return true;
}

// ───────────── Инвентарь игрока ─────────────
export function createInventory(): Inventory {
  const inv: Inventory = {
    hotbar: emptySlots(INVENTORY.HOTBAR_SLOTS),
    backpack: emptySlots(INVENTORY.BACKPACK_SLOTS),
    armor: { head: null, body: null },
    selected: 0,
  };
  for (const it of INVENTORY.START_ITEMS) {
    addItem(inv, makeStack(it.id, it.count, it.hp));
  }
  return inv;
}

/** Респавн: инвентарь сбрасывается до ровно 1 булыжника. learned не трогаем. */
export function respawnInventory(player: PlayerState): void {
  player.inventory = createInventory();
}

function invAreas(inv: Inventory): Slots[] {
  return [inv.hotbar, inv.backpack];
}

/** Добавить в хотбар/рюкзак. Возвращает остаток (не влезло) или null. */
export function addItem(inv: Inventory, stack: ItemStack): ItemStack | null {
  return addToAreas(invAreas(inv), stack);
}

export function canFitItems(inv: Inventory, stacks: ItemStack[]): boolean {
  return fitsAll(invAreas(inv), stacks);
}

/** Добавить; остаток выбрасывается мешком под ногами игрока. */
export function addItemOrDrop(
  world: InventoryWorld,
  player: PlayerState,
  stack: ItemStack,
): LootBag | null {
  const left = addItem(player.inventory, stack);
  if (!left) return null;
  return dropStacks(world, player.pos, [left]);
}

/** Админская выдача (/give). */
export function giveItem(
  world: InventoryWorld,
  player: PlayerState,
  id: ItemId,
  count: number,
): LootBag | null {
  const n = Math.floor(count);
  if (!(n > 0)) return null;
  return addItemOrDrop(world, player, makeStack(id, n));
}

export function countItem(inv: Inventory, id: ItemId): number {
  let total = 0;
  for (const area of invAreas(inv)) {
    for (const s of area) if (s && s.id === id) total += s.count;
  }
  return total;
}

/** Списать всё-или-ничего. Сначала рюкзак, потом хотбар. */
export function removeItem(inv: Inventory, id: ItemId, count: number): boolean {
  const need = Math.floor(count);
  if (need <= 0) return true;
  if (countItem(inv, id) < need) return false;
  let left = need;
  for (const area of [inv.backpack, inv.hotbar]) {
    for (let i = 0; i < area.length; i++) {
      const s = area[i];
      if (s && s.id === id) {
        const t = Math.min(s.count, left);
        s.count -= t;
        left -= t;
        if (s.count <= 0) area[i] = null;
        if (left <= 0) return true;
      }
    }
  }
  return left <= 0;
}

function costEntries(cost: Cost): [ItemId, number][] {
  const out: [ItemId, number][] = [];
  for (const [k, v] of Object.entries(cost)) {
    const n = v ?? 0;
    if (n > 0) out.push([k as ItemId, n]);
  }
  return out;
}

export function hasCost(inv: Inventory, cost: Cost): boolean {
  for (const [id, n] of costEntries(cost)) {
    if (countItem(inv, id) < n) return false;
  }
  return true;
}

/** Списать цену всё-или-ничего. */
export function spendCost(inv: Inventory, cost: Cost): boolean {
  if (!hasCost(inv, cost)) return false;
  for (const [id, n] of costEntries(cost)) removeItem(inv, id, n);
  return true;
}

export function selectSlot(inv: Inventory, slot: number): boolean {
  if (!Number.isInteger(slot) || slot < 0 || slot >= inv.hotbar.length) return false;
  inv.selected = slot;
  return true;
}

export function getSelectedStack(inv: Inventory): ItemStack | null {
  return inv.hotbar[inv.selected] ?? null;
}

// ───────────── Контейнеры: TC и ящик ─────────────
export function createTc(id: EntityId, pos: Vec3, ownerId: EntityId): TcState {
  return {
    id,
    pos: { ...pos },
    ownerId,
    radius: BUILD.TC_RADIUS,
    slots: emptySlots(BUILD.TC_SLOTS),
    authorized: [ownerId],
  };
}

export function createStorageBox(id: EntityId, pos: Vec3): StorageBoxState {
  return { id, pos: { ...pos }, slots: emptySlots(BUILD.STORAGE_SLOTS) };
}

/** Доступ к слотам TC: владелец или допущенный. Дистанцию проверяет судья. */
export function canAccessTc(tc: TcState, playerId: EntityId): boolean {
  return tc.ownerId === playerId || tc.authorized.includes(playerId);
}

/** Всё содержимое TC/ящика/печки — для выброса при сносе. */
export function containerContents(c: TcState | StorageBoxState): ItemStack[] {
  return stacksOf(c.slots);
}

export function furnaceContents(f: FurnaceState): ItemStack[] {
  return [...stacksOf(f.raw), ...stacksOf(f.fuel), ...stacksOf(f.output)];
}

// ───────────── Печка ─────────────
export function createFurnace(id: EntityId, pos: Vec3): FurnaceState {
  return {
    id,
    pos: { ...pos },
    raw: emptySlots(FURNACE.RAW_SLOTS),
    fuel: emptySlots(FURNACE.FUEL_SLOTS),
    output: emptySlots(FURNACE.OUTPUT_SLOTS),
    smeltTimer: 0,
    nextRawIndex: 0,
    paused: false,
  };
}

/** Следующий слот сырья: чередование; если выбранный пуст/не плавится — берём другой. */
function pickRawIndex(f: FurnaceState): number {
  const first = f.nextRawIndex === 1 ? 1 : 0;
  const order = [first, 1 - first];
  for (const i of order) {
    const s = f.raw[i];
    if (s && s.count > 0 && SMELT_RECIPES[s.id] !== undefined) return i;
  }
  return -1;
}

function fuelCount(f: FurnaceState): number {
  const s = f.fuel[0];
  return s && s.id === 'wood' ? s.count : 0;
}

function furnaceOutputFits(f: FurnaceState, ingot: ItemId): boolean {
  return fitsAll([f.output], [makeStack(ingot, 1), makeStack('coal', 1)]);
}

/**
 * За SMELT_INTERVAL с: 1 шт. сырья + 1 дерево -> 1 слиток + 1 уголь.
 * Если оба выхода не влезают — пауза без расхода (таймер и ресурсы стоят).
 */
export function tickFurnace(f: FurnaceState, dt: number): void {
  let t = dt;
  for (let guard = 0; guard < 10000; guard++) {
    const idx = pickRawIndex(f);
    if (idx < 0 || fuelCount(f) < 1) {
      f.smeltTimer = 0;
      f.paused = false;
      return;
    }
    const raw = f.raw[idx] as ItemStack;
    const ingotId = SMELT_RECIPES[raw.id] as ItemId;

    if (!furnaceOutputFits(f, ingotId)) {
f.paused = true;
return;
}
f.paused = false;
const need = FURNACE.SMELT_INTERVAL - f.smeltTimer;
if (t < need - 1e-9) {
f.smeltTimer += t;
return;
}
t -= need;
f.smeltTimer = 0;
// расход
raw.count -= 1;
if (raw.count <= 0) f.raw[idx] = null;
const fuel = f.fuel[0] as ItemStack;
fuel.count -= 1;
if (fuel.count <= 0) f.fuel[0] = null;
// выход (влезание проверено выше)
addToAreas([f.output], makeStack(ingotId, 1));
addToAreas([f.output], makeStack('coal', 1));
f.nextRawIndex = idx === 0 ? 1 : 0;
}
}
export function tickFurnaces(world: InventoryWorld, dt: number): void {
for (const f of world.furnaces) tickFurnace(f, dt);
}
// ───────────── Доступ к слотам по SlotRef ─────────────
interface SlotHandle {
get(): ItemStack | null;
set(s: ItemStack | null): void;
accepts(s: ItemStack): boolean;
canInsert: boolean;
}
const acceptAny = (): boolean => true;
const acceptNone = (): boolean => false;
function arrayHandle(
arr: Slots,
index: number,
accepts: (s: ItemStack) => boolean = acceptAny,
canInsert = true,
): SlotHandle | null {
if (!Number.isInteger(index) || index < 0 || index >= arr.length) return null;
return {
get: () => arr[index] ?? null,
set: (s) => {
arr[index] = s;
},
accepts,
canInsert,
};
}
function armorHandle(inv: Inventory, index: number): SlotHandle | null {
const slot = ARMOR_ORDER[index];
if (!slot) return null;
return {
get: () => inv.armor[slot],
set: (s) => {
inv.armor[slot] = s;
},
accepts: (s) => ARMOR_ITEMS[slot].includes(s.id),
canInsert: true,
};
}
function resolveSlot(
world: InventoryWorld,
player: PlayerState,
ref: SlotRef,
): SlotHandle | null {
const inv = player.inventory;
switch (ref.area) {
case 'hotbar':
return arrayHandle(inv.hotbar, ref.index);
case 'backpack':
return arrayHandle(inv.backpack, ref.index);
case 'armor':
return armorHandle(inv, ref.index);
case 'container': {
const tc = world.tcs.find((t) => t.id === ref.containerId);
if (tc) return canAccessTc(tc, player.id) ? arrayHandle(tc.slots, ref.index) : null;
const box = world.boxes.find((b) => b.id === ref.containerId);
if (box) return arrayHandle(box.slots, ref.index);
return null;
}
case 'furnace': {
const f = world.furnaces.find((x) => x.id === ref.furnaceId);
if (!f) return null;
if (ref.part === 'raw') {
return arrayHandle(f.raw, ref.index, (s) => SMELT_RECIPES[s.id] !== undefined);
}
if (ref.part === 'fuel') {
return arrayHandle(f.fuel, ref.index, (s) => s.id === 'wood');
}
return arrayHandle(f.output, ref.index, acceptNone, false); // выход — только забирать
}
case 'carcass':
return null; // обрабатывается отдельно (takeFromCarcass)
}
}
function takeStack(handle: SlotHandle, n: number): ItemStack {
const a = handle.get() as ItemStack;
if (n >= a.count) {
handle.set(null);
return a;
}
const part = cloneStack(a);
part.count = n;
a.count -= n;
return part;
}
function sameRef(a: SlotRef, b: SlotRef): boolean {
return JSON.stringify(a) === JSON.stringify(b);
}
// ───────────── Перенос / свап ─────────────
/**
• Перенос между любыми слотами (хотбар, рюкзак, броня, TC/ящик, печка, туша).
• Пустая цель — кладём (count — часть стака); та же вещь — доливаем (кроме hp-предметов);
• иначе — свап целого стака (если обе стороны принимают).
*/
export function moveItem(
world: InventoryWorld,
player: PlayerState,
from: SlotRef,
to: SlotRef,
count?: number,
): ActionResult {
if (from.area === 'carcass') return takeFromCarcass(world, player, from, to, count);
if (to.area === 'carcass') return fail('cannot put into carcass');
if (sameRef(from, to)) return ok();
const src = resolveSlot(world, player, from);
const dst = resolveSlot(world, player, to);
if (!src || !dst) return fail('bad slot');
const a = src.get();
if (!a || a.count <= 0) return fail('empty source');
let n = a.count;
if (count !== undefined) {
if (!Number.isFinite(count)) return fail('bad count');
n = Math.max(1, Math.min(a.count, Math.floor(count)));
}
if (!dst.canInsert) return fail('destination is take-only');
if (!dst.accepts(a)) return fail('item not accepted');
const b = dst.get();
// пустая цель
if (!b) {
dst.set(takeStack(src, n));
return ok();
}
// слияние (hp-предметы не сливаются)
if (a.id === b.id && canMerge(a, b)) {
const room = STACK_SIZE[b.id] - b.count;
if (room > 0) {
const add = Math.min(room, n);
b.count += add;
a.count -= add;
if (a.count <= 0) src.set(null);
return ok();
}
}
// свап — только целого стака
if (n !== a.count) return fail('cannot swap partial stack');
if (!src.canInsert || !src.accepts(b)) return fail('swap not allowed');
src.set(b);
dst.set(a);
return ok();
}
/** Забрать из туши ткань/кожу в инвентарь (цель — хотбар/рюкзак). */
function takeFromCarcass(
world: InventoryWorld,
player: PlayerState,
from: Extract<SlotRef, { area: 'carcass' }>,
to: SlotRef,
count?: number,
): ActionResult {
if (to.area !== 'hotbar' && to.area !== 'backpack') return fail('bad destination');
const c = world.carcasses.find((x) => x.id === from.carcassId);
if (!c) return fail('no carcass');
const isCloth = from.part === 'cloth';
const left = isCloth ? c.clothLeft : c.leatherLeft;
if (left <= 0) return fail('empty');
let n = left;
if (count !== undefined) {
if (!Number.isFinite(count)) return fail('bad count');
n = Math.max(1, Math.min(left, Math.floor(count)));
}
const rest = addItem(player.inventory, makeStack(isCloth ? 'cloth' : 'leather', n));
const taken = n - (rest ? rest.count : 0);
if (taken <= 0) return fail('inventory full');
if (isCloth) c.clothLeft -= taken;
else c.leatherLeft -= taken;
return ok();
}
// ───────────── Мешки лута и выброс ─────────────
function dist3(a: Vec3, b: Vec3): number {
return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
/** Добавление в неограниченный список (мешок): слияние, затем новые стаки. */
function addToList(list: ItemStack[], stack: ItemStack): void {
let left = Math.floor(stack.count);
if (left <= 0) return;
const max = STACK_SIZE[stack.id];
if (canMerge(stack, stack)) {
for (const s of list) {
if (s.id === stack.id && canMerge(s, stack) && s.count < max) {
const add = Math.min(max - s.count, left);
s.count += add;
left -= add;
if (left <= 0) return;
}
}
}
while (left > 0) {
const put = Math.min(max, left);
const n = cloneStack(stack);
n.count = put;
list.push(n);
left -= put;
}
}
function nearestBag(bags: LootBag[], pos: Vec3, radius: number): LootBag | null {
let best: LootBag | null = null;
let bestD = radius;
for (const b of bags) {
const d = dist3(b.pos, pos);
if (d <= bestD) {
best = b;
bestD = d;
}
}
return best;
}
/**
• Выбросить стаки в мир: сливается в ближайший мешок (ttl обновляется до 300 с),
• иначе создаётся новый мешок.
*/
export function dropStacks(
world: InventoryWorld,
pos: Vec3,
stacks: ItemStack[],
): LootBag | null {
const valid = stacks.filter((s) => s.count > 0);
if (valid.length === 0) return null;
let bag = nearestBag(world.bags, pos, BAG_MERGE_RADIUS);
if (!bag) {
bag = { id: world.nextId++, pos: { ...pos }, items: [], ttl: WORLD.BAG_TTL };
world.bags.push(bag);
}
for (const s of valid) addToList(bag.items, cloneStack(s));
bag.ttl = WORLD.BAG_TTL;
return bag;
}
/** Выброс из своих слотов (хотбар/рюкзак/броня). hp предметов сохраняется. */
export function dropFromSlot(
world: InventoryWorld,
player: PlayerState,
from: SlotRef,
count?: number,
): ActionResult {
if (from.area !== 'hotbar' && from.area !== 'backpack' && from.area !== 'armor') {
return fail('cannot drop from here');
}
const h = resolveSlot(world, player, from);
if (!h) return fail('bad slot');
const a = h.get();
if (!a || a.count <= 0) return fail('empty source');
let n = a.count;
if (count !== undefined) {
if (!Number.isFinite(count)) return fail('bad count');
n = Math.max(1, Math.min(a.count, Math.floor(count)));
}
const taken = takeStack(h, n);
dropStacks(world, player.pos, [taken]);
return ok();
}
/** Подобрать весь мешок: что влезло — в инвентарь, остаток остаётся; пустой мешок удаляется. */
export function pickupBag(
world: InventoryWorld,
player: PlayerState,
bagId: EntityId,
): ActionResult {
const bag = world.bags.find((b) => b.id === bagId);
if (!bag) return fail('no bag');
if (dist3(bag.pos, player.pos) > BAG_PICKUP_RADIUS) return fail('too far');
const remaining: ItemStack[] = [];
for (const s of bag.items) {
const left = addItem(player.inventory, cloneStack(s));
if (left) remaining.push(left);
}
bag.items = remaining;
removeEmptyBags(world);
return remaining.length === 0 ? ok() : fail('inventory full');
}
/** Забрать один стак из мешка по индексу. */
export function takeBagItem(
world: InventoryWorld,
player: PlayerState,
bagId: EntityId,
itemIndex: number,
): ActionResult {
const bag = world.bags.find((b) => b.id === bagId);
if (!bag) return fail('no bag');
if (dist3(bag.pos, player.pos) > BAG_PICKUP_RADIUS) return fail('too far');
const s = bag.items[itemIndex];
if (!s) return fail('no item');
const left = addItem(player.inventory, cloneStack(s));
if (left && left.count >= s.count) return fail('inventory full');
if (left) bag.items[itemIndex] = left;
else bag.items.splice(itemIndex, 1);
removeEmptyBags(world);
return ok();
}
export function removeEmptyBags(world: InventoryWorld): void {
for (let i = world.bags.length - 1; i >= 0; i--) {
const b = world.bags[i] as LootBag;
b.items = b.items.filter((s) => s.count > 0);
if (b.items.length === 0) world.bags.splice(i, 1);
}
}
/** Тик мешков: ttl убывает, просроченные и пустые удаляются. */
export function tickBags(world: InventoryWorld, dt: number): void {
for (let i = world.bags.length - 1; i >= 0; i--) {
const b = world.bags[i] as LootBag;
b.ttl -= dt;
b.items = b.items.filter((s) => s.count > 0);
if (b.ttl <= 0 || b.items.length === 0) world.bags.splice(i, 1);
}
}
/** Смерть игрока: весь инвентарь и броня уходят в мешок на месте смерти. */
export function dropInventoryOnDeath(
world: InventoryWorld,
player: PlayerState,
): LootBag | null {
const inv = player.inventory;
const all: ItemStack[] = [
...stacksOf(inv.hotbar),
...stacksOf(inv.backpack),
];
if (inv.armor.head) all.push(cloneStack(inv.armor.head));
if (inv.armor.body) all.push(cloneStack(inv.armor.body));
inv.hotbar.fill(null);
inv.backpack.fill(null);
inv.armor.head = null;
inv.armor.body = null;
return dropStacks(world, player.pos, all);
}
// ───────────── Крафт и изучение ─────────────
/**
• Крафт по CRAFT_RECIPES (без изучения) или по LEARN_RECIPES (только если предмет в player.learned).
• Двери получают полное hp своего грейда. Не влезшее в сумку выбрасывается мешком.
*/
export function craftItem(
world: InventoryWorld,
player: PlayerState,
item: ItemId,
nearWorkbench = false,
): ActionResult {
let cost: Cost;
let count: number;
const basic = CRAFT_RECIPES.find((r) => r.result === item);
if (basic) {
if (basic.needsWorkbench && !nearWorkbench) return fail('need workbench');
cost = basic.cost;
count = basic.resultCount;
} else {
const lr = LEARN_RECIPES.find((r) => r.item === item);
if (!lr) return fail('no recipe');
if (!player.learned.includes(item)) return fail('not learned');
cost = lr.craftCost;
count = lr.craftCount;
}
if (!spendCost(player.inventory, cost)) return fail('not enough resources');
addItemOrDrop(world, player, makeStack(item, count));
return ok();
}
/** Изучение у верстака за скрап — на игрока, навсегда (не сбрасывается при сносе базы/смерти). */
export function learnItem(
player: PlayerState,
item: ItemId,
nearWorkbench: boolean,
): ActionResult {
if (!nearWorkbench) return fail('need workbench');
const lr = LEARN_RECIPES.find((r) => r.item === item);
if (!lr) return fail('nothing to learn');
if (player.learned.includes(item)) return fail('already learned');
if (!removeItem(player.inventory, 'scrap', lr.scrapCost)) return fail('not enough scrap');
player.learned.push(item);
return ok();
}
