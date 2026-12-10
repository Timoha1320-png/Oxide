// src/types.ts — чистая логика и типы (без THREE.Mesh)

// ───────────── Утилиты ─────────────
export interface Vec2 { x: number; z: number; }
export interface Vec3 { x: number; y: number; z: number; }
export type EntityId = number;

// ───────────── Мир ─────────────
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

export type Phase = 'day' | 'night';

export const COLORS = {
  WATER: 0x2a6fb5,
  BEACH: 0xf2e3a0,
  ROAD: 0xc68642,
} as const;

export type PoiKind = 'gas_station' | 'lumberjack';
export interface Poi {
  id: EntityId;
  kind: PoiKind;
  pos: Vec2;
  flatRadius: number;
  safeZone: boolean;
  hasRecycler: boolean;
}

export interface RoadSegment { a: Vec2; b: Vec2; width: number; }
export interface Barrel { id: EntityId; pos: Vec2; scrap: number; alive: boolean; }

export type CrateTier = 'normal' | 'red' | 'military';
export interface Crate {
  id: EntityId;
  tier: CrateTier;
  pos: Vec2;
  slots: (ItemStack | null)[];
  looted: boolean;
}

// ───────────── Предметы ─────────────
export type ItemId =

  | 'wood' | 'stone' | 'iron_ore' | 'sulfur_ore' | 'mvk_ore'
  | 'iron_ingot' | 'sulfur_ingot' | 'mvk_ingot'
  | 'coal' | 'gunpowder' | 'cloth' | 'leather' | 'scrap'
  | 'cobblestone' | 'stone_axe' | 'iron_axe' | 'iron_pickaxe'
  | 'bow' | 'arrow' | 'revolver' | 'rifle' | 'ak' | 'bullet'
  | 'rocket' | 'rocket_launcher'
  | 'building_plan' | 'hammer' | 'tc' | 'storage_box' | 'furnace' | 'workbench' | 'ladder'
  | 'door_wood' | 'door_iron' | 'door_mvk'
  | 'bandage' | 'splint'
  | 'leather_helmet' | 'leather_chest' | 'iron_helmet' | 'iron_chest';

export const STACK_SIZE: Record<ItemId, number> = {
  wood: 1000, stone: 1000, iron_ore: 1000, sulfur_ore: 1000, mvk_ore: 1000,
  iron_ingot: 1000, sulfur_ingot: 1000, mvk_ingot: 1000,
  coal: 1000, gunpowder: 1000, cloth: 1000, leather: 1000, scrap: 1000,
  cobblestone: 1, stone_axe: 1, iron_axe: 1, iron_pickaxe: 1,
  bow: 1, arrow: 64, revolver: 1, rifle: 1, ak: 1, bullet: 64,
  rocket: 5, rocket_launcher: 1,
  building_plan: 1, hammer: 1, tc: 1, storage_box: 1, furnace: 1, workbench: 1, ladder: 5,
  door_wood: 1, door_iron: 1, door_mvk: 1,
  bandage: 5, splint: 1,
  leather_helmet: 1, leather_chest: 1, iron_helmet: 1, iron_chest: 1,
};

export const HP_ITEMS: readonly ItemId[] = ['door_wood', 'door_iron', 'door_mvk'];

export interface ItemStack {
  id: ItemId;
  count: number;
  hp?: number;
}

export const ITEM_NAME_RU: Record<ItemId, string> = {
  wood: 'Дерево', stone: 'Камень', iron_ore: 'Сырое железо', sulfur_ore: 'Сырая сера', mvk_ore: 'Сырой МВК',
  iron_ingot: 'Плав. железо', sulfur_ingot: 'Плав. сера', mvk_ingot: 'Плав. МВК',
  coal: 'Уголь', gunpowder: 'Порох', cloth: 'Ткань', leather: 'Кожа', scrap: 'Скрап',
  cobblestone: 'Булыжник', stone_axe: 'Кам. топор', iron_axe: 'Жел. топор', iron_pickaxe: 'Жел. кирка',
  bow: 'Лук', arrow: 'Стрела', revolver: 'Револьвер', rifle: 'Винтовка', ak: 'Калаш', bullet: 'Патрон',
  rocket: 'Ракета', rocket_launcher: 'Ракетница',
  building_plan: 'План строительства', hammer: 'Киянка', tc: 'Шкаф TC', storage_box: 'Ящик хранения',
  furnace: 'Печка', workbench: 'Верстак', ladder: 'Лестница',
  door_wood: 'Дер. дверь', door_iron: 'Жел. дверь', door_mvk: 'МВК-дверь',
  bandage: 'Бинт', splint: 'Спалка',
  leather_helmet: 'Кож. шлем', leather_chest: 'Кож. нагрудник', iron_helmet: 'Жел. шлем', iron_chest: 'Жел. нагрудник',
};

// ───────────── Инвентарь ─────────────
export const INVENTORY = {
  HOTBAR_SLOTS: 6,
  BACKPACK_SLOTS: 10,
  ARMOR_SLOTS: 2,
  START_ITEMS: [{ id: 'cobblestone', count: 1 }] as ItemStack[],
} as const;

export type ArmorSlot = 'head' | 'body';
export type ArmorSlots = Record<ArmorSlot, ItemStack | null>;

export interface Inventory {
  hotbar: (ItemStack | null)[];
  backpack: (ItemStack | null)[];
  armor: ArmorSlots;
  selected: number;
}

export interface LootBag {
  id: EntityId;
  pos: Vec3;
  items: ItemStack[];
  ttl: number;
}

// ───────────── Игрок ─────────────
export const PLAYER = {
  WALK_SPEED: 5.4,
  SPRINT_SPEED: 10.8,
  MAX_HP: 100,
  KILL_HEAL: 10,
  RADIUS: 0.4,
  HEIGHT: 1.8,
} as const;

export interface PlayerState {
  id: EntityId;
  name: string;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  alive: boolean;
  sprinting: boolean;
  inventory: Inventory;
  learned: ItemId[];
  isAdmin: boolean;
  flying: boolean;
  splintCooldownUntil: number;
  attackCooldownUntil: number;
  gatherCooldownUntil: number;
  reloadUntil: number;
}

// ───────────── Ноды и добыча ─────────────
export type NodeKind = 'tree' | 'rock' | 'iron' | 'sulfur' | 'mvk' | 'cloth_bush';

export const NODE_HP: Record<NodeKind, number> = {
  tree: 120, rock: 50, iron: 60, sulfur: 50, mvk: 10, cloth_bush: 10,
};
export const NODE_SIZE_SCALE: Record<NodeKind, number> = {
  tree: 1, rock: 1, iron: 1, sulfur: 1, mvk: 1, cloth_bush: 1 / 3,
};
export const NODE_DROP: Record<NodeKind, ItemId> = {
  tree: 'wood', rock: 'stone', iron: 'iron_ore', sulfur: 'sulfur_ore', mvk: 'mvk_ore', cloth_bush: 'cloth',
};

export interface ResourceNode {
  id: EntityId;
  kind: NodeKind;
  pos: Vec2;
  hp: number;
  maxHp: number;
  alive: boolean;
}

export type GatherToolId = 'cobblestone' | 'stone_axe' | 'iron_axe' | 'iron_pickaxe';

export const GATHER_COOLDOWN: Record<GatherToolId, number> = {
  cobblestone: 3.4, stone_axe: 2.7, iron_axe: 2.0, iron_pickaxe: 2.0,
};

export const GATHER_YIELD: Record<GatherToolId, Partial<Record<NodeKind, number>>> = {
  cobblestone:  { tree: 6, rock: 10, iron: 6, sulfur: 5, mvk: 1, cloth_bush: 1 },
  stone_axe:    { tree: 6, rock: 10, iron: 6, sulfur: 5, mvk: 1, cloth_bush: 1 },
  iron_pickaxe: { rock: 15, iron: 15, sulfur: 10, mvk: 3 },
  iron_axe:     { tree: 12 },
};

// ───────────── Печка ─────────────
export const FURNACE = {
  RAW_SLOTS: 2,
  FUEL_SLOTS: 1,
  OUTPUT_SLOTS: 4,
  TOTAL_SLOTS: 7,
  SMELT_INTERVAL: 1,
  COST: { stone: 50 },
} as const;

export const SMELT_RECIPES: Partial<Record<ItemId, ItemId>> = {
  iron_ore: 'iron_ingot', sulfur_ore: 'sulfur_ingot', mvk_ore: 'mvk_ingot',
};

export interface FurnaceState {
  id: EntityId;
  pos: Vec3;
  raw: (ItemStack | null)[];
  fuel: (ItemStack | null)[];
  output: (ItemStack | null)[];
  smeltTimer: number;
  nextRawIndex: number;
  paused: boolean;
}

// ───────────── Крафт и изучение ─────────────
export type Cost = Partial<Record<ItemId, number>>;

export interface CraftRecipe {
  result: ItemId;
  resultCount: number;
  cost: Cost;
  needsWorkbench: boolean;
}

export const CRAFT_RECIPES: CraftRecipe[] = [
  { result: 'stone_axe',     resultCount: 1, cost: { wood: 60, stone: 30 }, needsWorkbench: false },
  { result: 'bow',           resultCount: 1, cost: { wood: 80 }, needsWorkbench: false },
  { result: 'arrow',         resultCount: 3, cost: { wood: 25, stone: 10 }, needsWorkbench: false },
  { result: 'gunpowder',     resultCount: 1, cost: { sulfur_ingot: 1, coal: 1 }, needsWorkbench: false },
  { result: 'building_plan', resultCount: 1, cost: { wood: 10 }, needsWorkbench: false },
  { result: 'hammer',        resultCount: 1, cost: { wood: 20 }, needsWorkbench: false },
  { result: 'tc',            resultCount: 1, cost: { wood: 100 }, needsWorkbench: false },
  { result: 'storage_box',   resultCount: 1, cost: { wood: 100 }, needsWorkbench: false },
  { result: 'furnace',       resultCount: 1, cost: { stone: 50 }, needsWorkbench: false },
  { result: 'workbench',     resultCount: 1, cost: { scrap: 50, wood: 100, iron_ingot: 50 }, needsWorkbench: false },
  { result: 'ladder',        resultCount: 1, cost: { wood: 20 }, needsWorkbench: false },
  { result: 'door_wood',     resultCount: 1, cost: { wood: 60 }, needsWorkbench: false },
  { result: 'bandage',       resultCount: 1, cost: { cloth: 10 }, needsWorkbench: false },
  { result: 'splint',        resultCount: 1, cost: { cloth: 10 }, needsWorkbench: false },
];

export const SPLINT_COOLDOWN = 30;

export interface LearnRecipe {
  item: ItemId;
  scrapCost: number;
  craftCost: Cost;
  craftCount: number;
}

export const LEARN_RECIPES: LearnRecipe[] = [
  { item: 'bullet',          scrapCost: 20,  craftCost: { gunpowder: 2, iron_ingot: 2 }, craftCount: 1 },
  { item: 'iron_axe',        scrapCost: 25,  craftCost: { iron_ingot: 30, wood: 30 }, craftCount: 1 },
  { item: 'iron_pickaxe',    scrapCost: 25,  craftCost: { iron_ingot: 30, wood: 30 }, craftCount: 1 },
  { item: 'leather_helmet',  scrapCost: 15,  craftCost: { cloth: 10, leather: 30 }, craftCount: 1 },
  { item: 'leather_chest',   scrapCost: 20,  craftCost: { cloth: 20, leather: 30 }, craftCount: 1 },
  { item: 'door_iron',       scrapCost: 40,  craftCost: { iron_ingot: 120 }, craftCount: 1 },
  { item: 'door_mvk',        scrapCost: 100, craftCost: { mvk_ingot: 30 }, craftCount: 1 },
  { item: 'revolver',        scrapCost: 50,  craftCost: { iron_ingot: 60, wood: 40 }, craftCount: 1 },
  { item: 'iron_helmet',     scrapCost: 60,  craftCost: { mvk_ingot: 10, iron_ingot: 40 }, craftCount: 1 },
  { item: 'iron_chest',      scrapCost: 75,  craftCost: { mvk_ingot: 10, iron_ingot: 60 }, craftCount: 1 },
  { item: 'rifle',           scrapCost: 125, craftCost: { mvk_ingot: 20, iron_ingot: 90 }, craftCount: 1 },
  { item: 'ak',              scrapCost: 150, craftCost: { mvk_ingot: 30, iron_ingot: 100 }, craftCount: 1 },
  { item: 'rocket',          scrapCost: 150, craftCost: { sulfur_ingot: 200 }, craftCount: 1 },
  { item: 'rocket_launcher', scrapCost: 200, craftCost: { iron_ingot: 120, mvk_ingot: 20 }, craftCount: 1 },
];

// ───────────── Стройка ─────────────
export const BUILD = {
GRID: 3,
HEIGHT: 3,
MAX_LEVEL: 4,
TC_RADIUS: 24,
TC_SLOTS: 10,
STORAGE_SLOTS: 10,
} as const;
export type BuildKind = 'foundation' | 'wall' | 'doorway' | 'roof' | 'stairs';
export type BuildGrade = 'wood' | 'stone' | 'iron' | 'mvk';
export const GRADE_ORDER: readonly BuildGrade[] = ['wood', 'stone', 'iron', 'mvk'];
export const BUILD_COST_WOOD: Record<BuildKind, number> = {
foundation: 60, wall: 40, doorway: 40, roof: 40, stairs: 20,
};
export const BUILD_HP: Record<Exclude<BuildKind, 'stairs'>, [number, number, number, number]> = {
foundation: [
250,
500,
1000,
1750,
],
wall: [
200,
400,
750,
1200,
],
doorway: [
200,
400,
750,
1200,
],
roof: [
200,
400,
750,
1200,
],
};
export const STAIRS_HP = 200;
export const UPGRADE_COST: Record<Exclude<BuildGrade, 'wood'>, Cost> = {
stone: { stone: 25 },
iron:  { iron_ingot: 30 },
mvk:   { mvk_ingot: 10 },
};
export type DoorGrade = 'wood' | 'iron' | 'mvk';
export const DOOR_HP: Record<DoorGrade, number> = { wood: 200, iron: 500, mvk: 1000 };
export const DOOR_ITEM: Record<DoorGrade, ItemId> = { wood: 'door_wood', iron: 'door_iron', mvk: 'door_mvk' };
export interface BuildPiece {
id: EntityId;
kind: BuildKind;
grade: BuildGrade;
gx: number;
gz: number;
level: number;
rot: 0 | 1 | 2 | 3;
hp: number;
maxHp: number;
ownerId: EntityId;
tcId: EntityId | null;
}
export interface DoorPublic {
id: EntityId;
pieceId: EntityId;
grade: DoorGrade;
hp: number;
maxHp: number;
open: boolean;
locked: boolean;
}
export interface DoorState extends DoorPublic {
lockCode: string | null;
authorized: EntityId[];
}
export interface TcState {
id: EntityId;
pos: Vec3;
ownerId: EntityId;
radius: number;
slots: (ItemStack | null)[];
authorized: EntityId[];
}
export interface StorageBoxState {
id: EntityId;
pos: Vec3;
slots: (ItemStack | null)[];
}
// ───────────── Бой ─────────────
export type ArmorTier = 'none' | 'leather' | 'iron';
export type HitZone = 'head' | 'body';
export type WeaponId = 'ak' | 'rifle' | 'revolver' | 'bow' | 'rocket_launcher';
export const GUN_DAMAGE: Record<'ak' | 'rifle', Record<ArmorTier, [number, number]>> = {
ak: {
none: [
50,
35,
],
leather: [
40,
30,
],
iron: [
30,
20,
],
},
rifle: {
none: [
100,
65,
],
leather: [
75,
45,
],
iron: [
50,
35,
],
},
};
export const BOW_DAMAGE = 50;
export const REVOLVER_DAMAGE = 35;
export const ARROW_GRAVITY = 9.8;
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
export type DamageSource =
| { kind: 'player'; id: EntityId }
| { kind: 'bot'; id: EntityId }
| { kind: 'boar'; id: EntityId }
| { kind: 'explosion'; id: EntityId }
| { kind: 'world' };
export interface DamageEvent {
targetKind: 'player' | 'bot' | 'boar' | 'build' | 'door';
targetId: EntityId;
amount: number;
zone?: HitZone;
source: DamageSource;
}
export interface Projectile {
id: EntityId;
kind: 'arrow' | 'rocket';
pos: Vec3;
vel: Vec3;
ownerId: EntityId;
ttl: number;
}
// ───────────── Боты и кабан ─────────────
export const BOT = {
COUNT: 10,
SPEED: 3.6,
AGGRO_MIN: 10,
AGGRO_MAX: 15,
LEASH: 30,
MAX_HP: 100,
BEACH_SPAWN_SHARE: 0.5,
} as const;
export type BotState = 'idle' | 'wander' | 'chase' | 'attack' | 'flee' | 'dead';
export interface BotEntity {
id: EntityId;
name: string;
pos: Vec3;
yaw: number;
hp: number;
state: BotState;
targetId: EntityId | null;
spawnPos: Vec2;
weapon: WeaponId | null;
armor: ArmorSlots;
inventory: ItemStack[];
level: number;
alive: boolean;
}
export const BOAR = {
SPEED: 6.24,
DAMAGE: 10,
ATTACK_INTERVAL: 2,
MAX_HP: 60,
CARCASS_CLOTH: 20,
CARCASS_LEATHER: 30,
CARCASS_TTL: 300,
} as const;
export interface BoarEntity {
id: EntityId;
pos: Vec3;
yaw: number;
hp: number;
alive: boolean;
targetId: EntityId | null;
attackTimer: number;
}
export interface Carcass {
id: EntityId;
pos: Vec3;
clothLeft: number;
leatherLeft: number;
ttl: number;
}
// ───────────── Чат и админка ─────────────
export const ADMIN_KEYS: readonly string[] = ['admin1', 'admin2'];
export type AdminCommand =
| { cmd: 'tp'; target: string }
| { cmd: 'tphere'; target: string }
| { cmd: 'give'; item: ItemId; count: number }
| { cmd: 'fly' };
export interface ChatMessage {
id: number;
author: string;
text: string;
time: number;
}
export function isCommandLine(text: string): boolean {
return text.startsWith('/');
}
// ───────────── Протокол клиент ↔ судья ─────────────
export type ClientMsg =
| { t: 'input'; seq: number; dx: number; dz: number; yaw: number; pitch: number; sprint: boolean; jump: boolean }
| { t: 'attack'; weapon: WeaponId | GatherToolId; targetId?: EntityId }
| { t: 'select'; slot: number }
| { t: 'move_item'; from: SlotRef; to: SlotRef; count?: number }
| { t: 'drop'; from: SlotRef; count?: number }
| { t: 'craft'; item: ItemId }
| { t: 'learn'; item: ItemId }
| { t: 'place'; kind: BuildKind | 'furnace' | 'tc' | 'storage_box' | 'workbench'; gx: number; gz: number; level: number; rot: number }
| { t: 'place_door'; pieceId: EntityId; from: SlotRef }
| { t: 'upgrade'; pieceId: EntityId; grade: Exclude<BuildGrade, 'wood'> }
| { t: 'door'; doorId: EntityId; action: 'open' | 'close' | 'lock' | 'unlock' | 'remove'; code?: string }
| { t: 'use'; item: ItemId }
| { t: 'chat'; text: string }
| { t: 'command'; text: string };
export type SlotRef =
| { area: 'hotbar' | 'backpack' | 'armor'; index: number }
| { area: 'container'; containerId: EntityId; index: number }
| { area: 'furnace'; furnaceId: EntityId; part: 'raw' | 'fuel' | 'output'; index: number }
| { area: 'carcass'; carcassId: EntityId; part: 'cloth' | 'leather' };
export type ServerMsg =
| { t: 'snapshot'; state: WorldSnapshot }
| { t: 'chat'; msg: ChatMessage }
| { t: 'system'; text: string }
| { t: 'kill'; killer: string; victim: string };
// ───────────── Мир / снимок ─────────────
export interface WorldState {
time: number;
phase: Phase;
pois: Poi[];
roads: RoadSegment[];
nodes: ResourceNode[];
barrels: Barrel[];
crates: Crate[];
bags: LootBag[];
carcasses: Carcass[];
furnaces: FurnaceState[];
pieces: BuildPiece[];
doors: DoorState[];
tcs: TcState[];
boxes: StorageBoxState[];
players: PlayerState[];
bots: BotEntity[];
boars: BoarEntity[];
projectiles: Projectile[];
nextId: EntityId;
}
export type WorldSnapshot = Omit<WorldState, 'doors'> & { doors: DoorPublic[] };
// ───────────── Хелперы ─────────────
export function dayPhaseAt(t: number): Phase {
const total = DAY_CYCLE.DAY_SECONDS + DAY_CYCLE.NIGHT_SECONDS;
const m = ((t % total) + total) % total;
return m < DAY_CYCLE.DAY_SECONDS ? 'day' : 'night';
}
export function isHpItem(id: ItemId): boolean {
return HP_ITEMS.includes(id);
}
export function canMerge(a: ItemStack, b: ItemStack): boolean {
return a.id === b.id && !isHpItem(a.id) && a.hp === undefined && b.hp === undefined;
}
export function armorTierForZone(armor: ArmorSlots, zone: HitZone): ArmorTier {
const item = armor[zone];
if (!item) return 'none';
if (item.id === 'iron_helmet' || item.id === 'iron_chest') return 'iron';
if (item.id === 'leather_helmet' || item.id === 'leather_chest') return 'leather';
return 'none';
}
export function toDoorPublic(d: DoorState): DoorPublic {
return {
id: d.id,
pieceId: d.pieceId,
grade: d.grade,
hp: d.hp,
maxHp: d.maxHp,
open: d.open,
locked: d.lockCode !== null,
};
}
