/**
 * Curated metadata catalog of high-value OnSet-compatible Blender extensions.
 * ZERO GPL source code is copied or bundled: entries carry only official URLs,
 * license notices, capability tags, and read-only install command hints.
 */
export interface CuratedBlenderExtension {
  id: string;
  name: string;
  matchIds: readonly string[];
  capabilities: readonly string[];
  license: string;
  licenseNotice: string;
  officialUrl: string;
  installCommand: string;
  summary: string;
  recommended: boolean;
}

const gpl = (lic = 'GPL-3.0-or-later') =>
  `Read-only runtime detection only (${lic}). OnSet bundles zero GPL code; install separately from the official source.`;

const ext = (
  id: string,
  name: string,
  matchIds: readonly string[],
  capabilities: readonly string[],
  license: string,
  officialUrl: string,
  installCommand: string,
  summary: string,
  recommended = true,
): CuratedBlenderExtension => ({
  id,
  name,
  matchIds,
  capabilities,
  license,
  licenseNotice: license === 'MIT' ? 'MIT-licensed external extension; install separately.' : gpl(license),
  officialUrl,
  installCommand,
  summary,
  recommended,
});

export const CuratedBlenderExtensions: readonly CuratedBlenderExtension[] = [
  ext(
    'vrm',
    'VRM Add-on for Blender',
    ['vrm', 'vrm_format', 'vrm_addon_for_blender', 'io_scene_vrm'],
    ['vrm-avatar', 'spring-bone', 'blendshape-visemes', 'humanoid-rig'],
    'MIT',
    'https://extensions.blender.org/add-ons/vrm-format/',
    'blender --command extension install vrm_format',
    'Import/export VRM 1.0 and 0.x humanoid avatars, BlendShape visemes, and SpringBone chains.',
  ),
  ext(
    'camera_shakify',
    'Camera Shakify',
    ['camera_shakify', 'camera-shakify'],
    ['handheld-camera', 'camera-shake', 'cinematography'],
    'GPL-3.0-or-later',
    'https://extensions.blender.org/add-ons/camera-shakify/',
    'blender --command extension install camera_shakify',
    'Non-destructive handheld camera motion presets for cinematic blocking.',
  ),
  ext(
    'commotion',
    'Commotion',
    ['commotion'],
    ['motion-graphics', 'offset-animation', 'shape-key-stagger'],
    'GPL-3.0-or-later',
    'https://extensions.blender.org/add-ons/commotion/',
    'blender --command extension install commotion',
    'Stagger and offset animation curves, keyframes, and shape keys for motion-graphics choreography.',
  ),
  ext(
    'molecular_nodes',
    'Molecular Nodes',
    ['molecular_nodes', 'molecularnodes', 'molecular-nodes'],
    ['molecular-viz', 'scientific-3d', 'geometry-nodes'],
    'GPL-3.0-or-later',
    'https://extensions.blender.org/add-ons/molecular-nodes/',
    'blender --command extension install molecular_nodes',
    'Geometry Nodes workflows for scientific structures and molecular visualization.',
  ),
  ext(
    'blosm',
    'Blosm',
    ['blosm', 'blender-osm', 'blender_osm'],
    ['gis-terrain', 'osm-city', 'architectural-context'],
    'GPL-3.0-or-later',
    'https://extensions.blender.org/add-ons/blosm/',
    'blender --command extension install blosm',
    'OpenStreetMap city blocks and terrain context for architectural storytelling.',
  ),
  ext(
    'polyhaven',
    'Poly Haven Assets',
    ['polyhaven', 'polyhavenassets', 'poly_haven_assets'],
    ['cc0-hdri', 'cc0-pbr-textures', 'cc0-3d-models'],
    'GPL-3.0-or-later',
    'https://extensions.blender.org/add-ons/polyhavenassets/',
    'blender --command extension install polyhavenassets',
    'Optional Blender browser integration for CC0 Poly Haven HDRIs, textures, and models.',
  ),
  ext(
    'malt',
    'Malt NPR Render Engine',
    ['malt', 'blender_malt', 'blendermalt'],
    ['custom-glsl-npr', 'line-art-shader', 'stylized-render'],
    'GPL-3.0-or-later',
    'https://github.com/bnpr/Malt',
    '# Download official release from https://github.com/bnpr/Malt and install via Preferences -> Add-ons',
    'Custom GLSL NPR rendering pipeline for stylized ink, painterly, and line-art looks.',
    false,
  ),
];

const normalizeKey = (id: string) =>
  /^bl_ext\.[^.]+\.(.+)$/.exec(id.trim().toLowerCase())?.[1] ?? id.trim().toLowerCase();

export function findCuratedExtension(rawId: string): CuratedBlenderExtension | undefined {
  const norm = normalizeKey(rawId);
  const full = rawId.trim().toLowerCase();
  return CuratedBlenderExtensions.find(
    (e) =>
      e.id === norm || e.id === full || e.matchIds.some((m) => m.toLowerCase() === norm || m.toLowerCase() === full),
  );
}
