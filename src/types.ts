// src/types.ts — общие типы, константы и чистые хелперы

// ───────────── Базовые типы ─────────────
export interface Vec2 {
  x: number;
  z: number;
}
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export type EntityId = number;
export type Phase = 'day' | 'night';

// ───────────── Константы мира ─────────────
export const WORLD = {
  SIZE: 3000,
  BOT_COUNT: 10,
  GAS_STATION_COUNT: 3,
  LUMBERJACK_COUNT: 1,
  BARREL_SCRAP: 10,
  CRATES_NORMAL: 30,
  CRATES_NORMAL_PER_GAS_STATION: 2,
  CRATES_RED: 15,
  CRATES_MILITARY: 10,
  CRATE_MAX_ITEMS: 3,
  ROAD_MIN_DIST_FROM_SHORE: 40,
  NODE_FORBIDDEN_ON_ROAD: true,
  BAG_TTL: 300,
  CARCASS_TTL: 300,
} as const;

export const DAY_CYCLE = {
  DAY_SECONDS: 600,
  NIGHT_SECONDS: 240,
  NIGHT_LIGHT_FACTOR: 0.5,
} as const;

export const COLORS = {
  WATER: 0x2a6fb5,
  BEACH: 0xf2e3a0,
  ROAD: 0xc68642,
} as const;

export const PLAYER = {
  WALK_SPEED: 5.4,
  SPRINT_SPEED: 10.8,
  MAX_HP: 100,
  KILL_HEAL: 10,
  RADIUS: 0.4,
  HEIGHT: 1.8,
} as const;

export const BUILD = {
  GRID: 3,
  HEIGHT: 3,
  MAX_LEVEL: 4,
  TC_RADIUS: 24,
  TC_SLOTS: 10,
  STORAGE_SLOTS: 10,
} as const;

// ───────────── Предметы ─────────────
export type ItemId =
  | 'wood'
  | 'stone'
  | 'cloth'
  | 'leather'
  | 'scrap'
  | 'iron_ore'
  | 'iron_ingot'
  | 'mvk_ore'
  | 'mvk_ingot'
  | 'cobblestone'
  | 'stone_axe'
  | 'iron_axe'
  | 'stone_pickaxe'
  | 'iron_pickaxe'
  | 'mallet'
  | 'bow'
  | 'arrow'
  | 'revolver'
  | 'ak'
  | 'rifle'
  | 'launcher'
  | 'rocket'
  | 'ammo'
  | 'splint'
  | 'leather_helmet'
  | 'leather_chest'
  | 'iron_helmet'
  | 'iron_chest'
  | 'door_wood'
  | 'door_iron'
  | 'door_mvk'
  | 'tc'
  | 'furnace'
  | 'storage_box';

export interface ItemStack {
  id: ItemId;
  count: number;
  /** прочность (только для предметов из HP_ITEMS, например дверей) */
  hp?: number;
}

export const INVENTORY = {
  HOTBAR_SLOTS: 6,
  BACKPACK_SLOTS: 10,
  ARMOR_SLOTS: 2,
  START_ITEMS: [{ id: 'cobblestone', count: 1 }] as ItemStack[],
};

export const ADMIN_KEYS = ['admin1', 'admin2'] as const;
export const HP_ITEMS: readonly ItemId[] = ['door_wood', 'door_iron', 'door_mvk'];

export const STACK_SIZE: Record<ItemId, number> = {
  wood: 1000,
  stone: 1000,
  cloth: 200,
  leather: 200,
  scrap: 500,
  iron_ore: 500,
  iron_ingot: 500,
  mvk_ore: 500,
  mvk_ingot: 500,
  cobblestone: 1,
  stone_axe: 1,
  iron_axe: 1,
  stone_pickaxe: 1,
  iron_pickaxe: 1,
  mallet: 1,
  bow: 1,
  arrow: 64,
  revolver: 1,
  ak: 1,
  rifle: 1,
  launcher: 1,
  rocket: 8,
  ammo: 128,
  splint: 5,
  leather_helmet: 1,
  leather_chest: 1,
  iron_helmet: 1,
  iron_chest: 1,
  door_wood: 1,
  door_iron: 1,
  door_mvk: 1,
  tc: 1,
  furnace: 1,
  storage_box: 1,
};

export const ITEM_NAME_RU: Record<ItemId, string> = {
  wood: 'Дерево',
  stone: 'Камень',
  cloth: 'Ткань',
  leather: 'Кожа',
  scrap: 'Металлолом',
  iron_ore: 'Жел. руда',
  iron_ingot: 'Жел. слиток',
  mvk_ore: 'МВК руда',
  mvk_ingot: 'МВК слиток',
  cobblestone: 'Булыжник',
  stone_axe: 'Кам. топор',
  iron_axe: 'Жел. топор',
  stone_pickaxe: 'Кам. кирка',
  iron_pickaxe: 'Жел. кирка',
  mallet: 'Киянка',
  bow: 'Лук',
  arrow: 'Стрела',
  revolver: 'Револьвер',
  ak: 'АК',
  rifle: 'Винтовка',
  launcher: 'Ракетница',
  rocket: 'Ракета',
  ammo: 'Патроны',
  splint: 'Шина',
  leather_helmet: 'Кож. шлем',
  leather_chest: 'Кож. нагрудник',
  iron_helmet: 'Жел. шлем',
  iron_chest: 'Жел. нагрудник',
  door_wood: 'Дерев. дверь',
  door_iron: 'Жел. дверь',
  door_mvk: 'МВК дверь',
  tc: 'Шкаф',
  furnace: 'Печь',
  storage_box: 'Ящик',
};

export function isHpItem(id: ItemId | string): boolean {
  return (HP_ITEMS as readonly string[]).includes(id);
}

export function canMerge(a: ItemStack | null | undefined, b: ItemStack | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.id !== b.id) return false;
  if (isHpItem(a.id) || a.hp !== undefined || b.hp !== undefined) return false;
  return a.count < (STACK_SIZE[a.id] ?? 1);
}

// ───────────── Инвентарь / игрок ─────────────
export type ArmorSlot = 'head' | 'body';

export interface Inventory {
  hotbar: (ItemStack | null)[];
  backpack: (ItemStack | null)[];
  armor: Record<ArmorSlot, ItemId | null>;
  selected: number;
}

export interface LootBag {
  id: EntityId;
  pos: Vec3;
  items: ItemStack[];
  ttl: number;
}

export interface PlayerState {
  id: EntityId;
  name: string;
  pos: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  alive: boolean;
  inventory: Inventory;
  armor: Record<ArmorSlot, ItemId | null>;
  learned?: ItemId[];
  isAdmin?: boolean;
}

// ───────────── Мир: POI, дороги, бочки, ящики ─────────────
export type PoiKind = 'town' | 'gas_station' | 'lumberjack' | 'military' | 'camp';

export interface Poi {
  id: EntityId;
  name: string;
  kind: PoiKind;
  pos: Vec2;
  flatRadius: number;
  safeZone: boolean;
  safeRadius?: number;
}

export interface RoadSegment {
  a: Vec2;
  b: Vec2;
  width: number;
}

export interface Barrel {
  id: EntityId;
  pos: Vec3;
  hp: number;
  alive: boolean;
  scrap: number;
}

export type CrateTier = 'normal' | 'red' | 'military';

export interface Crate {
  id: EntityId;
  pos: Vec3;
  tier: CrateTier;
  items: ItemStack[];
  opened: boolean;
}

// ───────────── Ресурсы ─────────────
export type NodeKind = 'tree' | 'cloth' | 'stone' | 'iron_ore' | 'mvk_ore';

export const NODE_HP: Record<NodeKind, number> = {
  tree: 100,
  cloth: 30,
  stone: 120,
  iron_ore: 160,
  mvk_ore: 220,
};

/** Относительный размер визуала (куст ткани = 1/3 дерева). */
export const NODE_SIZE_SCALE: Record<NodeKind, number> = {
  tree: 1,
  cloth: 1 / 3,
  stone: 1,
  iron_ore: 1,
  mvk_ore: 1,
};

export const NODE_DROP: Record<NodeKind, ItemId> = {
  tree: 'wood',
  cloth: 'cloth',
  stone: 'stone',
  iron_ore: 'iron_ore',
  mvk_ore: 'mvk_ore',
};

export interface ResourceNode {
  id: EntityId;
  kind: NodeKind;
  pos: Vec2;
  hp: number;
  alive: boolean;
  respawnIn?: number;
}

export type GatherToolId =
  | 'hand'
  | 'cobblestone'
  | 'stone_axe'
  | 'iron_axe'
  | 'stone_pickaxe'
  | 'iron_pickaxe';

export const GATHER_COOLDOWN: Record<GatherToolId, number> = {
  hand: 1.0,
  cobblestone: 0.8,
  stone_axe: 0.7,
  iron_axe: 0.6,
  stone_pickaxe: 0.7,
  iron_pickaxe: 0.6,
};

/** Количество ресурса за один удар (0 — инструмент не подходит). */
export const GATHER_YIELD: Record<GatherToolId, Record<NodeKind, number>> = {
  hand: { tree: 2, cloth: 4, stone: 0, iron_ore: 0, mvk_ore: 0 },
  cobblestone: { tree: 4, cloth: 6, stone: 4, iron_ore: 0, mvk_ore: 0 },
  stone_axe: { tree: 10, cloth: 6, stone: 0, iron_ore: 0, mvk_ore: 0 },
  iron_axe: { tree: 18, cloth: 6, stone: 0, iron_ore: 0, mvk_ore: 0 },
  stone_pickaxe: { tree: 0, cloth: 0, stone: 10, iron_ore: 5, mvk_ore: 0 },
  iron_pickaxe: { tree: 0, cloth: 0, stone: 18, iron_ore: 10, mvk_ore: 5 },
};

// ───────────── Печь ─────────────
export const FURNACE = {
  SLOTS: 6,
  FUEL_ITEM: 'wood' as ItemId,
  FUEL_PER_WOOD: 10,
  SMELT_TIME: 5,
} as const;

export type Cost = Partial<Record<ItemId, number>>;

export const SMELT_RECIPES: { input: ItemId; output: ItemId; time: number; fuel: number }[] = [
  { input: 'iron_ore', output: 'iron_ingot', time: 5, fuel: 1 },
  { input: 'mvk_ore', output: 'mvk_ingot', time: 8, fuel: 2 },
];

export interface FurnaceState {
  id: EntityId;
  ownerId: EntityId;
  pos: Vec3;
  gx: number;
  gz: number;
  level: number;
  input: ItemStack | null;
  fuel: ItemStack | null;
  output: ItemStack | null;
  burnLeft: number;
  progress: number;
  on: boolean;
}

// ───────────── Крафт и обучение ─────────────
export interface CraftRecipe {
  result: ItemId;
  resultCount: number;
  cost: Cost;
  needsWorkbench: boolean;
}

export const CRAFT_RECIPES: CraftRecipe[] = [
  { result: 'stone_axe', resultCount: 1, cost: { wood: 50, stone: 30 }, needsWorkbench: false },
  { result: 'bow', resultCount: 1, cost: { wood: 80, cloth: 20 }, needsWorkbench: false },
  { result: 'arrow', resultCount: 10, cost: { wood: 20, stone: 5 }, needsWorkbench: false },
  { result: 'leather_helmet', resultCount: 1, cost: { leather: 15, cloth: 10 }, needsWorkbench: false },
  { result: 'leather_chest', resultCount: 1, cost: { leather: 30, cloth: 20 }, needsWorkbench: false },
  { result: 'door_wood', resultCount: 1, cost: { wood: 300 }, needsWorkbench: false },
  { result: 'furnace', resultCount: 1, cost: { stone: 200, wood: 100 }, needsWorkbench: false },
  { result: 'storage_box', resultCount: 1, cost: { wood: 200 }, needsWorkbench: false },
  { result: 'tc', resultCount: 1, cost: { wood: 500, stone: 100 }, needsWorkbench: false },
];

export interface LearnRecipe {
  item: ItemId;
  scrapCost: number;
  craftCost: Cost;
  craftCount: number;
}

export const LEARN_RECIPES: LearnRecipe[] = [
  { item: 'iron_axe', scrapCost: 50, craftCost: { wood: 50, iron_ingot: 15 }, craftCount: 1 },
  { item: 'iron_pickaxe', scrapCost: 50, craftCost: { wood: 50, iron_ingot: 15 }, craftCount: 1 },
  { item: 'iron_helmet', scrapCost: 75, craftCost: { iron_ingot: 20, leather: 5 }, craftCount: 1 },
  { item: 'iron_chest', scrapCost: 100, craftCost: { iron_ingot: 40, leather: 10 }, craftCount: 1 },
  { item: 'door_iron', scrapCost: 75, craftCost: { iron_ingot: 20, wood: 100 }, craftCount: 1 },
  { item: 'door_mvk', scrapCost: 150, craftCost: { mvk_ingot: 20, iron_ingot: 20 }, craftCount: 1 },
];

// ───────────── Постройки ─────────────
export type BuildKind = 'foundation' | 'wall' | 'doorway' | 'roof' | 'stairs';
export type BuildGrade = 'wood' | 'stone' | 'iron' | 'mvk';
export const GRADE_ORDER: readonly BuildGrade[] = ['wood', 'stone', 'iron', 'mvk'];

export const BUILD_COST_WOOD: Record<BuildKind, number> = {
  foundation: 60,
  wall: 40,
  doorway: 40,
  roof: 40,
  stairs: 20,
};

/** HP по грейдам [wood, stone, iron, mvk]. */
export const BUILD_HP: Record<Exclude<BuildKind, 'stairs'>, number[]> = {
  foundation: [250, 500, 1000, 1750],
  wall: [200, 400, 750, 1200],
  doorway: [200, 400, 750, 1200],
  roof: [200, 400, 750, 1200],
};
export const STAIRS_HP = 200;

/** Стоимость улучшения: грейд → тип постройки → цена. */
export const UPGRADE_COST: Record<Exclude<BuildGrade, 'wood'>, Record<BuildKind, Cost>> = {
  stone: {
    foundation: { stone: 100 },
    wall: { stone: 80 },
    doorway: { stone: 80 },
    roof: { stone: 80 },
    stairs: { stone: 40 },
  },
  iron: {
    foundation: { iron_ingot: 30 },
    wall: { iron_ingot: 20 },
    doorway: { iron_ingot: 20 },
    roof: { iron_ingot: 20 },
    stairs: { iron_ingot: 10 },
  },
  mvk: {
    foundation: { mvk_ingot: 30 },
    wall: { mvk_ingot: 20 },
    doorway: { mvk_ingot: 20 },
    roof: { mvk_ingot: 20 },
    stairs: { mvk_ingot: 10 },
  },
};

export type DoorGrade = 'wood' | 'iron' | 'mvk';
export const DOOR_HP: Record<DoorGrade, number> = { wood: 200, iron: 500, mvk: 1000 };
export const DOOR_ITEM: Record<DoorGrade, ItemId> = {
  wood: 'door_wood',
  iron: 'door_iron',
  mvk: 'door_mvk',
};

export interface BuildPiece {
  id: EntityId;
  kind: BuildKind;
  gx: number;
  gz: number;
  level: number;
  rot: number;
  grade: BuildGrade;
  ownerId: EntityId;
  hp: number;
  maxHp: number;
}

export interface DoorState {
  id: EntityId;
  pieceId: EntityId;
  tier: DoorGrade;
  grade: DoorGrade;
  hp: number;
  maxHp: number;
  open: boolean;
  locked: boolean;
  ownerId: EntityId;
}

export interface DoorPublic {
  id: EntityId;
  pieceId: EntityId;
  tier: DoorGrade;
  hp: number;
  maxHp: number;
  open: boolean;
  locked: boolean;
}

export function toDoorPublic(d: DoorState): DoorPublic {
  return {
    id: d.id,
    pieceId: d.pieceId,
    tier: d.tier,
    hp: d.hp,
    maxHp: d.maxHp,
    open: d.open,
    locked: d.locked,
  };
}

export interface TcState {
  id: EntityId;
  ownerId: EntityId;
  pos: Vec3;
  gx: number;
  gz: number;
  level: number;
  authorized: EntityId[];
  slots: (ItemStack | null)[];
}

export interface StorageBoxState {
  id: EntityId;
  ownerId: EntityId;
  pos: Vec3;
  gx: number;
  gz: number;
  level: number;
  slots: (ItemStack | null)[];
}

// ───────────── Бой ─────────────
export type ArmorTier = 'none' | 'leather' | 'iron';
export type HitZone = 'head' | 'body';
export type WeaponId = 'melee' | 'bow' | 'revolver' | 'ak' | 'rifle' | 'launcher';

/** GUN_DAMAGE[weapon][tier] = [голова, тело]. */
export const GUN_DAMAGE: Record<'ak' | 'rifle', Record<ArmorTier, [number, number]>> = {
  ak: {
    none: [50, 35],
    leather: [40, 30],
    iron: [30, 20],
  },
  rifle: {
    none: [100, 65],
    leather: [75, 45],
    iron: [50, 35],
  },
};

export const BOW_DAMAGE = 50;
export const REVOLVER_DAMAGE = 35;
export const ARROW_GRAVITY = 9.8;
export const SPLINT_COOLDOWN = 30;

export const LAUNCHER = {
  RELOAD_TIME: 3,
  CHECK_TIME: 1,
} as const;

export const EXPLOSION = {
  BASE_DAMAGE: 250,
  SPLASH_RADIUS: 3.8,
  LINEAR_FALLOFF: true,
  REQUIRE_LINE_OF_SIGHT: true,
} as const;

export const BOT = {
  COUNT: 10,
  SPEED: 3.6,
  AGGRO_MIN: 10,
  AGGRO_MAX: 15,
  LEASH: 30,
  MAX_HP: 100,
  BEACH_SPAWN_SHARE: 0.5,
} as const;

export const BOAR = {
  SPEED: 6.24,
  DAMAGE: 10,
  ATTACK_INTERVAL: 2,
  MAX_HP: 60,
  CARCASS_CLOTH: 20,
  CARCASS_LEATHER: 30,
  CARCASS_TTL: 300,
} as const;

export interface DamageSource {
  kind: 'player' | 'bot' | 'boar' | 'explosion';
  id: EntityId;
}

export interface DamageEvent {
  kind: 'player' | 'bot' | 'boar';
  id: EntityId;
  amount: number;
  source: DamageSource;
  zone?: HitZone;
  weapon?: WeaponId;
}

export interface Projectile {
  id: EntityId;
  kind: 'arrow' | 'rocket';
  pos: Vec3;
  vel: Vec3;
  ownerId: EntityId;
  ttl: number;
}

/** armor: { head, body } (id предметов); ключи helmet/chest тоже понимаются для совместимости. */
export function armorTierForZone(
  armor: Partial<Record<string, string | null>> | null | undefined,
  zone: HitZone,
): ArmorTier {
  if (!armor) return 'none';
  const id = zone === 'head' ? (armor.head ?? armor.helmet) : (armor.body ?? armor.chest);
  if (!id) return 'none';
  if (id.startsWith('iron')) return 'iron';
  if (id.startsWith('leather')) return 'leather';
  return 'none';
}

// ───────────── Сущности ─────────────
export type BotMode = 'idle' | 'wander' | 'chase' | 'attack' | 'return' | 'loot';

export interface BotState {
  mode: BotMode;
  targetId: EntityId | null;
  home: Vec2;
  timer: number;
  aggro: number;
}

export interface BotEntity {
  id: EntityId;
  name: string;
  pos: Vec3;
  yaw: number;
  hp: number;
  alive: boolean;
  armor: Record<ArmorSlot, ItemId | null>;
  inventory: Inventory;
  state: BotState;
  respawnIn?: number;
}

export interface BoarEntity {
  id: EntityId;
  pos: Vec3;
  yaw: number;
  hp: number;
  alive: boolean;
  home: Vec2;
  targetId: EntityId | null;
  attackCd: number;
  respawnIn?: number;
}

export interface Carcass {
  id: EntityId;
  pos: Vec3;
  clothLeft: number;
  leatherLeft: number;
  ttl: number;
}

// ───────────── Чат и админ-команды ─────────────
export type AdminCommand = 'admin' | 'tp' | 'tphere' | 'give' | 'fly';

export interface ChatMessage {
  id: EntityId;
  from: string;
  text: string;
  time: number;
}

/** Строки, начинающиеся с "/", — команды: не попадают в общий чат и историю. */
export function isCommandLine(text: string): boolean {
  return text.trim().startsWith('/');
}

// ───────────── Сеть / мир ─────────────
export interface SlotRef {
  area: 'hotbar' | 'backpack' | 'armor' | 'tc' | 'storage' | 'furnace' | 'bag';
  index: number;
  containerId?: EntityId;
}

export type ClientMsg =
  | { t: 'move'; x: number; y: number; z: number; yaw: number; pitch: number }
  | { t: 'attack' }
  | { t: 'select'; slot: number }
  | { t: 'swap'; from: SlotRef; to: SlotRef }
  | { t: 'place'; kind: BuildKind; gx: number; gz: number; level: number; rot: number }
  | { t: 'upgrade'; pieceId: EntityId; grade: BuildGrade }
  | { t: 'door'; doorId: EntityId; action: 'open' | 'close' | 'lock' | 'unlock' | 'remove' }
  | { t: 'chat'; text: string };

export type ServerMsg =
  | { t: 'snapshot'; snap: WorldSnapshot }
  | { t: 'chat'; msg: ChatMessage }
  | { t: 'toast'; text: string }
  | { t: 'dead' }
  | { t: 'respawn'; pos: Vec3 };

export interface WorldState {
  time: number;
  players: PlayerState[];
  bots: BotEntity[];
  boars: BoarEntity[];
  carcasses: Carcass[];
  nodes: ResourceNode[];
  pieces: BuildPiece[];
  doors: DoorState[];
  tcs: TcState[];
  furnaces: FurnaceState[];
  storages: StorageBoxState[];
  bags: LootBag[];
  barrels: Barrel[];
  crates: Crate[];
  pois: Poi[];
  roads: RoadSegment[];
  projectiles: Projectile[];
  nextId: number;
}

export interface WorldSnapshot {
  time: number;
  players: PlayerState[];
  bots: BotEntity[];
  boars: BoarEntity[];
  carcasses: Carcass[];
  pieces: BuildPiece[];
  doors: DoorPublic[];
  bags: LootBag[];
  nodes: { id: EntityId; alive: boolean }[];
}

// ───────────── Сутки ─────────────
export function dayPhaseAt(t: number): {
  phase: Phase;
  light: number;
  remaining: number;
} {
  const day = DAY_CYCLE.DAY_SECONDS;
  const cycle = day + DAY_CYCLE.NIGHT_SECONDS;
  const fade = 40;
  const u = ((t % cycle) + cycle) % cycle;
  const sm = (a: number, b: number, x: number): number => {
    const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };
  const isDay = u < day;
  const f = isDay ? sm(0, fade, u) * (1 - sm(day - fade, day, u)) : 0;
  const night = DAY_CYCLE.NIGHT_LIGHT_FACTOR;
  return {
    phase: isDay ? 'day' : 'night',
    light: night + (1 - night) * f,
    remaining: isDay ? day - u : cycle - u,
  };
}
