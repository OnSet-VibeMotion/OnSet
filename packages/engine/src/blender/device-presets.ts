/**
 * Blender 4.x/5.x Cycles GPU/CPU device and denoiser presets.
 * Generates self-contained Python helpers that safely probe requested GPU backends
 * and gracefully fall back to CPU + OPENIMAGEDENOISE with a clear stderr note.
 */

export const BlenderDevicePresets = ['auto', 'optix', 'cuda', 'metal', 'cpu'] as const;
export type BlenderDevicePreset = (typeof BlenderDevicePresets)[number];

export const BlenderDenoisePresets = ['auto', 'optix', 'oidn', 'off'] as const;
export type BlenderDenoisePreset = (typeof BlenderDenoisePresets)[number];

export const BlenderVramProfiles = ['auto', '8gb', '16gb'] as const;
export type BlenderVramProfile = (typeof BlenderVramProfiles)[number];

/** Cycles knobs applied for an 8GB GPU. 16GB uses the same switches with higher ceilings. */
export const LowVram8GbBudget = {
  adaptiveSampling: true,
  adaptiveThreshold: 0.01,
  maxBounces: 8,
  tileSize: 256,
  textureLimit: '1024',
  textureLimitRender: '1024',
  useSimplify: true,
  persistentData: false,
  denoiserPairing: 'optix-or-oidn',
} as const;

export interface BlenderDevicePresetConfig {
  device: BlenderDevicePreset;
  denoise: BlenderDenoisePreset;
}

export function parseDevicePreset(value?: string): BlenderDevicePreset {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return 'auto';
  if ((BlenderDevicePresets as readonly string[]).includes(normalized)) {
    return normalized as BlenderDevicePreset;
  }
  throw new Error(`不支持的 --device 预设：${value}（可选：${BlenderDevicePresets.join(' | ')}）`);
}

export function parseVramProfile(value?: string): BlenderVramProfile {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return 'auto';
  if ((BlenderVramProfiles as readonly string[]).includes(normalized)) return normalized as BlenderVramProfile;
  throw new Error(`不支持的 --vram-profile 预设：${value}（可选：${BlenderVramProfiles.join(' | ')}）`);
}

export function parseDenoisePreset(value?: string): BlenderDenoisePreset {
  const normalized = (value ?? '').trim().toLowerCase();
  if (!normalized) return 'auto';
  if ((BlenderDenoisePresets as readonly string[]).includes(normalized)) {
    return normalized as BlenderDenoisePreset;
  }
  throw new Error(`不支持的 --denoise 预设：${value}（可选：${BlenderDenoisePresets.join(' | ')}）`);
}

export function normalizeDevicePresetConfig(opts?: { device?: string; denoise?: string }): BlenderDevicePresetConfig {
  return {
    device: parseDevicePreset(opts?.device),
    denoise: parseDenoisePreset(opts?.denoise),
  };
}

const CyclesDeviceHelperPython = String.raw`
def _onset_configure_cycles_device(device_mode="auto", denoise_mode="auto"):
    import sys
    import bpy

    req_device = (device_mode or "auto").strip().lower()
    req_denoise = (denoise_mode or "auto").strip().lower()
    if req_device not in ("auto", "optix", "cuda", "metal", "cpu"):
        raise ValueError("unsupported Cycles device preset: " + req_device)
    if req_denoise not in ("auto", "optix", "oidn", "off"):
        raise ValueError("unsupported Cycles denoise preset: " + req_denoise)

    scene = bpy.context.scene
    cycles = getattr(scene, "cycles", None)
    selected_device = "CPU"
    selected_backend = "NONE"
    enabled_devices = []
    fallback = False
    fallback_reason = ""

    prefs = None
    try:
        addon = bpy.context.preferences.addons.get("cycles")
        if addon is not None:
            prefs = addon.preferences
    except Exception:
        prefs = None

    if req_device == "cpu":
        if cycles is not None:
            cycles.device = "CPU"
        if prefs is not None:
            try:
                prefs.compute_device_type = "NONE"
            except Exception:
                pass
    else:
        if req_device == "auto":
            candidates = ["METAL"] if sys.platform == "darwin" else ["OPTIX", "CUDA", "METAL"]
        else:
            candidates = [req_device.upper()]

        if prefs is not None:
            for btype in candidates:
                try:
                    prefs.compute_device_type = btype
                    if hasattr(prefs, "refresh_devices"):
                        prefs.refresh_devices()
                    elif hasattr(prefs, "get_devices"):
                        prefs.get_devices()
                    devices = list(getattr(prefs, "devices", ()))
                    gpu_devices = [d for d in devices if getattr(d, "type", "") == btype]
                    if gpu_devices:
                        for d in devices:
                            d.use = (getattr(d, "type", "") == btype)
                        if cycles is not None:
                            cycles.device = "GPU"
                        selected_device = "GPU"
                        selected_backend = btype
                        enabled_devices = [getattr(d, "name", str(d)) for d in gpu_devices]
                        break
                except Exception:
                    continue

        if selected_device != "GPU":
            if cycles is not None:
                cycles.device = "CPU"
            if prefs is not None:
                try:
                    prefs.compute_device_type = "NONE"
                except Exception:
                    pass
            fallback = True
            if req_device == "auto":
                fallback_reason = "no Cycles GPU device detected (auto)"
            else:
                fallback_reason = "requested Cycles GPU backend '%s' is unavailable on this host" % req_device
            sys.stderr.write(
                "[onset-blender] %s; falling back to CPU + OPENIMAGEDENOISE\n" % fallback_reason
            )
            sys.stderr.flush()

    use_denoising = False
    selected_denoiser = "OFF"
    if cycles is not None:
        if req_denoise == "off":
            cycles.use_denoising = False
            use_denoising = False
            selected_denoiser = "OFF"
        else:
            if req_denoise == "auto":
                want_denoiser = "OPTIX" if selected_backend == "OPTIX" else "OPENIMAGEDENOISE"
            elif req_denoise == "optix":
                if selected_backend == "OPTIX":
                    want_denoiser = "OPTIX"
                else:
                    want_denoiser = "OPENIMAGEDENOISE"
                    fallback = True
                    note = "requested OPTIX denoiser requires active OPTIX backend"
                    fallback_reason = (fallback_reason + "; " + note) if fallback_reason else note
                    sys.stderr.write(
                        "[onset-blender] %s; falling back to OPENIMAGEDENOISE\n" % note
                    )
                    sys.stderr.flush()
            else:
                want_denoiser = "OPENIMAGEDENOISE"

            cycles.use_denoising = True
            use_denoising = True
            try:
                cycles.denoiser = want_denoiser
                selected_denoiser = want_denoiser
            except Exception:
                if want_denoiser == "OPTIX":
                    fallback = True
                    note = "OPTIX denoiser is not supported by this Blender build"
                    fallback_reason = (fallback_reason + "; " + note) if fallback_reason else note
                    sys.stderr.write(
                        "[onset-blender] %s; falling back to OPENIMAGEDENOISE\n" % note
                    )
                    sys.stderr.flush()
                cycles.denoiser = "OPENIMAGEDENOISE"
                selected_denoiser = "OPENIMAGEDENOISE"

    return {
        "requested_device": req_device,
        "requested_denoise": req_denoise,
        "device": selected_device,
        "backend": selected_backend,
        "use_denoising": use_denoising,
        "denoiser": selected_denoiser,
        "enabled_devices": enabled_devices,
        "fallback": fallback,
        "fallback_reason": fallback_reason or None,
    }
`;

const CyclesVramHelperPython = String.raw`
def _onset_apply_vram_profile(profile="auto"):
    import bpy

    req = (profile or "auto").strip().lower()
    if req not in ("auto", "8gb", "16gb"):
        raise ValueError("unsupported Cycles vram profile: " + req)
    scene = bpy.context.scene
    cycles = getattr(scene, "cycles", None)
    applied = {
        "profile": req,
        "applied": req != "auto",
        "adaptive_sampling": None,
        "tile_size": None,
        "use_tiling": None,
        "persistent_data": None,
        "max_bounces": None,
        "texture_limit": None,
        "texture_limit_render": None,
        "use_simplify": None,
        "denoiser_pairing": "optix-or-oidn" if req == "8gb" else None,
        "changes": [],
    }
    if req == "auto" or cycles is None:
        return applied
    if req == "8gb":
        budget = {
            "use_adaptive_sampling": True,
            "adaptive_threshold": 0.01,
            "adaptive_min_samples": 0,
            "max_bounces": 8,
            "diffuse_bounces": 3,
            "glossy_bounces": 3,
            "transmission_bounces": 4,
            "volume_bounces": 1,
            "transparent_max_bounces": 8,
            "texture_limit": "1024",
        }
        tile_size = 256
        persistent = False
    else:
        budget = {
            "use_adaptive_sampling": True,
            "adaptive_threshold": 0.005,
            "adaptive_min_samples": 0,
            "max_bounces": 12,
            "diffuse_bounces": 4,
            "glossy_bounces": 4,
            "transmission_bounces": 8,
            "volume_bounces": 2,
            "transparent_max_bounces": 12,
            "texture_limit": "2048",
        }
        tile_size = 512
        persistent = None
    for key, value in budget.items():
        if hasattr(cycles, key):
            try:
                setattr(cycles, key, value)
                applied["changes"].append(key)
            except Exception:
                pass
    applied["adaptive_sampling"] = True
    applied["max_bounces"] = budget["max_bounces"]
    applied["texture_limit"] = budget["texture_limit"]
    limit = budget["texture_limit"]
    if hasattr(cycles, "texture_limit_render"):
        try:
            cycles.texture_limit_render = limit
            applied["changes"].append("texture_limit_render")
        except Exception:
            pass
    applied["texture_limit_render"] = limit
    tiling_on = False
    if hasattr(cycles, "use_tiling"):
        try:
            cycles.use_tiling = True
            tiling_on = True
            applied["changes"].append("use_tiling")
        except Exception:
            pass
    if hasattr(cycles, "use_auto_tile"):
        try:
            cycles.use_auto_tile = True
            tiling_on = True
            applied["changes"].append("use_auto_tile")
        except Exception:
            pass
    if hasattr(cycles, "tile_size"):
        try:
            cycles.tile_size = tile_size
            applied["changes"].append("tile_size")
        except Exception:
            pass
    applied["use_tiling"] = tiling_on
    applied["tile_size"] = tile_size
    render = getattr(scene, "render", None)
    if render is not None and hasattr(render, "use_simplify"):
        try:
            render.use_simplify = True
            applied["use_simplify"] = True
            applied["changes"].append("use_simplify")
        except Exception:
            applied["use_simplify"] = False
        for key, value in (
            ("simplify_subdivision", 6),
            ("simplify_subdivision_render", 6),
            ("simplify_child_particles", 1.0),
            ("simplify_child_particles_render", 1.0),
            ("simplify_volumes", 1.0),
        ):
            if hasattr(render, key):
                try:
                    setattr(render, key, value)
                    applied["changes"].append(key)
                except Exception:
                    pass
    if req == "8gb" and render is not None and hasattr(render, "use_persistent_data"):
        try:
            render.use_persistent_data = False
            persistent = False
            applied["changes"].append("use_persistent_data")
        except Exception:
            pass
    applied["persistent_data"] = persistent
    return applied
`;

export function cyclesDeviceHelperPython(): string {
  return `${CyclesDeviceHelperPython.trim()}\n\n${CyclesVramHelperPython.trim()}\n`;
}

export function buildCyclesDevicePrologue(opts?: {
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
}): string {
  const cfg = normalizeDevicePresetConfig(opts);
  return `${cyclesDeviceHelperPython()}\n_ONSET_CYCLES_DEVICE = _onset_configure_cycles_device(${JSON.stringify(cfg.device)}, ${JSON.stringify(cfg.denoise)})\n`;
}
