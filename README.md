# dsh-bioviewer

[English](README_EN.md) · **中文**

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧边栏里查看生物大分子、冷冻电镜密度图、小分子、标记模型与 MD 轨迹。插件向 [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) 注册预览器，用 [Mol\*](https://molstar.org)（[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react)）渲染，与 [BioViewer VS Code 扩展](https://github.com/shuuul/bioviewer) 同一套 viewer。

![冷冻电镜密度图与拟合模型](docs/screenshots/em-map.jpeg)

## 功能

- 结构、密度图、小分子、Chimera 标记与 MD 轨迹都能在侧边栏里看；标记可以和密度图叠在一起
- 点一个 MD 坐标文件，插件会在同一目录里找拓扑自动配对，成对加载
- 「BioViewer 工作台」只占一个侧边栏标签，里面是 MolStudio 自己的标签栏：结构、密度图、标记、轨迹各占一个标签，关掉工作台就一起释放
- 工具栏里的 Metrics（Q-score / map-model CC / DockQ / 半图 FSC / pLDDT）、Align（含 TM-align 与 US-align）和 Fit map（VESPER）都开箱可用，计算走随插件分发的内嵌 wasm，离线也能跑
- 工作台的 `+` 菜单可以直接浏览当前会话的工作区目录（也可以切到本机文件）挑文件打开
- 所有格式支持 `.gz`；跟随 DSH 的明暗主题与界面语言；文件被改写时**替换**重载而不是叠加
- 模型侧有工具：`bio_open` / `bio_add` 把文件或数据库条目送进工作台，`bio_measure` / `bio_align` 读回数字

## 截图

![Cas9 的蛋白、RNA 与 DNA](docs/screenshots/nucleic-acids.jpeg)

![结合口袋中的配体](docs/screenshots/ligand.jpeg)

![工作区浏览器](docs/screenshots/workspace.jpeg)

## 支持的格式

| 类别 | 扩展名 | Mol\* reader |
| --- | --- | --- |
| 结构 | `pdb` `ent` | `pdb` |
| 结构 | `cif` `mmcif` `mcif` `bcif` | `mmcif` |
| 体数据 | `mrc` `map` `ccp4` | `ccp4` |
| 小分子 | `sdf` `sd` | `sdf` |
| 小分子 | `mol` | `mol` |
| 小分子 | `mol2` | `mol2` |
| 小分子 | `pdbqt` | `pdbqt` |
| 小分子 | `gro` | `gro` |
| 小分子 | `xyz` | `xyz` |
| 标记模型 | `cmm` | MolStudio 画成球与管 |
| MD 轨迹 | `xtc` | `xtc` |
| MD 轨迹 | `trr` | `trr` |
| MD 轨迹 | `dcd` | `dcd` |
| MD 轨迹 | `nc` `nctraj` `ncdf` | `nctraj` |
| MD 轨迹 | `lammpstrj` | `lammpstrj` |

每个扩展名也都支持 `.gz`（`1abc.pdb.gz`、`map.mrc.gz`）。

轨迹是一个**成对**的东西：坐标文件要跟一个拓扑或结构文件一起加载，拓扑可以是 `.psf`、`.prmtop`、`.top`，也可以是任意结构格式（`pdb`、`gro` 等）。插件按文件名找同伴，见下面的「使用」。

## 安装

需要 **DSH 0.3.0-rc.1** 或更新版本（在 0.3.0-rc.2 上验证；`cordis` 4.2.0、Node.js 24.22.3+，客户端跑 React 19.3），以及 **dsh-better-sidebar 0.34.0** 或更新版本（插件声明 `>=0.34.0 <0.36.0`，在 0.35.1 上验证）。

```sh
dsh plugin --profile web add dsh-bioviewer
dsh plugin --profile web add dsh-better-sidebar@latest
```

没有 better-sidebar 时插件会加载，但不显示 viewer。开发用本地检出：

```sh
bun install && bun run build
dsh plugin --profile web add "link:$PWD"
```

## 市场上架

插件会出现在读取 GitHub `dsh-plugin` topic 的市场，以及 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 目录。商店图见 `screenshots.json`。图标与 [BioViewer VS Code 扩展](https://github.com/shuuul/bioviewer) 共用 `resources/img/icon.png`。

## 使用

侧边栏 `+` 菜单打开「BioViewer 工作台」——它只有一个侧边栏标签，里面是 MolStudio 自己的标签栏，可以同时放多个结构、密度图、标记和轨迹，关掉工作台标签就一起释放。

- **文件树 / 聊天链接**点击受支持的文件，仍按原来的方式开独立标签（文件被改写时按标签替换重载）。
- **送进工作台**：在文件树上打开该文件的行菜单，选「在 BioViewer 工作台中打开」；或者用工作台里的 `+` 菜单浏览工作区目录。
- **轨迹**：直接点坐标文件（`.xtc`、`.dcd`、`.lammpstrj` 等），插件会列出同目录的候选拓扑，按同名 → 最长公共前缀 → 唯一剩下的顺序配对，然后成对加载。找不到拓扑会明确告诉你缺哪一种文件，而不是转圈或空画布；这时用 `+` 菜单的「加载轨迹」手动挑拓扑和坐标也可以。
- **文件浏览器**：工作台的 `+` 菜单里「打开文件」和「加载轨迹」都能浏览当前会话的工作区，也可以切到本机文件。

`.gz` 与未压缩文件用法相同。

## Agent 打开与分析

`bio_open` 的 `target` 是路径或 `pdb:` / `alphafold:` / `emdb:` 条目，在「BioViewer 工作台」里打开一个**新的 MolStudio 标签**（工作台还没打开时会先打开那个侧边栏 tab）；对象以画布标签出现，也就是 `bio_measure` 用的标签。`bio_add` 用同样的 `target` 把对象叠进工作台的**当前**标签（密度图叠结构、标记叠密度图、再开一个 PDB）。没有挂载工作台时，两者回退到原来的 per-file viewer（文件 tab 或隐藏的结构 tab）。`title` 可选。`delivered: true` 表示已到达客户端；`false` 表示侧边栏未挂载、已排队。不支持的扩展名会被拒绝，并列出可支持格式。

轨迹走同一套规则：`bio_open` 一个坐标文件时，插件按上面同样的配对规则在同目录找拓扑，找到就加载成对的对象；找不到就以一行错误说明缺什么。

`bio_measure` 读取工作台当前标签（没有工作台时退回最近打开的文件 tab）上已打开的对象并**只返回数字**，不改动视图，也不打开任何东西。`metric` 决定需要哪些对象：`qscore` / `cc` 要一个结构和一张密度图，`dockq` 要参考结构和移动结构，`fsc` 要两张半图，`geometry` / `prediction` 只要一个结构。`labels` 按画布标签匹配，标签未知或类型不符会返回 `unknown-label` / `wrong-kind`。例：`bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })` 返回 Q-score 与原子包含率，`metric: "cc"` 返回 CC_mask / CC_box / CC_peaks 等，`bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` 返回 clashscore、Ramachandran 与 MolProbity。

`bio_align` 把 `mobiles` 逐个叠合到 `reference` 上，`method` 可选 `us-align`（默认）/ `tm-align` / `sequence`，返回每个移动结构的 RMSD、TM-score 与对齐残基数。例：`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`。`bio_measure` 只读；`bio_align` 会把叠合变换应用到画布（与工具栏的 superpose 一致），但不新建对象。两者都受 60 秒预算限制，超时、没有客户端或引擎失败都会以带错误码的单行消息返回。

## 开发

Bun **1.4.5**。`bun run verify:fast` 是 pre-push 与 CI 的门禁。架构与宿主契约见 [AGENTS.md](AGENTS.md)；规格见 [规格索引](specs/README.md)；旧版证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。手动核对用的结构、密度图、小分子、标记与轨迹样例在 [samples/](samples/)，不随 npm 包分发。

```sh
bun install
bun run verify:fast
```

## 已知限制

- 轨迹只做加载与播放：还没有逐帧的 RMSD / RMSF 之类分析，`bio_measure` 的指标都是针对单个结构的。
- 一次只开一个对象：`bio_open` 不会把当前对象搬进另一个标签。
- 轨迹配对只看同一个目录，拓扑在别处时要走 `+` 菜单的「加载轨迹」。

## 许可证

MIT
