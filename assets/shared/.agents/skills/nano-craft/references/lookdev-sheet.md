# Contact-Sheet Look-Dev, Tile Inspection & Closure Reference

Inspired by NVIDIA NVlabs/nanolize (Apache-2.0). Read only when running visual look-dev, QA tiling, or findings closure.

## 1-Call Contact-Sheet Look-Dev

- Sample 6–8 keyframes spanning opening, mid-acts, transitions, and end card into **one** labeled contact sheet (`onset review lookdev <dir> --sheet-out review/sheet.png`).
- Inspect framing, occlusion, lighting ratio, contrast spread, crushed blacks, blown highlights, and typography placement in one pass. Fix defects together before re-capturing.

## Unscaled `<=960px` Tile Inspection (`--tiles`)

Downscaled thumbnails hide hairline clipping, blurry text, z-fighting, shadow acne, and contact gaps. Use `--tiles`:

- `onset review lookdev <dir> --tiles --tiles-out review/tiles`
- Partitions any `(width, height)` into an exact integer, non-overlapping, balanced grid where every tile edge is `<= 960px` (remainder spread across rows/cols, max 1px delta — zero thin edge slivers, **zero scaling**).
- Coverage is tracked strictly as `seen_pixels / total_pixels`. Tiles in `pending` or `skipped` status **never** count toward `seen_pixels`.

## Findings Closure Ledger (`findings.json`)

Manage every defect and verification gap through canonical IDs (`source:shot:key[@place]`, `-` for whole-cut):

- `onset review findings add --ledger findings.json --source qc --shot S1 --key flicker --text "..."`
- `onset review findings add --ledger findings.json --source tile --shot S2 --key r0_c1 --text "Skipped tile" --unverified --why "timeout"`
- `onset review findings list findings.json --state open`
- `onset review findings settle qc:S1:flicker --ledger findings.json --state explained --by rule --why "planned strobe"`

State machine: `open -> note | repair | dismissed | explained | left` (append-only `history`; re-finding on a new `version` logs the previous settlement and reopens). **Skipped or unmeasured checks are explicitly `unverified`, never `pass`.**

## 4-Dimensional Cross-Cut Continuity Rubric (`CONT`)

Evaluate adjacent shots across four strict `yes | no` dimensions plus a concise `reason`:

- `same_film`: believable as one film made by one crew
- `same_time_and_weather`: consistent time of day, weather, and season
- `palette_consistent`: matching colors, contrast, and overall look
- `same_level_of_detail`: comparable geometry, texture, and finish density

Pass `--continuity-json` to `onset review findings add` to validate against the strict schema. Any `"no"` keeps the cut open for review.
