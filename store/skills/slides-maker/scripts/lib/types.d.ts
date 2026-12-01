// slides-maker 数据类型（JS 实现用 JSDoc 引用这里；只作文档与编辑器提示）

export type Aspect = '16:9' | '24:9';
export type ThemeName = 'dark-tech' | 'warm-paper' | 'bold-block' | 'eco-blueprint' | (string & {});

/** WORK/config.json —— 身份信息。空字符串/空数组 = 不画该节点（不留空框）。 */
export interface DeckConfig {
  title?: string;          // 项目名/主题，封面大标题的后备
  organization?: string;   // 单位
  team?: string;           // 队名
  members?: string[];      // 成员
  contact?: string;
  logo?: string;           // 本地图片路径（相对 WORK 或绝对）；lint 校验存在
  demo_url?: string;
  date?: string;           // 用户给了才填，不自动写今天
  footer?: string;
}

/** 文字：普通字符串 + 内联标记
 *  【待补：说明】 占位（高亮虚线框，进待补清单）
 *  [[s12]]        出处脚注，指向 deck.sources[].id
 *  **重点**       强调色
 *  {{team}}       配置值（只认 DeckConfig 的键）
 */
export type Rich = string;

export interface SourceRef { id: string; file: string; locator: string; excerpt: string }

/** WORK/deck.json —— 唯一内容源。脚本不改文字；只有 proof-apply 原子写并 rev+1。 */
export interface Deck {
  schema: 1;
  rev: number;
  theme: ThemeName;
  aspect: Aspect;
  lang: 'zh-CN';
  pages_fixed?: boolean;   // true：收敛时不许建议拆页
  cite?: 'footer' | 'notes'; // 出处行位置：默认 footer 页脚；notes 只进演讲备注（路演稿不给观众看行号）
  sources?: SourceRef[];
  slides: Slide[];
}

export type LayoutName =
  | 'cover' | 'agenda' | 'section' | 'bullets' | 'image-left' | 'image-full'
  | 'stats' | 'steps' | 'compare' | 'quote' | 'table' | 'closing';

export interface Slide {
  id: string;              // 稳定 id，如 's03-problem'；校对、修复都按 id
  layout: LayoutName;
  title?: Rich;
  kicker?: Rich;           // 眉题/副标题
  blocks: Block[];
  note?: Rich;             // 演讲备注
  refs?: string[];
  sample_data?: boolean;   // 画「示例数据」角标，本页数字免出处检查
}

export type Block =
  | { kind: 'text'; body: Rich }
  | { kind: 'bullets'; items: Rich[] }
  | { kind: 'stat'; items: { value: Rich; label: Rich }[] }
  | { kind: 'steps'; items: { title: Rich; body?: Rich }[] }
  | { kind: 'compare'; left: Column; right: Column }
  | { kind: 'image'; src: string; caption?: Rich; fit?: 'cover' | 'contain'; sample?: boolean }
  | { kind: 'quote'; body: Rich; by?: Rich }
  | { kind: 'table'; head: Rich[]; rows: Rich[][] };
export interface Column { title: Rich; items: Rich[] }

/** layouts/<name>.json */
export interface LayoutSpec {
  name: LayoutName;
  slots: { name: string; accepts: Block['kind'][]; min: number; max: number; optional?: boolean }[];
  budget: Record<Aspect, { title: number; kicker: number; item: number; items: number }>;
}

/** themes/<name>/theme.json */
export interface ThemeMeta {
  name: string;
  label: string;           // '深色科技'
  fonts: { heading: string; body: string };
  minScale: number;        // 字号下限比例，如 0.82
  variants?: Partial<Record<LayoutName, string[]>>;  // 同版式可换的构图变体（CSS class）
  sampleBadge: string;     // '示例数据'
}

/** build/layout.json —— 浏览器量出的真实几何（逻辑像素） */
export interface LayoutDump {
  deck_rev: number;
  canvas: { w: number; h: number };
  slides: { id: string; bg: string; boxes: Box[]; images: ImageBox[]; note: string }[];
}
export interface Box {
  path: string;            // 'title' | 'blocks[1].items[2]' | 'config.team'
  x: number; y: number; w: number; h: number;
  fontFamily: string; fontSize: number; bold: boolean; color: string;
  align: 'left' | 'center' | 'right'; valign: 'top' | 'middle' | 'bottom'; lineHeight: number;
  runs: { text: string; bold?: boolean; color?: string; breakLine?: boolean }[];
}
export interface ImageBox { path: string; src: string; x: number; y: number; w: number; h: number; fit: 'cover' | 'contain' }

export type Issue =
  | { kind: 'overflow'; slide: string; path: string; ratio: number }
  | { kind: 'overlap'; slide: string; a: string; b: string }
  | { kind: 'out-of-canvas'; slide: string; path: string }
  | { kind: 'truncated'; slide: string; path: string }
  | { kind: 'font-fallback'; slide: string; path: string; got: string }
  | { kind: 'image-missing'; slide: string; path: string };
export interface CheckReport { passed: boolean; rounds: number; issues: Issue[]; fit: Record<string, FitStep> }
export interface FitStep { dropped?: string[]; variant?: string; tight?: boolean; scale?: number }
export interface FixRequest {
  slide: string; path: string; current: string;
  maxChars: number;
  action: '缩短' | '拆成两页' | '换版式';
}

/** 校对 */
export interface ProofReply {
  verdict: 'pass' | 'changes' | 'insufficient';
  checked: string[];       // 'sXX.title' 'sXX.blocks[0].items[1]' 'sXX.note'
  findings: { at: string; kind: '错字' | '数字' | '无依据' | '出处' | '待补' | '其他'; exact: string; suggestion?: string; reason: string }[];
}
