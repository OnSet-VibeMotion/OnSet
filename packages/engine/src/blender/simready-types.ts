/**
 * Local SimReady budget-catalog types.
 * Clean-room notes inspired by liewcf/simready-glb-tools. NVIDIA SimReady GLB binaries
 * are CC BY 4.0 and are not bundled here.
 */
export const SimReadyWarehouseCount = 2595;
export const SimReadyLicense = 'CC BY 4.0' as const;
export const SimReadyIndexFormat = 'onset-simready-index-v1' as const;
export const SimReadyCredit = 'NVIDIA Physical AI SimReady';
export const SimReadyCreditUrl = 'https://developer.nvidia.com/simready';
export const SimReadyAssetIdPattern = /^[a-z0-9][a-z0-9._-]{0,80}$/;
export const MaxSimReadyGlbBytes = 512 * 1024 * 1024;

export interface SimReadyAssetRecord {
  id: string;
  name: string;
  category: string;
  triangles: number;
  bytes: number;
  relativePath: string;
  tags: string[];
  sha256?: string;
}

export interface SimReadyIndex {
  format: typeof SimReadyIndexFormat;
  warehouseCount: typeof SimReadyWarehouseCount;
  license: typeof SimReadyLicense;
  assets: SimReadyAssetRecord[];
}

export interface SimReadySearchQuery {
  query?: string;
  maxTriangles?: number;
  maxMb?: number;
  category?: string;
  limit?: number;
}

export interface SimReadySearchHit extends SimReadyAssetRecord {
  megabytes: number;
}

/** Representative offline budget rows. This is not the NVIDIA binary listing. */
export const BuiltinSimReadyAssets: readonly SimReadyAssetRecord[] = [
  {
    id: 'sr-office-task-chair',
    name: 'Office task chair',
    category: 'furniture',
    triangles: 18420,
    bytes: 6_200_000,
    relativePath: 'furniture/office-task-chair.glb',
    tags: ['chair', 'office', 'seating'],
  },
  {
    id: 'sr-lounge-sofa',
    name: 'Lounge sofa',
    category: 'furniture',
    triangles: 42000,
    bytes: 18_000_000,
    relativePath: 'furniture/lounge-sofa.glb',
    tags: ['sofa', 'seating'],
  },
  {
    id: 'sr-desk-lamp',
    name: 'Desk lamp',
    category: 'lighting',
    triangles: 6200,
    bytes: 2_100_000,
    relativePath: 'lighting/desk-lamp.glb',
    tags: ['lamp', 'electric', 'desk'],
  },
  {
    id: 'sr-pendant-light',
    name: 'Pendant light',
    category: 'lighting',
    triangles: 9800,
    bytes: 3_400_000,
    relativePath: 'lighting/pendant-light.glb',
    tags: ['lamp', 'ceiling'],
  },
  {
    id: 'sr-fridge',
    name: 'Kitchen refrigerator',
    category: 'appliances',
    triangles: 31000,
    bytes: 12_500_000,
    relativePath: 'appliances/refrigerator.glb',
    tags: ['kitchen', 'fridge'],
  },
  {
    id: 'sr-pallet-rack',
    name: 'Warehouse pallet rack',
    category: 'warehouse',
    triangles: 8600,
    bytes: 2_800_000,
    relativePath: 'warehouse/pallet-rack.glb',
    tags: ['rack', 'storage'],
  },
  {
    id: 'sr-cardboard-box',
    name: 'Cardboard shipping box',
    category: 'containers',
    triangles: 1200,
    bytes: 480_000,
    relativePath: 'containers/cardboard-box.glb',
    tags: ['box', 'prop'],
  },
  {
    id: 'sr-monitor',
    name: 'Desktop monitor',
    category: 'electronics',
    triangles: 7400,
    bytes: 3_100_000,
    relativePath: 'electronics/desktop-monitor.glb',
    tags: ['screen', 'office'],
  },
  {
    id: 'sr-office-desk',
    name: 'Office desk',
    category: 'office',
    triangles: 15600,
    bytes: 5_500_000,
    relativePath: 'office/office-desk.glb',
    tags: ['desk', 'table'],
  },
  {
    id: 'sr-kitchen-cabinet',
    name: 'Kitchen base cabinet',
    category: 'kitchen',
    triangles: 11200,
    bytes: 4_200_000,
    relativePath: 'kitchen/base-cabinet.glb',
    tags: ['cabinet'],
  },
  {
    id: 'sr-plant-pot',
    name: 'Potted interior plant',
    category: 'decor',
    triangles: 22000,
    bytes: 8_800_000,
    relativePath: 'decor/potted-plant.glb',
    tags: ['plant'],
  },
  {
    id: 'sr-door-frame',
    name: 'Interior door frame',
    category: 'architecture',
    triangles: 5400,
    bytes: 1_900_000,
    relativePath: 'architecture/door-frame.glb',
    tags: ['door'],
  },
];

export function builtinSimReadyIndex(): SimReadyIndex {
  return {
    format: SimReadyIndexFormat,
    warehouseCount: SimReadyWarehouseCount,
    license: SimReadyLicense,
    assets: BuiltinSimReadyAssets.map((asset) => ({ ...asset, tags: [...asset.tags] })),
  };
}
