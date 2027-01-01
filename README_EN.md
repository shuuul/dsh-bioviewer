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

- **Multi-format sidebar & workspace**: View structures, density maps, crystallographic data, small molecules, Chimera markers, auto-paired MD trajectories, and sandboxed read-only PyMOL `.pse` sessions; all formats accept `.gz`, reload in place on edits, and follow DSH light/dark theme and locale
- **Surfaces, selections & annotations**: 11 representations (including off-thread WASM Molecular & Gaussian surfaces), named selections & pocket zones, Coulombic ESP / lipophilicity MLP / external field mapping, 5-class non-covalent interactions, 3D distance/angle/dihedral measurements, custom residue callout labels, and auto-derived export colorbars
- **Structure analysis & modeling**: US-align / TM-align superposition, WASM conformational morphing, biological assembly switching, `.pdbqt`/`.sdf` docking pose browser & 3D Move Model, real-space Jiggle Fit, water finding/checking, pocket detection, 2D SVG ligand diagrams, XL-MS crosslinks, and validation metrics (pLDDT/PAE, Q-score/CC/FSC, lDDT/DockQ, stereochemistry, optional DAQ 3D ResNeXt-18)
- **Cryo-EM & crystallography**: FlashVESPER Mode B fitting (WebGPU / CPU pool), RELION `.star`/CryoSPARC `.cs`/`.mrcs` 2D class browser & orientation diagnostics, Hide Dust, Color Zone/Sample/Radial, volume arithmetic & enclosed MW/SASA, `.mtz`/`.sfcif`/`*.sf.cif` & PDBe X-ray 2Fo-Fc/Fo-Fc maps (dual contour, symmetry mates, Coot preset); all six WASM engines ship embedded for offline use
- **Clipping, slices, storyboards, command palette & export**: Camera Z-slab & 6 clipping planes (with GPU solid interior capping), 2D/3D orthogonal volume slices, Saved Scenes & keyframe storyboards, trajectory playback with RMSD/Rg/RMSF plots, `Cmd+K` command palette & script log, and publication PNG/TIFF/JPEG, MP4/WebM/PNG animations, 3D geometry, and Blender export
- **Extended databases & agent tools**: Workspace `+` menu browses session/local files and fetches PDB, X-ray Density, AlphaFold DB, EMDB, PubChem, PDB CCD, SMILES 3D, and ESM Atlas; model tools `bio_open` / `bio_add` / `bio_measure` / `bio_align` drive the viewer programmatically

## Screenshots

![Protein, RNA and DNA of Cas9](docs/screenshots/nucleic-acids.jpeg)

![A ligand in its binding pocket](docs/screenshots/ligand.jpeg)

![The workspace browser](docs/screenshots/workspace.jpeg)

## Supported formats

| Kind | Extensions | Reader / engine |
| --- | --- | --- |
| Structure | `pdb` `ent` | `pdb` |
| Structure | `pqr` | `pqr` |
| Structure | `cif` `mmcif` `mcif` `bcif` | `mmcif` |
| Volume | `mrc` `map` `ccp4` | `ccp4` |
| Volume | `dsn6` `brix` | `dsn6` |
| Volume | `cube` `cub` | `cube` |
| Volume | `dx` `dxbin` | `dx` |
| Volume | `dscif` | `dscif` (DensityServer CIF; a plain `.cif` still opens as an mmCIF structure) |
| Crystallography | `mtz` | `mtz` (embedded crystallography engine synthesizes 2Fo-Fc / Fo-Fc) |
| Crystallography | `sfcif` `sf` | `sfcif` (structure-factor CIF; `*.sf.cif` is recognized too) |
| Molecule | `sdf` `sd` | `sdf` |
| Molecule | `mol` | `mol` |
| Molecule | `mol2` | `mol2` |
| Molecule | `pdbqt` | `pdbqt` |
| Molecule | `gro` | `gro` |
| Molecule | `xyz` | `xyz` |
| Structure | `data` `lammps` `lammpsdata` | `lammps_data` (`.data` is MolStudio's LAMMPS data-file extension) |
| Marker model | `cmm` | drawn by MolStudio as spheres and tubes |
| PyMOL session | `pse` | sandboxed read-only PyMOL session loader (no Python execution) |
| MolViewSpec | `mvsj` `mvsx` | MolStudio `loadMolViewSpec` (embedded resources and `.mvsx` archives) |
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

`.lammpstrj` still follows that paired-trajectory route (the `lammpstrj`
coordinate format above). MolStudio 0.8 lists `lammps_traj_data` in its type
surface, but its public `loadStructure` / `loadStructureSequence` reject that
reader at runtime, so the plugin does not advertise it as openable. LAMMPS
single-structure data uses `lammps_data`.

## Install

Needs **DSH 0.3.x** (≥ 0.3.0-rc.1) or **0.4.x** (≥ 0.4.0-rc.1) — the plugin
declares `^0.3.0-rc.1 || ^0.4.0-rc.1` — verified on 0.4.0-rc.2; `cordis` 4.3.0,
Node.js 24.22.3+, React 19.3 in the client. Also needs
**dsh-better-sidebar 0.34.0** or newer (the plugin declares `>=0.34.0 <0.37.0`,
verified on 0.36.0).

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

`bio_open` takes a path or a `pdb:` / `alphafold:` / `emdb:` / `xray:` / `pubchem:` / `ccd:` / `smiles:` / `esmatlas:` entry and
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

`bio_sequence` merges 1–64 ordered structure/molecule files into one sequence
object (`loadStructureSequence`). It opens a new workspace tab by default,
stacks into the active tab with `mode: "add"`, and accepts `sort: "natural"`
(default, natural filename order) or `sort: "none"` (supplied order). Volumes
and trajectories are not valid frames.

`bio_analyze` adds the analysis beyond `bio_measure`: `sasa`, `volume`
(volume/surface area/estimated molecular weight), `pockets`, `waters` (find
water peaks in a map), `water-check`, and `daq` local validation. Label order is
fixed by the metric just like `bio_measure`; large arrays are capped and flagged
with `*Truncated`.

`bio_interactions` detects non-covalent interactions within a structure, or
receptor/ligand docking interactions when `ligand` is supplied. `bio_fit` fits a
structure or volume into a reference map with FlashVESPER (the best pose is
applied by default; `applyBest: false` only reports it). `bio_morph` generates a
morph trajectory object between two structures. `bio_docking` loads docking
poses from a `.pdbqt` or multi-pose `.sdf`, and `bio_crosslinks` evaluates a
crosslink restraint file and optionally draws the links. All act on the active
BioViewer and return bounded JSON (the pose/contact/crosslink lists are capped
at 10/200/50 entries).

Exports (images, video, Blender, geometry, MolViewSpec, and more) now go through
`saveFile` into the session workspace instead of a browser download. The host
writes with `ctx.fs.writeBytes` to the session working directory; an existing
name is automatically numbered as `name (1).ext` rather than overwritten. Writes
follow the session's DSH file sandbox: a `read-only` session refuses exports,
and `workspace-write` permits only the session workspace.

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
terms and definitions of an Excluded Party are in [LICENSE](LICENSE) (see
[MITNC-1.0](http://www.mitnc.com/));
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
