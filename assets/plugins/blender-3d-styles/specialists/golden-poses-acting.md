# Golden poses and readable character acting

Use for strong silhouette keys, clear line of action, anticipation/follow-through, and wrist-safe hand acting. Validate the pose at delivery size, not only in a close viewport.

## Golden-pose construction

1. Draw one line of action from head through hips. A useful gesture has a directional spine, weighted support, and an intentional negative-space shape.
2. Place hands and forearms outside the torso silhouette unless contact is the point of the pose. Preserve gaps between upper arm, forearm, and torso; avoid tangencies at the chin, shoulder, and prop edge.
3. Check both hands, both feet, face direction, and the active prop in a solid black silhouette. If the action cannot be explained without surface detail, reblock it.
4. Use an asymmetric bounding shape, not a collapsed line or an extremely narrow strip. Inspect the actual delivery camera and representative motion extremes.

## Acting rhythm

- **Anticipation:** 4–10 frames opposite the main action, with weight staying over a valid support.
- **Action:** one dominant trajectory; avoid every joint arriving on the same frame.
- **Overshoot and settle:** hand/prop first or last according to intent, then 3–8 frames of damped follow-through through wrist, elbow, shoulder, and spine.
- **Hold:** keep micro-motion alive but preserve the golden silhouette and prop contact. Do not add noise to a contact-constrained hand.

## Quaternion wrist contract

Use quaternion channels for LowerArm and Hand. Before comparison, normalize quaternions and make adjacent signs compatible (`q` and `-q` are the same orientation). Default QA limits: relative wrist orientation `≤120°`, gimbal-flip danger near `170–180°`, and orientation change `≤65° per frame`.

```python
previous = current_quat.copy()
next_quat.make_compatible(previous)  # prevent a sign-only 360-degree path
```

Respect the character's rig axes and rest pose. A 120° generic threshold is a safety gate, not permission to force every rig to that angle. Reduce it for stylized hands or props with narrower grips.

## Contact and telemetry

For an expected grip/contact, use signed surface distance: `0–5 mm` passes, `>5 mm` is floating, and `<-1 mm` is penetration. Record exact world positions and quaternions at every frame:

```json
{
  "frames": [{
    "frame": 1,
    "timeSec": 0.0333333333,
    "joints": {
      "LeftLowerArm": {"pos": [0.2, 0.9, 0], "quat": [0, 0, 0, 1]},
      "LeftHand": {"pos": [0.35, 0.9, 0], "quat": [0, 0, 0, 1]}
    },
    "contacts": [{"actorBone": "LeftHand", "targetId": "cup", "distanceMeters": 0.002, "expectedContact": true}]
  }]
}
```

Run `onset review pose-contact pose-scene.json --json`, then inspect flagged frames visually. Repair the source keys and rebake/re-export telemetry; never hide violations by deleting contacts or widening thresholds after the shot is approved.
