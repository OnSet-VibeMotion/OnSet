/**
 * Read-only runtime discovery bridge for user-installed Blender extensions.
 * ZERO GPL source code is bundled: OnSet only probes installed extensions via
 * `blender --command extension list` or read-only `addon_utils.modules()`.
 */
import { type BlenderDetection, type DetectBlenderOptions, detectBlender } from './detect';
import { defaultExecFile, resultCode } from './exec';
import { type CuratedBlenderExtension, CuratedBlenderExtensions, findCuratedExtension } from './extensions-catalog';

export { type CuratedBlenderExtension, CuratedBlenderExtensions, findCuratedExtension };

export const AddonProbeSentinel = 'ONSET_BLENDER_EXT_JSON:';

export interface DetectedBlenderExtension {
  id: string;
  catalogId: string | null;
  name: string;
  version: string | null;
  enabled: boolean;
  source: 'extension-cli' | 'addon-utils';
  repository?: string;
  capabilities: string[];
  license?: string;
  officialUrl?: string;
}

export interface BlenderExtensionsReport {
  installed: boolean;
  supported: boolean;
  executable: string | null;
  blenderVersion: string | null;
  probeMethod: 'extension-cli' | 'addon-utils' | 'none';
  detected: DetectedBlenderExtension[];
  missingRecommended: CuratedBlenderExtension[];
  capabilities: string[];
  catalog: readonly CuratedBlenderExtension[];
  note: string;
}

export interface DetectBlenderExtensionsOptions extends DetectBlenderOptions {
  executable?: string;
  detection?: BlenderDetection;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const ReadOnlyAddonProbePython = [
  'import addon_utils, bpy, json, os',
  'prefs_dir = bpy.utils.user_resource("CONFIG") or ""',
  'pref_path = os.path.join(prefs_dir, "userpref.blend") if prefs_dir else ""',
  'prefs_loaded = True',
  'if pref_path and os.path.isfile(pref_path):',
  '  try:',
  '    bpy.ops.wm.read_userpref()',
  '    try: bpy.context.preferences.filepaths.use_scripts_auto_execute = False',
  '    except Exception: pass',
  '  except Exception:',
  '    prefs_loaded = False',
  'if not prefs_loaded:',
  `  print(${JSON.stringify(AddonProbeSentinel)} + json.dumps({"prefsLoaded": False, "addons": []}))`,
  'else:',
  '  enabled_ids = {a.module for a in getattr(bpy.context.preferences, "addons", [])}',
  '  items = []',
  '  for mod in addon_utils.modules(refresh=True):',
  '    mid = getattr(mod, "__name__", "")',
  '    info = getattr(mod, "bl_info", {}) or {}',
  '    v = info.get("version")',
  '    vs = ".".join(str(x) for x in v) if isinstance(v, (list, tuple)) else (str(v) if v else None)',
  '    en = mid in enabled_ids',
  '    if not en:',
  '      try: _, en = addon_utils.check(mid)',
  '      except Exception: pass',
  '    items.append({"id": mid, "name": info.get("name") or mid, "version": vs, "enabled": bool(en)})',
  `  print(${JSON.stringify(AddonProbeSentinel)} + json.dumps({"prefsLoaded": True, "addons": items}))`,
].join('\n');

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isEnabled = (s: string) => s.includes('enabled') || s.includes('active');
const noiseRe = /^(?:$|no extensions\b|read blend:|saved\b|blender\s+\d|error:|warning:)/i;

function enrich(
  id: string,
  name: string,
  version: string | null,
  enabled: boolean,
  source: DetectedBlenderExtension['source'],
  repository?: string,
): DetectedBlenderExtension {
  const c = findCuratedExtension(id);
  return {
    id: id.trim(),
    catalogId: c?.id ?? null,
    name: name.trim() || c?.name || id.trim(),
    version: version?.trim() || null,
    enabled,
    source,
    ...(repository ? { repository } : {}),
    capabilities: c ? [...c.capabilities] : [],
    ...(c ? { license: c.license, officialUrl: c.officialUrl } : {}),
  };
}

function dedupe(items: DetectedBlenderExtension[]): DetectedBlenderExtension[] {
  const map = new Map<string, DetectedBlenderExtension>();
  for (const item of items) {
    const key = item.catalogId ?? item.id.toLowerCase();
    const prev = map.get(key);
    if (!prev || (!prev.enabled && item.enabled) || (!prev.version && item.version)) map.set(key, item);
  }
  return [...map.entries()].sort(([a], [b]) => cmp(a, b)).map(([, v]) => v);
}

export function parseExtensionListOutput(stdout: string): DetectedBlenderExtension[] {
  const out: DetectedBlenderExtension[] = [];
  let repo: string | undefined;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    const rm = /^Repository:\s*"([^"]+)"/i.exec(line);
    if (rm) {
      repo = rm[1];
      continue;
    }
    if (noiseRe.test(line)) continue;
    const q = /^([A-Za-z0-9_.-]+)\s*[([]([^)\]]+)[)\]]\s*:\s*"([^"]+)"(?:,\s*([^\s,]+))?/.exec(line);
    if (q) {
      out.push(enrich(q[1]!, q[3]!, q[4] ?? null, isEnabled(q[2]!.toLowerCase()), 'extension-cli', repo));
      continue;
    }
    const sp = /^([A-Za-z0-9_.-]+)\s+(\d+(?:\.\d+)*)\s*[([]([^)\]]+)[)\]]\s*(?:[-:]\s*(.+))?$/.exec(line);
    if (sp) {
      out.push(enrich(sp[1]!, sp[4] ?? sp[1]!, sp[2]!, isEnabled(sp[3]!.toLowerCase()), 'extension-cli', repo));
      continue;
    }
    const bare = /^([A-Za-z0-9_.-]+)\s*[([](installed|enabled|disabled|outdated|active)[)\]]\s*$/i.exec(line);
    if (bare) out.push(enrich(bare[1]!, '', null, isEnabled(bare[2]!.toLowerCase()), 'extension-cli', repo));
  }
  return dedupe(out);
}

function parseAddonUtilsProbe(stdout: string): { prefsLoaded: boolean; addons: DetectedBlenderExtension[] } | null {
  const lines = stdout.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const idx = lines[i]!.indexOf(AddonProbeSentinel);
    if (idx < 0) continue;
    try {
      const payload = JSON.parse(lines[i]!.slice(idx + AddonProbeSentinel.length)) as {
        prefsLoaded?: unknown;
        addons?: unknown;
      };
      if (payload?.prefsLoaded === false) return { prefsLoaded: false, addons: [] };
      const addons = payload?.addons;
      if (!Array.isArray(addons)) return null;
      return {
        prefsLoaded: true,
        addons: dedupe(
          addons
            .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object' && !Array.isArray(r)))
            .map((r) => ({ id: typeof r.id === 'string' ? r.id.trim() : '', r }))
            .filter(
              ({ id }) => id !== '' && (Boolean(findCuratedExtension(id)) || id.toLowerCase().startsWith('bl_ext.')),
            )
            .map(({ id, r }) =>
              enrich(
                id,
                typeof r.name === 'string' ? r.name : '',
                typeof r.version === 'string' ? r.version : null,
                r.enabled === true,
                'addon-utils',
              ),
            ),
        ),
      };
    } catch {
      return null;
    }
  }
  return null;
}

export function parseAddonUtilsOutput(stdout: string): DetectedBlenderExtension[] {
  return parseAddonUtilsProbe(stdout)?.addons ?? [];
}

function buildReport(
  detection: BlenderDetection,
  probeMethod: BlenderExtensionsReport['probeMethod'],
  detected: DetectedBlenderExtension[],
  note: string,
): BlenderExtensionsReport {
  const sorted = dedupe(detected);
  const found = new Set(sorted.map((item) => item.catalogId).filter((id): id is string => id !== null));
  return {
    installed: detection.installed,
    supported: detection.supported,
    executable: detection.executable,
    blenderVersion: detection.version?.raw ?? null,
    probeMethod,
    detected: sorted,
    missingRecommended: CuratedBlenderExtensions.filter((e) => e.recommended && !found.has(e.id)),
    capabilities: [...new Set(sorted.flatMap((item) => item.capabilities))].sort(cmp),
    catalog: CuratedBlenderExtensions,
    note,
  };
}

/** Read-only runtime discovery. Never throws on missing Blender or probe failures. */
export async function detectBlenderExtensions(
  options: DetectBlenderExtensionsOptions = {},
): Promise<BlenderExtensionsReport> {
  const env = { ...(options.env ?? process.env) };
  if (options.executable) env.BLENDER_EXE = options.executable;
  const exec = options.execFileFn ?? defaultExecFile;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const detection = options.detection ?? (await detectBlender({ ...options, env, execFileFn: exec }));
  if (!detection.installed || !detection.executable) return buildReport(detection, 'none', [], detection.installHint);

  let primaryOk = false;
  try {
    const primary = await exec(detection.executable, ['--command', 'extension', 'list'], {
      env,
      timeoutMs,
      signal: options.signal,
    });
    if (resultCode(primary) === 0) {
      primaryOk = true;
      const parsed = parseExtensionListOutput(primary.stdout);
      if (parsed.length > 0) {
        return buildReport(
          detection,
          'extension-cli',
          parsed,
          'Detected user-installed Blender extensions via read-only `blender --command extension list`.',
        );
      }
    }
  } catch {
    // Fall through to read-only addon_utils probe.
  }

  try {
    const args = [
      '--background',
      '--factory-startup',
      '--disable-autoexec',
      '--python-exit-code',
      '1',
      '--python-expr',
      ReadOnlyAddonProbePython,
    ];
    const fallback = await exec(detection.executable, args, { env, timeoutMs, signal: options.signal });
    if (resultCode(fallback) === 0) {
      const probed = parseAddonUtilsProbe(fallback.stdout);
      if (probed && !probed.prefsLoaded) {
        return buildReport(
          detection,
          primaryOk ? 'extension-cli' : 'none',
          [],
          primaryOk
            ? 'No Blender extensions installed; showing official install instructions only.'
            : 'Could not read Blender user preferences read-only; skipped factory-startup scan to avoid misreporting installed extensions.',
        );
      }
      const parsed = probed?.addons ?? [];
      return buildReport(
        detection,
        'addon-utils',
        parsed,
        parsed.length > 0
          ? 'Detected user-installed Blender add-ons via read-only addon_utils.modules() fallback.'
          : 'No curated or bl_ext Blender extensions detected via read-only probe.',
      );
    }
  } catch {
    // Optional fallback probe must never throw.
  }
  return buildReport(
    detection,
    primaryOk ? 'extension-cli' : 'none',
    [],
    primaryOk
      ? 'No Blender extensions installed; showing official install instructions only.'
      : 'Blender extension probes returned no usable output; showing official install instructions only.',
  );
}
