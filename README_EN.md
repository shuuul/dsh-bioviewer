# dsh-bioviewer

**English** · [中文](README.md)

View biomolecular structures, cryo-EM maps and small molecules in the
[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. The
plugin registers viewers with [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar)
and renders them with [Mol\*](https://molstar.org) via
[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react) — the same
stack as the [BioViewer VS Code extension](https://github.com/shuuul/bioviewer).

![A cryo-EM map with its fitted model in BioViewer](docs/screenshots/em-map.jpeg)

## Features

- PDB / mmCIF / Binary CIF, MRC maps, small molecules, and Chimera `.cmm` markers (can overlay a map)
- The toolbar's **Metrics** (Q-score / map-model CC / DockQ / half-map FSC / pLDDT), **Align** (superposition, including TM-align and US-align) and **Fit map** (VESPER fitting) are all driven by embedded wasm
- `.gz` on every format; a "BioViewer" tab lists workspace files, and the "BioViewer workspace" tab holds several objects in MolStudio's own tab bar; follows the DSH theme and language
- Reloads **replace** the old object when the file is rewritten
- The model can call `bio_open` to open a file or a database entry (`pdb:1cbs`, `alphafold:P00533`, `emdb:EMD-1234`) as a new MolStudio tab in the workspace

## Density-map acceleration (Wasm)

All four of [`@molstudio/core`](https://www.npmjs.com/package/@molstudio/core)'s
WebAssembly kernels are embedded as base64 in `lib/client.js`, so they travel with the
plugin: no extra asset route, no `node_modules`, CDN or build-machine path, and they work
offline.

| Kernel | Size | What it does |
| --- | --- | --- |
| surface | 674,683 B | Density-map isosurfaces (marching cubes), plus the US-align kernels used for superposition |
| metrics | 673,047 B | Validation scores: Q-score, map-model CC, DockQ, half-map FSC, pLDDT |
| trajectory | 217,080 B | MD trajectory coordinate decoding |
| vesper | 553,489 B | Flash fitting of a structure or map into a density map (Fit map), with a second CPU-pool worker |

At runtime the worker tier is tried first (the UI thread stays free), then the same wasm
on the main thread, and only then Mol\*'s own isosurface. `bun run sync:molstudio-assets`
regenerates the assets from the installed `@molstudio/core`, and
`tests/wasm-asset.test.ts` fails on a version or byte drift.

Same grid, same iso level, same triangle count, the two marching-cubes implementations
head to head (Chrome 157 / V8, single thread, real EMDB data):

| Grid meshed | Triangles | Mol\* JS kernel | wasm kernel | Speedup |
| --- | --- | --- | --- | --- |
| 65³ | 10 k | 9 ms | <1 ms | 22.8× |
| 113³ | 117 k | 35 ms | 4 ms | 9.2× |
| 146³ | 112 k | 58 ms | 6 ms | 9.1× |
| 251³ | 3.2 M | 440 ms | 97 ms | 4.6× |

The denser the surface, the closer the ratio gets to its floor: about 2-5× once a grid
produces millions of triangles (a 10-million-triangle noise grid measured 3.4×).

Periodic solid isosurfaces use Mol\*'s GPU texture-mesh (the `useGpu` gate). Opening a
typical cryo-EM map **does not start a worker**. Wasm accelerates the CPU path only:
wireframe, missing float textures, software GL. Oversized grids downsample in-process
with wasm `ds_from_staging`; if the reduced grid fits, it then takes the GPU path.

On real hardware (ANGLE Metal, Apple M2 Pro): a 300³ periodic solid opens in ~455–473 ms
(no worker, texture-mesh), with iso-drag around 17 ms; wireframe iso runs ~1 s → ~120 ms;
a 512³ map downsamples to 256³ then stays on GPU (open 2.9 → 1.3 s, iso ~4 s → ~14–17 ms).

The dependency is **0.3.5**: viewport styles, camera motion and saved views, structure
superposition, pLDDT legends, sequence palettes, surface overlays, PAE, MD trajectories,
validation metrics, VESPER fitting, recipes and `<StudioWorkspace>` all live in
`<Studio>`, and the four kernels above are what back them. A malformed map or an empty
structure fails visibly (the load rejects, the partial state is cleaned up, and the pane
shows the error with a retry); an EMDB map whose author-recommended contour cannot be
fetched opens at its parsed contour; marker sets are validated before being cloned; and
closing a tab aborts in-flight fetches and rejects later loads with
`MolStudio has been disposed.`

## Screenshots

![Protein, RNA and DNA of Cas9 in one BioViewer tab](docs/screenshots/nucleic-acids.jpeg)

![Imatinib in its Abl kinase binding pocket](docs/screenshots/ligand.jpeg)

![The BioViewer workspace tab listing structures, maps and ligands](docs/screenshots/workspace.jpeg)

## Supported formats

| Kind | Extensions | Mol\* reader |
| --- | --- | --- |
| Structure | `pdb` `ent` | `pdb` |
| Structure | `cif` `mmcif` `mcif` `bcif` | `mmcif` |
| Volume | `mrc` `map` `ccp4` | `ccp4` |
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
| MD trajectory | `nc`, `nctraj`, `ncdf` | `nctraj` |
| MD trajectory | `lammpstrj` | `lammpstrj` |

Every extension also works with a `.gz` suffix (`1abc.pdb.gz`, `map.mrc.gz`, …).

## Install

Requires **DSH 0.2.2-rc.5** or newer (`cordis` 4.1.0, Node.js 24.9+), plus **dsh-better-sidebar 0.33.0** or newer (the plugin declares `>=0.30.0 <0.34.0`).

```sh
dsh plugin --profile web add dsh-bioviewer
dsh plugin --profile web add dsh-better-sidebar@latest
```

Without better-sidebar the plugin loads but shows nothing. From a local checkout:

```sh
bun install && bun run build
dsh plugin --profile web add "link:$PWD"
```

## Marketplace

The plugin is listed by GitHub `dsh-plugin` topic crawlers and the
[awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)
catalog. Storefront shots live in `screenshots.json`. The icon is the same
DNA-and-protein mark as the [BioViewer VS Code extension](https://github.com/shuuul/bioviewer)
(`resources/img/icon.png`).

## Usage

Open the "BioViewer" tab from the sidebar `+` menu to browse workspace files, or
open the "BioViewer workspace" tab — still a single sidebar tab, whose body is
MolStudio's own tab bar, so several structures, maps and marker sets live side by
side and closing that one tab disposes them all. Clicking a supported file in the
file tree or a chat link keeps opening a per-file tab (the host reloads that
descriptor after a successful model write); to push a file into the workspace,
open the file's row menu and choose "Open in BioViewer workspace". `.gz` files
work like their uncompressed twins.

## Agent opens and analysis

`bio_open` takes a path or a `pdb:` / `alphafold:` / `emdb:` entry and opens a
**new MolStudio tab inside the "BioViewer workspace"** (opening that sidebar tab
first when it is not mounted); the object appears under its canvas label, which
is what `bio_measure` matches. `bio_add` uses the same `target` to stack an
object into the workspace's **active** tab (overlay a map on a structure, draw
markers on a map, load a second PDB). With no workspace mounted, both fall back
to the per-file viewer (a file tab or the hidden structure tab). `title` is
optional. `delivered: true` means it reached a client; `false` means the sidebar
is not mounted and the request is queued. Unsupported extensions are refused with
the supported list.

`bio_measure` reads objects already open on the workspace's active tab (falling
back to the newest per-file tab when no workspace is mounted) and returns
**numbers only**; it changes nothing and opens nothing. The `metric` decides what
it needs: `qscore` / `cc` take a structure and a density map, `dockq` takes a
reference and a mobile structure, `fsc` takes two half maps, and `geometry` /
`prediction` take one structure. `labels` match the labels shown on the canvas;
an unknown label or a mismatched kind returns `unknown-label` / `wrong-kind`.
Example: `bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })`
returns Q-score and atom inclusion, `metric: "cc"` returns CC_mask / CC_box /
CC_peaks, and `bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` returns
clashscore, Ramachandran and MolProbity.

`bio_align` superposes each entry in `mobiles` onto `reference`; `method` may be
`us-align` (the default), `tm-align` or `sequence`, and the result carries the
RMSD, TM-score and aligned residue count per mobile. Example:
`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`. `bio_measure` only
reads; `bio_align` applies the superposition transform to the live canvas (the
same operation the toolbar runs) without creating objects. Both are bound to a
60 s budget and report a timeout, a missing client or an engine failure as one
line carrying the error code.

## Development

Bun **1.4.5**. `bun run verify:fast` is the pre-push and CI gate. Architecture
and host contracts: [AGENTS.md](AGENTS.md). Specs: [spec index](specs/README.md).
Older evidence lives in [docs/VERIFICATION.md](docs/VERIFICATION.md). Ready-to-open
structure, map, molecule and marker fixtures live in [samples/](samples/); they are not
shipped in the npm package.

```sh
bun install
bun run verify:fast
```

## Limitations

`bio_open` opens one object per MolStudio tab; nothing moves an existing object
into a new tab.

## License

MIT
