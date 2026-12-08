// Rules and data used by both the server (authoritative) and the client (prediction, drawing).

export const TICK_MS = 50;
export const SERVER_PORT = 2567;

// Fixed isometric camera. Background art must be painted from this same angle.
export const ISO_YAW = Math.PI / 4;
export const ISO_PITCH = Math.PI / 6; // 30 degrees: the classic 2:1 "isometric" look

export const PLAYER_RADIUS = 0.3;

// ---------- maps ----------

export type MapId = 'bangkok' | 'gate_e';
export type MobKind = 'goblin' | 'goblin_boss';

export interface MapDef {
  id: MapId;
  nameTh: string;
  safe: boolean; // no monsters, HP regenerates
  maxClients: number; // players per channel; a new channel opens when full
  rows: string[];
  w: number;
  h: number;
  spawn: { x: number; z: number };
  portals: { x: number; z: number; to: MapId }[];
  mobSpawns: { x: number; z: number; kind: MobKind }[];
}

// Legend: # wall  . floor  S player spawn  G portal into Gate E  X portal back to the city
//         g goblin spawn  B boss spawn.   One character = one world unit.
const BANGKOK = `
################################
#..............................#
#..####..####......####..####..#
#..####..####......####..####..#
#..####..####......####..####..#
#..............................#
#..............................#
#..####........GG........####..#
#..####........GG........####..#
#..####..................####..#
#..............................#
#..............S...............#
#..............................#
#..####..####......####..####..#
#..####..####......####..####..#
#..####..####......####..####..#
#..............................#
#..............................#
#..............................#
################################`;

const GATE_E = `
################################
#S.....#.......................#
#......#....g.......g..........#
#......#................####...#
#..X...#...####.........####...#
#......#...####....g...........#
#..............................#
#..............................#
####..######.......#####..######
#..........#.......#...........#
#....g.....#...g...#.....g.....#
#..........#.......#...........#
#..........................g...#
#....g.........................#
#..........#.......#...........#
#..........#...g...#.....B.....#
#..........#.......#...........#
#....g.....#.......#.......g...#
#..........#.......#...........#
################################`;

function parseMap(id: MapId, nameTh: string, safe: boolean, maxClients: number, text: string): MapDef {
  const rows = text.trim().split('\n');
  const w = rows[0].length;
  const map: MapDef = { id, nameTh, safe, maxClients, rows, w, h: rows.length, spawn: { x: 1.5, z: 1.5 }, portals: [], mobSpawns: [] };
  rows.forEach((row, z) => {
    if (row.length !== w) throw new Error(`map ${id}: row ${z} has ${row.length} columns, expected ${w}`);
    [...row].forEach((c, x) => {
      const at = { x: x + 0.5, z: z + 0.5 };
      if (c === 'S') map.spawn = at;
      else if (c === 'G') map.portals.push({ ...at, to: 'gate_e' });
      else if (c === 'X') map.portals.push({ ...at, to: 'bangkok' });
      else if (c === 'g') map.mobSpawns.push({ ...at, kind: 'goblin' });
      else if (c === 'B') map.mobSpawns.push({ ...at, kind: 'goblin_boss' });
    });
  });
  return map;
}

export const MAPS: Record<MapId, MapDef> = {
  bangkok: parseMap('bangkok', 'กรุงเทพฯ', true, 300, BANGKOK),
  gate_e: parseMap('gate_e', 'Gate แรงก์ E', false, 100, GATE_E),
};

export function isSolid(map: MapDef, x: number, z: number): boolean {
  const row = map.rows[Math.floor(z)];
  return !row || (row[Math.floor(x)] ?? '#') === '#';
}

function fits(map: MapDef, x: number, z: number, r: number): boolean {
  return !isSolid(map, x - r, z - r) && !isSolid(map, x + r, z - r) && !isSolid(map, x - r, z + r) && !isSolid(map, x + r, z + r);
}

/** Moves `p` by (dx,dz), sliding along walls. Each axis is tried on its own. */
export function moveStep(map: MapDef, p: { x: number; z: number }, dx: number, dz: number, r = PLAYER_RADIUS): void {
  if (fits(map, p.x + dx, p.z, r)) p.x += dx;
  if (fits(map, p.x, p.z + dz, r)) p.z += dz;
}

// ---------- character ----------

export const STAT_KEYS = ['str', 'agi', 'vit', 'int', 'per'] as const;
export type StatKey = (typeof STAT_KEYS)[number];
export type Stats = Record<StatKey, number>;

export interface Character {
  name: string;
  level: number;
  exp: number;
  points: number; // unspent stat points
  rank: string;
  stats: Stats;
}

export const POINTS_PER_LEVEL = 3;

export function newCharacter(name: string): Character {
  return { name, level: 1, exp: 0, points: 0, rank: 'E', stats: { str: 5, agi: 5, vit: 5, int: 5, per: 5 } };
}

export const expToNext = (level: number) => Math.round(50 * Math.pow(level, 1.5));
export const maxHpOf = (c: Character) => 100 + c.stats.vit * 20 + c.level * 10;
export const attackOf = (c: Character) => 10 + c.stats.str * 2;
export const skillDamageOf = (c: Character) => 20 + c.stats.int * 4;
export const speedOf = (c: Character) => 4 + Math.min(c.stats.agi, 50) * 0.02;
export const attackCooldownOf = (c: Character) => Math.max(0.4, 1 - c.stats.agi * 0.01);
export const critChanceOf = (c: Character) => Math.min(0.5, c.stats.per * 0.01);

export const ATTACK_RANGE = 1.7;
/** The one starter skill: a ground-targeted blast that lands after a short delay. */
export const SKILL = { name: 'Shadow Burst', range: 7, radius: 2.5, delayMs: 500, cooldownMs: 4000 };

// ---------- monsters ----------

export interface MobDef {
  name: string;
  hp: number;
  atk: number;
  exp: number;
  speed: number;
  aggro: number; // distance at which it notices a player
  respawnMs: number;
  height: number; // model is scaled to this height
  slam?: { radius: number; delayMs: number; everyMs: number }; // telegraphed area attack
}

export const MOBS: Record<MobKind, MobDef> = {
  goblin: { name: 'Goblin', hp: 60, atk: 8, exp: 20, speed: 2.6, aggro: 6, respawnMs: 8000, height: 1.2 },
  goblin_boss: {
    name: 'Goblin Chief', hp: 900, atk: 22, exp: 400, speed: 2.2, aggro: 8, respawnMs: 60000, height: 2.6,
    slam: { radius: 3, delayMs: 1200, everyMs: 6000 },
  },
};
export const MOB_ATTACK_RANGE = 1.4;
export const MOB_ATTACK_COOLDOWN = 1.5;
export const PLAYER_HEIGHT = 1.8;

// ---------- messages ----------

export interface MeMessage {
  char: Character;
  guest: boolean; // not yet bound to a username
  expNext: number;
  speed: number;
}
/** `by` is set for a melee swing, so clients can play the attacker's swing. */
export interface HitMessage { id: string; dmg: number; crit?: boolean; by?: string }
export interface AoeMessage { x: number; z: number; r: number; ms: number; hostile: boolean; by: string }
export interface ChatMessage { name: string; text: string; world: boolean }
export interface TravelMessage { map: MapId; dead?: boolean }
