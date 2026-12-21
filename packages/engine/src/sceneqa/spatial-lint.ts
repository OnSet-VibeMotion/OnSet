/**
 * 免浏览器 3D 空间静态预检（spatial-lint）。
 *
 * 干净自研实现，设计受 Apache-2.0 `google/three-live` 的免浏览器 3D 空间静态审计思路启发：
 * 在拉起无头浏览器渲染前，以毫秒级静态分析审计 Three.js 场景 HTML/JS 的原始几何汤比例、
 * 光源/相机边界、地面参考锚点、明显悬空/坐标异常、Math.random() 与未受控循环或外网请求风险。
 */
import fs from 'node:fs';
import path from 'node:path';
import * as determinism from '../determinism';
import { atomicWrite } from '../fsutil';
import { goRound } from '../gofmt';
import { marshalIndent } from '../gojson';
import type {
  ExtractedScript,
  SpatialLintDiagnostic,
  SpatialLintMetrics,
  SpatialLintOptions,
  SpatialLintReport,
  SpatialLintSeverity,
} from './spatial-lint-parse';
import * as sp from './spatial-lint-parse';

export * from './spatial-lint-parse';

type ScriptLoc = { script: ExtractedScript; line: number };
type MeshPos = ScriptLoc & { name: string; x: number; y: number; z: number };
type CamPos = ScriptLoc & { x?: number; y?: number; z?: number };
type CamLook = ScriptLoc & { x: number; y: number; z: number };

/** 对内存中的单文件或多文件源码执行免浏览器 Three.js 空间静态预检。 */
export function lintSpatialSource(
  files: Array<{ file: string; content: string }>,
  opts: SpatialLintOptions & { target?: string } = {},
): SpatialLintReport {
  const startedAt = Date.now();
  const scripts = files.map((f) => sp.extractScripts(f.file, f.content));
  const combinedCode = scripts.map((s) => s.codeWithStrings).join('\n');
  if (!sp.THREE_DETECT_RE.test(combinedCode)) {
    return {
      schema_version: sp.SpatialLintSchemaVersion,
      target: opts.target ?? files[0]?.file ?? '',
      is_three_scene: false,
      ok: true,
      elapsed_ms: Date.now() - startedAt,
      files_checked: files.map((f) => f.file),
      metrics: {
        primitive_count: 0,
        custom_geometry_count: 0,
        group_count: 0,
        material_variety: 0,
        light_count: 0,
        has_camera: false,
        has_ground_anchor: false,
        primitive_ratio: 0,
      },
      errors: [],
      warnings: [],
      diagnostics: [],
    };
  }

  const diagnostics: SpatialLintDiagnostic[] = [];
  const add = (
    script: ExtractedScript,
    line: number,
    rule: string,
    severity: SpatialLintSeverity,
    message: string,
    suggestion: string,
  ) => {
    if (sp.isLineExempt(script.rawLines, line)) return;
    diagnostics.push({
      rule,
      severity,
      file: script.file,
      line,
      message,
      snippet: sp.snippetOf(script.rawLines, line),
      suggestion,
    });
  };

  let primitiveCount = 0;
  let firstPrimitiveLoc: ScriptLoc | null = null;
  let customGeoCount = 0;
  let groupCount = 0;
  let litMaterialCount = 0;
  let firstLitLoc: ScriptLoc | null = null;
  let lightCount = 0;
  let hasCamera = false;
  let cameraFarMax = 0;
  let hasGroundAnchor = false;
  const materialTokens = new Set<string>();
  const meshPositions: MeshPos[] = [];
  const camPositions = new Map<string, CamPos>();
  const camLookAts = new Map<string, CamLook>();

  for (const script of scripts) {
    const { codeOnly, codeWithStrings } = script;
    for (const m of codeOnly.matchAll(sp.PRIMITIVE_GEO_RE)) {
      primitiveCount++;
      if (!firstPrimitiveLoc) firstPrimitiveLoc = { script, line: sp.lineAt(codeOnly, m.index!) };
    }
    for (const _m of codeWithStrings.matchAll(sp.CUSTOM_GEO_RE)) customGeoCount++;
    for (const _m of codeOnly.matchAll(sp.GROUP_RE)) groupCount++;
    for (const m of codeOnly.matchAll(sp.LIT_MATERIAL_RE)) {
      litMaterialCount++;
      if (!firstLitLoc) firstLitLoc = { script, line: sp.lineAt(codeOnly, m.index!) };
    }
    for (const m of codeOnly.matchAll(sp.ALL_MATERIAL_RE)) materialTokens.add(m[0].replace(/\s+/g, ''));
    for (const m of codeWithStrings.matchAll(/\bcolor\s*:\s*(0x[0-9a-fA-F]+|['"]#[0-9a-fA-F]{3,8}['"])/g)) {
      materialTokens.add(m[1]!.toLowerCase());
    }
    for (const _m of codeOnly.matchAll(sp.LIGHT_OR_ENV_RE)) lightCount++;
    if (sp.GROUND_ANCHOR_RE.test(codeOnly) || /rotation\.x\s*=\s*-?\s*Math\.PI\s*\/\s*2/.test(codeOnly)) {
      hasGroundAnchor = true;
    }

    for (const m of codeOnly.matchAll(sp.CAMERA_CTOR_RE)) {
      hasCamera = true;
      const line = sp.lineAt(codeOnly, m.index!);
      const args = (m[2] ?? '').split(',').map((a) => a.trim());
      if (m[1] === 'PerspectiveCamera') {
        const fov = sp.parseNumericLiteral(args[0] ?? '');
        const near = sp.parseNumericLiteral(args[2] ?? '');
        const far = sp.parseNumericLiteral(args[3] ?? '');
        if (fov !== null && (fov <= 0 || fov >= 180)) {
          add(
            script,
            line,
            'spatial.camera_invalid',
            'error',
            `PerspectiveCamera 视场角 fov=${fov} 越界（须在 (0, 180) 内）`,
            '将 fov 设为常规透视范围（如 35–60）',
          );
        }
        if (near !== null && near <= 0) {
          add(
            script,
            line,
            'spatial.camera_clipping',
            'error',
            `PerspectiveCamera 近裁剪面 near=${near} 必须大于 0`,
            '将 near 设为正数（如 0.1）避免深度缓冲异常',
          );
        }
        if (near !== null && far !== null && far <= near) {
          add(
            script,
            line,
            'spatial.camera_clipping',
            'error',
            `PerspectiveCamera 远裁剪面 far=${far} 小于等于 near=${near}`,
            '保证 far > near（如 near=0.1, far=1000）',
          );
        }
        if (far !== null && far > cameraFarMax) cameraFarMax = far;
      }
    }

    for (const m of codeOnly.matchAll(sp.POS_SET_RE)) {
      const target = m[1]!;
      const x = sp.parseNumericLiteral(m[2]!);
      const y = sp.parseNumericLiteral(m[3]!);
      const z = sp.parseNumericLiteral(m[4]!);
      const line = sp.lineAt(codeOnly, m.index!);
      if (x !== null && y !== null && z !== null) {
        if (/cam/i.test(target)) camPositions.set(target, { x, y, z, script, line });
        else meshPositions.push({ name: target, x, y, z, script, line });
        const maxCoord = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
        if (maxCoord > 10_000 && (cameraFarMax === 0 || maxCoord > cameraFarMax)) {
          add(
            script,
            line,
            'spatial.extreme_coordinate',
            'warn',
            `${target}.position.set(${x}, ${y}, ${z}) 坐标量级过大，可能落出相机视锥`,
            '将场景主体归一到 [-50, 50] 空间尺度或同步调整相机 far',
          );
        }
      }
    }
    for (const m of codeOnly.matchAll(sp.POS_AXIS_RE)) {
      const target = m[1]!;
      const val = sp.parseNumericLiteral(m[3]!);
      if (val !== null && /cam/i.test(target)) {
        const prev = camPositions.get(target) ?? { script, line: sp.lineAt(codeOnly, m.index!) };
        prev[m[2] as 'x' | 'y' | 'z'] = val;
        camPositions.set(target, prev);
      }
    }
    for (const m of codeOnly.matchAll(sp.LOOK_AT_RE)) {
      const target = m[1]!;
      const x = sp.parseNumericLiteral(m[2]!);
      const y = sp.parseNumericLiteral(m[3]!);
      const z = sp.parseNumericLiteral(m[4]!);
      if (x !== null && y !== null && z !== null && /cam/i.test(target)) {
        camLookAts.set(target, { x, y, z, script, line: sp.lineAt(codeOnly, m.index!) });
      }
    }

    for (const m of codeOnly.matchAll(sp.NAN_LITERAL_RE)) {
      add(
        script,
        sp.lineAt(codeOnly, m.index!),
        'spatial.nan_coordinate',
        'error',
        '检测到 3D 变换或相机参数包含 NaN / Infinity',
        '为位置、旋转、缩放与相机参数提供有限数值',
      );
    }
    for (const m of codeOnly.matchAll(sp.RANDOM_RE)) {
      add(
        script,
        sp.lineAt(codeOnly, m.index!),
        'spatial.nondeterministic_random',
        'error',
        '3D 场景使用了不可复现的 Math.random()',
        '改用确定性伪随机（seeded PRNG，如 mulberry32）确保并行抽帧逐帧一致',
      );
    }
    for (const m of codeOnly.matchAll(sp.UNBOUNDED_LOOP_RE)) {
      if (!sp.findBlockHasExit(codeOnly, m.index! + m[0].length - 1)) {
        add(
          script,
          sp.lineAt(codeOnly, m.index!),
          'spatial.unbounded_loop',
          'error',
          '检测到缺少退出条件（break/return/throw）的死循环',
          '限制迭代上限或确保循环具备确定性终止条件，避免阻塞无头渲染器',
        );
      }
    }
    for (const m of codeOnly.matchAll(sp.RAF_RE)) {
      add(
        script,
        sp.lineAt(codeOnly, m.index!),
        'spatial.uncontrolled_raf',
        'warn',
        '3D 场景包含 requestAnimationFrame 循环，可能导致离线抽帧与时间轴脱节',
        '由渲染宿主时间轴（seek / progress）驱动帧状态，或明确标注交互豁免',
      );
    }
    for (const m of codeWithStrings.matchAll(sp.EXTERNAL_NET_RE)) {
      add(
        script,
        sp.lineAt(codeWithStrings, m.index!),
        'spatial.unsafe_network',
        'error',
        '3D 场景加载了外部远程网络资源（http/https）',
        '将纹理、模型与脚本资产本地化到镜头目录，保持 100% 离线确定性渲染',
      );
    }
  }

  for (const [cam, pos] of camPositions.entries()) {
    const look = camLookAts.get(cam);
    if (look && Math.hypot((pos.x ?? 0) - look.x, (pos.y ?? 0) - look.y, (pos.z ?? 0) - look.z) < 1e-4) {
      add(
        pos.script,
        pos.line,
        'spatial.camera_coincident',
        'error',
        `相机 ${cam} 位置 (${pos.x ?? 0}, ${pos.y ?? 0}, ${pos.z ?? 0}) 与 lookAt 目标重合（零距离）`,
        '拉开相机与目标点间距（例如 camera.position.set(0, 2.5, 6)）',
      );
    }
  }
  if (hasCamera && camPositions.size === 0 && scripts[0]) {
    add(
      scripts[0],
      1,
      'spatial.camera_origin',
      'warn',
      '声明了 3D 相机但未显式设置 camera.position，默认停在原点 (0,0,0) 易与主体重叠',
      '显式设置 camera.position 与 camera.lookAt 确定构图机位',
    );
  }
  if (litMaterialCount > 0 && lightCount === 0 && firstLitLoc) {
    add(
      firstLitLoc.script,
      firstLitLoc.line,
      'spatial.missing_light',
      'error',
      `使用了受光材质（${litMaterialCount} 处）但场景中无任何光源或环境贴图（画面将全黑）`,
      '补充至少一组主光 + 补光（DirectionalLight + AmbientLight / HemisphereLight）或 scene.environment',
    );
  }

  const warnSoup = opts.primitiveSoupWarnCount ?? 6;
  const errSoup = opts.primitiveSoupErrorCount ?? 10;
  const materialVariety = materialTokens.size;
  const primitiveRatio = primitiveCount / Math.max(1, primitiveCount + customGeoCount);
  if (
    primitiveCount >= errSoup &&
    groupCount === 0 &&
    customGeoCount === 0 &&
    materialVariety <= 2 &&
    firstPrimitiveLoc
  ) {
    add(
      firstPrimitiveLoc.script,
      firstPrimitiveLoc.line,
      'spatial.primitive_soup',
      'error',
      `检测到原始几何汤：${primitiveCount} 个裸几何体无 Group 分层且材质变化单一（${materialVariety} 种）`,
      '用 THREE.Group 建立主体层级、引入 PBR 材质层次或自定义/程序化几何结构',
    );
  } else if (primitiveCount >= warnSoup && groupCount === 0 && customGeoCount === 0 && firstPrimitiveLoc) {
    add(
      firstPrimitiveLoc.script,
      firstPrimitiveLoc.line,
      'spatial.primitive_soup',
      'warn',
      `裸基础几何体较多（${primitiveCount} 个）且缺少 Group 分组或自定义几何`,
      '将相关部件归入 THREE.Group 便于整体动画，并增强材质与光影层次',
    );
  }
  if (primitiveCount + customGeoCount >= 3 && !hasGroundAnchor && firstPrimitiveLoc) {
    add(
      firstPrimitiveLoc.script,
      firstPrimitiveLoc.line,
      'spatial.missing_ground',
      'warn',
      '场景缺少地面/舞台底座/阴影接收面或空间参考锚点，主体易显漂浮失重',
      '添加 ground/stage 平面（receiveShadow=true）或网格/底座锚点稳定空间透视',
    );
  }
  if (meshPositions.length >= 2 && !hasGroundAnchor && meshPositions.every((m) => m.y > 5)) {
    const sample = meshPositions[0]!;
    add(
      sample.script,
      sample.line,
      'spatial.floating_object',
      'warn',
      `所有已定位主体均悬空在 y > 5 高度（如 ${sample.name} y=${sample.y}）且无底座支撑`,
      '将主体底面贴合参考平面 y=0 或添加明确支撑结构',
    );
  }

  diagnostics.sort((a, b) => (a.file !== b.file ? (a.file < b.file ? -1 : 1) : a.line - b.line));
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warn');
  const metrics: SpatialLintMetrics = {
    primitive_count: primitiveCount,
    custom_geometry_count: customGeoCount,
    group_count: groupCount,
    material_variety: materialVariety,
    light_count: lightCount,
    has_camera: hasCamera,
    has_ground_anchor: hasGroundAnchor,
    primitive_ratio: goRound(primitiveRatio * 1000) / 1000,
  };

  return {
    schema_version: sp.SpatialLintSchemaVersion,
    target: opts.target ?? files[0]?.file ?? '',
    is_three_scene: true,
    ok: errors.length === 0,
    elapsed_ms: Date.now() - startedAt,
    files_checked: files.map((f) => f.file),
    metrics,
    errors,
    warnings,
    diagnostics,
  };
}

/** 对单个源码文件或镜头目录运行免浏览器 Three.js 空间静态预检。 */
export function lintSpatialScene(targetPath: string, opts: SpatialLintOptions = {}): SpatialLintReport {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) throw new Error(`3D 空间静态预检找不到目标路径：${targetPath}`);
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    return lintSpatialSource([{ file: path.basename(resolved), content: fs.readFileSync(resolved, 'utf8') }], {
      ...opts,
      target: targetPath,
    });
  }
  if (!stat.isDirectory()) throw new Error(`3D 空间静态预检仅支持文件或镜头目录：${targetPath}`);
  const scan = determinism.scan(resolved);
  const skipped = new Set(scan.skipped ?? []);
  const files: Array<{ file: string; content: string }> = [];
  for (const rel of scan.files ?? []) {
    if (skipped.has(rel)) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!['.html', '.htm', '.js', '.mjs', '.cjs', '.ts'].includes(ext)) continue;
    files.push({ file: rel, content: fs.readFileSync(path.join(resolved, rel), 'utf8') });
  }
  return lintSpatialSource(files, { ...opts, target: targetPath });
}

/** 原子写出 spatial-lint JSON 报告。 */
export function writeSpatialLintReportJSON(report: SpatialLintReport, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  atomicWrite(dest, marshalIndent(report) + '\n', 0o644);
}
