# dsh-bioviewer

**English** · [中文](README.md)

Biomolecules, cryo-EM density maps, small molecules, marker models and MD
trajectories, rendered in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
sidebar. The plugin registers file viewers with
[`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) and draws
them with [Mol\*](https://molstar.org) via
[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react) — the same
viewer as the [BioViewer VS Code extension](https://github.com/shuuul/bioviewer).

![A cryo-EM density map with a fitted model](docs/screenshots/em-map.jpeg)

## Features

- Structures, density maps, small molecules, Chimera markers and MD trajectories
  in the sidebar; markers draw on top of a map
- Click one MD coordinate file and the plugin pairs it with a topology from the
  same folder, then loads the pair
- The **BioViewer workspace** is one sidebar tab holding MolStudio's own tab bar:
  each structure, map, marker set and trajectory gets a tab, and closing the
  workspace releases all of them
- Metrics (Q-score / map-model CC / DockQ / half-map FSC / pLDDT), Align
  (TM-align and US-align) and Fit map (VESPER) work out of the box; the compute
  runs in wasm kernels shipped inside the plugin, so it works offline
- The workspace `+` menu browses the session workspace (or local files) and opens
  what you pick
- Every format also accepts `.gz`; the viewer follows DSH's light/dark theme and
  locale; a rewritten file **replaces** its object instead of stacking a second one
- Tools for the model: `bio_open` / `bio_add` put a file or database entry on
  screen, `bio_measure` / `bio_align` read numbers back

## Screenshots

![Protein, RNA and DNA of Cas9](docs/screenshots/nucleic-acids.jpeg)

![A ligand in its binding pocket](docs/screenshots/ligand.jpeg)

![The workspace browser](docs/screenshots/workspace.jpeg)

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
| MD trajectory | `nc` `nctraj` `ncdf` | `nctraj` |
| MD trajectory | `lammpstrj` | `lammpstrj` |

Every extension also works with a `.gz` suffix (`1abc.pdb.gz`, `map.mrc.gz`).

A trajectory is a **pair**: the coordinate file loads together with a topology or
structure file, and the topology may be `.psf`, `.prmtop`, `.top`, or any
structure format (`pdb`, `gro`, …). The plugin finds the partner by name — see
Usage below.

## Install

Needs **DSH 0.3.0-rc.1** or newer (verified on 0.3.0-rc.2; `cordis` 4.2.0,
Node.js 24.22.3+, React 19.3 in the client) and **dsh-better-sidebar 0.34.0** or
newer (the plugin declares `>=0.34.0 <0.35.0`, verified on 0.34.1).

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
marker sets and trajectories can be open at once; closing the workspace tab
releases all of them.

- **File tree / chat links**: clicking a supported file still opens its own tab
  (and a rewritten file reloads in place). This is the path that keeps
  better-sidebar's reload-after-write contract.
- **Into the workspace**: use the file row's menu → "Open in BioViewer workspace",
  or browse the session directory from the workspace `+` menu.
- **Trajectories**: click the coordinate file (`.xtc`, `.dcd`, `.lammpstrj`, …).
  The plugin lists the siblings in that folder, pairs them (exact stem first, then
  the longest common prefix, then a single leftover), and loads the pair. When no
  topology is found the error names the format to add instead of failing quietly;
  `+` menu → "Load trajectory" lets you pick both files by hand.
- **File browser**: the workspace `+` menu's "Open file" and "Load trajectory"
  browse the current session's workspace, with local files available as a second
  source.

`.gz` files behave exactly like their uncompressed form.

## Agent opens and analysis

`bio_open` takes a path or a `pdb:` / `alphafold:` / `emdb:` entry and opens a
**new MolStudio tab** in the workspace (opening the sidebar tab first when the
workspace is not mounted). Objects are addressed by their canvas label — the
labels `bio_measure` uses. `bio_add` stacks into the workspace's **active** tab
with the same `target` (a map onto a structure, markers onto a map, another PDB).
With no workspace mounted both fall back to the per-file viewer (a file tab, or
the hidden structure tab). `title` is optional. `delivered: true` means the
client received the request; `false` means the sidebar was not mounted and it was
queued. An unsupported extension is refused with the list of supported ones.

Trajectories follow the same rule: `bio_open` on a coordinate file pairs it with a
sibling topology using the rules above and loads the pair; when nothing pairs, one
line says what is missing.

`bio_measure` reads the objects on the workspace's active tab (or the most
recently opened file tab) and returns **numbers only** — it never changes the view
or opens anything. The metric decides which objects are needed: `qscore` / `cc`
want a structure plus a map, `dockq` a reference and a mobile structure, `fsc` two
half maps, and `geometry` / `prediction` a single structure. `labels` are matched
against canvas labels; an unknown label or a wrong kind answers `unknown-label` /
`wrong-kind`. For example `bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })`
returns the Q-score and atom inclusion, `metric: "cc"` returns CC_mask / CC_box /
CC_peaks, and `bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` returns
clashscore, Ramachandran and MolProbity numbers.

`bio_align` superposes each mobile onto the reference; `method` is `us-align`
(default), `tm-align` or `sequence`, and the result carries per-mobile RMSD,
TM-score and the aligned residue count. For example
`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`. `bio_measure` is
read-only; `bio_align` applies the superposition to the canvas (the same transform
the toolbar's superpose uses) without creating objects. Both are bounded by a
60-second budget, and a timeout, a missing client or an engine failure comes back
as one line carrying an error code.

## Development

Bun **1.4.5**. `bun run verify:fast` is the pre-push and CI gate. Architecture and
host contracts are in [AGENTS.md](AGENTS.md); work items are tracked in the
[spec index](specs/README.md); historical evidence is in
[docs/VERIFICATION.md](docs/VERIFICATION.md). Structures, maps, molecules, markers
and trajectories for manual checks live in [samples/](samples/) and are not part of
the npm package.

```sh
bun install
bun run verify:fast
```

## Limitations

- Trajectories load and play; per-frame analysis such as RMSD or RMSF is not
  exposed yet, and every `bio_measure` metric is about a single structure.
- One object per open: `bio_open` never moves the current object into another tab.
- Trajectory pairing only looks in the same folder; a topology kept elsewhere has
  to go through `+` menu → "Load trajectory".

## License

MIT
