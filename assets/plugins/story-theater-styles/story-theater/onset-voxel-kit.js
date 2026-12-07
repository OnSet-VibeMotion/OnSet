/**
 * onset-voxel-kit.js — OnSet 方块体素剧场（voxel-theater-3d）统一离线运行库（纯 ESM）。
 *
 * 汇总 16×16 程序化体素图集、6 关节方块角色生成器与 10 种确定性动作库、
 * 面剔除 + 软体素 AO 场景拼装器、4 套剧场时段光影，以及与片场 Shared Stage / ClearShot
 * （vendor/klipp/cutscene-director.js）的原生机位编排辅助函数。
 */
export {
  BLOCK_DEFS,
  BLOCK_IDS,
  TILE_SIZE,
  createPixelTexture,
  createSeededRng,
  createVoxelAtlas,
  generateBlockTilePixels,
  hash2d,
  hexToRgb,
  mixRgb,
  shadeRgb,
} from './voxel-textures.js';
export {
  CHARACTER_ACTIONS,
  HELD_ITEMS,
  SKIN_SIZE,
  VOXEL_PX,
  createVoxelCharacter,
  generateCharacterSkinPixels,
  poseCharacter,
} from './voxel-character.js';
export {
  ATMOSPHERE_CONFIGS,
  STAGE_PRESETS,
  THEATER_ATMOSPHERES,
  applyAtmosphere,
  buildStagePreset,
  buildVoxelGeometryData,
  buildVoxelMesh,
  createVoxelWorld,
} from './voxel-world.js';

/**
 * 为双人/单人方块剧场生成一套电影感虚拟机位配置（建置全景 / 角色特写 / 过肩正反打），
 * 可直接交给 vendor/klipp/cutscene-director.js 的 createCutsceneDirector。
 */
export function buildTheaterCameraRig({
  center = [0, 1.4, 0],
  heroA = [-1.4, 1.4, 1.5],
  heroB = [1.4, 1.4, 1.5],
  portrait = false,
} = {}) {
  const pull = portrait ? 1.38 : 1.0;
  const [cx, cy, cz] = center;
  const [ax, ay, az] = heroA;
  const [bx, by, bz] = heroB;
  const midX = (ax + bx) * 0.5;
  const midY = (ay + by) * 0.5;
  const midZ = (az + bz) * 0.5;

  return {
    cameras: [
      {
        id: 'establishing',
        priority: 10,
        position: [cx + 10.6 * pull, cy + 6.4 * pull, cz + 13.8 * pull],
        target: [cx, cy + (portrait ? 0.2 : 0.75), cz - 0.6],
        fov: portrait ? 42 : 34,
      },
      {
        id: 'ots-a',
        priority: 5,
        position: [ax - 1.9 * pull, ay + 0.55, az + 2.4 * pull],
        target: [bx, by + 0.15, bz],
        fov: portrait ? 38 : 30,
      },
      {
        id: 'ots-b',
        priority: 5,
        position: [bx + 1.9 * pull, by + 0.55, bz + 2.4 * pull],
        target: [ax, ay + 0.15, az],
        fov: portrait ? 38 : 30,
      },
      {
        id: 'closeup-hero',
        priority: 5,
        position: [midX + 1.4 * pull, midY + 0.45, midZ + 4.4 * pull],
        target: [midX, midY + 0.1, midZ],
        fov: portrait ? 36 : 28,
      },
    ],
    clearShotCandidates: ['establishing', 'closeup-hero', 'ots-a', 'ots-b'],
  };
}
