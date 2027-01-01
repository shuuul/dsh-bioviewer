/**
 * Plugin-owned chrome: loading cards, notices, tab titles and the file action.
 *
 * MolStudio already ships `en` / `zh-CN` catalogs for its own object list and
 * toolbar. This module is the matching catalog for strings *we* draw. Thrown
 * Error messages from Mol* stay as the library wrote them — they are not in
 * this table — and sit under a translated title.
 */
import type { StudioLocale } from "./locale";

const EN = {
  "start.title": "Starting the Mol* viewer…",
  "start.detail": "Creating the WebGL canvas.",
  "load.title": "Loading {title}…",
  "error.title": "Could not display {title}",
  "error.retry": "Retry",
  "error.dismiss": "Dismiss viewer error",
  "load.pdb": "Downloading {id} from the PDB archive.",
  "load.alphafold": "Downloading prediction {id} from AlphaFold DB.",
  "load.emdb": "Downloading map {id} from EMDB (author-recommended contour).",
  "load.xray": "Downloading X-ray density maps and model {id} (PDBe 2Fo-Fc / Fo-Fc).",
  "load.pubchem": "Downloading compound {id} from PubChem.",
  "load.ccd": "Downloading ligand {id} from PDB CCD.",
  "load.smiles": "Generating 3D conformer for SMILES {id}.",
  "load.esmatlas": "Downloading predicted structure {id} from ESM Atlas.",
  "load.markers": "Drawing {markers} markers and {links} links.",
  "load.trajectory": "Pairing {model} with {coordinates}.",
  "load.sequence": "Loading {frames} structure frame(s) into {title}…",
  "notice.noData.title": "No data loaded",
  "notice.noData.body": "The viewer did not receive any bytes for {path}.",
  "notice.unknown.title": "Unknown structure",
  "notice.unknown.body": "This tab does not name a database structure.",
  "notice.unknown.bodyReason": "This tab does not name a database structure: {reason}.",
  "notice.noAddress": "the tab has no address",
  "action.openInWorkspace": "Open in BioViewer workspace",
  "action.unsupported": "This file is not a biomolecular format BioViewer can read.",
  "action.noSession": "No session is mounted, so there is no BioViewer workspace to open this file in.",
  "action.workspaceUnavailable":
    "The BioViewer workspace did not open. Open the BioViewer workspace tab from the + menu and try again.",
  "workspace.initialTab": "Tab 1",
  "tab.workspace": "BioViewer workspace",
  "tab.workspaceDescription": "Structures, maps and ligands in MolStudio tabs",
  "tab.gzip": "Compressed bio file",
  "tab.structure": "Structure",
  "format.pdb": "PDB structure",
  "format.pqr": "PQR structure",
  "format.mmcif": "mmCIF structure",
  "format.ccp4": "CCP4/MRC density map",
  "format.dsn6": "DSN6/BRIX density map",
  "format.cube": "Gaussian cube map",
  "format.dx": "DX density map",
  "format.dscif": "DensityServer CIF map",
  "format.mtz": "MTZ structure factors",
  "format.sfcif": "Structure-factor CIF",
  "format.sdf": "SDF molecule",
  "format.mol": "MOL molecule",
  "format.mol2": "MOL2 molecule",
  "format.pdbqt": "PDBQT molecule",
  "format.gro": "GRO structure",
  "format.xyz": "XYZ coordinates",
  "format.lammps_data": "LAMMPS data",
  "format.cmm": "Chimera markers",
  "format.pse": "PyMOL session",
  "format.molviewspec": "MolViewSpec scene",
  "format.xtc": "GROMACS XTC trajectory",
  "format.trr": "GROMACS TRR trajectory",
  "format.dcd": "DCD trajectory",
  "format.nctraj": "AMBER NetCDF trajectory",
  "format.lammpstrj": "LAMMPS trajectory",
} as const;

export type CopyKey = keyof typeof EN;

const ZH: { readonly [K in CopyKey]: string } = {
  "start.title": "正在启动 Mol* 查看器…",
  "start.detail": "正在创建 WebGL 画布。",
  "load.title": "正在加载 {title}…",
  "error.title": "无法显示 {title}",
  "error.retry": "重试",
  "error.dismiss": "关闭查看器错误",
  "load.pdb": "正在从 PDB 归档下载 {id}。",
  "load.alphafold": "正在从 AlphaFold DB 下载预测 {id}。",
  "load.emdb": "正在从 EMDB 下载密度图 {id}（作者推荐等高线）。",
  "load.xray": "正在从 PDBe 下载 {id} 的 X 射线电子密度图（2Fo-Fc / Fo-Fc）与结构模型。",
  "load.pubchem": "正在从 PubChem 下载化合物 {id}。",
  "load.ccd": "正在从 PDB CCD 下载配体 {id}。",
  "load.smiles": "正在为 SMILES {id} 生成 3D 构象。",
  "load.esmatlas": "正在从 ESM Atlas 下载预测结构 {id}。",
  "load.markers": "正在绘制 {markers} 个标记、{links} 条连接。",
  "load.trajectory": "正在配对拓扑 {model} 与坐标轨迹 {coordinates}。",
  "load.sequence": "正在将 {frames} 个结构帧加载到 {title}…",
  "notice.noData.title": "未加载数据",
  "notice.noData.body": "查看器没有收到 {path} 的任何字节。",
  "notice.unknown.title": "未知结构",
  "notice.unknown.body": "此标签页未指定数据库结构。",
  "notice.unknown.bodyReason": "此标签页未指定数据库结构：{reason}。",
  "notice.noAddress": "标签页没有地址",
  "action.openInWorkspace": "在 BioViewer 工作台中打开",
  "action.unsupported": "此文件不是 BioViewer 能读取的生物分子格式。",
  "action.noSession": "当前没有挂载会话，无法在 BioViewer 工作台中打开此文件。",
  "action.workspaceUnavailable": "BioViewer 工作台没有打开。请从 + 菜单打开「BioViewer 工作台」后重试。",
  "workspace.initialTab": "标签 1",
  "tab.workspace": "BioViewer 工作台",
  "tab.workspaceDescription": "在 MolStudio 标签中查看结构、密度图与配体",
  "tab.gzip": "压缩的生物文件",
  "tab.structure": "结构",
  "format.pdb": "PDB 结构",
  "format.pqr": "PQR 结构",
  "format.mmcif": "mmCIF 结构",
  "format.ccp4": "CCP4/MRC 密度图",
  "format.dsn6": "DSN6/BRIX 密度图",
  "format.cube": "Gaussian cube 密度图",
  "format.dx": "DX 密度图",
  "format.dscif": "DensityServer CIF 密度图",
  "format.mtz": "MTZ 结构因子",
  "format.sfcif": "结构因子 CIF",
  "format.sdf": "SDF 分子",
  "format.mol": "MOL 分子",
  "format.mol2": "MOL2 分子",
  "format.pdbqt": "PDBQT 分子",
  "format.gro": "GRO 结构",
  "format.xyz": "XYZ 坐标",
  "format.lammps_data": "LAMMPS 数据",
  "format.cmm": "Chimera 标记",
  "format.pse": "PyMOL 会话",
  "format.molviewspec": "MolViewSpec 场景",
  "format.xtc": "GROMACS XTC 轨迹",
  "format.trr": "GROMACS TRR 轨迹",
  "format.dcd": "DCD 轨迹",
  "format.nctraj": "AMBER NetCDF 轨迹",
  "format.lammpstrj": "LAMMPS 轨迹",
};

const CATALOGS: Record<StudioLocale, { readonly [K in CopyKey]: string }> = {
  en: EN,
  "zh-CN": ZH,
};

export type CopyVars = Record<string, string | number>;

/** Look up a chrome string and substitute `{name}` placeholders. */
export function t(locale: StudioLocale, key: CopyKey, vars?: CopyVars): string {
  const template = CATALOGS[locale][key];
  if (vars === undefined) return template;
  return template.replace(/\{([a-zA-Z]+)\}/g, (match, name: string) => {
    const value = vars[name];
    return value === undefined ? match : String(value);
  });
}

export function isCopyKey(value: string): value is CopyKey {
  return Object.hasOwn(EN, value);
}

/** Translated format label; English copy is required to match `BIO_FORMATS`. */
export function formatLabel(locale: StudioLocale, formatId: string, fallback: string): string {
  const key = `format.${formatId}`;
  return isCopyKey(key) ? t(locale, key) : fallback;
}

/** English catalog, for tests that pin key/placeholder parity. */
export const COPY_EN: { readonly [K in CopyKey]: string } = EN;
export const COPY_ZH: { readonly [K in CopyKey]: string } = ZH;
