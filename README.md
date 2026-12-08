# dsh-bioviewer

[English](README_EN.md) · **中文**

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧边栏里查看生物大分子、冷冻电镜密度图与小分子。插件向 [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) 注册预览器，用 [Mol\*](https://molstar.org)（[`@molstudio/react`](https://www.npmjs.com/package/@molstudio/react)）渲染，与 [BioViewer VS Code 扩展](https://github.com/shuuul/bioviewer) 同一套 viewer。

![冷冻电镜密度图与拟合模型](docs/screenshots/em-map.jpeg)

## 功能

- PDB / mmCIF / Binary CIF、MRC 密度图、小分子，以及 Chimera `.cmm` 标记（可与密度图叠图）
- 工具栏里的 **Metrics**（Q-score / map-model CC / DockQ / 半图 FSC / pLDDT）、**Align**（结构叠合，含 TM-align 与 US-align）与 **Fit map**（VESPER 拟合）都由内嵌 wasm 驱动
- 所有格式支持 `.gz`；「BioViewer 工作台」用 MolStudio 自己的标签栏同时装多个结构、密度图与标记；跟随 DSH 明暗主题与界面语言
- 文件被改写时**替换**重载，不叠加
- 模型可用 `bio_open` 把文件或数据库条目（`pdb:1cbs`、`alphafold:P00533`、`emdb:EMD-1234`）打开成工作台里的一个新 MolStudio 标签

## 密度图加速（Wasm）

`@molstudio/core` 的四个 WebAssembly 内核全部由插件以 base64 内嵌进 `lib/client.js`，随插件分发：不新增资源路由，不依赖 `node_modules`、CDN 或构建机路径，离线可用。

| 内核 | 体积 | 作用 |
| --- | --- | --- |
| surface | 674,683 B | 密度图等值面（marching cubes），以及结构叠合用的 US-align |
| metrics | 673,047 B | Q-score、map-model CC、DockQ、半图 FSC、pLDDT 等验证指标 |
| trajectory | 217,080 B | MD 轨迹坐标解码 |
| vesper | 553,489 B | 把结构或密度图快速拟合进密度图（Fit map），另有一个 CPU 兜底 worker |

运行时先试 worker 里的引擎（不占界面线程），没有 worker 就用主线程里的同一份 wasm，两者都不可用才回落到 Mol\* 自己的等值面。资产由 `bun run sync:molstudio-assets` 从已安装的 `@molstudio/core` 重新生成，`tests/wasm-asset.test.ts` 会因版本或字节漂移失败。

同样的网格、同样的等值面、同样的三角形数，直接对比两套 marching cubes（Chrome 157 / V8，单线程，真实 EMDB 数据）：

| 重建的网格 | 三角形 | Mol\* JS 内核 | wasm 内核 | 倍数 |
| --- | --- | --- | --- | --- |
| 65³ | 10 k | 9 ms | <1 ms | 22.8× |
| 113³ | 117 k | 35 ms | 4 ms | 9.2× |
| 146³ | 112 k | 58 ms | 6 ms | 9.1× |
| 251³ | 3.2 M | 440 ms | 97 ms | 4.6× |

表面越密，倍数越接近下限：几百万三角形时约 2–5 倍（我们另用 1000 万三角形的噪声网格测得 3.4 倍）。

周期固体等值面走 Mol\* 的 GPU texture-mesh（`useGpu` 判定）。打开一张典型冷冻电镜密度图时**不启动 worker**。Wasm 只加速 CPU 路径：线框、没有 float 纹理、软件 GL。超过 GPU 纹理上限的网格在进程内用 wasm `ds_from_staging` 降采样，降完若能进 GPU 就走 GPU。

真机（ANGLE Metal，Apple M2 Pro）上：300³ 周期固体打开 ~455–473 ms（无 worker，texture-mesh），等值面拖动约 17 ms；线框 iso ~1 s → ~120 ms；512³ 先降到 256³ 再走 GPU，打开 2.9 → 1.3 s，iso ~4 s → ~14–17 ms。

依赖 **0.3.5**：视口样式、镜头动画与预设视角、结构叠合、pLDDT 图例、序列配色、表面叠加、PAE、MD 轨迹、验证指标、VESPER 拟合、recipe 与 `<StudioWorkspace>` 都在 `<Studio>` 里，上面四个内核就是它们的底座。损坏的密度图或空结构会直接报错（失败时拒绝并清掉半成品状态，面板给出错误和重试），EMDB 作者推荐阈值取不到时地图按解析阈值打开；标记集在克隆前先校验，关闭标签会中止在途请求，并把之后的加载拒绝为 `MolStudio has been disposed.`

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
| MD 轨迹 | `nc`, `nctraj`, `ncdf` | `nctraj` |
| MD 轨迹 | `lammpstrj` | `lammpstrj` |

每个扩展名也都支持 `.gz`（`1abc.pdb.gz`、`map.mrc.gz` 等）。

## 安装

需要 **DSH 0.2.2-rc.5** 或更新版本（`cordis` 4.1.0、Node.js 24.9+），以及 **dsh-better-sidebar 0.33.0** 或更新版本（插件声明 `>=0.30.0 <0.34.0`）。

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

侧边栏 `+` 菜单打开「BioViewer 工作台」——它只有一个侧边栏 tab，里面是 MolStudio 自己的标签栏，可同时放多个结构、密度图与标记，关掉工作台 tab 就一起释放。从文件树 / 聊天链接点击受支持的文件仍按原来的方式开独立 tab（文件被改写时按标签替换重载）；要把文件送进工作台，在文件树上打开该文件的行菜单，选「在 BioViewer 工作台中打开」。`.gz` 与未压缩文件用法相同。

## Agent 打开与分析

`bio_open` 的 `target` 是路径或 `pdb:` / `alphafold:` / `emdb:` 条目，在「BioViewer 工作台」里打开一个**新的 MolStudio 标签**（工作台还没打开时会先打开那个侧边栏 tab）；对象以画布标签出现，也就是 `bio_measure` 用的标签。`bio_add` 用同样的 `target` 把对象叠进工作台的**当前**标签（密度图叠结构、标记叠密度图、再开一个 PDB）。没有挂载工作台时，两者回退到原来的 per-file viewer（文件 tab 或隐藏的结构 tab）。`title` 可选。`delivered: true` 表示已到达客户端；`false` 表示侧边栏未挂载、已排队。不支持的扩展名会被拒绝，并列出可支持格式。

`bio_measure` 读取工作台当前标签（没有工作台时退回最近打开的文件 tab）上已打开的对象并**只返回数字**，不改动视图，也不打开任何东西。`metric` 决定需要哪些对象：`qscore` / `cc` 要一个结构和一张密度图，`dockq` 要参考结构和移动结构，`fsc` 要两张半图，`geometry` / `prediction` 只要一个结构。`labels` 按画布标签匹配，标签未知或类型不符会返回 `unknown-label` / `wrong-kind`。例：`bio_measure({ metric: "qscore", labels: ["1abc.pdb", "map.mrc"] })` 返回 Q-score 与原子包含率，`metric: "cc"` 返回 CC_mask / CC_box / CC_peaks 等，`bio_measure({ metric: "geometry", labels: ["1abc.pdb"] })` 返回 clashscore、Ramachandran 与 MolProbity。

`bio_align` 把 `mobiles` 逐个叠合到 `reference` 上，`method` 可选 `us-align`（默认）/ `tm-align` / `sequence`，返回每个移动结构的 RMSD、TM-score 与对齐残基数。例：`bio_align({ reference: "1abc.pdb", mobiles: ["2xyz.pdb"] })`。`bio_measure` 只读；`bio_align` 会把叠合变换应用到画布（与工具栏的 superpose 一致），但不新建对象。两者都受 60 秒预算限制，超时、没有客户端或引擎失败都会以带错误码的单行消息返回。

## 开发

Bun **1.4.5**。`bun run verify:fast` 是 pre-push 与 CI 的门禁。架构与宿主契约见 [AGENTS.md](AGENTS.md)；规格见 [规格索引](specs/README.md)；旧版证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。手动核对用的结构、密度图、小分子与标记样例在 [samples/](samples/)，不随 npm 包分发。

```sh
bun install
bun run verify:fast
```

## 已知限制

`bio_open` 一次只开一个对象，一个 MolStudio 标签内不做「再开一个并把当前对象搬过去」。

## 许可证

MIT
