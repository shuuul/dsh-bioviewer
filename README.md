# dsh-bioviewer

[English](README_EN.md) · **中文**

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧边栏里查看生物大分子、冷冻电镜密度图、晶体学电子密度图、小分子、标记模型与 MD 轨迹。插件向 [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) 注册预览器，用 [Mol\*](https://molstar.org)（[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react)）渲染，与 [BioViewer VS Code 扩展](https://github.com/shuuul/bioviewer) 同一套 viewer。

![冷冻电镜密度图与拟合模型](docs/screenshots/em-map.jpeg)

## 功能

- **多格式侧边栏预览与工作台**：支持结构、密度图、晶体学结构因子、小分子、Chimera 标记、MD 轨迹（自动配对同目录拓扑）与只读沙箱 PyMOL `.pse` 会话；所有格式支持 `.gz`，文件改写时替换重载，跟随 DSH 明暗主题与语言
- **表面、选区与标注**：11 种渲染样式（含离线程 WASM 分子/高斯表面）、命名选区与口袋区、库仑 ESP / 亲脂性 MLP / 外场映射、5 类非共价相互作用、3D 距离/角度/二面角测量、自定义残基 3D 标签与导出自动色条
- **结构分析与建模**：US-align / TM-align 叠合、WASM 构象 Morph、生物组装体切换、`.pdbqt`/`.sdf` 对接构象浏览与 3D Move Model、实空间 Jiggle Fit、水分子查找与校验、口袋检测、2D SVG 配体相互作用图、XL-MS 交联约束，以及完整验证指标（pLDDT/PAE、Q-score/CC/FSC、lDDT/DockQ、立体化学、可选 DAQ 3D ResNeXt-18）
- **冷冻电镜与晶体学**：FlashVESPER Mode B 拟合（WebGPU / CPU 池）、RELION `.star`/CryoSPARC `.cs`/`.mrcs` 2D 分类与取向诊断、去噪（Hide Dust）、Color Zone/Sample/Radial、体积运算与封闭分子量/SASA、`.mtz`/`.sfcif`/`*.sf.cif` 及 PDBe X-ray 2Fo-Fc/Fo-Fc 图（双等高线、对称 mates、Coot 预设）；六个 WASM 引擎内嵌分发，离线可用
- **裁切、切片、场景导演、命令面板与导出**：相机 Z-slab 与 6 个裁切面（含 GPU 实体封口）、2D/3D 正交体切片、Saved Scenes 与关键帧 Storyboard、轨迹回放与 RMSD/Rg/RMSF 分析、`Cmd+K` 命令面板与会话脚本日志，以及出版图片（mm/cm/in/px 与 ppi）、MP4/WebM/PNG 动画、3D 几何与 Blender 导出
- **扩展数据库与 Agent 工具**：工作台 `+` 菜单可浏览工作区/本机文件，并拉取 PDB、X-ray Density、AlphaFold DB、EMDB、PubChem、PDB CCD、SMILES 3D 与 ESM Atlas；模型侧提供 `bio_open` / `bio_add` / `bio_measure` / `bio_align` 工具

## 截图

![Cas9 的蛋白、RNA 与 DNA](docs/screenshots/nucleic-acids.jpeg)

![结合口袋中的配体](docs/screenshots/ligand.jpeg)

![工作区浏览器](docs/screenshots/workspace.jpeg)

## 支持的格式

| 类别 | 扩展名 | reader / 引擎 |
| --- | --- | --- |
| 结构 | `pdb` `ent` | `pdb` |
| 结构 | `pqr` | `pqr` |
| 结构 | `cif` `mmcif` `mcif` `bcif` | `mmcif` |
| 体数据 | `mrc` `map` `ccp4` | `ccp4` |
| 体数据 | `dsn6` `brix` | `dsn6` |
| 体数据 | `cube` `cub` | `cube` |
| 体数据 | `dx` `dxbin` | `dx` |
| 体数据 | `dscif` | `dscif`（DensityServer CIF；普通 `.cif` 仍按 mmCIF 结构打开） |
| 晶体学 | `mtz` | `mtz`（内嵌晶体学引擎合成 2Fo-Fc / Fo-Fc） |
| 晶体学 | `sfcif` `sf` | `sfcif`（结构因子 CIF；`*.sf.cif` 也按此处理） |
| 小分子 | `sdf` `sd` | `sdf` |
| 小分子 | `mol` | `mol` |
| 小分子 | `mol2` | `mol2` |
| 小分子 | `pdbqt` | `pdbqt` |
| 小分子 | `gro` | `gro` |
| 小分子 | `xyz` | `xyz` |
| 结构 | `data` `lammps` `lammpsdata` | `lammps_data`（`.data` 是 MolStudio 约定的 LAMMPS 数据文件扩展名） |
| 标记模型 | `cmm` | MolStudio 画成球与管 |
| PyMOL 会话 | `pse` | 只读沙箱 PyMOL 会话解析器（不执行嵌入 Python） |
| MolViewSpec | `mvsj` `mvsx` | MolStudio `loadMolViewSpec`（支持嵌入资源和 `.mvsx` 归档） |
| MD 轨迹 | `xtc` | `xtc` |
| MD 轨迹 | `trr` | `trr` |
| MD 轨迹 | `dcd` | `dcd` |
| MD 轨迹 | `nc` `nctraj` `ncdf` | `nctraj` |
| MD 轨迹 | `lammpstrj` | `lammpstrj` |

每个扩展名也都支持 `.gz`（`1abc.pdb.gz`、`map.mrc.gz`、`reflections.mtz.gz`）；`*.sf.cif` 同样支持 `.gz`。

轨迹是一个**成对**的东西：坐标文件要跟一个拓扑或结构文件一起加载，拓扑可以是 `.psf`、`.prmtop`、`.top`，也可以是任意结构格式（`pdb`、`gro` 等）。插件按文件名找同伴，见下面的「使用」。

`.lammpstrj` 仍然走成对轨迹（上面的 `lammpstrj` 坐标格式）；MolStudio 0.8 虽然在其类型里列出了 `lammps_traj_data`，但公开的 `loadStructure` / `loadStructureSequence` 在运行时拒绝这个 reader，所以插件不把它伪装成可打开格式。LAMMPS 单结构数据用 `lammps_data`。

## 安装

需要 **DSH 0.3.x**（≥ 0.3.0-rc.1）或 **0.4.x**（≥ 0.4.0-rc.1）——插件声明 `^0.3.0-rc.1 || ^0.4.0-rc.1`——在 0.4.0-rc.2 上验证；`cordis` 4.3.0、Node.js 24.22.3+，客户端跑 React 19.3。另需 **dsh-better-sidebar 0.34.0** 或更新版本（插件声明 `>=0.34.0 <0.37.0`，在 0.36.0 上验证）。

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

侧边栏 `+` 菜单打开「BioViewer 工作台」——它只有一个侧边栏标签，里面是 MolStudio 自己的标签栏，可以同时放多个结构、密度图、晶体学图、标记和轨迹，关掉工作台标签就一起释放。

- **文件树 / 聊天链接**点击受支持的文件，仍按原来的方式开独立标签（文件被改写时按标签替换重载）。`.mtz` 与结构因子 CIF 重载时会替换同一文件生成的全部通道图（2Fo-Fc / Fo-Fc / Anom / Map），不会叠加。
- **送进工作台**：在文件树上打开该文件的行菜单，选「在 BioViewer 工作台中打开」；或者用工作台里的 `+` 菜单浏览工作区目录。
- **晶体学**：直接点 `.mtz`、`.sfcif`、`.sf` 或 `*.sf.cif`；或者在工作台 `+` 菜单选 **X-ray Density (PDBe)** 输入 PDB id（如 `1cbs`），会加载模型 `1CBS` 与两张图 `1CBS 2Fo-Fc`、`1CBS Fo-Fc`。检查器的 Crystallography 区可切换对称 mates、3D 残基标签和 Coot 视图预设；体积检查器可调正负双等高线和球形裁切。
- **轨迹**：直接点坐标文件（`.xtc`、`.dcd`、`.lammpstrj` 等），插件会列出同目录的候选拓扑，按同名 → 最长公共前缀 → 唯一剩下的顺序配对，然后成对加载。找不到拓扑会明确告诉你缺哪一种文件，而不是转圈或空画布；这时用 `+` 菜单的「加载轨迹」手动挑拓扑和坐标也可以。加载后在检查器里查看 RMSD / Rg / RMSF 图，回放条可逐帧步进与裁剪区间。
- **文件浏览器与导出**：工作台的 `+` 菜单里「打开文件」和「加载轨迹」都能浏览当前会话的工作区，也可以切到本机文件；工具栏的导出菜单可出图、导出动画、3D 几何与 Blender 场景。

`.gz` 与未压缩文件用法相同。

## Agent 打开与分析

`bio_open` 的 `target` 是路径或 `pdb:` / `alphafold:` / `emdb:` / `xray:` / `pubchem:` / `ccd:` / `smiles:` / `esmatlas:` 条目，在「BioViewer 工作台」里打开一个**新的 MolStudio 标签**（工作台还没打开时会先打开那个侧边栏 tab）；对象以画布标签出现，也就是 `bio_measure` 用的标签。`bio_add` 用同样的 `target` 把对象叠进工作台的**当前**标签（密度图叠结构、标记叠密度图、再开一个 PDB）。`xray:1cbs`（也接受 `xray-density:1cbs`）加载 `1CBS` 结构与 `1CBS 2Fo-Fc`、`1CBS Fo-Fc` 两张图。没有挂载工作台时，两者回退到原来的 per-file viewer（文件 tab 或隐藏的结构 tab）。`title` 可选。`delivered: true` 表示已到达客户端；`false` 表示侧边栏未挂载、已排队。不支持的扩展名会被拒绝，并列出可支持格式。

轨迹走同一套规则：`bio_open` 一个坐标文件时，插件按上面同样的配对规则在同目录找拓扑，找到就加载成对的对象；找不到就以一行错误说明缺什么。

`bio_measure` 读取工作台当前标签（没有工作台时退回最近打开的文件 tab）上已打开的对象并**只返回数字**，不改动视图，也不打开任何东西。`metric` 决定需要哪些对象：`qscore` / `cc` 要一个结构和一张密度图，`dockq` 要参考结构和移动结构，`fsc` 要两张半图，`geometry` / `prediction` 只要一个结构，`trajectory` 只要一个 MD 轨迹结构。`labels` 按画布标签匹配，标签未知或类型不符会返回 `unknown-label` / `wrong-kind`。例：`bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })` 返回 Q-score 与原子包含率，`metric: "cc"` 返回 CC_mask / CC_box / CC_peaks 等，`bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` 返回 clashscore、Ramachandran 与 MolProbity。

`trajectory` 返回前最多 200 帧的 `framesAnalyzed`、`frameIndices`、`timesPs`、`rmsd`、`rg`，以及逐残基 RMSF 的 `count`、`mean`、`max` 和最多 512 个采样点（`stride` / `sampled` 说明是否降采样）；不返回成对 RMSD 矩阵，完整矩阵与曲线在查看器里看。例：`bio_measure({ metric: "trajectory", labels: ["run.xtc"] })`。

`bio_align` 把 `mobiles` 逐个叠合到 `reference` 上，`method` 可选 `us-align`（默认）/ `tm-align` / `sequence`，返回每个移动结构的 RMSD、TM-score 与对齐残基数。例：`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`。`bio_measure` 只读；`bio_align` 会把叠合变换应用到画布（与工具栏的 superpose 一致），但不新建对象。两者都受 60 秒预算限制，超时、没有客户端或引擎失败都会以带错误码的单行消息返回。

`bio_sequence` 把 1–64 个结构/小分子文件按顺序合成一个序列对象（`loadStructureSequence`），默认开新工作台标签，`mode: "add"` 叠入当前标签，`sort` 可选 `natural`（默认，按文件名自然排序）或 `none`（保留传入顺序）。它只接受结构/小分子帧，不接收体数据或轨迹。

`bio_analyze` 扩展现有 `bio_measure` 之外的结构/体数据分析：`sasa`（SASA）、`volume`（体积/表面积/分子量估算）、`pockets`（口袋）、`waters`（在密度图里找水峰）、`water-check`（水分子质量检查）和 `daq`（DAQ 局部验证）。标签顺序与 `bio_measure` 一样由 metric 固定；大数组会被截断并用 `*Truncated` 标记。

`bio_interactions` 检测结构内的非共价相互作用；同时给出 `ligand` 时把 `target` 当受体检测 docking 相互作用。`bio_fit` 用 FlashVESPER 把一个结构/体数据拟合到参考密度图（默认应用最佳位姿，`applyBest: false` 只报告）；`bio_morph` 在两个结构间生成 morph 轨迹对象；`bio_docking` 从 `.pdbqt` / 多构象 `.sdf` 加载对接位姿；`bio_crosslinks` 评估交联约束文件并可选绘出连接。它们都作用于当前活动 BioViewer，并返回有界 JSON（位姿/接触/交联列表分别截断到 10/200/50 条）。

导出（图片、视频、Blender、几何、MolViewSpec 等）现在通过 `saveFile` 直接写入会话工作区：浏览器不再弹下载，宿主用 `ctx.fs.writeBytes` 写到会话当前目录；同名文件会自动编号为 `name (1).ext`，不会覆盖已有文件。写入遵守会话当前的 DSH 文件沙箱：`read-only` 会话会拒绝导出，`workspace-write` 只允许写入会话工作区。

## 开发

Bun **1.5.0**。`bun run verify:fast` 是 pre-push 与 CI 的门禁。架构与宿主契约见 [AGENTS.md](AGENTS.md)；规格见 [规格索引](specs/README.md)；旧版证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。手动核对用的结构、密度图、小分子、标记与轨迹样例在 [samples/](samples/)，不随 npm 包分发。

```sh
bun install
bun run verify:fast
```

## 已知限制

- 轨迹分析工具只返回前 200 帧与最多 512 个 RMSF 采样点，并省略成对 RMSD 矩阵；完整曲线与矩阵请用检查器里的图。
- 一次只开一个对象：`bio_open` 每次都会新建标签，不会把当前对象搬进另一个标签。
- 轨迹配对只看同一个目录，拓扑在别处时要走 `+` 菜单的「加载轨迹」。
- `*.sf.cif` 不是独立扩展名：文件树点击会先落到 mmCIF 预览器，但加载时仍识别为结构因子 CIF；如果宿主有自定义预览器优先级，建议命名为 `.sfcif` 或 `.sf`。

## 许可证

[**MIT + NO CLAUDE License (MITNC-1.0)**](LICENSE)（SPDX：`LicenseRef-MITNC-1.0`）。

许可证基于 MIT，并在第 2 节排除 Anthropic PBC 及其关联方（包括 Claude、Claude Code 等系统）。完整条款与例外定义见 [LICENSE](LICENSE)（详见 [MITNC-1.0](http://www.mitnc.com/)）；再分发或衍生作品必须保留该排除条款。

> **内置运行时许可说明**：MITNC-1.0 仅适用于本仓库的宿主与客户端胶水源码。打包产物中内置的 `@molstudio/core` 与 `@molstudio/react` 属于**闭源专有软件**（MolStudio Academic and Non-Profit Software License），仅限高校及非营利科研机构免费使用，**禁止修改、反编译、反汇编、逆向工程或未经授权的商业使用与再分发**。内置的 `@molstudio/flashvesper` 遵循 **Purdue University Academic and Non-Profit Research License**（Kihara Lab，禁止未经授权的商业使用）；可选 DAQ 评估权重不随包内置，按需下载后遵循 Kihara Lab 上游协议。
