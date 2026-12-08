// Where real art plugs in. Until a file exists the game draws simple shapes instead.
import type { MapId } from '../../shared/src/index.ts';

/** Drop .glb files at these paths (client/public/models/). Each is scaled to its in-game height automatically. */
export const MODEL_URLS = {
  player: '/models/player.glb',
  goblin: '/models/goblin.glb',
  goblin_boss: '/models/goblin_boss.glb',
  wooden_sword: '/models/wooden_sword.glb',
};

export interface MapArt {
  /** Picture of the whole map painted from the game's camera angle (see docs/ASSETS.md). */
  background: string;
  /** Picture pixels per world unit on screen = width of one floor-tile diamond in the picture / 1.4142. */
  pixelsPerUnit: number;
  /** Pixel in the picture where the map's top corner (tile 0,0) sits. */
  originX: number;
  originY: number;
  /** Cut-outs that characters can walk behind (pillars, trees, roofs). x,z = where the object touches the floor. */
  occluders?: { image: string; x: number; z: number }[];
  /** Height of the painted walls in world units, so characters are hidden behind them. Default 1.4 (the layout guides). */
  wallHeight?: number;
}

export const MAP_ART: Partial<Record<MapId, MapArt>> = {
  gate_e: { background: '/maps/gate_e.webp', pixelsPerUnit: 67.78, originX: 992.4, originY: 117 },
  // bangkok: { background: '/maps/bangkok.webp', pixelsPerUnit: 64, originX: 1448, originY: 40 },
};
