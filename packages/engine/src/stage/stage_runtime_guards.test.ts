import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assetsBase } from '../assets';
import * as determinism from '../determinism';
import { type CDPTransport, probeScene } from '../sceneqa';

const temps: string[] = [];
function tempDir(prefix = 'onset-stage-guard-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function loadOnsetFxGuards() {
  const tmp = tempDir('onset-fx-guards-mod-');
  const runtimeDir = path.join(assetsBase(), 'assets', 'runtime');
  const threeURL = pathToFileURL(path.join(runtimeDir, 'three', 'three.module.js')).href;
  const rewriteThree = (src: string) =>
    src.replaceAll('"three"', JSON.stringify(threeURL)).replaceAll("'three'", JSON.stringify(threeURL));

  for (const file of ['texture-cache.js', 'budget-guard.js']) {
    fs.writeFileSync(
      path.join(tmp, file),
      rewriteThree(fs.readFileSync(path.join(runtimeDir, 'onset-fx', file), 'utf8')),
    );
  }

  // biome-ignore lint/suspicious/noExplicitAny: dynamic ESM runtime test loader
  const THREE = (await import(threeURL)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic ESM runtime test loader
  const cacheMod = (await import(pathToFileURL(path.join(tmp, 'texture-cache.js')).href)) as any;
  // biome-ignore lint/suspicious/noExplicitAny: dynamic ESM runtime test loader
  const guardMod = (await import(pathToFileURL(path.join(tmp, 'budget-guard.js')).href)) as any;
  return { THREE, ...cacheMod, ...guardMod };
}

describe('Stage Budget Guard (onset-fx/budget-guard.js)', () => {
  it('audits vertices, triangles, InstancedMesh, drawCalls, deduplicated geometry & texture memory accurately', async () => {
    const { THREE, auditStageScene, formatBudgetReportJSON } = await loadOnsetFxGuards();

    const scene = new THREE.Scene();
    const sharedGeo = new THREE.BoxGeometry(1, 1, 1); // 24 verts, 12 tris
    const data = new Uint8Array(64 * 64 * 4);
    const sharedTex = new THREE.DataTexture(data, 64, 64, THREE.RGBAFormat);
    sharedTex.generateMipmaps = false; // exact 16,384 bytes

    const matA = new THREE.MeshBasicMaterial({ map: sharedTex });
    const matB = new THREE.MeshBasicMaterial({ map: sharedTex }); // reuses same texture

    const meshA = new THREE.Mesh(sharedGeo, matA);
    const meshB = new THREE.Mesh(sharedGeo, matB);
    const instanced = new THREE.InstancedMesh(sharedGeo, matA, 10); // 10 * 12 = 120 tris, 1 drawCall
    const hidden = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 32), matA);
    hidden.visible = false;

    scene.add(meshA, meshB, instanced, hidden);

    const report = auditStageScene(scene, { frame: 12, time: 0.4, frameMs: 4.25 });
    expect(report.ok).toBe(true);
    expect(report.metrics.meshes).toBe(3); // hidden excluded
    expect(report.metrics.totalMeshes).toBe(4);
    expect(report.metrics.instancedMeshes).toBe(1);
    expect(report.metrics.drawCalls).toBe(3);
    expect(report.metrics.triangles).toBe(12 + 12 + 120);
    expect(report.metrics.vertices).toBe(24 + 24 + 240);
    expect(report.metrics.geometries).toBe(1); // deduplicated sharedGeo
    expect(report.metrics.textures).toBe(1); // deduplicated sharedTex
    expect(report.metrics.textureBytes).toBe(64 * 64 * 4);
    expect(report.metrics.frameMs).toBe(4.25);

    // Diagnostic JSON is strictly deterministic and reproducible
    const json1 = formatBudgetReportJSON(report);
    const json2 = formatBudgetReportJSON(auditStageScene(scene, { frame: 12, time: 0.4, frameMs: 4.25 }));
    expect(json1).toBe(json2);
    expect(JSON.parse(json1)).toMatchObject({
      schema: 1,
      ok: true,
      frame: 12,
      metrics: { triangles: 144, textures: 1, textureBytes: 16384 },
    });
  });

  it('reports violations in warn mode and throws StageBudgetError in enforce mode, including injected clock frameMs', async () => {
    const { THREE, createStageBudgetGuard, StageBudgetError } = await loadOnsetFxGuards();

    const scene = new THREE.Scene();
    const heavyGeo = new THREE.SphereGeometry(1, 64, 64); // > 8000 triangles
    const texData = new Uint8Array(256 * 256 * 4); // 262,144 bytes (with mipmaps ~349,526)
    const heavyTex = new THREE.DataTexture(texData, 256, 256, THREE.RGBAFormat);
    heavyTex.generateMipmaps = true;
    const mat = new THREE.MeshBasicMaterial({ map: heavyTex });
    scene.add(new THREE.Mesh(heavyGeo, mat), new THREE.Mesh(heavyGeo, mat));

    const warned: unknown[] = [];
    let fakeClock = 100;
    const warnGuard = createStageBudgetGuard({
      mode: 'warn',
      limits: {
        maxTriangles: 5000,
        maxMeshes: 1,
        maxTextureBytes: 100_000,
        maxFrameMs: 16.67,
      },
      clock: () => fakeClock,
      onViolation: (r: unknown) => warned.push(r),
    });

    const { report } = warnGuard.measureFrame(
      () => {
        fakeClock += 24.5; // deterministic simulated frame render time
        return 'rendered';
      },
      scene,
      { frame: 5, time: 5 / 30 },
    );

    expect(report.ok).toBe(false);
    expect(report.mode).toBe('warn');
    expect(warned.length).toBe(1);
    const violatedMetrics = report.violations.map((v: { metric: string }) => v.metric);
    expect(violatedMetrics).toEqual(expect.arrayContaining(['triangles', 'meshes', 'textureBytes', 'frameMs']));
    expect(report.metrics.frameMs).toBe(24.5);
    expect(warnGuard.getSummary()).toMatchObject({
      auditedFrames: 1,
      violationFrames: 1,
      ok: false,
    });

    const enforceGuard = createStageBudgetGuard({
      mode: 'enforce',
      limits: { maxTriangles: 100 },
    });
    expect(() => enforceGuard.audit(scene, { frame: 5 })).toThrow(StageBudgetError);
    try {
      enforceGuard.audit(scene, { frame: 5 });
    } catch (err) {
      expect(err).toBeInstanceOf(StageBudgetError);
      expect((err as { report: { ok: boolean; mode: string } }).report.ok).toBe(false);
      expect((err as { report: { mode: string } }).report.mode).toBe('enforce');
    }
  });

  it('deduplicates geometry bytes per GPU upload unit and intersects multi-material groups with drawRange', async () => {
    const { THREE, auditStageScene, createStageBudgetGuard, StageBudgetError } = await loadOnsetFxGuards();

    // 1. Two non-overlapping plain BufferAttributes sharing one 72-byte ArrayBuffer upload 36 + 36 = 72 bytes to GPU
    const sharedBuf = new ArrayBuffer(72);
    const posAttr = new THREE.BufferAttribute(new Float32Array(sharedBuf, 0, 9), 3);
    const normAttr = new THREE.BufferAttribute(new Float32Array(sharedBuf, 36, 9), 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', posAttr);
    geo.setAttribute('normal', normAttr);

    const bufScene = new THREE.Scene();
    bufScene.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()));
    const bufReport = auditStageScene(bufScene);
    expect(bufReport.metrics.geometryBytes).toBe(72);

    const tightGeoGuard = createStageBudgetGuard({ mode: 'enforce', limits: { maxGeometryBytes: 50 } });
    expect(() => tightGeoGuard.audit(bufScene)).toThrow(StageBudgetError);

    // 2. InterleavedBufferAttribute shares its InterleavedBuffer data object once
    const ib = new THREE.InterleavedBuffer(new Float32Array(18), 6); // 72 bytes total
    const ibGeo = new THREE.BufferGeometry();
    ibGeo.setAttribute('position', new THREE.InterleavedBufferAttribute(ib, 3, 0));
    ibGeo.setAttribute('normal', new THREE.InterleavedBufferAttribute(ib, 3, 3));
    const ibScene = new THREE.Scene();
    ibScene.add(new THREE.Mesh(ibGeo, new THREE.MeshBasicMaterial()));
    expect(auditStageScene(ibScene).metrics.geometryBytes).toBe(72);

    // 3. Six-material BoxGeometry with setDrawRange(0, 3) only draws 1 group -> 1 drawCall, passes enforce maxDrawCalls: 1
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    boxGeo.setDrawRange(0, 3);
    const mats = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial());
    const boxScene = new THREE.Scene();
    boxScene.add(new THREE.Mesh(boxGeo, mats));

    const drawGuard = createStageBudgetGuard({ mode: 'enforce', limits: { maxDrawCalls: 1 } });
    const drawReport = drawGuard.audit(boxScene);
    expect(drawReport.ok).toBe(true);
    expect(drawReport.metrics.drawCalls).toBe(1);
    expect(drawReport.metrics.triangles).toBe(1);
  });
});

describe('ProceduralTextureCache (onset-fx/texture-cache.js)', () => {
  it('caches by canonical recipeKey + version, tracks hits/misses, evicts true LRU under maxBytes, and calls dispose()', async () => {
    const { THREE, createProceduralTextureCache, DEFAULT_TEXTURE_CACHE_MAX_BYTES } = await loadOnsetFxGuards();

    expect(DEFAULT_TEXTURE_CACHE_MAX_BYTES).toBe(64 * 1024 * 1024);

    const disposed: string[] = [];
    const makeTrackedTex = (label: string, size = 32) => {
      // 32x32 RGBA without mipmaps = 4096 bytes each
      const tex = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size, THREE.RGBAFormat);
      tex.generateMipmaps = false;
      const origDispose = tex.dispose.bind(tex);
      tex.dispose = () => {
        disposed.push(label);
        origDispose();
      };
      return tex;
    };

    const evictedKeys: string[] = [];
    // Budget fits exactly 2 textures (8192 bytes)
    const cache = createProceduralTextureCache({
      maxBytes: 8192,
      onEvict: ({ key }: { key: string }) => evictedKeys.push(key),
    });

    let factoryCalls = 0;
    const t1 = cache.getOrCreate({ kind: 'noise', seed: 1 }, '1', () => {
      factoryCalls += 1;
      return makeTrackedTex('t1');
    });
    // Different object key order must hit the exact same canonical key!
    const t1Hit = cache.getOrCreate({ seed: 1, kind: 'noise' }, '1', () => {
      factoryCalls += 1;
      return makeTrackedTex('t1-dup');
    });
    expect(t1Hit).toBe(t1);
    expect(factoryCalls).toBe(1);

    // Different version must miss and create a separate entry
    const t2 = cache.getOrCreate({ kind: 'noise', seed: 1 }, '2', () => makeTrackedTex('t2'));
    expect(t2).not.toBe(t1);
    expect(cache.bytes).toBe(8192);
    expect(cache.size).toBe(2);

    // Touch t1 so t2 becomes the least-recently-used entry!
    expect(cache.get({ kind: 'noise', seed: 1 }, '1')).toBe(t1);

    // Insert t3 -> must evict t2 (LRU) and call t2.dispose(), keeping t1 and t3
    const t3 = cache.getOrCreate('brick-albedo', '1', () => makeTrackedTex('t3'));
    expect(t3).toBeDefined();
    expect(disposed).toEqual(['t2']);
    expect(evictedKeys).toEqual([JSON.stringify(['{"kind":"noise","seed":1}', '2'])]);
    expect(cache.has({ kind: 'noise', seed: 1 }, '1')).toBe(true);
    expect(cache.has({ kind: 'noise', seed: 1 }, '2')).toBe(false);
    expect(cache.has('brick-albedo', '1')).toBe(true);
    expect(cache.bytes).toBe(8192);

    // Oversized texture (> maxBytes) is returned without breaking bytes <= maxBytes invariant
    const huge = cache.getOrCreate('huge-sky', '1', () => makeTrackedTex('huge', 64)); // 16384 > 8192
    expect(huge).toBeDefined();
    expect(cache.bytes).toBeLessThanOrEqual(8192);
    expect(cache.has('huge-sky', '1')).toBe(false);

    const stats = cache.getStats();
    expect(stats.hits).toBe(2);
    expect(stats.misses).toBe(4);
    expect(stats.evictions).toBe(1);
    expect(stats.disposedCount).toBe(1);
    expect(stats.oversizedSkips).toBe(1);
    expect(stats.bytes).toBe(8192);
    expect(stats.hitRate).toBeCloseTo(2 / 6, 3);

    // clear() disposes all remaining cached textures
    cache.clear();
    expect(disposed).toEqual(['t2', 't1', 't3']);
    expect(cache.bytes).toBe(0);
    expect(cache.size).toBe(0);
  });

  it('estimates CanvasTexture memory including mipmaps and disposes on overwrite/delete', async () => {
    const { THREE, createProceduralTextureCache, estimateTextureBytes } = await loadOnsetFxGuards();

    const fakeCanvas = { width: 128, height: 64 };
    const canvasTex = new THREE.CanvasTexture(fakeCanvas);
    canvasTex.generateMipmaps = true;
    // 128 * 64 * 4 = 32768, with mipmaps ceil(32768 * 4 / 3) = 43691
    expect(estimateTextureBytes(canvasTex)).toBe(Math.ceil((128 * 64 * 4 * 4) / 3));

    let disposeCalls = 0;
    const origDispose = canvasTex.dispose.bind(canvasTex);
    canvasTex.dispose = () => {
      disposeCalls += 1;
      origDispose();
    };

    const cache = createProceduralTextureCache({ maxBytes: 1024 * 1024 });
    cache.set('ui-label', '1', canvasTex);
    expect(cache.bytes).toBe(Math.ceil((128 * 64 * 4 * 4) / 3));
    expect(cache.delete('ui-label', '1')).toBe(true);
    expect(disposeCalls).toBe(1);
    expect(cache.bytes).toBe(0);
  });

  it('prevents recipeKey/version delimiter collisions (a@vb + c vs a + b@vc)', async () => {
    const { THREE, createProceduralTextureCache } = await loadOnsetFxGuards();
    const cache = createProceduralTextureCache({ maxBytes: 1024 * 1024 });

    let callsA = 0;
    let callsB = 0;
    const texA = cache.getOrCreate('a@vb', 'c', () => {
      callsA += 1;
      const t = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
      t.generateMipmaps = false;
      return t;
    });
    const texB = cache.getOrCreate('a', 'b@vc', () => {
      callsB += 1;
      const t = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
      t.generateMipmaps = false;
      return t;
    });

    expect(callsA).toBe(1);
    expect(callsB).toBe(1);
    expect(texA).not.toBe(texB);
    expect(cache.size).toBe(2);
    cache.clear();
  });
});

describe('onset-fx full determinism scan & sceneqa stage_telemetry pass-through', () => {
  it('passes direct determinism.scan on all 6 onset-fx modules with zero findings and zero exemptions', () => {
    const dir = tempDir('onset-fx-scan-');
    const fxDir = path.join(assetsBase(), 'assets', 'runtime', 'onset-fx');
    const modules = ['materials.js', 'post.js', 'vfx.js', 'stage-host.js', 'budget-guard.js', 'texture-cache.js'];
    for (const file of modules) {
      fs.copyFileSync(path.join(fxDir, file), path.join(dir, file));
    }
    const imports = modules.map((m) => `import "./${m}";`).join(' ');
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><script type="module">${imports}</script>`);
    const report = determinism.scan(dir);
    expect(report.ok, JSON.stringify(report.findings)).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.allowed ?? []).toEqual([]);
  });

  it('forwards optional stage_telemetry from window.__onsetQA into QAProbeReport without affecting legacy scenes', async () => {
    const sceneDir = tempDir('onset-sceneqa-telemetry-');
    fs.writeFileSync(path.join(sceneDir, 'index.html'), '<!doctype html><body><div>stage</div></body>');

    const telemetryPayload = {
      lineOfSight: {
        klippVersion: '0.20.1',
        summary: { clearShotSwitches: 1, deoccludeActivations: 0 },
        events: [{ seq: 1, frame: 0, kind: 'clearshot_switch', strategy: 'clearShot' }],
      },
      budget: { ok: true, mode: 'warn', peak: { triangles: 144 } },
      textureCache: { hits: 4, misses: 1, evictions: 0, bytes: 16384 },
    };

    const fakeTransport = (): CDPTransport => {
      const listeners = new Set<(m: string, p: Record<string, unknown>, s?: string) => void>();
      return {
        onEvent(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        async send(method, params) {
          if (method === 'Target.createTarget') return { targetId: 't-1' };
          if (method === 'Target.attachToTarget') return { sessionId: 's-1' };
          if (method === 'Page.navigate') {
            queueMicrotask(() => {
              for (const fn of listeners) fn('Page.loadEventFired', {}, 's-1');
            });
            return { frameId: 'f-1', loaderId: 'l-1' };
          }
          if (method === 'Runtime.evaluate') {
            const expr = String(params?.expression ?? '');
            if (expr.includes('buildReady')) return { result: { value: { ok: true, timedOut: false } } };
            return {
              result: {
                value: {
                  frame: 0,
                  at_seconds: 0,
                  texts: [],
                  safe_area: null,
                  heroes: [],
                  runtime_errors: [],
                  is_static: true,
                  stage_telemetry: telemetryPayload,
                },
              },
            };
          }
          return {};
        },
        async close() {},
      };
    };

    const report = await probeScene({
      sceneDir,
      frames: [0],
      skipBlankCheck: true,
      allowStatic: true,
      connect: async () => fakeTransport(),
    });
    expect(report.ok).toBe(true);
    expect(report.stage_telemetry).toEqual(telemetryPayload);
  });
});
