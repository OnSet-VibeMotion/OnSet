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
  const heroSpan = Math.hypot(bx - ax, bz - az);

  // 9:16 竖屏双人特写需按角色间距拉足景深与横向居中，确保两张脸中心均稳居水平安全画幅内。
  const closeupFov = portrait ? 40 : 28;
  const closeupDist = portrait ? Math.max(9.6, heroSpan * 3.45) : 4.4;
  const closeupOffsetX = portrait ? 0.45 : 1.4;

  const establishingCam = {
    id: 'establishing',
    priority: 10,
    position: [cx + 10.6 * pull, cy + 6.4 * pull, cz + 13.8 * pull],
    target: [cx, cy + (portrait ? 0.2 : 0.75), cz - 0.6],
    fov: portrait ? 42 : 34,
  };
  const establishingAltCam = {
    id: 'establishing-alt',
    priority: 6,
    position: [cx - 9.8 * pull, cy + 6.2 * pull, cz + 13.2 * pull],
    target: [cx, cy + (portrait ? 0.2 : 0.75), cz - 0.6],
    fov: portrait ? 42 : 34,
  };
  const closeupCam = {
    id: 'closeup-hero',
    priority: 10,
    position: [midX + closeupOffsetX, midY + (portrait ? 0.6 : 0.45), midZ + closeupDist],
    target: [midX, midY + (portrait ? -0.05 : 0.1), midZ],
    fov: closeupFov,
  };
  const otsACam = {
    id: 'ots-a',
    priority: 7,
    position: [ax - 1.9 * pull, ay + 0.55, az + 2.4 * pull],
    target: [bx, by + 0.15, bz],
    fov: portrait ? 38 : 30,
  };
  const otsBCam = {
    id: 'ots-b',
    priority: 6,
    position: [bx + 1.9 * pull, by + 0.55, bz + 2.4 * pull],
    target: [ax, ay + 0.15, az],
    fov: portrait ? 38 : 30,
  };

  return {
    cameras: [establishingCam, establishingAltCam, closeupCam, otsACam, otsBCam],
    clearShots: [
      {
        id: 'shot-establishing',
        priority: 10,
        active: true,
        target: [midX, midY, midZ],
        cameras: [establishingCam, establishingAltCam],
      },
      {
        id: 'shot-closeup',
        priority: 5,
        active: false,
        target: [midX, midY, midZ],
        cameras: [closeupCam, otsACam, otsBCam],
      },
    ],
    clearShotCandidates: ['establishing', 'establishing-alt', 'closeup-hero', 'ots-a', 'ots-b'],
  };
}
