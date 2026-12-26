# Camera lens, rack focus, and editorial blocking

Use for deterministic lens selection, rule-of-thirds staging, restrained handheld motion, and focus pulls. Decide the delivery aspect before blocking.

## Lens language

| Full-frame focal length | Best use | Watch for |
|---|---|---|
| 24 mm | Spatial establishing, mechanism context, deliberate immersion | Stretched edges, tiny labels, excessive distortion |
| 35 mm | Environmental explanation and moving through an assembly | Busy background and uneven subject fill |
| 50 mm | Neutral hero acting and general mechanism shots | Flat staging if every shot uses it |
| 85 mm | Product detail, hands/props, compressed editorial close-ups | Shallow space, clipped gestures, focus hunting |

```python
camera.data.lens = 50
camera.data.sensor_width = 36
camera.data.clip_start = 0.01
camera.data.clip_end = 200
camera.data.dof.use_dof = True
camera.data.dof.focus_object = focus_target
camera.data.dof.aperture_fstop = 4.0
```

Do not switch focal length to repair a composition that a camera move can fix. For vertical delivery, reblock rather than cropping a landscape master.

## Rule-of-thirds blocking

Place the hero joint, eye, or active mechanism near a third intersection; leave the cleaner third/quadrant for typography. Project representative world anchors with `bpy_extras.object_utils.world_to_camera_view` for first/middle/last motion frames. Require finite normalized coordinates in the intended safe rectangle and a positive camera-space depth.

Keep lead room in the direction of motion. For opposing parts, stage a clear screen-left/screen-right relationship and avoid reversing it without a motivated cut.

## Rack focus

Animate the focus object's world position, not both focus object and focus distance. Keyframe it on the first subject for 12 frames, hold, move to the second subject over 10–18 frames, then hold. Use BEZIER with AUTO_CLAMPED handles for an eased pull or LINEAR for a mechanically exact pull. Check that the aperture does not make both subjects unreadably soft.

## Subtle handheld curves

Add handheld noise only after the main camera move is solved. In Blender 5.x, iterate channel bags in the slotted action and add NOISE modifiers to rotation F-curves, not focal length:

```python
from math import radians
action = camera.animation_data.action
fcurves = [fc for layer in action.layers for strip in layer.strips
           for bag in strip.channelbags for fc in bag.fcurves]
for fc in fcurves:
    if fc.data_path == 'rotation_euler':
        noise = fc.modifiers.new('NOISE')
        noise.scale = 18.0
        noise.strength = radians(0.035 if fc.array_index != 2 else 0.02)
        noise.depth = 1
        noise.phase = 17.0 + fc.array_index
```

The fixed phase makes the noise repeatable. Keep translation noise below `0.0015 m`; remove it entirely from precision CAD and orthographic explanation shots. QA the noise at final fps for seasickness, focus pumping, safe-area drift, and one-frame orientation snaps.
