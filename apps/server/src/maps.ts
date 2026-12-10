/*
 * Map calibration for the radar.
 *
 * pos_x / pos_y / scale come from Valve's map overview data. CS2 overview
 * images are 1024x1024, so a world position maps to a normalized coordinate:
 *
 *   x = (world.x - pos_x) / scale / 1024
 *   y = (pos_y - world.y) / scale / 1024
 *
 * Bombsite centers are the overview bombsite volumes reduced to their center
 * point. Values cross-checked against drweissbrot/cs-hud (ISC); the numbers
 * themselves are map data shipped with the game.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface MapCalibration {
  posX: number;
  posY: number;
  scale: number;
  sites: { a: Vec3; b: Vec3 };
}

export interface RadarPoint {
  x: number;
  y: number;
}

const RADAR_SIZE = 1024;

export const MAP_CALIBRATION: Record<string, MapCalibration> = {
  de_ancient: {
    posX: -2953,
    posY: 2164,
    scale: 5,
    sites: {
      a: { x: -1406, y: 862, z: 68 },
      b: { x: 797, y: 62, z: 144 },
    },
  },
  de_anubis: {
    posX: -2796,
    posY: 3328,
    scale: 5.22,
    sites: {
      a: { x: 1238, y: 1960, z: -192.5 },
      b: { x: -1044, y: 692, z: -4 },
    },
  },
  de_cache: {
    posX: -2000,
    posY: 3250,
    scale: 5.5,
    sites: {
      a: { x: -239.5, y: 1754.5, z: 1703.5 },
      b: { x: -46.5, y: -1260, z: 1677 },
    },
  },
  de_dust2: {
    posX: -2476,
    posY: 3239,
    scale: 4.4,
    sites: {
      a: { x: 1112, y: 2480, z: 144 },
      b: { x: -1536, y: 2680, z: 48 },
    },
  },
  de_inferno: {
    posX: -2087,
    posY: 3870,
    scale: 4.9,
    sites: {
      a: { x: 1976, y: 434, z: 180 },
      b: { x: 368, y: 2776, z: 192 },
    },
  },
  de_mirage: {
    posX: -3230,
    posY: 1713,
    scale: 5,
    sites: {
      a: { x: -440, y: -2168, z: -168 },
      b: { x: -2048, y: 256, z: -151 },
    },
  },
  de_nuke: {
    posX: -3453,
    posY: 2887,
    scale: 7,
    sites: {
      a: { x: 688.5, y: -719, z: -367.5 },
      b: { x: 592, y: -1008, z: -748 },
    },
  },
  de_overpass: {
    posX: -4831,
    posY: 1781,
    scale: 5.2,
    sites: {
      a: { x: -2136, y: 662, z: 502 },
      b: { x: -1104, y: 64, z: 104 },
    },
  },
  de_train: {
    posX: -2308,
    posY: 2078,
    scale: 4.082077,
    sites: {
      a: { x: 567.96875, y: -17.5, z: -160.5 },
      b: { x: 52, y: -1279, z: -303 },
    },
  },
  de_vertigo: {
    posX: -3168,
    posY: 1762,
    scale: 4,
    sites: {
      a: { x: -293.5, y: -621, z: 11791.5 },
      b: { x: -2248, y: 797.5, z: 11758 },
    },
  },
};

export function calibrationFor(mapName: string): MapCalibration | undefined {
  return MAP_CALIBRATION[mapName];
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** World position to normalized (0..1) radar coordinates. */
export function radarPoint(
  calibration: MapCalibration,
  world: Vec3,
): RadarPoint {
  return {
    x: clamp01((world.x - calibration.posX) / calibration.scale / RADAR_SIZE),
    y: clamp01((calibration.posY - world.y) / calibration.scale / RADAR_SIZE),
  };
}

/**
 * CS forward yaw (0 = +X, 90 = +Y) to the rotation of a triangle that points
 * up at 0 degrees in SVG space, where y grows downward.
 */
export function radarAngle(forwardYaw: number): number {
  return ((90 - forwardYaw) % 360 + 360) % 360;
}

function distanceSq(a: Vec3, b: Vec3): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
}

/** Nearest bombsite to a planted bomb position. */
export function inferBombSite(
  calibration: MapCalibration,
  world: Vec3,
): 'A' | 'B' {
  return distanceSq(world, calibration.sites.a) <=
    distanceSq(world, calibration.sites.b)
    ? 'A'
    : 'B';
}
