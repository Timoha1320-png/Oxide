// src/inventory.ts — инвентарь, контейнеры, печи, мешки с лутом, крафт и обучение
import {
  BUILD,
  CRAFT_RECIPES,
  DOOR_HP,
  DOOR_ITEM,
  FURNACE,
  INVENTORY,
  ITEM_NAME_RU,
  LEARN_RECIPES,
  SMELT_RECIPES,
  STACK_SIZE,
  WORLD,
  canMerge,
  isHpItem,
  type ArmorSlot,
  type Cost,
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
  type WorldState,
} from './types';

// ───────────── Типы ─────────────
export type ActionResult = { ok: boolean; msg?: string };

export type InventoryWorld = Pick<
  WorldState,
  'nextId' | 'bags' | 'tcs' | 'storages' | 'furnaces'
>;

/** Всё, что умеет носить инвентарь и умирать (игрок или бот). */
interface InventoryOwner {
  pos: Vec3;
  inventory: Inventory;
  armor: Record<ArmorSlot, ItemId | null>;
}

const INTERACT_RANGE = 8;
const BAG_RANGE = 4;
const ARMOR_SLOT_ORDER: readonly ArmorSlot[] = ['head', 'body'];

const ok = (msg?: string): ActionResult => ({ ok: true, msg });
const fail = (msg: string): ActionResult => ({ ok: false, msg });

function dist3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function nameOf(id: ItemId): string {
  return ITEM_NAME_RU[id] ?? id;
}

function defaultHp(id: ItemId): number | undefined {
  const grades = ['wood', 'iron', 'mvk'] as const;
  for (const g of grades) {
    if (DOOR_ITEM[g] === id) return DOOR_HP[g];
  }
  return undefined;
}

function armorSlotOf(id: ItemId): ArmorSlot | null {
  if (id === 'leather_helmet' || id === 'iron_helmet') return 'head';
  if (id === 'leather_chest' || id === 'iron_chest') return 'body';
  return null;
}

// ───────────── Стеки и инвентарь ─────────────
export function makeStack(id: ItemId, count: number, hp?: number): ItemStack {
  const s: ItemStack = { id, count };
  if (isHpItem(id)) {
    const h = hp ?? defaultHp(id);
    if (h !== undefined) s.hp = h;
  } else if (hp !== undefined) {
    s.hp = hp;
  }
  return s;
}

function emptySlots(n: number): (ItemStack | null)[] {
  return Array.from({ length: n }, () => null);
}

export function createInventory(): Inventory {
  const inv: Inventory = {
    hotbar: emptySlots(INVENTORY.HOTBAR_SLOTS),
    backpack: emptySlots(INVENTORY.BACKPACK_SLOTS),
    armor: { head: null, body: null },
    selected: 0,
  };
  for (const it of INVENTORY.START_ITEMS) {
    addItem(inv, it.id, it.count, it.hp);
  }
  return inv;
}

/** Новый инвентарь после смерти (стартовый набор). */
export function respawnInventory(): Inventory {
  return createInventory();
}

/** Добавляет предмет. Возвращает остаток, который не поместился. */
export function addItem(inv: Inventory, id: ItemId, count: number, hp?: number): number {
  let left = Math.floor(count);
  if (!(left > 0)) return 0;
  const max = isHpItem(id) ? 1 : (STACK_SIZE[id] ?? 1);
  const slots = [...inv.hotbar, ...inv.backpack];

  // 1) доливаем в существующие стаки
  if (!isHpItem(id) && hp === undefined) {
    for (const slot of slots) {
      if (left <= 0) break;
      if (!slot || slot.id !== id) continue;
      if (!canMerge(slot, { id, count: left })) continue;
      const add = Math.min(max - slot.count, left);
      if (add <= 0) continue;
      slot.count += add;
      left -= add;
    }
  }

  // 2) в пустые слоты (хотбар, затем рюкзак)
  const fillEmpty = (arr: (ItemStack | null)[]): void => {
    for (let i = 0; i < arr.length && left > 0; i++) {
      if (arr[i]) continue;
      const n = Math.min(max, left);
      arr[i] = makeStack(id, n, hp);
      left -= n;
    }
  };
  fillEmpty(inv.hotbar);
  fillEmpty(inv.backpack);
  return left;
}

function createBag(world: InventoryWorld, pos: Vec3, items: ItemStack[]): LootBag {
  const bag: LootBag = {
    id: world.nextId++,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    items,
    ttl: WORLD.BAG_TTL,
  };
  world.bags.push(bag);
  return bag;
}

/** Добавляет предмет, остаток выбрасывает мешком на pos. Возвращает число выброшенных. */
export function addItemOrDrop(
  world: InventoryWorld,
  inv: Inventory,
  pos: Vec3,
  id: ItemId,
  count: number,
  hp?: number,
): number {
  const left = addItem(inv, id, count, hp);
  if (left > 0) {
    const stacks: ItemStack[] = [];
    if (isHpItem(id)) {
      for (let i = 0; i < left; i++) stacks.push(makeStack(id, 1, hp));
    } else {
      stacks.push(makeStack(id, left, hp));
    }
    dropStacks(world, pos, stacks);
  }
  return left;
}

/** Выдача предмета игроку (админ-команда /give и т.п.). */
export function giveItem(
  world: InventoryWorld,
  player: PlayerState,
  id: ItemId,
  count: number,
): ActionResult {
  if (STACK_SIZE[id] === undefined) return fail('Неизвестный предмет');
  const n = Math.floor(count);
  if (!(n > 0)) return fail('Неверное количество');
  const dropped = addItemOrDrop(world, player.inventory, player.pos, id, n);
  return ok(
    dropped > 0
      ? `Выдано: ${nameOf(id)} x${n} (${dropped} упало на землю)`
      : `Выдано: ${nameOf(id)} x${n}`,
  );
}

export function countItem(inv: Inventory, id: ItemId): number {
  let total = 0;
  for (const s of inv.hotbar) if (s && s.id === id) total += s.count;
  for (const s of inv.backpack) if (s && s.id === id) total += s.count;
  return total;
}

/** Забирает ровно count предметов; если не хватает — ничего не меняет и возвращает false. */
export function removeItem(inv: Inventory, id: ItemId, count: number): boolean {
  let need = Math.floor(count);
  if (!(need > 0)) return true;
  if (countItem(inv, id) < need) return false;
  const take = (arr: (ItemStack | null)[]): void => {
    for (let i = arr.length - 1; i >= 0 && need > 0; i--) {
      const s = arr[i];
      if (!s || s.id !== id) continue;
      const n = Math.min(s.count, need);
      s.count -= n;
      need -= n;
      if (s.count <= 0) arr[i] = null;
    }
  };
  take(inv.backpack);
  take(inv.hotbar);
  return need === 0;
}

export function hasCost(inv: Inventory, cost: Cost): boolean {
  for (const k of Object.keys(cost) as ItemId[]) {
    const need = cost[k] ?? 0;
    if (need > 0 && countItem(inv, k) < need) return false;
  }
  return true;
}

export function spendCost(inv: Inventory, cost: Cost): boolean {
  if (!hasCost(inv, cost)) return false;
  for (const k of Object.keys(cost) as ItemId[]) {
    const need = cost[k] ?? 0;
    if (need > 0) removeItem(inv, k, need);
  }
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

// ───────────── Контейнеры ─────────────
export function createTc(
  id: EntityId,
  ownerId: EntityId,
  pos: Vec3,
  gx: number,
  gz: number,
  level: number,
): TcState {
  return {
    id,
    ownerId,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    gx,
    gz,
    level,
    authorized: [ownerId],
    slots: emptySlots(BUILD.TC_SLOTS),
  };
}

export function createStorageBox(
  id: EntityId,
  ownerId: EntityId,
  pos: Vec3,
  gx: number,
  gz: number,
  level: number,
): StorageBoxState {
  return {
    id,
    ownerId,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    gx,
    gz,
    level,
    slots: emptySlots(BUILD.STORAGE_SLOTS),
  };
}

export function canAccessTc(tc: TcState, playerId: EntityId): boolean {
  return tc.ownerId === playerId || tc.authorized.includes(playerId);
}

/** Содержимое печи как слоты: 0 — вход, 1 — топливо, 2 — выход. */
export function furnaceContents(f: FurnaceState): (ItemStack | null)[] {
  return [f.input, f.fuel, f.output];
}

export function containerContents(
  world: InventoryWorld,
  area: SlotRef['area'],
  containerId: EntityId | undefined,
): (ItemStack | null)[] | null {
  if (containerId === undefined) return null;
  switch (area) {
    case 'tc':
      return world.tcs.find((t) => t.id === containerId)?.slots ?? null;
    case 'storage':
      return world.storages.find((s) => s.id === containerId)?.slots ?? null;
    case 'furnace': {
      const f = world.furnaces.find((x) => x.id === containerId);
      return f ? furnaceContents(f) : null;
    }
    case 'bag':
      return world.bags.find((b) => b.id === containerId)?.items ?? null;
    default:
      return null;
  }
}

// ───────────── Печь ─────────────
export function createFurnace(
  id: EntityId,
  ownerId: EntityId,
  pos: Vec3,
  gx: number,
  gz: number,
  level: number,
): FurnaceState {
  return {
    id,
    ownerId,
    pos: { x: pos.x, y: pos.y, z: pos.z },
    gx,
    gz,
    level,
    input: null,
    fuel: null,
    output: null,
    burnLeft: 0,
    progress: 0,
    on: false,
  };
}

function furnaceCanOutput(f: FurnaceState, out: ItemId): boolean {
  if (!f.output) return true;
  return f.output.id === out && f.output.count < (STACK_SIZE[out] ?? 1);
}

/**
 * Модель топлива: burnLeft — запас единиц топлива, одно дерево даёт FUEL_PER_WOOD.
 * Цикл плавки списывает recipe.fuel при старте и длится recipe.time секунд.
 */
export function tickFurnace(f: FurnaceState, dt: number): void {
  if (!f.on || !(dt > 0)) return;
  let left = dt;
  let guard = 0;
  while (left > 1e-9 && guard++ < 64) {
    const input = f.input;
    const rec = input ? SMELT_RECIPES.find((r) => r.input === input.id) : undefined;
    if (!input || !rec) {
      f.progress = 0;
      f.on = false;
      return;
    }
    if (!furnaceCanOutput(f, rec.output)) {
      f.on = false;
      return;
    }

    if (f.progress <= 0) {
      while (f.burnLeft < rec.fuel && f.fuel && f.fuel.id === FURNACE.FUEL_ITEM) {
        f.fuel.count -= 1;
        f.burnLeft += FURNACE.FUEL_PER_WOOD;
        if (f.fuel.count <= 0) f.fuel = null;
      }
      if (f.burnLeft < rec.fuel) {
        f.on = false;
        return;
      }
      f.burnLeft -= rec.fuel;
    }

    const step = Math.min(left, rec.time - f.progress);
    f.progress += step;
    left -= step;

    if (f.progress >= rec.time - 1e-9) {
      input.count -= 1;
      if (input.count <= 0) f.input = null;
      if (f.output) f.output.count += 1;
      else f.output = makeStack(rec.output, 1);
      f.progress = 0;
    }
  }
}

export function tickFurnaces(world: InventoryWorld, dt: number): void {
  for (const f of world.furnaces) tickFurnace(f, dt);
}

// ───────────── Перемещение предметов ─────────────
interface SlotAccess {
  get(): ItemStack | null;
  set(s: ItemStack | null): void;
  accepts(s: ItemStack): boolean;
}

function arrayAccess(arr: (ItemStack | null)[], idx: number): SlotAccess | null {
  if (idx >= arr.length) return null;
  return {
    get: () => arr[idx] ?? null,
    set: (s) => {
      arr[idx] = s;
    },
    accepts: () => true,
  };
}

function resolveSlot(
  world: InventoryWorld,
  player: PlayerState,
  ref: SlotRef,
): SlotAccess | null {
  const idx = ref.index;
  if (!Number.isInteger(idx) || idx < 0) return null;
  const inv = player.inventory;

  switch (ref.area) {
    case 'hotbar':
      return arrayAccess(inv.hotbar, idx);
    case 'backpack':
      return arrayAccess(inv.backpack, idx);
    case 'armor': {
      const slot = ARMOR_SLOT_ORDER[idx];
      if (!slot) return null;
      return {
        get: () => {
          const id = inv.armor[slot];
          return id ? makeStack(id, 1) : null;
        },
        set: (s) => {
          const v = s ? s.id : null;
          inv.armor[slot] = v;
          player.armor[slot] = v;
        },
        accepts: (s) => armorSlotOf(s.id) === slot,
      };
    }
    case 'tc': {
      const tc = world.tcs.find((t) => t.id === ref.containerId);
      if (!tc) return null;
      if (dist3(player.pos, tc.pos) > INTERACT_RANGE) return null;
      if (!canAccessTc(tc, player.id)) return null;
      return arrayAccess(tc.slots, idx);
    }
    case 'storage': {
      const box = world.storages.find((s) => s.id === ref.containerId);
      if (!box) return null;
      if (dist3(player.pos, box.pos) > INTERACT_RANGE) return null;
      return arrayAccess(box.slots, idx);
    }
    case 'furnace': {
      const f = world.furnaces.find((x) => x.id === ref.containerId);
      if (!f) return null;
      if (dist3(player.pos, f.pos) > INTERACT_RANGE) return null;
      if (idx === 0) {
        return {
          get: () => f.input,
          set: (s) => {
            if (!s || !f.input || f.input.id !== s.id) f.progress = 0;
            f.input = s;
          },
          accepts: (s) => SMELT_RECIPES.some((r) => r.input === s.id),
        };
      }
      if (idx === 1) {
        return {
          get: () => f.fuel,
          set: (s) => {
            f.fuel = s;
          },
          accepts: (s) => s.id === FURNACE.FUEL_ITEM,
        };
      }
      if (idx === 2) {
        return {
          get: () => f.output,
          set: (s) => {
            f.output = s;
          },
          accepts: () => false,
        };
      }
      return null;
    }
    case 'bag': {
      const bag = world.bags.find((b) => b.id === ref.containerId);
      if (!bag) return null;
      if (dist3(player.pos, bag.pos) > BAG_RANGE) return null;
      if (idx > bag.items.length) return null;
      return {
        get: () => bag.items[idx] ?? null,
        set: (s) => {
          if (!s) {
            if (idx < bag.items.length) bag.items.splice(idx, 1);
          } else {
            bag.items[idx] = s;
          }
        },
        accepts: () => true,
      };
    }
    default:
      return null;
  }
}

function sameSlot(a: SlotRef, b: SlotRef): boolean {
  return a.area === b.area && a.index === b.index && a.containerId === b.containerId;
}

export function moveItem(
  world: InventoryWorld,
  player: PlayerState,
  from: SlotRef,
  to: SlotRef,
): ActionResult {
  if (!player.alive) return fail('Вы мертвы');
  if (sameSlot(from, to)) return ok();

  const src = resolveSlot(world, player, from);
  const dst = resolveSlot(world, player, to);
  if (!src || !dst) return fail('Слот недоступен');

  const a = src.get();
  if (!a) return fail('Слот пуст');
  const b = dst.get();

  if (!dst.accepts(a)) return fail('Сюда это нельзя положить');

  if (b && canMerge(b, a)) {
    const space = (STACK_SIZE[b.id] ?? 1) - b.count;
    const n = Math.min(space, a.count);
    if (n <= 0) return fail('Стак заполнен');
    b.count += n;
    a.count -= n;
    dst.set(b);
    src.set(a.count > 0 ? a : null);
  } else if (!b) {
    dst.set(a);
    src.set(null);
  } else {
    if (!src.accepts(b)) return fail('Обмен невозможен');
    src.set(b);
    dst.set(a);
  }

  removeEmptyBags(world);
  return ok();
}

// ───────────── Выбрасывание и мешки ─────────────
export function dropStacks(
  world: InventoryWorld,
  pos: Vec3,
  stacks: (ItemStack | null)[],
): LootBag | null {
  const items: ItemStack[] = [];
  for (const s of stacks) {
    if (s && s.count > 0) items.push({ ...s });
  }
  if (items.length === 0) return null;
  return createBag(world, pos, items);
}

export function dropFromSlot(
  world: InventoryWorld,
  player: PlayerState,
  from: SlotRef,
  count?: number,
): ActionResult {
  if (!player.alive) return fail('Вы мертвы');
  if (from.area !== 'hotbar' && from.area !== 'backpack' && from.area !== 'armor') {
    return fail('Отсюда нельзя выбросить');
  }
  const src = resolveSlot(world, player, from);
  if (!src) return fail('Слот недоступен');
  const a = src.get();
  if (!a) return fail('Слот пуст');

  const n = count === undefined ? a.count : Math.floor(count);
  if (!(n > 0)) return fail('Неверное количество');

  if (n >= a.count) {
    src.set(null);
    dropStacks(world, player.pos, [a]);
  } else {
    a.count -= n;
    src.set(a);
    dropStacks(world, player.pos, [{ id: a.id, count: n }]);
  }
  return ok(`Выброшено: ${nameOf(a.id)}`);
}

export function pickupBag(
  world: InventoryWorld,
  player: PlayerState,
  bagId: EntityId,
): ActionResult {
  if (!player.alive) return fail('Вы мертвы');
  const bag = world.bags.find((b) => b.id === bagId);
  if (!bag) return fail('Мешок не найден');
  if (dist3(player.pos, bag.pos) > BAG_RANGE) return fail('Слишком далеко');

  const rest: ItemStack[] = [];
  let taken = 0;
  for (const s of bag.items) {
    const left = addItem(player.inventory, s.id, s.count, s.hp);
    if (left < s.count) taken += s.count - left;
    if (left > 0) rest.push({ ...s, count: left });
  }
  bag.items = rest;
  removeEmptyBags(world);
  if (taken === 0) return fail('Нет места в инвентаре');
  return ok(rest.length > 0 ? 'Подобрано частично' : 'Подобрано');
}

export function takeBagItem(
  world: InventoryWorld,
  player: PlayerState,
  bagId: EntityId,
  index: number,
): ActionResult {
  if (!player.alive) return fail('Вы мертвы');
  const bag = world.bags.find((b) => b.id === bagId);
  if (!bag) return fail('Мешок не найден');
  if (dist3(player.pos, bag.pos) > BAG_RANGE) return fail('Слишком далеко');
  if (!Number.isInteger(index) || index < 0 || index >= bag.items.length) {
    return fail('Слот пуст');
  }
  const s = bag.items[index];
  if (!s) return fail('Слот пуст');

  const left = addItem(player.inventory, s.id, s.count, s.hp);
  if (left >= s.count) return fail('Нет места в инвентаре');
  if (left > 0) s.count = left;
  else bag.items.splice(index, 1);
  removeEmptyBags(world);
  return ok(`Взято: ${nameOf(s.id)}`);
}

/** Удаляет пустые мешки. Возвращает число удалённых. */
export function removeEmptyBags(world: InventoryWorld): number {
  const before = world.bags.length;
  for (let i = world.bags.length - 1; i >= 0; i--) {
    const bag = world.bags[i];
    if (!bag || bag.items.length === 0) world.bags.splice(i, 1);
  }
  return before - world.bags.length;
}

export function tickBags(world: InventoryWorld, dt: number): void {
  for (let i = world.bags.length - 1; i >= 0; i--) {
    const bag = world.bags[i];
    if (!bag) continue;
    bag.ttl -= dt;
    if (bag.ttl <= 0 || bag.items.length === 0) world.bags.splice(i, 1);
  }
}

/** Выбрасывает весь инвентарь и броню в мешок на месте смерти (игрок или бот). */
export function dropInventoryOnDeath(
  world: InventoryWorld,
  owner: InventoryOwner,
): LootBag | null {
  const inv = owner.inventory;
  const stacks: ItemStack[] = [];

  for (let i = 0; i < inv.hotbar.length; i++) {
    const s = inv.hotbar[i];
    if (s) stacks.push(s);
    inv.hotbar[i] = null;
  }
  for (let i = 0; i < inv.backpack.length; i++) {
    const s = inv.backpack[i];
    if (s) stacks.push(s);
    inv.backpack[i] = null;
  }
  for (const slot of ARMOR_SLOT_ORDER) {
    const id = inv.armor[slot] ?? owner.armor[slot];
    if (id) stacks.push(makeStack(id, 1));
    inv.armor[slot] = null;
    owner.armor[slot] = null;
  }
  inv.selected = 0;
  return dropStacks(world, owner.pos, stacks);
}

// ───────────── Крафт и обучение ─────────────
export function craftItem(
  world: InventoryWorld,
  player: PlayerState,
  item: ItemId,
  nearWorkbench = false,
): ActionResult {
  if (!player.alive) return fail('Вы мертвы');

  let cost: Cost;
  let count: number;
  let needsWorkbench = false;

  const base = CRAFT_RECIPES.find((r) => r.result === item);
  if (base) {
    cost = base.cost;
    count = base.resultCount;
    needsWorkbench = base.needsWorkbench;
  } else {
    const lr = LEARN_RECIPES.find((r) => r.item === item);
    if (!lr) return fail('Нет такого рецепта');
    if (!player.learned || !player.learned.includes(item)) {
      return fail('Рецепт не изучен');
    }
    cost = lr.craftCost;
    count = lr.craftCount;
  }

  if (needsWorkbench && !nearWorkbench) return fail('Нужен верстак');
  if (!hasCost(player.inventory, cost)) return fail('Не хватает ресурсов');

  spendCost(player.inventory, cost);
  addItemOrDrop(world, player.inventory, player.pos, item, count);
  return ok(`Создано: ${nameOf(item)}${count > 1 ? ` x${count}` : ''}`);
}

export function learnItem(player: PlayerState, item: ItemId): ActionResult {
  if (!player.alive) return fail('Вы мертвы');
  const lr = LEARN_RECIPES.find((r) => r.item === item);
  if (!lr) return fail('Этот рецепт нельзя изучить');
  if (player.learned && player.learned.includes(item)) return fail('Уже изучено');

  const price: Cost = { scrap: lr.scrapCost };
  if (!hasCost(player.inventory, price)) {
    return fail(`Нужно металлолома: ${lr.scrapCost}`);
  }
  spendCost(player.inventory, price);
  player.learned = [...(player.learned ?? []), item];
  return ok(`Изучено: ${nameOf(item)}`);
}
