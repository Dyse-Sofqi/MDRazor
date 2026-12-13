/**
 * MDRazor — 设置数据模型
 *
 * 定义所有用户可配置的设置项结构及默认值。
 * 纯数据层，不包含 UI 渲染或业务逻辑。
 */

/**
 * 所有用户可配置的设置项。
 *
 * 字段按功能模块分组（前缀注释标明归属）。
 * 所有值默认开启（true），插件安装后立即可用所有功能。
 * 后续新增功能开关也应默认 true，保持一致的首次体验。
 */
export interface MDRazorSettings {
	// ── 通用 (controller/general/) ──
	/** 鼠标移动时行高亮：鼠标移动时高亮所在行，停止移动后高亮自动取消 */
	mouseMoveLineHighlight: boolean;
	/** 当前行高亮：高亮编辑光标所在行（.cm-active，跟随光标与鼠标无关）。
	 *  默认关闭——与 Custom.css 的 activeline-highlight 效果相同，避免
	 *  两边同时开启叠加；不启用该 snippet 时也能独立保持 */
	currentLineHighlight: boolean;
	/** 行内代码增强：双击编辑器中的行内代码时，自动复制其完整内容
	 *  （不含反引号）到剪贴板，弹出「已复制」提示；光标与选区保持原生行为 */
	inlineCodeEnhancer: boolean;
	/** 代码块语言标签：实时预览下代码块右上角的原生语言标签支持中文等
	 *  非 ASCII 语言名。原生标签的提取正则只认 ASCII 字符集：``` 后掺入
	 *  中文时提取结果在首个非 ASCII 字符处截断（py中文 → py），纯中文则
	 *  整个提取为空、退化为复制图标；本插件按 Unicode 重新提取围栏信息串
	 *  的首个词元填入原生标签（外观与点击复制行为同纯英文名），纯 ASCII
	 *  词元保持原生显示（含 js → JavaScript 的模式名映射） */
	codeBlockLangLabel: boolean;
	/** Callout 增强：实时预览下单击 callout 不使其退回纯文本（`>` 引用源码），
	 *  保持渲染外观；「编辑这个区块」按钮在保持渲染的前提下进入纯文本编辑，
	 *  且粘贴多行文本时自动为后续行补全 `>` 前缀并校验 */
	calloutEnhancer: boolean;
	/** Callout 触屏编辑按钮：在不具备悬停能力的设备（iPad 等）上常驻显示
	 *  callout 右上角的编辑按钮。原生「编辑这个区块」按钮由容器 opacity: 0
	 *  控制显示（仅悬停恢复），触屏设备无法呼出；桌面悬停环境不显示本按钮，
	 *  原生按钮照常 */
	calloutTouchEditButton: boolean;
	/** 首行缩进：为正文段落的首行添加缩进（仅实时预览与阅读视图生效）。
	 *  默认关闭。标题、表格、列表、引用与 callout、代码块、数学块、注释、
	 *  HTML 块、frontmatter、脚注与链接引用定义、独立块 ID、纯图片段落
	 *  一律不缩进；段落硬换行产生的后续行也不缩进 */
	firstLineIndentEnabled: boolean;
	/** 首行缩进宽度（1~2 个中文字符；1em = 一个中文字符宽）。仅开关开启时生效 */
	firstLineIndentSize: number;
	/** 侧边栏的宽度等比缩放：侧边栏宽度按「占工作区宽度的比例」随窗口宽度缩放
	 *  （核心把宽度写成内联固定像素，纯 CSS 改不动）。拖拽结束时记录比例，
	 *  窗口变化时按比例写回；折叠期间不干预，展开后恢复。移动端不适用 */
	sidebarWidthScale: boolean;
	/** 侧边栏最小宽度（px）：等比缩放时任一侧边栏不小于该值（默认 180） */
	sidebarWidthMin: number;

	// ── 懒加载 (controller/lazy-load/) ──
	/** 懒加载总开关：关闭时全部插件按 Obsidian 默认方式（自然顺序）加载 */
	lazyLoadEnabled: boolean;
	/** 各插件的懒加载配置（键 = 插件 id，仅社区插件，不含 MDRazor 自身） */
	lazyLoadPlugins: Record<string, LazyLoadPluginConfig>;
	// ── 失联图片清理 (controller/orphan-image-cleaner/) ──
	orphanImageCleanerEnabled: boolean;
	/** 清理弹框中用户选择保留（白名单）的失联图片路径，下次弹框默认不勾选并置底 */
	orphanImageWhitelist: string[];

	// ── 隐藏样式 (controller/format-hider/) ──
	hideBoldFormatting: boolean;
	hideItalicFormatting: boolean;
	hideHighlightFormatting: boolean;
	hideStrikethroughFormatting: boolean;
	hideCodeFormatting: boolean;
	hideEscapeFormatting: boolean;
	hideHeadingFormatting: boolean;
	hideWikiLinkFormatting: boolean;
	hideHtmlColorTagFormatting: boolean;

	// ── 隐藏 HTML 下划线符号 ──
	hideHtmlUnderlineFormatting: boolean;

	// ── 隐藏 HTML 行标签（span）──
	hideHtmlSpanFormatting: boolean;

	// ── 隐藏其他 HTML 标签 ──
	hideOtherHtmlTagFormatting: boolean;

	// ── 光标边界提示 ──
	symbolBoundaryHint: boolean;

	// ── 列表增强 (controller/list-enhancer/) ──
	listIntegration: boolean;
	/** 勾选框一体化：将任务项标记 `- [ ]` 视为一个整体原子单元——光标不驻留
	 * 其内（点击/Home/方向键落入即推到 `]` 之后），Backspace/Delete 整体删除
	 * 该标记；与列表标记（`- `）合并为一个区间，复刻列一体化的处理 */
	checkboxIntegration: boolean;
	/** 退格提升层级：光标位于一体化标记单元右边界（`- |` / `- [ ] |`）按退格时，
	 *  依次剥离勾选框（`- [ ] |` → `- |`）→ 逐级提升（每按一次提升一级，
	 *  含内容的项同样提升）→ 一级直接删除列表格式。
	 *  未命中右边界时退格行为不变（整体删除标记、空续行向上归并） */
	backspacePromoteLevel: boolean;
	/** 光标所在列表行也可折叠：悬停列表符号显示折叠箭头，点击列表符号折叠/展开该列表
	 * （Obsidian 原生仅在非活动行开放——活动行上折叠指示器被压缩为 0 尺寸） */
	listFoldOnActiveLine: boolean;
	enterSoftBreak: boolean;
	listFocusOption: boolean;
	listFocusSecondThreshold: number;
	listFocusSecondThresholdEnabled: boolean;
	/** 滚轴同步：选项聚焦折叠/展开后，光标所在行滚动至视口 25% 处 */
	focusScrollSync: boolean;
	/** 滚轴固定：选项聚焦折叠/展开时，把光标行固定在触发前的屏幕位置，
	 *  使折叠/展开围绕光标所在行进行 —— 页面不大幅跳跃、光标不落出视口。
	 *  与「滚轴同步」互斥（同时为真时以本项为准） */
	focusScrollPin: boolean;
	/** 上下键默认不跳过被折叠的列表/标题项：↓/↑ 遇到折叠块时主动展开并进入 */
	arrowKeyEnterFolded: boolean;
	dirFocusOption: boolean;
	showDirFileCount: boolean;
	dirFileCountDirectOnly: boolean;

	// ── 空格可视化 (controller/format-hider/whitespace-visible.ts) ──
	showWhitespace: boolean;

	// ── 标签页 (controller/tab-enhancer/) ──
	/** 文件列表关闭按钮：给「已有打开标签页」的文件行显示关闭符号（×），点击
	 *  直接关闭该标签页。2.8.1 及以前由垂直标签页一并注入文件列表，2.8.2 改为
	 *  独立侧边栏视图时随之移除，本项单独恢复该行为 */
	fileListCloseButton: boolean;
	tabEnhancerDefaultOpen: boolean;
	tabEnhancerOpenLink: boolean;
	tabEnhancerOpenBookmark: boolean;
	/** 垂直标签页：在左侧边栏以独立标签页列出所有已打开的文件（按目录分组） */
	verticalTabsEnabled: boolean;
	/** 启动时若左侧边栏中没有「垂直标签页」标签页则自动打开（垂直标签页开启时生效） */
	verticalTabsAutoOpen: boolean;
	/** 隐藏顶栏标签页：主区域顶部的横向标签条不再显示（仅在垂直标签页开启时生效） */
	hideTopTabBar: boolean;
	/** 垂直标签页的自定义标签组（单一层级、不可嵌套，一个标签页最多属于一个组） */
	verticalTabGroups: VerticalTabGroup[];
	/** 顶层顺序：未分组标签页与标签组同级混排（标签组不是「容器」，可被插在标签页之间） */
	verticalTabLayout: VerticalTabLayoutEntry[];
	positionPersistenceEnabled: boolean;

	// ── 状态栏 (controller/status-bar-enhancer/) ──
	statusBarEnhancement: boolean;
	autoSaveWorkspaceLayout: boolean;
	sidebarToggleEnabled: boolean;
	formatToggleEnabled: boolean;

	// ── 右键菜单 (controller/list-enhancer/) ──
	/** 在编辑器右键菜单中显示「展开/折叠同级列表或标题」菜单项 */
	contextMenuSiblingFold: boolean;
	/** 在编辑器右键菜单中显示「批量删除空行」菜单项（命令始终注册，不受此开关影响） */
	contextMenuDeleteEmptyLines: boolean;
	/** 在编辑器右键菜单中显示「开启/关闭首行缩进」菜单项（命令始终注册，不受此开关影响） */
	contextMenuFirstLineIndent: boolean;

	// ── 打字机模式 (controller/typewriter/) ──
	/** 打字机模式：编辑时光标行保持在页面中部区域（范围居中），死区外行淡化 */
	typewriterMode: boolean;
	/** 死区外的不透明度（0-100，100 = 完全不淡化；死区 = 视口中部 12.5%~87.5%） */
	typewriterOpacity: number;
	/** 允许文档头部留存空白区域：开启后顶部预留空间，使光标在第一行也能滚动到页面中央 */
	typewriterTopPadding: boolean;
	/** 死区下沿跳转上沿：光标行跨过死区下沿（87.5%）时跳到上沿（12.5%）；关闭时滚回下沿维持视觉位置 */
	typewriterBottomJumpToTop: boolean;

	// ── 更新日志弹窗 (view/changelog-modal.ts) ──
	/** 上次展示过更新日志的插件版本（内部状态，随 data.json 持久化，非用户设置项） */
	lastSeenVersion: string;

	// ── 左功能区自定义命令 / 隐藏命令 (controller/ribbon-manager/) ──
	/** 自定义功能区命令列表（数组顺序即功能区顺序） */
	customRibbonCommands: CustomRibbonCommand[];
	/** 功能区中各命令的隐藏状态，key 见 ribbon-manager 的 key 规则 */
	hiddenRibbonCommands: Record<string, boolean>;
	/** 功能区内所有命令的展示顺序（key 列表；自定义键为 custom:<id>，其他为 ribbon:<icon>:<name>） */
	ribbonCommandOrder: string[];

	// ── 状态栏自定义命令 / 隐藏命令 ──
	customStatusBarCommands: CustomRibbonCommand[];
	hiddenStatusBarCommands: Record<string, boolean>;
	statusBarCommandOrder: string[];

	// ── 右键菜单自定义命令 / 隐藏命令 ──
	customContextMenuCommands: CustomRibbonCommand[];
	hiddenContextMenuCommands: Record<string, boolean>;
	contextMenuCommandOrder: string[];

	// ── 文件列表顶部工具栏自定义命令 / 隐藏命令 ──
	/** 注入到文件列表（File Explorer）顶部按钮栏的自定义命令（数组顺序即按钮顺序） */
	customFileExplorerCommands: CustomRibbonCommand[];
	/** 文件列表按钮栏中各条目的隐藏状态，key 见 file-explorer-buttons 的 key 规则 */
	hiddenFileExplorerCommands: Record<string, boolean>;
	/** 文件列表按钮栏中各条目的展示顺序（key 列表；自定义键为 navcustom:<id>，其他为 nav:<icon>:<name>） */
	fileExplorerCommandOrder: string[];
}

/**
 * 垂直标签页的自定义标签组（单一层级，不能嵌套）。
 */
/**
 * 标签组可选颜色（仿 Edge 标签组配色）。
 * 只是调色板键，实际色值在 styles.css 里按 `data-color` 映射，主题可覆盖。
 */
export const VERTICAL_TAB_GROUP_COLORS = [
	'blue',
	'teal',
	'green',
	'yellow',
	'orange',
	'red',
	'pink',
	'purple',
	'grey',
] as const;

export type VerticalTabGroupColor = (typeof VERTICAL_TAB_GROUP_COLORS)[number];

export interface VerticalTabGroup {
	/** 稳定 ID（菜单 / 拖拽 / 持久化都用它） */
	id: string;
	/** 显示名（默认「标签组 N」，可重命名） */
	name: string;
	/** 组内标签页路径，数组顺序即展示顺序 */
	paths: string[];
	/** 是否折叠 */
	collapsed: boolean;
	/** 组配色（标题胶囊与左侧色条） */
	color: VerticalTabGroupColor;
}

/**
 * 垂直标签页的顶层条目：一个未分组标签页，或一个标签组。
 * 二者同级 —— 标签组可以被拖到标签页之间，标签页也可以落在组的前后。
 */
export type VerticalTabLayoutEntry =
	| { type: 'tab'; path: string }
	| { type: 'group'; id: string };

/**
 * 左功能区自定义命令条目。
 */
export interface CustomRibbonCommand {
	/** 本插件内唯一条目 ID（仅用于设置项管理） */
	id: string;
	/** Obsidian 内部完整命令 ID（含插件前缀） */
	commandId: string;
	/** 在功能区/设置中显示的名称 */
	name: string;
	/** lucide 图标名 */
	icon: string;
}

/**
 * 单个插件的懒加载配置。
 *
 * active 标记配置是否处于「接管」状态：
 *   - active !== false（缺省即接管）：MDRazor 正常管理——插件被本模块
 *     持久化禁用、按延迟补载；调度 / flip / restore 均只处理此类条目；
 *   - active === false：休眠——用户已在「第三方插件设置」中停用该插件
 *     （或对未启用插件设置延迟），配置与延迟值保留，但本模块不调度、
 *     不补载、不参与 flip / restore；用户重新启用插件后自动恢复接管，
 *     延迟值无需重新设置。
 * 注意：被管理插件的持久化开关状态恒为「停用」（本模块
 * disablePluginAndSave 的结果），与用户主动停用无法用 enabledPlugins
 * 区分，必须用本标记；判定与恢复由懒加载控制器的轮询完成。
 */
export interface LazyLoadPluginConfig {
	/** 启动延迟（毫秒）。0 = 不懒加载，随 Obsidian 正常加载 */
	delay: number;
	/** 是否处于接管状态；缺省 true。false = 休眠（保留配置，待插件重新启用后自动恢复） */
	active?: boolean;
}

export const DEFAULT_SETTINGS: MDRazorSettings = {
	mouseMoveLineHighlight: true,
	// 默认关闭（显式例外）：与 Custom.css「当前行高亮」为同一效果，避免叠加
	currentLineHighlight: false,

	inlineCodeEnhancer: true,
	codeBlockLangLabel: true,
	calloutEnhancer: true,
	calloutTouchEditButton: true,

	firstLineIndentEnabled: false,
	firstLineIndentSize: 2,

	sidebarWidthScale: true,
	sidebarWidthMin: 180,

	lazyLoadEnabled: false,
	lazyLoadPlugins: {},

	orphanImageCleanerEnabled: false,
	orphanImageWhitelist: [],
	hideBoldFormatting: true,
	hideItalicFormatting: true,
	hideHighlightFormatting: true,
	hideStrikethroughFormatting: true,
	hideCodeFormatting: true,
	hideEscapeFormatting: true,
	hideHeadingFormatting: true,
	hideWikiLinkFormatting: true,
	hideHtmlColorTagFormatting: true,
	hideHtmlUnderlineFormatting: true,
	hideHtmlSpanFormatting: true,
	hideOtherHtmlTagFormatting: true,
	symbolBoundaryHint: true,
	listIntegration: true,
	checkboxIntegration: true,
	backspacePromoteLevel: true,
	listFoldOnActiveLine: true,
	enterSoftBreak: true,
	listFocusOption: true,
	listFocusSecondThreshold: 3,
	listFocusSecondThresholdEnabled: false,
	// 滚轴固定默认开启、滚轴同步默认关闭（两者互斥）
	focusScrollSync: false,
	focusScrollPin: true,
	arrowKeyEnterFolded: true,
	dirFocusOption: true,
	showDirFileCount: true,
	dirFileCountDirectOnly: true,
	showWhitespace: false,
	fileListCloseButton: true,
	tabEnhancerDefaultOpen: true,
	tabEnhancerOpenLink: true,
	tabEnhancerOpenBookmark: true,
	verticalTabsEnabled: true,
	verticalTabsAutoOpen: true,
	hideTopTabBar: false,
	verticalTabGroups: [],
	verticalTabLayout: [],
	positionPersistenceEnabled: true,

	statusBarEnhancement: true,
	autoSaveWorkspaceLayout: true,
	sidebarToggleEnabled: true,
	formatToggleEnabled: false,

	contextMenuSiblingFold: true,
	contextMenuDeleteEmptyLines: true,
	contextMenuFirstLineIndent: true,

	typewriterMode: false,
	typewriterOpacity: 50,
	typewriterTopPadding: true,
	typewriterBottomJumpToTop: false,


	customRibbonCommands: [],
	hiddenRibbonCommands: {},
	ribbonCommandOrder: [],

	customStatusBarCommands: [],
	hiddenStatusBarCommands: {},
	statusBarCommandOrder: [],
	customContextMenuCommands: [],
	hiddenContextMenuCommands: {},
	contextMenuCommandOrder: [],
	customFileExplorerCommands: [],
	hiddenFileExplorerCommands: {},
	fileExplorerCommandOrder: [],

	lastSeenVersion: '',
};
