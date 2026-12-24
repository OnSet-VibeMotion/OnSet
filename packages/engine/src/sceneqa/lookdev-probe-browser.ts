// Browser-side scene audit. Clean-room design informed by the MIT-licensed
// ShawnLYZ/stylized-3d and ShawnLYZ/cinematic-3d look probes (Copyright (c) 2026 ShawnLYZ).
// Their material diagnostics are re-derived for OnSet; no upstream implementation is bundled.

/** Serialized function so the browser audit can also run against a plain mock SceneSession. */
export function lookdevBrowserAudit(): unknown {
  const root = globalThis as unknown as {
    __ONSET_STAGE__?: Record<string, unknown>;
    __ONSET_CINEMA_STAGE__?: unknown;
    document?: {
      querySelectorAll: (selector: string) => unknown[];
      createElement?: (tag: string) => { getContext?: (name: string) => { getError?: () => number } | null };
    };
  };
  const registered = root.__ONSET_STAGE__ ?? {};
  const scene = (registered.scene ?? registered.threeScene ?? registered.stage) as
    | { isScene?: boolean; traverseVisible?: (fn: (obj: Record<string, unknown>) => void) => void }
    | undefined;
  const renderer = (registered.renderer ?? registered.webglRenderer) as Record<string, unknown> | undefined;
  const numberOrNull = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;
  const safeTelemetry = (value: unknown, depth = 0): unknown => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (depth >= 3 || value === undefined || typeof value === 'function') return undefined;
    if (Array.isArray(value)) return value.slice(0, 16).map((item) => safeTelemetry(item, depth + 1) ?? null);
    if (typeof value !== 'object') return String(value);
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort().slice(0, 32)) {
      try {
        const item = safeTelemetry((value as Record<string, unknown>)[key], depth + 1);
        if (item !== undefined) output[key] = item;
      } catch (_) {}
    }
    return output;
  };
  const sceneData = scene as { userData?: Record<string, unknown> } | undefined;
  const cinemaStage = safeTelemetry(root.__ONSET_CINEMA_STAGE__ ?? sceneData?.userData?.onsetCinemaStage ?? null);
  const shadowMapEnabled = Boolean((renderer?.shadowMap as { enabled?: boolean } | undefined)?.enabled);
  const emptyAAA = {
    hasEnvironmentIBL: false,
    environmentIntensity: null,
    toneMapping: (renderer?.toneMapping as string | number | undefined) ?? null,
    toneMappingExposure: numberOrNull(renderer?.toneMappingExposure),
    shadowMapEnabled,
    cinemaStage: cinemaStage ?? null,
    pbrMeshCount: 0,
    pbrDetailCoverage: 0,
    barePlasticMeshes: [] as string[],
    contactShadowDetected: false,
  };
  type GL = { getError?: () => number; finish?: () => void };
  const inspectWebGL = (gl: GL | null | undefined): string => {
    if (!gl) return '';
    try {
      gl.finish?.();
      const errors: string[] = [];
      for (let i = 0; i < 8; i++) {
        const error = gl.getError?.() ?? 0;
        if (!error) break;
        const message = `WebGL error 0x${error.toString(16)}`;
        if (!errors.includes(message)) errors.push(message);
      }
      return errors.join('; ');
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  if (!scene?.isScene || typeof scene.traverseVisible !== 'function') {
    const canvases = root.document ? Array.from(root.document.querySelectorAll('canvas')) : [];
    let webglError = '';
    if (canvases.length === 0)
      return {
        found: false,
        ...emptyAAA,
        meshes: [],
        lights: 0,
        shadowLights: 0,
        rendererShadows: false,
        drawCalls: 0,
        webglError: '',
      };
    for (const canvas of canvases) {
      try {
        const gl = (canvas as { getContext?: (name: string) => GL | null }).getContext?.('webgl2');
        if (!gl) continue;
        webglError ||= inspectWebGL(gl);
      } catch (_) {}
    }
    return {
      found: false,
      ...emptyAAA,
      meshes: [],
      lights: 0,
      shadowLights: 0,
      rendererShadows: false,
      drawCalls: 0,
      webglError,
    };
  }
  const meshes: Record<string, unknown>[] = [];
  let lights = 0;
  let shadowLights = 0;
  let contactShadowDetected = sceneData?.userData?.onsetContactShadow === true;
  scene.traverseVisible((obj) => {
    if (obj.isMesh) {
      meshes.push(obj);
      const data = obj.userData as Record<string, unknown> | undefined;
      const name = String(obj.name ?? '').toLowerCase();
      if (
        data?.onsetContactShadow === true ||
        name.includes('contact-shadow') ||
        name.includes('contact_shadow') ||
        name.includes('contactshadow')
      )
        contactShadowDetected = true;
    }
    if (obj.isLight) {
      lights++;
      if (obj.castShadow) shadowLights++;
    }
  });
  let vertexCount = 0;
  let triangleCount = 0;
  let drawCalls = 0;
  let materialCount = 0;
  let shadowCasterCount = 0;
  let shadowReceiverCount = 0;
  let pbrMeshCount = 0;
  let pbrDetailedCount = 0;
  const barePlasticMeshes: string[] = [];
  const plain: Record<string, unknown>[] = [];
  const emissiveOnly = (mat: Record<string, unknown>): boolean => {
    const data = mat.userData as Record<string, unknown> | undefined;
    if (data?.onsetEmissiveOnly === true) return true;
    const emissive = mat.emissive as { getHex?: () => number } | undefined;
    const color = mat.color as { getHex?: () => number } | undefined;
    const intensity = typeof mat.emissiveIntensity === 'number' ? mat.emissiveIntensity : 1;
    return intensity > 0 && (emissive?.getHex?.() ?? 0) !== 0 && color?.getHex?.() === 0;
  };
  for (const mesh of meshes) {
    const geometry = mesh.geometry as
      | { attributes?: { position?: { count?: number }; color?: unknown }; index?: { count?: number } }
      | undefined;
    const count = geometry?.attributes?.position?.count ?? 0;
    const instances = typeof mesh.count === 'number' ? mesh.count : 1;
    vertexCount += count * instances;
    triangleCount += ((geometry?.index?.count ?? count) / 3) * instances;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean) as Record<
      string,
      unknown
    >[];
    materialCount += materials.length;
    drawCalls += Math.max(1, materials.length);
    const meshData = mesh.userData as Record<string, unknown> | undefined;
    const meshName = String(mesh.name || `mesh-${meshes.indexOf(mesh) + 1}`);
    const helperName = /(?:^|[-_ ])(?:helper|gizmo|wireframe)(?:$|[-_ ])/i.test(meshName);
    const radius = (geometry as { boundingSphere?: { radius?: number } } | undefined)?.boundingSphere?.radius;
    const intentionalHelper =
      meshData?.onsetSkipPBR === true ||
      meshData?.onsetHelper === true ||
      meshData?.onsetTinyHelper === true ||
      mesh.isHelper === true ||
      (helperName && typeof radius === 'number' && radius <= 0.05);
    const pbrMaterials = intentionalHelper
      ? []
      : materials.filter((mat) => {
          const data = mat.userData as Record<string, unknown> | undefined;
          return (
            (mat.isMeshStandardMaterial === true || mat.isMeshPhysicalMaterial === true) &&
            mat.wireframe !== true &&
            data?.onsetSkipPBR !== true &&
            !emissiveOnly(mat)
          );
        });
    if (pbrMaterials.length > 0) {
      pbrMeshCount++;
      const detailed = pbrMaterials.some((mat) => Boolean(mat.normalMap || mat.bumpMap || mat.roughnessMap));
      if (detailed) pbrDetailedCount++;
      else barePlasticMeshes.push(meshName);
    }
    if (mesh.castShadow) shadowCasterCount++;
    if (mesh.receiveShadow) shadowReceiverCount++;
    const instanceColor = mesh.instanceColor as { count?: number } | undefined;
    const coloredInstances = Boolean(instanceColor && (instanceColor.count ?? instances) > 0);
    for (const mat of materials) {
      const hasConfiguredColors =
        coloredInstances || (mat.vertexColors === true && Boolean(geometry?.attributes?.color));
      const isBasic = mat.isMeshBasicMaterial === true;
      const isStandard = mat.isMeshStandardMaterial === true;
      const hasTexture = Boolean(
        mat.map || mat.normalMap || mat.bumpMap || mat.roughnessMap || mat.metalnessMap || mat.aoMap || mat.emissiveMap,
      );
      const custom = Boolean(
        mat.colorNode ||
          mat.fragmentNode ||
          mat.outputNode ||
          Object.hasOwn(mat, 'onBeforeCompile') ||
          (mat.userData as Record<string, unknown> | undefined)?.onsetStylized,
      );
      const color = mat.color as { getHex?: () => number } | undefined;
      const isWhite = color?.getHex?.() === 0xffffff;
      const roughness = typeof mat.roughness === 'number' ? mat.roughness : 1;
      const metalness = typeof mat.metalness === 'number' ? mat.metalness : 0;
      const defaultStandard = isStandard && isWhite && !hasTexture && roughness === 1 && metalness === 0;
      const noLighting = lights === 0 && !(scene as Record<string, unknown>).environment;
      const noShadow = !mesh.castShadow && !mesh.receiveShadow && shadowLights > 0;
      let reason = '';
      if (
        (isBasic && isWhite && !hasTexture && !custom && !hasConfiguredColors) ||
        (defaultStandard && !custom && !hasConfiguredColors)
      )
        reason = 'default_material';
      else if (noLighting && (isStandard || mat.isMeshPhysicalMaterial)) reason = 'missing_lighting';
      else if (noShadow && (isStandard || mat.isMeshPhysicalMaterial)) reason = 'missing_shadow_participation';
      if (reason) {
        const existing = plain.find((issue) => issue.mesh === mesh);
        if (existing) existing.reason = `${existing.reason}; ${String(mat.type || 'unknown')}: ${reason}`;
        else {
          plain.push({
            mesh,
            name: mesh.name || `mesh-${meshes.indexOf(mesh) + 1}`,
            material: String(mat.type || 'unknown'),
            reason,
            cast_shadow: Boolean(mesh.castShadow),
            receive_shadow: Boolean(mesh.receiveShadow),
            lighting_participation: !noLighting && !(noShadow && !mesh.castShadow && !mesh.receiveShadow),
          });
        }
      }
    }
  }
  const plainMeshes = plain.map(({ mesh: _, ...issue }) => issue);
  let webglError = '';
  try {
    const getContext = renderer?.getContext;
    let gl: GL | null | undefined;
    if (typeof getContext === 'function') gl = (getContext as () => GL).call(renderer);
    else {
      const canvas = root.document?.createElement?.('canvas') as
        | { getContext?: (name: string) => GL | null }
        | undefined;
      gl = canvas?.getContext?.('webgl2');
    }
    webglError = inspectWebGL(gl);
  } catch (error) {
    webglError = error instanceof Error ? error.message : String(error);
  }
  return {
    found: true,
    ...emptyAAA,
    hasEnvironmentIBL: Boolean((scene as Record<string, unknown>).environment),
    environmentIntensity: numberOrNull((scene as Record<string, unknown>).environmentIntensity),
    pbrMeshCount,
    pbrDetailCoverage: pbrMeshCount > 0 ? Math.round((pbrDetailedCount / pbrMeshCount) * 10000) / 10000 : 0,
    barePlasticMeshes: barePlasticMeshes.slice(0, 12),
    contactShadowDetected,
    meshes: plainMeshes,
    vertexCount,
    triangleCount: Math.round(triangleCount),
    drawCalls: Math.max(drawCalls, Number((renderer?.info as { render?: { calls?: number } })?.render?.calls ?? 0)),
    meshCount: meshes.length,
    materialCount,
    shadowCasterCount,
    shadowReceiverCount,
    lights,
    shadowLights,
    rendererShadows: shadowMapEnabled,
    webglError,
  };
}

/** Builds the serialized call used by SceneSession.evaluate. */
export function lookdevBrowserAuditScript(): string {
  return `(${lookdevBrowserAudit.toString()})()`;
}
