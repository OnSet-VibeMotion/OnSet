/**
 * Pure-TypeScript CAD-to-Stage bridge planner connecting deterministic `sculta` GLB exports
 * to OnSet's `Three.js Cinema PBR` stage or `Blender Cycles` (Mode A/B) bridge.
 *
 * Design inspiration: `wrong-nebula/sculta` (MIT License as of v0.6.0, 2026-12-28).
 * Zero upstream source code is copied.
 */
import path from 'node:path';
import { formatG } from '../gofmt';
import { scultaInstallHint } from './sculta-bridge';
import type {
  CadMaterialSlotBinding,
  CadStageDomain,
  CadStageRequest,
  CadStageTarget,
  CadToStagePlan,
  CadUnits,
} from './types';

type ClassifiedDomain = Exclude<CadStageDomain, 'general'>;
const kw = (csv: string): readonly string[] => csv.split(',');
const slot = (s: string, role: string, threejsPreset: string, blenderMaterial: string): CadMaterialSlotBinding => ({
  slot: s,
  role,
  threejsPreset,
  blenderMaterial,
});

const DOMAIN_ORDER: readonly ClassifiedDomain[] = [
  'cutaway',
  'mechanical',
  'scientific',
  'architectural',
  'product',
  'organic',
];

const DOMAIN_KEYWORDS: Readonly<Record<ClassifiedDomain, readonly string[]>> = {
  cutaway: kw(
    'cutaway,cross-section,cross section,exploded,section view,internal,剖面,剖视,爆炸图,拆解,内部结构,透视结构',
  ),
  mechanical: kw(
    'gear,piston,valve,shaft,bearing,turbine,crank,spring,engine,bolt,bracket,enclosure,chassis,cnc,cad,b-rep,brep,assembly,齿轮,活塞,阀门,轴承,涡轮,机械,零件,螺栓,外壳,装配,夹具',
  ),
  scientific: kw(
    'optics,lens,prism,laser,sensor,reactor,spectrometer,centrifuge,circuit,pcb,satellite,probe,instrument,光学,透镜,激光,传感器,反应堆,卫星,仪表,实验装置,科学',
  ),
  architectural: kw('building,bridge,facade,tower,pavilion,floorplan,stairs,column,建筑,桥梁,立面,展厅,楼梯,结构柱'),
  product: kw(
    'watch,camera,headphone,speaker,bottle,packaging,phone,laptop,keyboard,手表,相机,耳机,音箱,包装,瓶身,产品',
  ),
  organic: kw(
    'character,human,face,hand,animal,creature,cloth,fabric,hair,tree,foliage,flower,人物,角色,动物,布料,头发,树,植物,角色动画,有机',
  ),
};

const PRECISION_DOMAINS: ReadonlySet<CadStageDomain> = new Set([
  'mechanical',
  'cutaway',
  'scientific',
  'architectural',
  'product',
]);
const UNIT_SCALES: Readonly<Record<CadUnits, number>> = { mm: 0.001, cm: 0.01, m: 1 };

const SLOT_DEFS: Readonly<Record<CadStageDomain, readonly CadMaterialSlotBinding[]>> = {
  cutaway: [
    slot('outer_shell', 'Sectioned housing shell', 'matte-ceramic', 'CutawayMatteShell'),
    slot('internal_core', 'Precision internal mechanism', 'brushed-metal', 'MachinedSteelCore'),
    slot('section_glass', 'Transparent cutaway window', 'frosted-glass', 'FrostedSectionGlass'),
    slot('highlight_band', 'Cut-plane rim accent', 'emissive-accent', 'CutPlaneEmissiveAccent'),
  ],
  mechanical: [
    slot('housing', 'Machined structural body', 'anodized-aluminum', 'AnodizedHousing'),
    slot('moving_parts', 'Shafts, gears, bearings', 'brushed-metal', 'BrushedSteelMoving'),
    slot('accent_indicator', 'Alignment markers and callout bands', 'emissive-accent', 'IndicatorAccent'),
  ],
  scientific: [
    slot('frame', 'Optical bench and chassis', 'anodized-aluminum', 'OpticalBenchAluminum'),
    slot('optics', 'Lenses and containment chambers', 'frosted-glass', 'OpticalGlass'),
    slot('precision_core', 'Active hardware assembly', 'brushed-metal', 'PrecisionCoreMetal'),
    slot('telemetry_accent', 'Laser/beam or signal indicator', 'emissive-accent', 'SignalEmissive'),
  ],
  architectural: [
    slot('structure', 'Primary concrete/masonry mass', 'concrete', 'ArchitecturalConcrete'),
    slot('glazing', 'Facade glazing panels', 'frosted-glass', 'FacadeGlass'),
    slot('trim', 'Mullions and metallic ribs', 'anodized-aluminum', 'ArchitecturalAluminum'),
  ],
  product: [
    slot('chassis', 'Primary hero enclosure', 'anodized-aluminum', 'ProductAnodizedBody'),
    slot('grip_or_matte', 'Soft-touch or ceramic inlay', 'matte-ceramic', 'ProductMatteInlay'),
    slot('accent', 'Status ring or chamfer highlight', 'emissive-accent', 'ProductAccent'),
  ],
  organic: [
    slot('primary', 'Primary surface', 'matte-ceramic', 'PrimarySurface'),
    slot('secondary', 'Secondary trim or support', 'fabric', 'SecondarySurface'),
  ],
  general: [
    slot('primary', 'Primary surface', 'matte-ceramic', 'PrimarySurface'),
    slot('secondary', 'Secondary trim or support', 'warm-wood', 'SecondarySurface'),
  ],
};

/** Classify a CAD stage request into a concrete engineering/visual domain. */
export function classifyCadDomain(req: CadStageRequest): CadStageDomain {
  if (req.domain) return req.domain;
  if (req.cutaway) return 'cutaway';
  if (req.precisionMechanical) return 'mechanical';
  if (req.organic) return 'organic';
  const text = `${req.subject} ${req.materialHint ?? ''}`.toLowerCase();
  let bestDomain: CadStageDomain = 'general';
  let bestScore = 0;
  for (const domain of DOMAIN_ORDER) {
    const score = DOMAIN_KEYWORDS[domain].reduce((acc, term) => acc + (text.includes(term) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      bestDomain = domain;
    }
  }
  return bestDomain;
}

/** Material slot bindings aligned to OnSet's `assets/runtime/stage/pbr-materials.js` presets. */
export function defaultMaterialSlots(domain: CadStageDomain): CadMaterialSlotBinding[] {
  return SLOT_DEFS[domain].map((item) => ({ ...item }));
}

function chooseLightingPreset(domain: CadStageDomain, target: CadStageTarget): string {
  if (target === 'blender_cycles') return domain === 'product' || domain === 'mechanical' ? 'product' : 'final';
  if (domain === 'product') return 'dramatic-rim';
  if (domain === 'architectural') return 'museum-gallery';
  return 'studio-softbox';
}

function buildThreeJsSnippet(glbRef: string, scale: number, preset: string, slots: CadMaterialSlotBinding[]): string {
  const slotMap = slots.map((s) => `  ${JSON.stringify(s.slot)}: ${JSON.stringify(s.threejsPreset)},`).join('\n');
  return [
    `import * as THREE from 'three';`,
    `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';`,
    `import { createCinemaStage } from './vendor/stage/cinema-renderer.js';`,
    `import { createPBRMaterial, enforceScenePBR } from './vendor/stage/pbr-materials.js';`,
    `const SLOT_PRESETS = {\n${slotMap}\n};`,
    `export function mountCadAsset(renderer, scene, camera) {`,
    `  const stage = createCinemaStage({ renderer, scene, camera, preset: ${JSON.stringify(preset)}, enforcePBR: false });`,
    `  new GLTFLoader().load(${JSON.stringify(glbRef)}, ({ scene: asset }) => {`,
    `    asset.scale.setScalar(${formatG(scale)});`,
    `    asset.traverse((n) => {`,
    `      if (!n.isMesh) return;`,
    `      n.castShadow = n.receiveShadow = true;`,
    `      const p = SLOT_PRESETS[n.material?.name];`,
    `      if (p) n.material = createPBRMaterial(p);`,
    `    });`,
    `    scene.add(asset); enforceScenePBR(scene); stage.prepareScene();`,
    `  });`,
    `  return stage;`,
    `}`,
  ].join('\n');
}

function buildBlenderCyclesSnippet(
  glbRef: string,
  scale: number,
  preset: string,
  slots: CadMaterialSlotBinding[],
): string {
  const comments = slots.map((s) => `#   slot "${s.slot}" -> ${s.blenderMaterial} (${s.role})`).join('\n');
  return [
    `# OnSet Blender Cycles Mode A/B Bridge for Sculta watertight GLB`,
    `import bpy`,
    `bpy.ops.import_scene.gltf(filepath=${JSON.stringify(glbRef)})`,
    `for obj in bpy.context.selected_objects: obj.scale = (${formatG(scale)}, ${formatG(scale)}, ${formatG(scale)})`,
    `bpy.context.scene.render.engine = 'CYCLES'`,
    comments,
    `# Render via OnSet bridge: onset blender render --blend <scene.blend> --out <frames> --engine CYCLES --preset ${preset}`,
  ].join('\n');
}

/** Plan how a deterministic B-rep CAD asset connects into OnSet's rendering stages. */
export function planCadToStage(req: CadStageRequest): CadToStagePlan {
  const detectedDomain = classifyCadDomain(req);
  const precision = req.precisionMechanical === true || req.cutaway === true || PRECISION_DOMAINS.has(detectedDomain);
  const organicOnly = detectedDomain === 'organic' && !req.precisionMechanical && !req.cutaway;
  const scultaAvailable = req.scultaAvailable ?? true;
  const blenderAvailable = req.blenderAvailable ?? false;

  let recommendedSource: CadToStagePlan['recommendedSource'];
  let fallbackUsed = false;
  const notes: string[] = [];
  const fallbackInstructions: string[] = [];

  if (organicOnly) {
    recommendedSource = blenderAvailable ? 'blender_procedural' : 'threejs_procedural';
    notes.push('当前主题偏有机曲面/角色类，优先使用 Blender 雕刻绑定或 Three.js 程序化网格，而非 B-rep CAD。');
  } else if (scultaAvailable) {
    recommendedSource = 'sculta_glb';
    notes.push(
      `检测到高精度${detectedDomain === 'cutaway' ? '剖面/拆解' : '机械/工程'}主题，推荐以 sculta 确定性 B-rep 水密 GLB 作为几何真相源。`,
    );
  } else {
    fallbackUsed = true;
    recommendedSource = blenderAvailable ? 'blender_procedural' : 'threejs_procedural';
    fallbackInstructions.push(scultaInstallHint());
    fallbackInstructions.push(
      blenderAvailable
        ? '回退方案：使用 Blender 参数化建模（Mode A/B）生成几何并经 `onset blender export-glb` 导出。'
        : '回退方案：在 Three.js Cinema PBR 舞台内使用组合基础几何体（ExtrudeGeometry/LatheGeometry）占位，安装 sculta 后可无缝替换 GLB。',
    );
    notes.push('本地未检测到 sculta CLI，已生成带回退路径的舞台计划。');
  }

  const target: CadStageTarget =
    req.preferredTarget ??
    ((detectedDomain === 'product' || detectedDomain === 'architectural' || organicOnly) && blenderAvailable
      ? 'blender_cycles'
      : 'threejs_cinema_pbr');
  const sourceUnits: CadUnits = req.units ?? (precision ? 'mm' : 'm');
  const scale = UNIT_SCALES[sourceUnits];
  const materialSlots = defaultMaterialSlots(detectedDomain);
  const lightingPreset = chooseLightingPreset(detectedDomain, target);
  const glbPath = req.glbPath ?? null;
  const glbRef = glbPath ? (target === 'threejs_cinema_pbr' ? `./${path.basename(glbPath)}` : glbPath) : './model.glb';
  const stageModules =
    target === 'threejs_cinema_pbr'
      ? ['assets/runtime/stage/cinema-renderer.js', 'assets/runtime/stage/pbr-materials.js']
      : ['packages/engine/src/blender/bridge.ts', 'blender_cycles_mode_ab'];

  notes.push(
    target === 'threejs_cinema_pbr'
      ? '目标舞台：Three.js Cinema PBR（确定性离线 WebGL，绑定 pbr-materials.js 预设）。'
      : '目标舞台：Blender Cycles（Mode A/B 离线光线追踪桥接，适配写实产品与建筑镜面反射）。',
  );

  return {
    schema_version: 1,
    kind: 'onset-cad-to-stage-plan',
    subject: req.subject,
    detectedDomain,
    recommendedSource,
    target,
    fallbackUsed,
    glbPath,
    stepPath: req.stepPath ?? null,
    previewPath: req.previewPath ?? null,
    stageModules,
    transform: {
      scale,
      position: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      upAxis: target === 'threejs_cinema_pbr' ? 'Y' : 'Z',
      sourceUnits,
    },
    materialSlots,
    lightingPreset,
    notes,
    fallbackInstructions,
    snippet:
      target === 'threejs_cinema_pbr'
        ? buildThreeJsSnippet(glbRef, scale, lightingPreset, materialSlots)
        : buildBlenderCyclesSnippet(glbRef, scale, lightingPreset, materialSlots),
  };
}
