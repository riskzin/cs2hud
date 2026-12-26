# Third-party notices

ChudHUD's source code is released under the MIT License (see `LICENSE`). The
third-party code and assets listed below are included in this repository under
their own terms; the MIT License does not apply to them.

## Round win probability — mortenlein/eon

The CT round win-probability estimate in `packages/shared/src/winprob.ts`
(logistic model, 51 engineered terms, including the Firepower bar on the HUD)
is adapted from [mortenlein/eon](https://github.com/mortenlein/eon)
(`src/server/win-prob.js` + `src/server/data/winprob-logistic.json`), which is
distributed under the ISC License:

```text
ISC License

Copyright (c) Morten Lein

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

## Icon glyphs — drweissbrot/cs-hud

The icon glyphs in `apps/overlay/public/icons` (`armor.svg`,
`armor-helmet.svg`, `bomb.svg`, `dead.svg`, `defuse.svg` and `time.svg`) are
from [drweissbrot/cs-hud](https://github.com/drweissbrot/cs-hud), which is
distributed under the ISC License:

```text
ISC License

Copyright (c) 2023 Pierre Borgmann <cs-hud@drweissbrot.net>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

Other original ChudHUD artwork (UI graphics, packaging icon files and the
overlay styles) is covered by the repository's MIT License.

## Simple Radar map images — TLDR Media / readtldr.gg

The following radar images under `apps/overlay/public/radars/` are derived
from Simple Radar (<https://readtldr.gg/simpleradar>):

- `de_cache.webp`
- `de_dust2.webp`
- `de_mirage.webp`
- `de_nuke.webp`
- `de_nuke_lower.webp`

Simple Radar imagery is © TLDR Media, all rights reserved. It is included here
for local/private broadcast use only, is not open source, and is not relicensed
by the MIT License. Confirm permission and terms before redistributing a build
or using the art at a public event; replace these files with art you are
licensed to use if necessary.

## Counter-Strike 2 art — Valve Corporation

The following files are derived from Counter-Strike 2 game assets and remain
the property of Valve Corporation. They are included for local broadcast use
and are not relicensed by the MIT License. Counter-Strike and Counter-Strike 2
are trademarks of Valve Corporation.

**Map overview/radar art** under `apps/overlay/public/radars/`:

- `de_ancient.png`
- `de_anubis.png`
- `de_inferno.png`
- `de_overpass.png`
- `de_train.png`
- `de_train_lower.png`
- `de_vertigo.png`
- `de_vertigo_lower.png`

**Weapon and grenade silhouettes** under `apps/overlay/public/weapons/` (SVG
silhouettes described in the source as silhouettes from the CS2 files):
`ak47.svg`, `aug.svg`, `awp.svg`, `bizon.svg`, `c4.svg`, `cz75a.svg`,
`deagle.svg`, `decoy.svg`, `elite.svg`, `famas.svg`, `fiveseven.svg`,
`flashbang.svg`, `g3sg1.svg`, `galilar.svg`, `glock.svg`, `hegrenade.svg`,
`hkp2000.svg`, `incgrenade.svg`, `knife.svg`, `m249.svg`, `m4a1.svg`,
`m4a1_silencer.svg`, `mac10.svg`, `mag7.svg`, `molotov.svg`, `mp5sd.svg`,
`mp7.svg`, `mp9.svg`, `negev.svg`, `nova.svg`, `p250.svg`, `p90.svg`,
`revolver.svg`, `sawedoff.svg`, `scar20.svg`, `sg556.svg`, `smokegrenade.svg`,
`ssg08.svg`, `taser.svg`, `tec9.svg`, `ump45.svg`, `usp_silencer.svg` and
`xm1014.svg`.

Verify Valve's terms and event/league rules before redistributing these assets
or using them at a public event.

## Screenshots and demo imagery

Screenshots in `docs/` and `tests/visual/baselines/` are documentation captures
of the HUD. `docs/hud-cache.jpg` shows demo player photos and team logos loaded
from a local asset manifest that is not part of this repository; those marks
and photos remain the property of their respective owners.

## npm dependencies

JavaScript dependencies installed through npm (React, Vite, Express, ws, Zod,
Electron and others) are distributed under their own licenses; see the
respective package metadata in `node_modules`.
