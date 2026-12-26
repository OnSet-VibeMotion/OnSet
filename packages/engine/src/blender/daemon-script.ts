/**
 * Clean-room warm-worker protocol. Architecture inspired by Apache-2.0
 * EL4CTEO/rust-blender-mcp and persistent headless-worker patterns; no source copied.
 * Only framed stdout lines are IPC: arbitrary Blender/Python logs remain harmless.
 */
export const BlenderDaemonSentinel = 'ONSET_BLENDER_DAEMON_V1:';

export interface FastBridgeCapability {
  available: boolean;
  package: 'rust-blender-mcp' | '@el4cteo/rust-blender-mcp' | null;
  executable: string | null;
}

export interface BlenderDaemonCapabilities {
  protocol: 'onset-blender-daemon-v1';
  warmDaemon: true;
  fastBridge: FastBridgeCapability;
}

export interface BlenderDaemonUnavailable {
  ok: true;
  available: false;
  reason: string;
  capabilities: BlenderDaemonCapabilities;
}

export interface BlenderDaemonStarted {
  ok: true;
  available: true;
  pid: number;
  executable: string;
  capabilities: BlenderDaemonCapabilities;
  server: unknown;
}

export interface BlenderDaemonCommand {
  op: 'ping' | 'exec' | 'scene_summary' | 'save_checkpoint' | 'restore_checkpoint' | 'quit' | (string & {});
  code?: string;
  path?: string;
}

export interface BlenderDaemonResponse<T = unknown> {
  ok: boolean;
  available: true;
  id: string;
  data?: T;
  error?: { type?: string; message: string; traceback?: string };
}

export function blenderDaemonPythonSource(): string {
  return String.raw`import bpy
import json
import os
import sys
import traceback

SENTINEL = "ONSET_BLENDER_DAEMON_V1:"


def emit(request_id, ok, data=None, error=None):
    record = {"id": request_id, "ok": ok}
    if data is not None:
        record["data"] = data
    if error is not None:
        record["error"] = error
    # Force a fresh frame even if user exec code printed chatter without a newline.
    print("\n" + SENTINEL + json.dumps(record, sort_keys=True, separators=(",", ":"), allow_nan=False), flush=True)


def scene_summary():
    scene = bpy.context.scene
    objects = []
    for obj in sorted(scene.objects, key=lambda item: item.name):
        objects.append({
            "name": obj.name,
            "type": obj.type,
            "location": [round(float(value), 6) for value in obj.location],
            "visible": not obj.hide_render,
        })
    return {
        "blend": bpy.data.filepath,
        "scene": scene.name,
        "frame": scene.frame_current,
        "object_count": len(objects),
        "objects": objects,
        "camera": scene.camera.name if scene.camera else None,
    }


def execute(command):
    op = command.get("op")
    if op == "ping":
        return {"pid": os.getpid(), "blender": bpy.app.version_string, "protocol": 1}
    if op == "scene_summary":
        return scene_summary()
    if op == "exec":
        code = command.get("code")
        if not isinstance(code, str) or not code.strip():
            raise ValueError("exec requires a non-empty code string")
        namespace = {"__name__": "__onset_daemon__", "bpy": bpy}
        exec(compile(code, "<onset-daemon-exec>", "exec"), namespace, namespace)
        result = namespace.get("result")
        if result is not None:
            json.dumps(result, allow_nan=False)
        return {"result": result}
    if op in ("save_checkpoint", "restore_checkpoint"):
        blend = command.get("path")
        if not isinstance(blend, str) or not blend or not blend.lower().endswith(".blend"):
            raise ValueError(op + " requires a .blend path")
        if "\x00" in blend or "\n" in blend or "\r" in blend:
            raise ValueError("checkpoint path contains an invalid character")
        if op == "save_checkpoint":
            bpy.ops.wm.save_as_mainfile(filepath=blend, check_existing=False)
            return {"path": blend, "saved": True}
        bpy.ops.wm.open_mainfile(filepath=blend, check_existing=False)
        return {"path": blend, "restored": True, "scene": scene_summary()}
    if op == "quit":
        return {"quitting": True}
    raise ValueError("unknown daemon operation: " + str(op))


for line in sys.stdin:
    request_id = None
    try:
        command = json.loads(line)
        if not isinstance(command, dict):
            raise ValueError("command must be a JSON object")
        request_id = command.get("id")
        if not isinstance(request_id, str):
            raise ValueError("command id must be a string")
        data = execute(command)
        emit(request_id, True, data=data)
        if command.get("op") == "quit":
            break
    except Exception as exc:
        emit(request_id, False, error={
            "type": type(exc).__name__,
            "message": str(exc),
            "traceback": traceback.format_exc(limit=8),
        })
`;
}

/** Short alias for callers that already operate within the Blender namespace. */
export const daemonPythonSource = blenderDaemonPythonSource;
