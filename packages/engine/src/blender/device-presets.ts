/**
 * Blender 4.x/5.x Cycles GPU/CPU device and denoiser presets.
 * Generates self-contained Python helpers that safely probe requested GPU backends
 * and gracefully fall back to CPU + OPENIMAGEDENOISE with a clear stderr note.
 */

export const BlenderDevicePresets = ['auto', 'optix', 'cuda', 'metal', 'cpu'] as const;
export type BlenderDevicePreset = (typeof BlenderDevicePresets)[number];

export const BlenderDenoisePresets = ['auto', 'optix', 'oidn', 'off'] as const;
export type BlenderDenoisePreset = (typeof BlenderDenoisePresets)[number];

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

export function cyclesDeviceHelperPython(): string {
  return `${CyclesDeviceHelperPython.trim()}\n`;
}

export function buildCyclesDevicePrologue(opts?: {
  device?: BlenderDevicePreset;
  denoise?: BlenderDenoisePreset;
}): string {
  const cfg = normalizeDevicePresetConfig(opts);
  return `${cyclesDeviceHelperPython()}\n_ONSET_CYCLES_DEVICE = _onset_configure_cycles_device(${JSON.stringify(cfg.device)}, ${JSON.stringify(cfg.denoise)})\n`;
}
