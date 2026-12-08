# Third-Party Open-Source Notices

The original offline runtimes in `story-theater-styles` are clean-room deterministic implementations inspired by architectural and algorithmic ideas from the following MIT-licensed open-source projects. **No copyrighted game assets, textures, fonts, or audio from Mojang / Microsoft / Minecraft are copied or bundled anywhere in this plugin.** All pixel block textures (16×16) and character skins (64×64) are 100% procedurally synthesized offline from deterministic seeded PRNGs.

---

## 1. `bs-community/skinview3d`

- Repository: https://github.com/bs-community/skinview3d
- License: MIT License
- Copyright (c) Blessing Skin Team & Contributors
- Reference scope: Six-joint blocky humanoid rig proportions (head, body, Classic 4px / Slim 3px arms, legs, outer hat/jacket/sleeve shells, cape pivot), crisp `THREE.NearestFilter` pixel UV mapping concepts, and procedural walk/run/idle/wave joint oscillation geometry used as design inspiration for `story-theater/voxel-character.js`.

```text
MIT License

Copyright (c) Blessing Skin Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. `bridge-mind/voxelcraft`

- Repository: https://github.com/bridge-mind/voxelcraft
- License: MIT License
- Copyright (c) bridge-mind Contributors
- Reference scope: Procedural 16×16 pixel tile atlas generation, neighbor-based hidden-face culling, per-vertex corner voxel ambient occlusion (AO) shading, and day/sunset/night atmosphere + warm torch point-light staging concepts used as design inspiration for `story-theater/voxel-textures.js` and `story-theater/voxel-world.js`.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 3. `mattatz/THREE.Watercolor`

- Repository: https://github.com/mattatz/THREE.Watercolor
- License: MIT License
- Copyright (c) mattatz
- Reference scope: Cold-press watercolor paper grain modulation, pigment edge-darkening (wet-edge pooling / backrun), and multi-wash translucent layering concepts adapted for deterministic offline Canvas2D rendering in `story-theater/onset-watercolor-kit.js`.

```text
MIT License

Copyright (c) mattatz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
