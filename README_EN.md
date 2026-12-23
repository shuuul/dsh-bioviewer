# dsh-bioviewer

**English** · [中文](README.md)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

Biomolecules, cryo-EM density maps, crystallographic electron density, small
molecules, marker models and MD trajectories, rendered in the
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. The
plugin registers file viewers with
[`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) and draws
them with [Mol\*](https://molstar.org) via
[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react) — the same
viewer as the [BioViewer VS Code extension](https://github.com/shuuul/bioviewer).

![A cryo-EM density map with a fitted model](docs/screenshots/em-map.jpeg)

## Features

- Structures, density maps, crystallographic data, small molecules, Chimera
  markers and MD trajectories in the sidebar; markers draw on top of a map
- Click one MD coordinate file and the plugin pairs it with a topology from the
  same folder, then loads the pair
- **Crystallography**: `.mtz`, `.sfcif`, `.sf` and `*.sf.cif` reflection files
  are synthesized into 2Fo-Fc / Fo-Fc maps by the embedded crystallography wasm
  engine; you can also load X-ray density and its model from PDBe via
  `xray:1cbs` or the workspace `+` menu. The inspector offers a Coot view
  preset, symmetry mates, 3D residue labels, dual-contour and spherical carve
- The **BioViewer workspace** is one sidebar tab holding MolStudio's own tab bar:
  each structure, map, crystallography map, marker set and trajectory gets a tab,
  and closing the workspace releases all of them
- Metrics (Q-score / map-model CC / DockQ / half-map FSC / pLDDT), Align
  (TM-align and US-align), Fit map (FlashVESPER on WebGPU or the CPU pool) and
  trajectory analysis, and optional DAQ cryo-EM validation work out of the box; six wasm engines ship inside the
  plugin, so they work offline
- The playback bar supports timestamps, frame stepping, loop modes and range
  trimming; the inspector plots RMSD / Rg / RMSF curves and can also compute a
  pairwise RMSD matrix
- The validation dashboard plots distributions, clicks outliers to focus them,
  finds poor regions and exports JSON / CSV / scored mmCIF; the toolbar exports
  publication images (mm/cm/in/px sizes and ppi), animations (PNG ZIP / WebM /
  MP4), GLB/OBJ/STL/USDZ geometry and Blender scenes
- The workspace `+` menu browses the session workspace (or local files) and
  opens what you pick, and fetches entries from PDB / X-ray Density (PDBe) /
  AlphaFold DB / EMDB
- Every format also accepts `.gz`; the viewer follows DSH's light/dark theme and
  locale; a rewritten file **replaces** its object instead of stacking a second one
- Tools for the model: `bio_open` / `bio_add` put a file or database entry on
  screen, `bio_measure` / `bio_align` read numbers back

## Screenshots

![Protein, RNA and DNA of Cas9](docs/screenshots/nucleic-acids.jpeg)

![A ligand in its binding pocket](docs/screenshots/ligand.jpeg)

![The workspace browser](docs/screenshots/workspace.jpeg)

## Supported formats

| Kind | Extensions | Reader / engine |
| --- | --- | --- |
| Structure | `pdb` `ent` | `pdb` |
| Structure | `cif` `mmcif` `mcif` `bcif` | `mmcif` |
| Volume | `mrc` `map` `ccp4` | `ccp4` |
| Crystallography | `mtz` | `mtz` (embedded crystallography engine synthesizes 2Fo-Fc / Fo-Fc) |
| Crystallography | `sfcif` `sf` | `sfcif` (structure-factor CIF; `*.sf.cif` is recognized too) |
| Molecule | `sdf` `sd` | `sdf` |
| Molecule | `mol` | `mol` |
| Molecule | `mol2` | `mol2` |
| Molecule | `pdbqt` | `pdbqt` |
| Molecule | `gro` | `gro` |
| Molecule | `xyz` | `xyz` |
| Marker model | `cmm` | drawn by MolStudio as spheres and tubes |
| MD trajectory | `xtc` | `xtc` |
| MD trajectory | `trr` | `trr` |
| MD trajectory | `dcd` | `dcd` |
| MD trajectory | `nc` `nctraj` `ncdf` | `nctraj` |
| MD trajectory | `lammpstrj` | `lammpstrj` |

Every extension also works with a `.gz` suffix (`1abc.pdb.gz`, `map.mrc.gz`,
`reflections.mtz.gz`); `*.sf.cif` accepts `.gz` too.

A trajectory is a **pair**: the coordinate file loads together with a topology or
structure file, and the topology may be `.psf`, `.prmtop`, `.top`, or any
structure format (`pdb`, `gro`, …). The plugin finds the partner by name — see
Usage below.

## Install

Needs **DSH 0.3.0-rc.1** or newer (verified on 0.3.0-rc.4; `cordis` 4.2.1,
Node.js 24.22.3+, React 19.3 in the client) and **dsh-better-sidebar 0.34.0** or
newer (the plugin declares `>=0.34.0 <0.36.0`, verified on 0.35.1).

```sh
dsh plugin --profile web add dsh-bioviewer
dsh plugin --profile web add dsh-better-sidebar@latest
```

Without better-sidebar the plugin loads but shows no viewer. For development
against a local checkout:

```sh
bun install && bun run build
dsh plugin --profile web add "link:$PWD"
```

## Marketplace

The plugin is listed in the marketplace that reads the GitHub `dsh-plugin` topic
and in the [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
directory. Storefront shots live in `screenshots.json`. The icon is the one the
[BioViewer VS Code extension](https://github.com/shuuul/bioviewer) uses,
`resources/img/icon.png`.

## Usage

Open the **BioViewer workspace** from the sidebar `+` menu. It is a single
sidebar tab whose body is MolStudio's own tab bar, so several structures, maps,
crystallography maps, marker sets and trajectories can be open at once; closing
the workspace tab releases all of them.

- **File tree / chat links**: clicking a supported file still opens its own tab
  (and a rewritten file reloads in place). Reloading an `.mtz` or structure-factor
  CIF replaces every channel map that file produced (2Fo-Fc / Fo-Fc / Anom / Map)
  instead of stacking another copy.
- **Into the workspace**: use the file row's menu → "Open in BioViewer workspace",
  or browse the session directory from the workspace `+` menu.
- **Crystallography**: click `.mtz`, `.sfcif`, `.sf` or `*.sf.cif` directly, or
  choose **X-ray Density (PDBe)** in the workspace `+` menu and enter a PDB id
  (for example `1cbs`); it loads the model `1CBS` plus `1CBS 2Fo-Fc` and
  `1CBS Fo-Fc`. The inspector's Crystallography section toggles symmetry mates,
  3D residue labels and the Coot view preset; the volume inspector adjusts
  dual-contour levels and spherical carve.
- **Trajectories**: click the coordinate file (`.xtc`, `.dcd`, `.lammpstrj`, …).
  The plugin lists the siblings in that folder, pairs them (exact stem first, then
  the longest common prefix, then a single leftover), and loads the pair. When no
  topology is found the error names the format to add instead of failing quietly;
  `+` menu → "Load trajectory" lets you pick both files by hand. The inspector
  then plots RMSD / Rg / RMSF, and the playback bar steps frames and trims ranges.
- **File browser and export**: the workspace `+` menu's "Open file" and "Load
  trajectory" browse the current session's workspace, with local files available
  as a second source; the toolbar's export menu writes images, animations, 3D
  geometry and Blender scenes.

`.gz` files behave exactly like their uncompressed form.

## Agent opens and analysis

`bio_open` takes a path or a `pdb:` / `alphafold:` / `emdb:` / `xray:` entry and
opens a **new MolStudio tab** in the workspace (opening the sidebar tab first
when the workspace is not mounted). Objects are addressed by their canvas label —
the labels `bio_measure` uses. `bio_add` stacks into the workspace's **active**
tab with the same `target` (a map onto a structure, markers onto a map, another
PDB). `xray:1cbs` (also `xray-density:1cbs`) loads the `1CBS` structure plus the
`1CBS 2Fo-Fc` and `1CBS Fo-Fc` maps. With no workspace mounted both fall back to
the per-file viewer (a file tab, or the hidden structure tab). `title` is
optional. `delivered: true` means the client received the request; `false` means
the sidebar was not mounted and it was queued. An unsupported extension is
refused with the list of supported ones.

Trajectories follow the same rule: `bio_open` on a coordinate file pairs it with a
sibling topology using the rules above and loads the pair; when nothing pairs, one
line says what is missing.

`bio_measure` reads the objects on the workspace's active tab (or the most
recently opened file tab) and returns **numbers only** — it never changes the view
or opens anything. The metric decides which objects are needed: `qscore` / `cc`
want a structure plus a map, `dockq` a reference and a mobile structure, `fsc` two
half maps, `geometry` / `prediction` a single structure, and `trajectory` a single
MD trajectory structure. `labels` are matched against canvas labels; an unknown
label or a wrong kind answers `unknown-label` / `wrong-kind`. For example
`bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })` returns the
Q-score and atom inclusion, `metric: "cc"` returns CC_mask / CC_box / CC_peaks,
and `bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` returns
clashscore, Ramachandran and MolProbity numbers.

The `trajectory` metric returns `framesAnalyzed`, `frameIndices`, `timesPs`,
`rmsd` and `rg` for at most the first 200 frames, plus per-residue RMSF `count`,
`mean`, `max` and at most 512 sampled points (`stride` / `sampled` report
down-sampling); the pairwise RMSD matrix is not returned — use the viewer for
the full curves and matrix. Example:
`bio_measure({ metric: "trajectory", labels: ["run.xtc"] })`.

`bio_align` superposes each mobile onto the reference; `method` is `us-align`
(default), `tm-align` or `sequence`, and the result carries per-mobile RMSD,
TM-score and the aligned residue count. For example
`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`. `bio_measure` is
read-only; `bio_align` applies the superposition to the canvas (the same transform
the toolbar's superpose uses) without creating objects. Both are bounded by a
60-second budget, and a timeout, a missing client or an engine failure comes back
as one line carrying an error code.

## Development

Bun **1.5.0**. `bun run verify:fast` is the pre-push and CI gate. Architecture and
host contracts are in [AGENTS.md](AGENTS.md); work items are tracked in the
[spec index](specs/README.md); historical evidence is in
[docs/VERIFICATION.md](docs/VERIFICATION.md). Structures, maps, molecules, markers
and trajectories for manual checks live in [samples/](samples/) and are not part of
the npm package. Crystallography needs no local fixture: X-ray Density (PDBe)
in the workspace `+` menu can load `1cbs` directly.

```sh
bun install
bun run verify:fast
```

## Limitations

- The trajectory analysis tool returns only the first 200 frames and at most 512
  RMSF samples, and omits the pairwise RMSD matrix; use the inspector plots for
  the full curves and matrix.
- One object per open: `bio_open` always opens a new tab and never moves the
  current object into another tab.
- Trajectory pairing only looks in the same folder; a topology kept elsewhere has
  to go through `+` menu → "Load trajectory".
- `*.sf.cif` is not a standalone extension: a file-tree click first matches the
  mmCIF viewer, but loading still recognizes structure-factor CIF; if a host has
  custom viewer priorities, prefer `.sfcif` or `.sf`.

## License

[**MIT + NO CLAUDE License (MITNC-1.0)**](LICENSE) (SPDX: `LicenseRef-MITNC-1.0`).

The license is based on MIT and excludes Anthropic PBC and its affiliates
(including Claude, Claude Code and related systems) under Section 2. The full
terms and definitions of an Excluded Party are in [LICENSE](LICENSE) (text from
[OpenAgents' MITNC-1.0](https://github.com/OpenAgentsInc/openagents/blob/main/LICENSE));
redistributions and derivative works must retain that exclusion.

> **Bundled runtime notice**: MITNC-1.0 applies only to the `dsh-bioviewer` host
> and client integration source code in this repository. Published builds bundle
> compiled `@molstudio/core` and `@molstudio/react` artifacts, which are
> **proprietary, closed-source software** under the MolStudio Academic and
> Non-Profit Software License (free for accredited academic and non-profit
> research only; modifying, decompiling, disassembling, reverse engineering, or
> commercial use without a separate written license is strictly prohibited).
> Bundled `@molstudio/flashvesper` is governed by the **Purdue University
> Academic and Non-Profit Research License** (Kihara Lab; commercial use
> prohibited without authorization). Optional DAQ weights are never bundled and
> remain subject to Kihara Lab's upstream license when downloaded on demand.
