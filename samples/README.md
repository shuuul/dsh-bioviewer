# samples/

手动核对用的生物大分子样例，`tests/samples.test.ts` 同时校验它们仍能被路由。全部为公开数据，**不随 npm 包分发**（`package.json` 的 `files` 白名单不含本目录），只存在于 git 仓库。

| 文件 | 体积 | 来源 | 覆盖的路径 |
| --- | --- | --- | --- |
| `1crn.pdb` | 49 KB | [RCSB 1CRN](https://www.rcsb.org/structure/1CRN)（crambin，327 原子） | 纯文本结构，打开最快的那条路 |
| `6GIQ_ba1.cif.gz` | 970 KB | [RCSB 6GIQ](https://www.rcsb.org/structure/6GIQ) 单链（43,149 原子），gzip 压缩 | `.gz` 嗅探路由 → 解压 → mmCIF 读取 |
| `ADP_ideal.sdf` | 2.9 KB | 原 BioViewer 扩展仓库 `test-resources/examples` | 小分子（SDF） |
| `0004_crop65.mrc` | 1.0 MB | 原 BioViewer 仓库的 29 MB 冷冻电镜图，裁出 65³ | 体积（CCP4/MRC）+ wasm 等值面 |
| `multi_marker_sets.cmm` | 751 B | 原 BioViewer 仓库 `test-resources/examples` | 两个标记集，各带连线 |
| `blob_1_NDP_1_prompt.cmm` | 147 B | 原 BioViewer 仓库 `test-resources/examples` | 单个标记集 |

## 密度图的裁剪方式

原图 `0004_unified_apix2.mrc` 是 196³、mode 2（float32）、体素 2 Å。裁剪保留 2 Å 体素与原坐标系：

- 用三轴积分图找密度总和最大的 65³ 块，起点为体素 `(64, 68, 68)`；
- 头部改为 `65³`、cell `130 Å`，`ORIGIN` 设为 `(128, 136, 136)` Å（即起点体素 × 2 Å），因此它在 Mol\* 里落在原位；
- `NLABL` 写一行来源标签，说明它是哪张图的裁剪。

65³ 正好对上加速表里最小的那一行（65³ ≈ 10 k 三角形），打开就能看到 wasm 等值面这条路径。

## 关于两个 `.cmm`

它们来自 BioViewer 的演示数据，坐标对应的是那份演示里的结构，本仓库没有配套结构文件。因此单独打开时标记会浮在空处——这是预期行为，不是渲染错误；把 `1crn.pdb` 换成那份演示结构才会叠在一起。

## 晶体学与 X 射线密度

本目录没有放 MTZ / SF-CIF 结构因子样例，因为它们通常有数 MB 且需要配套的反射数据；手动核对可联网使用工作台 `+` 菜单里的 **X-ray Density (PDBe)**，输入 `1cbs`，应得到模型 `1CBS` 和 `1CBS 2Fo-Fc`、`1CBS Fo-Fc` 两张蓝/绿/红 Coot 风格图。命令行等价写法是 `bio_open({ target: "xray:1cbs" })`。

本机文件请按 [README](../README.md) 的格式表准备 `.mtz`、`.sfcif`、`.sf` 或 `*.sf.cif`：`.mtz` 和结构因子 CIF 会由内嵌晶体学引擎合成 2Fo-Fc / Fo-Fc 图；`*.sf.cif` 在文件树点击时会先匹配 mmCIF 预览器，但加载路径仍会重新识别为结构因子 CIF。
