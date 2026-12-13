/**
 * MDRazor — 设置面板视图
 *
 * 在 Obsidian 设置中渲染 MDRazor 配置 UI。
 * 純 UI 層，不包含資料定義或業務邏輯。
 *
 * 九大功能模块以标签页形式展示：通用 / 隐藏样式 / 列表增强 / 标签页 /
 * 左功能区 / 文件列表 / 状态栏 / 右键菜单 / 懒加载。当前激活标签页在插件生命周期内记忆。
 */

import { App, PluginSettingTab, Setting } from 'obsidian';
import { tr } from '../i18n';
import type { PluginManifest } from 'obsidian';
import type MDRazorPlugin from '../controller/main';
import type { MDRazorSettings } from '../model/settings';
import { SELF_PLUGIN_ID } from '../controller/lazy-load/lazy-load';
import { StartupCheckModal } from '../controller/lazy-load/startup-check';
import { renderRibbonCustomization } from './ribbon-customization';
import { renderCommandSurfaceSettings } from './command-surface-view';
import { DataCleanupModal } from './data-cleanup-modal';
import { CURRENT_LINE_HIGHLIGHT_CLASS } from '../controller/general/current-line-highlight';
import {
	FIRST_LINE_INDENT_MIN,
	FIRST_LINE_INDENT_MAX,
	applyFirstLineIndentClass,
} from '../controller/general/first-line-indent';
import { SIDEBAR_MIN_WIDTH_LIMIT } from '../controller/general/sidebar-width-scale';

/**
 * 在 Obsidian 设置中显示的设置面板：设置 → 第三方插件 → MDRazor。
 *
 * 每个 Setting 创建一个开关，读取并写入 `plugin.settings`。
 * 每次 onChange 中调用 `plugin.saveSettings()` 会触发
 * controller/main.ts 中的 syncConfig()，将新值传播到对应模块的
 * 模块级配置，供 CM6 扩展在下一次 update() 时读取。
 */
export class MDRazorSettingTab extends PluginSettingTab {
	plugin: MDRazorPlugin;

	/** 隐藏样式开关组件引用（受状态栏"隐藏样式启闭按钮"管辖的开关） */
	private hideToggles: Array<{ key: keyof MDRazorSettings; toggle: import('obsidian').ToggleComponent }> = [];

	/** 打字机模式开关与子设置项引用（命令一键切换后同步显示） */
	private typewriterToggle?: import('obsidian').ToggleComponent;

	/** 「隐藏顶栏标签页」开关组件（标题栏按钮切换后回写显示，见 syncHideTopTabBarFromSettings） */
	private hideTopTabBarToggle?: import('obsidian').ToggleComponent;
	private typewriterOpacitySetting?: Setting;
	private typewriterTopPaddingSetting?: Setting;
	private typewriterDeadZoneJumpSetting?: Setting;

	/** 首行缩进开关与子设置项引用（命令一键切换后同步显示；开关关闭时隐藏缩进宽度滑块） */
	private firstLineIndentToggle?: import('obsidian').ToggleComponent;
	private firstLineIndentSizeSetting?: Setting;

	/** 「侧边栏宽度等比缩放」开关与最小宽度滑块（命令一键切换后同步显示） */
	private sidebarWidthScaleToggle?: import('obsidian').ToggleComponent;
	private sidebarWidthMinSetting?: Setting;

	/** 当前激活的标签页索引（会话内记忆，设置面板重开时保留） */
	private activeTabIndex = 0;

	/** 懒加载插件列表容器引用（第三方插件设置中关闭插件后同步刷新列表） */
	private lazyListEl?: HTMLElement;

	constructor(app: App, plugin: MDRazorPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		// 每次重建界面时重置开关引用（旧组件已被 empty() 销毁）
		this.hideToggles = [];
		this.typewriterToggle = undefined;
		this.typewriterOpacitySetting = undefined;
		this.typewriterTopPaddingSetting = undefined;
		this.typewriterDeadZoneJumpSetting = undefined;
		this.firstLineIndentToggle = undefined;
		this.firstLineIndentSizeSetting = undefined;
		this.sidebarWidthScaleToggle = undefined;
		this.sidebarWidthMinSetting = undefined;
		this.lazyListEl = undefined;

		// 打开设置面板时重新应用一次运行态（body 开关类 / CSS 变量）：
		// 幂等，兼作自愈点 —— 运行态若因窗口重建 / 主题重载等外部原因丢失，
		// 用户一进设置页就恢复，不必重启。
		this.plugin.applyRuntimeClasses();

		this.createTabbedSection(
			containerEl,
			[
				tr('通用', 'General'),
				tr('隐藏样式', 'Hide Formatting'),
				tr('列表增强', 'List Enhancement'),
				tr('标签页', 'Tabs'),
				tr('左功能区', 'Left Ribbon'),
				tr('文件列表', 'File Explorer'),
				tr('状态栏', 'Status Bar'),
				tr('右键菜单', 'Context Menu'),
				tr('懒加载', 'Lazy Load'),
			],
			(panel, index) => {
				if (index === 0) this.buildGeneralSection(panel);
				else if (index === 1) this.buildHideSection(panel);
				else if (index === 2) this.buildListSection(panel);
				else if (index === 3) this.buildTabSection(panel);
				else if (index === 4) this.buildRibbonSection(panel);
				else if (index === 5) this.buildFileExplorerSection(panel);
				else if (index === 6) this.buildStatusSection(panel);
				else if (index === 7) this.buildContextMenuSection(panel);
				else this.buildLazyLoadSection(panel);
			},
		);
	}

	/* ------------------------------------------------------------------ */
	/*  通用                                                               */
	/* ------------------------------------------------------------------ */

	private buildGeneralSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('鼠标/滚轮移动时行高亮', 'Highlight Line on Mouse Move / Scroll'))
			.setDesc(
				tr(
					'鼠标移动或滚轮滚动时高亮光标所在行，停止活动后高亮自动取消。纯 CSS 的 :hover 只能感知鼠标停留在元素上，无法区分「活动中」与「静止」，故由插件监听鼠标移动与滚轮滚动实现：活动时挂上高亮，停止活动 300ms 后自动消除。滚动时鼠标位置不变、光标默认箭头，画面移动后落入的行自动高亮',
					'Highlights the line under the cursor while the mouse is moving or the scroll wheel is being used; the highlight clears automatically afterwards. Pure CSS :hover cannot distinguish movement from stillness, so the plugin listens to mouse movement and wheel scrolling: it applies the highlight while active and removes it 300ms after activity stops. During scrolling the pointer stays a default arrow and the line under it highlights as the content moves.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.mouseMoveLineHighlight)
					.onChange(async (value) => {
						this.plugin.settings.mouseMoveLineHighlight = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('当前行高亮', 'Highlight Current Line'))
			.setDesc(
				tr(
					'高亮编辑光标所在的行（跟随光标，与鼠标位置无关），不启用 Custom.css 中的当前行高亮也能独立生效。仅编辑器聚焦时显示，失焦（如点击侧边栏）自动取消。半透明主题色背景 + 圆角 + 22px 外扩。默认关闭，避免与 Custom.css 同款样式叠加',
					'Highlights the line where the editing cursor is (follows the caret, independent of the mouse). Works without the equivalent Custom.css snippet. Only shown while the editor is focused; clears automatically on blur (e.g., clicking the sidebar). Translucent theme-color background with rounded corners and a 22px outward shadow. Off by default so it does not stack with the Custom.css version.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.currentLineHighlight)
					.onChange(async (value) => {
						this.plugin.settings.currentLineHighlight = value;
						// 直接以本回调的 value 同步切换 body 开关类：不依赖
						// isEnabledRef 模块状态，也不依赖 saveSettings 异步链
						// （saveData → 镜像 → syncConfig——任一环被旧运行实例
						// 绕过都会出现「设置开着但类未挂」）；saveSettings 内部
						// syncConfig 会幂等再同步一次。activeDocument 为 Obsidian
						// 推荐 API：跟随当前活动窗口，popout / 悬浮编辑器窗口
						// 同样生效。
						activeDocument.body.classList.toggle(CURRENT_LINE_HIGHLIGHT_CLASS, value);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('首行缩进', 'First-Line Indent'))
			.setDesc(
				tr(
					'开启后，正文段落的首行按下方宽度缩进（1~2 个中文字符），仅实时预览与阅读视图生效（源码模式下缩进会把源码本身推右，故不生效）。段落边界跟随 Obsidian 的「严格换行」设置（设置 → 编辑器）：关闭（默认）时单个回车就是一次硬换行，每个正文行都算一段、都缩进；开启时单个回车是软换行，只有整段首行缩进。标题、表格、列表、引用与 callout、代码块、数学块、注释、HTML 块、属性区（frontmatter）、脚注与链接引用定义、独立块 ID、纯图片或嵌入段落等非正文块一律不缩进。CodeMirror 没有「段落」元素（一段正文就是一串 .cm-line），纯 CSS 无法区分段落首行与续行，故由插件按 Markdown 块结构逐行判定段落边界',
					'When enabled, the first line of every body paragraph is indented by the width set below (1–2 Chinese characters). Applies to Live Preview and Reading view only (in source mode the indent would push the raw Markdown right, so it is skipped). Paragraph boundaries follow Obsidian\'s "Strict line breaks" setting (Settings → Editor): when off (the default) a single Enter is a hard line break, so every body line counts as its own paragraph and is indented; when on, a single Enter is a soft break and only the first line of the whole paragraph is indented. Headings, tables, lists, blockquotes and callouts, code blocks, math blocks, comments, HTML blocks, frontmatter, footnote and link-reference definitions, standalone block IDs, and image-only or embed-only paragraphs are never indented. CodeMirror has no paragraph element (a paragraph is just a run of .cm-line divs), so plain CSS cannot tell a paragraph start from a continuation line — the plugin classifies the Markdown block structure instead.',
				),
			)
			.addToggle((toggle) => {
				this.firstLineIndentToggle = toggle;
				toggle
					.setValue(this.plugin.settings.firstLineIndentEnabled)
					.onChange(async (value) => {
						this.plugin.settings.firstLineIndentEnabled = value;
						// 直接同步 body 开关类与缩进变量：不等 saveSettings 的异步链
						// （理由同「当前行高亮」）；saveSettings 内 syncConfig 幂等再同步
						applyFirstLineIndentClass(this.plugin.app);
						await this.plugin.saveSettings();
						this.applyFirstLineIndentChildVisibility();
					});
			});

		this.firstLineIndentSizeSetting = new Setting(panel)
			.setName(tr('首行缩进宽度', 'First-Line Indent Width'))
			.setDesc(
				tr(
					'首行缩进宽度（1~2 个中文字符，1em = 一个中文字符宽）。仅「首行缩进」开启时生效',
					'The first-line indent width (1–2 Chinese characters; 1em is the width of one Chinese character). Only applies while First-Line Indent is on.',
				),
			)
			.addSlider((slider) =>
				slider
					.setLimits(FIRST_LINE_INDENT_MIN, FIRST_LINE_INDENT_MAX, 0.1)
					.setValue(this.plugin.settings.firstLineIndentSize)
					.setDynamicTooltip()
					.onChange(async (value) => {
						// 步长 0.1 在二进制下不精确，落盘前取整到一位小数（1.2000000000000002 → 1.2）
						this.plugin.settings.firstLineIndentSize = Math.round(value * 10) / 10;
						applyFirstLineIndentClass(this.plugin.app);
						await this.plugin.saveSettings();
					}),
			);

		this.applyFirstLineIndentChildVisibility();

		new Setting(panel)
			.setName(tr('侧边栏的宽度等比缩放', 'Scale Sidebar Width Proportionally'))
			.setDesc(
				tr(
					'开启后，左右侧边栏的宽度按「占工作区宽度的比例」随窗口宽度等比缩放：拖动侧边栏边线改变宽度后记录该比例，窗口变宽 / 变窄时按比例重算像素宽度（主区相应变化），窗口恢复原宽度时侧边栏也回到拖拽时的宽度。Obsidian 把侧边栏宽度写死在行内样式的固定像素里，主题与 CSS 片段读不到这些值，所以纯 CSS 无法实现。原生拖拽手感完整保留（不拦截指针事件，只在拖拽结束后读取结果）；侧边栏折叠期间不干预宽度，展开后按比例恢复；多窗口（popout）各自独立缩放。移动端不适用（手机上侧边栏是自带宽度变量的抽屉）。关闭后立即恢复原生固定宽度行为',
					'When enabled, the left and right sidebar widths scale with the window width in proportion to the workspace: after you drag a sidebar edge, the ratio is recorded and reapplied as pixels whenever the window gets wider or narrower (the main area adjusts accordingly); resizing the window back restores the width you dragged to. Obsidian writes sidebar widths as fixed pixels inline, where themes and CSS snippets cannot read them, so this cannot be done in pure CSS. Native drag feel is preserved (pointer events are never intercepted; the result is only read after the drag ends); collapsed sidebars are left untouched and restored proportionally when expanded; popout windows scale independently. Not applicable on mobile (the sidebar there is a drawer with its own width variable). Turning it off restores the native fixed-width behavior immediately.',
				),
			)
			.addToggle((toggle) => {
				this.sidebarWidthScaleToggle = toggle;
				toggle
					.setValue(this.plugin.settings.sidebarWidthScale)
					.onChange(async (value) => {
						this.plugin.settings.sidebarWidthScale = value;
						await this.plugin.saveSettings();
						this.applySidebarWidthScaleChildVisibility();
					});
			});

		this.sidebarWidthMinSetting = new Setting(panel)
			.setName(tr('侧边栏最小宽度', 'Sidebar Minimum Width'))
			.setDesc(
				tr(
					'等比缩放时任一侧边栏不小于该宽度（px）。窗口窄到「按比例算出的宽度小于此值」时以本值为准（此时比例失效，以可读性优先）；仅「侧边栏的宽度等比缩放」开启时生效',
					'The minimum width (px) either sidebar may shrink to while scaling. When the window is so narrow that the proportional width would fall below this value, this value wins (readability over exact proportion). Only applies while Sidebar Width Scaling is on.',
				),
			)
			.addSlider((slider) =>
				slider
					.setLimits(
						SIDEBAR_MIN_WIDTH_LIMIT.min,
						SIDEBAR_MIN_WIDTH_LIMIT.max,
						10,
					)
					.setValue(this.plugin.settings.sidebarWidthMin)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.sidebarWidthMin = value;
						await this.plugin.saveSettings();
					}),
			);

		this.applySidebarWidthScaleChildVisibility();

		new Setting(panel)
			.setName(tr('行内代码增强', 'Inline Code Enhancement'))
			.setDesc(
				tr(
					'双击编辑器中的行内代码（`code`）时，自动复制其完整内容（不含反引号）到剪贴板，弹出「已复制」提示；光标与选区保持原生行为（双击仍为选词），单击、拖选与修饰键点击不受影响。仅编辑模式（实时预览/源码模式）生效',
					'When you double-click inline code (`code`) in the editor, its full content (without the backticks) is copied to the clipboard with a "Copied" notice; the cursor and selection keep their native behavior (double-click still selects the word under the pointer). Single click, drag selection and modifier clicks are unaffected. Applies in the editor (Live Preview/source mode) only.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.inlineCodeEnhancer)
					.onChange(async (value) => {
						this.plugin.settings.inlineCodeEnhancer = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('代码块语言标签', 'Code Block Language Label'))
			.setDesc(
				tr(
					'开启后，实时预览下代码块右上角的原生语言标签支持中文等非 ASCII 语言名。原生标签按 ASCII 字符集提取语言：``` 后掺入中文时提取结果在首个非 ASCII 字符处截断（如 py中文 只显示 py），纯中文则整个提取为空、退化为复制图标；本插件按 Unicode 重新提取围栏信息串的首个词元并填入原生标签，中英混杂、纯中文均完整显示，外观与点击复制行为和纯英文名一致。纯 ASCII 词元保持原生显示（含 js → JavaScript 之类的模式名映射），``` 后无语言名时仍显示复制图标。仅实时预览生效（阅读模式没有语言标签）',
					'When enabled, the native language label at the top-right of code blocks in Live Preview supports Chinese and other non-ASCII language names. The native label extracts the language with an ASCII-only charset: a name containing Chinese truncates at the first non-ASCII character (py中文 shows as just py), and a pure-Chinese name extracts as empty and degrades into a bare copy icon. This plugin re-extracts the first token of the fence info string with Unicode support and fills it into the native label, so mixed and pure-Chinese names display in full, with the same appearance and click-to-copy behavior as pure-English names. Pure-ASCII tokens keep their native display (including mode-name mappings like js → JavaScript), and blocks without a language keep the copy icon. Applies to Live Preview only (Reading view has no language label).',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.codeBlockLangLabel)
					.onChange(async (value) => {
						this.plugin.settings.codeBlockLangLabel = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('Callout 增强', 'Callout Enhancement'))
			.setDesc(
				tr(
					'实时预览下单击 callout 不再退回纯文本（`>` 引用源码），保持渲染外观；可折叠 callout（`[!type]+` / `[!type]-`）还支持单击标题区域（图标 / 标题文字）切换折叠 / 展开，不遮挡右上角的「编辑这个区块」按钮，在标题上拖拽选择文本不会触发折叠；点击 callout 右上角的「编辑这个区块」按钮时，在保留官方渲染外观的前提下就地编辑其标题与正文纯文本，完成后自动写回并重新渲染。编辑正文时粘贴多行文本会自动补全换行后的 `>`（已有的 `>` 前缀会被剥离，避免出现 `> >`）。仅实时预览模式生效',
					'In Live Preview, clicking a callout no longer reverts it to plain text (the raw `>` source); the rendered appearance is kept. Collapsible callouts (`[!type]+` / `[!type]-`) also fold/expand when their title area (icon or title text) is clicked, without covering the "Edit this block" button, and dragging to select title text does not trigger a fold. Clicking the callout\'s "Edit this block" button lets you edit its title and body as plain text inside the official rendered appearance, then writes the result back and re-renders. When pasting multi-line text into the body, the leading `>` of each new line is completed automatically (existing `>` prefixes are stripped so you never get `> >`). Applies to Live Preview only.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.calloutEnhancer)
					.onChange(async (value) => {
						this.plugin.settings.calloutEnhancer = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('Callout 触屏编辑按钮', 'Callout Touch Edit Button'))
			.setDesc(
				tr(
					'开启后，在不具备悬停能力的设备（iPad、手机等）上常驻显示 callout 右上角的编辑按钮（铅笔图标）。原生的「编辑这个区块」按钮由悬停控制显隐，触屏设备上无法呼出，只能盲点右上角；桌面悬停环境不受影响，本按钮不显示。「Callout 增强」关闭时本项不生效',
					'When enabled, an edit button (pencil icon) stays visible at the top-right corner of every callout on devices without hover capability (iPad, phones, …). The native "Edit this block" button shows on hover only, so touch devices cannot bring it up and have to tap the corner blindly. Desktop hover environments are unaffected and will not show this button. Has no effect when "Callout Enhancement" is off',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.calloutTouchEditButton)
					.onChange(async (value) => {
						this.plugin.settings.calloutTouchEditButton = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('MD文档光标和滚轴位置持久化', 'Remember Cursor & Scroll Position'))
			.setDesc(
				tr(
					`开启后，自动记录 Markdown 文档的光标与滚动位置（位置变更停止 250ms 后记录最终位置），重新打开文档时还原上次的位置。位置记录保存在 ${this.plugin.app.vault.configDir}/md-razor-position-cache.json，卸载重装插件后仍保留`,
					`When enabled, the cursor and scroll position of each Markdown document are recorded automatically (the final position is saved 250 ms after changes stop) and restored when the document is reopened. Position records are stored in ${this.plugin.app.vault.configDir}/md-razor-position-cache.json and survive plugin reinstall.`,
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.positionPersistenceEnabled)
					.onChange(async (value) => {
						this.plugin.settings.positionPersistenceEnabled = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('清理本地持久化数据', 'Clear Local Persisted Data'))
			.setDesc(
				tr(
					`设置与位置记录保存在 ${this.plugin.app.vault.configDir} 目录（md-razor-settings.json / md-razor-position-cache.json），卸载重装插件后仍保留；此按钮可在彻底停用插件前手动清除（复选框默认不勾选 = 保留）`,
					`Settings and position records are stored in the ${this.plugin.app.vault.configDir} folder (md-razor-settings.json / md-razor-position-cache.json) and survive uninstall/reinstall; use this to clear them before fully dropping the plugin (unchecked by default = keep).`,
				),
			)
			.addButton((button) =>
				button
					.setButtonText(tr('清理…', 'Clear…'))
					.setWarning()
					.onClick(() => {
						new DataCleanupModal(this.plugin).open();
					}),
			);
	}

	/* ------------------------------------------------------------------ */
	/*  左功能区（清理失联图片等左侧功能区功能）                          */
	/* ------------------------------------------------------------------ */

	private buildRibbonSection(panel: HTMLElement): void {
		// 先占位、后赋值：onChange 里需要重绘下方列表，但 DOM 顺序要求开关在前
		let ribbonCustomizationEl: HTMLElement | null = null;

		new Setting(panel)
			.setName(tr('清理失联图片', 'Clean Orphan Images'))
			.setDesc(
				tr(
					'启用后，左侧功能区显示垃圾桶图标按钮。点击后扫描库中未被任何笔记引用过的图片（JPG/JPEG/PNG/GIF/SVG），将其移入系统回收站',
					'When enabled, a trash icon appears in the left ribbon. Clicking it scans the vault for images (JPG/JPEG/PNG/GIF/SVG) not referenced by any note and moves them to the system trash.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.orphanImageCleanerEnabled)
					.onChange(async (value) => {
						this.plugin.settings.orphanImageCleanerEnabled = value;
						if (value) {
							this.plugin.orphanImageRibbon?.addRibbon();
						} else {
							this.plugin.orphanImageRibbon?.removeRibbon();
						}
						await this.plugin.saveSettings();
						// 其他功能区图标增删后，重新应用隐藏命令状态
						this.plugin.ribbonManager?.refresh();
						// 图标已增删：立即重绘下方列表，避免刚注销的条目仍留在列表中
						if (ribbonCustomizationEl) {
							renderRibbonCustomization(ribbonCustomizationEl, this.plugin);
						}
					}),
			);

		ribbonCustomizationEl = panel.createDiv({ cls: 'mdrazor-ribbon-customization' });
		renderRibbonCustomization(ribbonCustomizationEl, this.plugin);
	}

	/* ------------------------------------------------------------------ */
	/*  文件列表顶部工具栏                                                 */
	/* ------------------------------------------------------------------ */

	private buildFileExplorerSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('文件列表顶部按钮栏', 'File Explorer Toolbar'))
			.setDesc(
				tr(
					'把 Obsidian 原生命令或插件命令添加为文件列表（左侧 File Explorer）顶部的图标按钮：新建笔记、新建文件夹、排序那一排的最右侧。适合「隐藏文件夹」「切换工作区」这类与文件管理强相关的命令 —— 放在这里比放最左侧功能区更顺手，也就不必再为这一个位置单独装 Commander 之类的插件。下方「隐藏命令」可隐藏或拖拽排序这一排的原生按钮，效果与左功能区一致',
					'Add native Obsidian or plugin commands as icon buttons at the right end of the file explorer (left sidebar) toolbar — the row holding "New note", "New folder" and "Sort". Ideal for file-management commands such as "hide folders" or workspace switching: closer to the file tree than the far-left ribbon, so no extra Commander-style plugin is needed for this one spot. The "Hidden Commands" list below can hide or drag-reorder the native buttons of that row, exactly like the left ribbon.',
				),
			);

		const fileExplorerCmdEl = panel.createDiv({ cls: 'mdrazor-ribbon-customization' });
		renderCommandSurfaceSettings(fileExplorerCmdEl, this.plugin, 'fileExplorer');
	}

	/* ------------------------------------------------------------------ */
	/*  右键菜单                                                           */
	/* ------------------------------------------------------------------ */

	private buildContextMenuSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('展开/折叠同级列表或标题', 'Expand/Collapse Sibling Lists or Headings'))
			.setDesc(
				tr(
					'开启后在编辑器右键菜单中添加同名菜单项。点击执行与命令面板命令相同的逻辑：以光标所在列表项/标题的折叠状态为基准，统一折叠或展开光标所在行自身及全文档同层级的列表项或标题（如所有一级标题、所有一级列表项），完成后提示实际折叠/展开的数量。关闭后右键菜单不再显示该项',
					'Adds a menu item of the same name to the editor context menu when enabled. Clicking it runs the same logic as the command palette command: based on the fold state of the list item/heading under the cursor, fold or unfold the current line and all same-level list items or headings across the document (e.g., all H1 headings, all top-level list items), then reports the actual count. Disabling removes the item from the context menu.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.contextMenuSiblingFold)
					.onChange(async (value) => {
						this.plugin.settings.contextMenuSiblingFold = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('批量删除空行', 'Delete Empty Lines'))
			.setDesc(
				tr(
					'开启后在编辑器右键菜单中添加「批量删除空行」菜单项：有选中文本时删除选中范围内的所有空行，无选中时删除当前文档的所有空行。Markdown 感知：标题、分割线、表格、列表、引用块、代码块前后的空行，以及代码块内部、两个独立表格之间的空行会被保留；仅删除段落之间、文档首尾、列表项与列表项之间、表格行与行之间的空行。该命令随插件注册，不受此开关影响，关闭后仍可通过命令面板或快捷键触发',
					'Adds a "Delete Empty Lines" item to the editor context menu when enabled: with a selection it removes empty lines within the selection, otherwise it removes empty lines across the whole document. Markdown-aware: blank lines before/after headings, horizontal rules, tables, lists, blockquotes and code blocks (plus blank lines inside code blocks and between two separate tables) are preserved; only blank lines between paragraphs, at document edges, between list items and between table rows are removed. The command is always registered and stays available from the command palette or a hotkey when the toggle is off.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.contextMenuDeleteEmptyLines)
					.onChange(async (value) => {
						this.plugin.settings.contextMenuDeleteEmptyLines = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('开启/关闭首行缩进', 'Toggle First-Line Indent'))
			.setDesc(
				tr(
					'开启后在编辑器右键菜单中添加「开启/关闭首行缩进」菜单项：点击即切换通用设置里的「首行缩进」开关（与设置面板开关双向同步，立即生效，无需重载插件）。命令「开启/关闭首行缩进」随插件注册、不受此开关影响，关闭菜单项后仍可通过命令面板或绑定快捷键触发',
					'Adds a "Toggle First-Line Indent" item to the editor context menu when enabled: clicking it flips the "First-line indent" toggle in General settings (two-way synced with the settings panel, effective immediately without reloading the plugin). The "Toggle First-Line Indent" command is always registered and stays available from the command palette or a hotkey when this toggle is off.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.contextMenuFirstLineIndent)
					.onChange(async (value) => {
						this.plugin.settings.contextMenuFirstLineIndent = value;
						await this.plugin.saveSettings();
					}),
			);

			const contextCmdEl = panel.createDiv({ cls: 'mdrazor-ribbon-customization' });
			renderCommandSurfaceSettings(contextCmdEl, this.plugin, 'contextMenu');
	}

	/* ------------------------------------------------------------------ */
	/*  隐藏样式                                                           */
	/* ------------------------------------------------------------------ */

	private buildHideSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('符号边界提示', 'Symbol Boundary Hint'))
			.setDesc(
				tr(
					'光标处于格式标识符边界时，在光标下方弹出提示，展示光标与隐藏标识符的位置关系',
					'When the cursor is at the edge of a formatting identifier, a hint pops up below the cursor describing its position relative to the hidden identifier.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.symbolBoundaryHint)
					.onChange(async (value) => {
						this.plugin.settings.symbolBoundaryHint = value;
						await this.plugin.saveSettings();
					}),
			);
		
		this.addHideToggle(
			panel,
			tr('隐藏加粗符号', 'Hide Bold Symbols'),
			tr('在实时预览中隐藏 ** 加粗标记符号', 'Hide the ** bold markers in Live Preview'),
			'hideBoldFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏斜体符号', 'Hide Italic Symbols'),
			tr('在实时预览中隐藏 * 斜体标记符号', 'Hide the * italic markers in Live Preview'),
			'hideItalicFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏高亮符号', 'Hide Highlight Symbols'),
			tr('在实时预览中隐藏 == 高亮标记符号', 'Hide the == highlight markers in Live Preview'),
			'hideHighlightFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏删除线符号', 'Hide Strikethrough Symbols'),
			tr('在实时预览中隐藏 ~~ 删除线标记符号', 'Hide the ~~ strikethrough markers in Live Preview'),
			'hideStrikethroughFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏行内代码符号', 'Hide Inline Code Symbols'),
			tr('在实时预览中隐藏 ` 行内代码标记符号', 'Hide the ` inline code markers in Live Preview'),
			'hideCodeFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏转义符号', 'Hide Escape Symbols'),
			tr('在实时预览中隐藏 \\ 转义符号', 'Hide the \\ escape sequences in Live Preview'),
			'hideEscapeFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏标题符号', 'Hide Heading Symbols'),
			tr('在实时预览中隐藏 # 标题标记符号', 'Hide the # heading markers in Live Preview'),
			'hideHeadingFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏双链符号', 'Hide Wiki Link Symbols'),
			tr('在实时预览中隐藏 [[ 和 ]] 双链格式标记', 'Hide the [[ and ]] wiki-link markers in Live Preview'),
			'hideWikiLinkFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏 HTML 颜色标签', 'Hide HTML Color Tags'),
			tr(
				'在实时预览中隐藏 <font color="#c00000"> 和 </font> 等 Hex 颜色标签对',
				'Hide Hex color tag pairs such as <font color="#c00000"> and </font> in Live Preview',
			),
			'hideHtmlColorTagFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏 HTML 下划线符号', 'Hide HTML Underline Tags'),
			tr('在实时预览中隐藏 <u> 和 </u> 下划线 HTML 标签对', 'Hide the <u> and </u> underline HTML tag pairs in Live Preview'),
			'hideHtmlUnderlineFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏 HTML 行标签', 'Hide HTML Span Tags'),
			tr(
				'在实时预览中隐藏 <span> 和 </span> HTML 标签对（含 style 等属性）',
				'Hide the <span> and </span> HTML tag pairs (including attributes such as style) in Live Preview',
			),
			'hideHtmlSpanFormatting',
		);

		this.addHideToggle(
			panel,
			tr('隐藏其他 HTML 标签', 'Hide Other HTML Tags'),
			tr(
				'在实时预览中隐藏除颜色、下划线、行标签外的其他成对 HTML 标签（如 <b>, <i>, <s>, <sub>, <sup>, <mark>, <kbd>, <small>, <del>, <ins>, <p>, <div> 等）',
				'Hide other paired HTML tag pairs (such as <b>, <i>, <s>, <sub>, <sup>, <mark>, <kbd>, <small>, <del>, <ins>, <p>, <div>, etc.) in Live Preview',
			),
			'hideOtherHtmlTagFormatting',
		);

		new Setting(panel)
			.setName(tr('空格可视化', 'Show Whitespace'))
			.setDesc(tr('以半透明 · 标记显示空格位置', 'Display space positions with translucent · markers'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showWhitespace)
					.onChange(async (value) => {
						this.plugin.settings.showWhitespace = value;
						await this.plugin.saveSettings();
					}),
			);
	}

	/* ------------------------------------------------------------------ */
	/*  列表增强                                                           */
	/* ------------------------------------------------------------------ */

	private buildListSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('列一体化', 'List Integration'))
			.setDesc(tr('将列表标识符与后方空格视为一个整体，点击时光标只能落在标识符之前或空格之后', 'Treat a list marker and the following space as a single unit; when clicked, the cursor can only land before the marker or after the space.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.listIntegration)
					.onChange(async (value) => {
						this.plugin.settings.listIntegration = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('勾选框一体化', 'Checkbox Integration'))
			.setDesc(tr('将任务项标记 - [ ] 视为一个整体：光标（点击/Home/方向键）不驻留其内，Backspace/Delete 整体删除标记，与列一体化同等处理', 'Treat the task marker - [ ] as a single unit: the cursor (click/Home/arrow keys) never rests inside it, and Backspace/Delete removes the whole marker, just like List Integration.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.checkboxIntegration)
					.onChange(async (value) => {
						this.plugin.settings.checkboxIntegration = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('退格提升层级', 'Backspace Promotes List Level'))
			.setDesc(tr('光标位于一体化标记右边界（- | 或 - [ ] |）时按退格：任务项先剥离勾选框，再逐级提升层级（含内容的项同样提升），一级则直接删除列表格式（内容保留）。需配合列一体化；勾选框剥离需配合勾选框一体化', 'When Backspace is pressed at the right boundary of the integrated marker (- | or - [ ] |), the checkbox is stripped first, then the item is promoted one level per press (items with content included); at the top level the list format is removed outright (content kept). Requires List Integration; checkbox stripping requires Checkbox Integration.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.backspacePromoteLevel)
					.onChange(async (value) => {
						this.plugin.settings.backspacePromoteLevel = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('光标行列表符号折叠', 'Fold Active Line via List Bullet'))
			.setDesc(tr('即使光标位于列表项所在行，悬停列表符号仍显示折叠箭头，点击列表符号可折叠/展开该列表（Obsidian 原生仅在非活动行开放，本开关通过 CSS 为活动行恢复该功能）', 'Even when the cursor is on the list line, hovering the list bullet shows the fold arrow and clicking the bullet folds/unfolds the list. Obsidian only allows this on inactive lines; this toggle restores it for the active line via CSS.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.listFoldOnActiveLine)
					.onChange(async (value) => {
						this.plugin.settings.listFoldOnActiveLine = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('回车软换行', 'Insert Soft Break on Enter'))
			.setDesc(tr('在列表项内按回车时插入软换行（续行缩进）而非创建新列表项', 'Pressing Enter inside a list item inserts a soft line break (continuation indentation) instead of creating a new list item.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.enterSoftBreak)
					.onChange(async (value) => {
						this.plugin.settings.enterSoftBreak = value;
						await this.plugin.saveSettings();
					}),
			);

		let thresholdToggle: import('obsidian').ToggleComponent;
		let scrollSyncToggle: import('obsidian').ToggleComponent;
		let scrollPinToggle: import('obsidian').ToggleComponent;

		new Setting(panel)
			.setName(tr('选项聚焦', 'Focus List Item'))
			.setDesc(tr('光标移入列表项时，自动折叠其他同级及旁系列表项，仅展开焦点链（当前项、其祖先、及其子孙）', 'When the cursor enters a list item, other sibling and side-branch items are folded automatically so only the focus chain (the current item, its ancestors, and its descendants) stays expanded.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.listFocusOption)
					.onChange(async (value) => {
						this.plugin.settings.listFocusOption = value;
						(thresholdToggle.toggleEl as HTMLInputElement).disabled = !value;
						(scrollSyncToggle.toggleEl as HTMLInputElement).disabled = !value;
						(scrollPinToggle.toggleEl as HTMLInputElement).disabled = !value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('二级子项最大展开数', 'Max Second-Level Children to Expand'))
			.setDesc(tr('开启后，一级项的第二级子项数量 ≤ 设定值时该一级项展开。仅影响一级项，其后代仍受选项聚焦影响', 'When enabled, a top-level item expands if the number of its second-level children is no more than this value. Only affects top-level items; their descendants still follow Focus List Item.'))
			.addSlider((slider) =>
				slider
					.setLimits(1, 9, 1)
					.setValue(this.plugin.settings.listFocusSecondThreshold)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.listFocusSecondThreshold = value;
						await this.plugin.saveSettings();
					}),
			)
			.addToggle((toggle) => {
				thresholdToggle = toggle;
				toggle
					.setValue(this.plugin.settings.listFocusSecondThresholdEnabled)
					.onChange(async (value) => {
						this.plugin.settings.listFocusSecondThresholdEnabled = value;
						await this.plugin.saveSettings();
					});
				(thresholdToggle.toggleEl as HTMLInputElement).disabled = !this.plugin.settings.listFocusOption;
			});

		new Setting(panel)
			.setName(tr('滚轴同步', 'Scroll Sync'))
			.setDesc(tr('选项聚焦触发折叠/展开时，自动将光标所在行滚动至视口 25% 处，避免长列表伸缩使光标跑出视图外。与「滚轴固定」互斥（同时开启时以滚轴固定为准）', 'When Focus List Item triggers a fold/unfold, the cursor line is scrolled to 25% of the viewport so the cursor stays in view while long lists expand or collapse. Mutually exclusive with Pin Cursor (Pin Cursor wins if both are on).'))
			.addToggle((toggle) => {
				scrollSyncToggle = toggle;
				toggle
					.setValue(this.plugin.settings.focusScrollSync)
					.onChange(async (value) => {
						this.plugin.settings.focusScrollSync = value;
						// 互斥：开启滚轴同步时关闭滚轴固定
						if (value) {
							this.plugin.settings.focusScrollPin = false;
							scrollPinToggle.setValue(false);
						}
						await this.plugin.saveSettings();
					});
				(scrollSyncToggle.toggleEl as HTMLInputElement).disabled = !this.plugin.settings.listFocusOption;
			});

		new Setting(panel)
			.setName(tr('滚轴固定', 'Pin Cursor'))
			.setDesc(tr('选项聚焦触发折叠/展开时，把光标行固定在触发前的屏幕位置，使折叠/展开围绕光标所在行进行，页面不大幅跳跃、光标不落出视口。与「滚轴同步」互斥（同时开启时以本项为准）', 'When Focus List Item triggers a fold/unfold, the cursor line is pinned to its on-screen position from just before the trigger, so folding/unfolding happens around the cursor line without the page jumping or the cursor leaving the viewport. Mutually exclusive with Scroll Sync (this option wins if both are on).'))
			.addToggle((toggle) => {
				scrollPinToggle = toggle;
				toggle
					.setValue(this.plugin.settings.focusScrollPin)
					.onChange(async (value) => {
						this.plugin.settings.focusScrollPin = value;
						// 互斥：开启滚轴固定时关闭滚轴同步
						if (value) {
							this.plugin.settings.focusScrollSync = false;
							scrollSyncToggle.setValue(false);
						}
						await this.plugin.saveSettings();
					});
				(scrollPinToggle.toggleEl as HTMLInputElement).disabled = !this.plugin.settings.listFocusOption;
			});

		new Setting(panel)
			.setName(tr('↑↓键默认不跳过被折叠的列表/标题项', "Don't Skip Folded Items on Up/Down"))
			.setDesc(
				tr(
					'按下/上键时，若目标行是被折叠的列表项或标题内容，主动展开该折叠块并进入目标行（保持目标列），而非像 codemirror 原生那样整块跳过',
					"When pressing up/down and the target line is inside a folded list item or heading, expand the block and enter the target line (keeping the target column) instead of skipping the whole block like CodeMirror does natively.",
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.arrowKeyEnterFolded)
					.onChange(async (value) => {
						this.plugin.settings.arrowKeyEnterFolded = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('目录聚焦', 'Focus Folder'))
			.setDesc(tr('点击文件列表的文件夹时，仅展开该文件夹及其祖先链，折叠其余无关文件夹（同级、父同级、祖父同级等）', 'When clicking a folder in the file list, expand only that folder and its ancestor chain, folding unrelated folders (siblings, parents\' siblings, etc.).'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.dirFocusOption)
					.onChange(async (value) => {
						this.plugin.settings.dirFocusOption = value;
						await this.plugin.saveSettings();
					}),
			);

		let directOnlyToggle: import("obsidian").ToggleComponent;

		new Setting(panel)
			.setName(tr("显示目录文件数量", "Show File Count in Folders"))
			.setDesc(tr("统计文件夹内子文件夹和子文件的数量，在文件夹右侧对齐显示", "Count sub-folders and files inside each folder and right-align the total next to the folder name."))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showDirFileCount)
					.onChange(async (value) => {
						this.plugin.settings.showDirFileCount = value;
						(directOnlyToggle.toggleEl as HTMLInputElement).disabled = !value;
						await this.plugin.saveSettings();
						this.plugin.dirFileCountRefresher.forceRefresh();
					}),
			);

		new Setting(panel)
			.setName(tr("仅显示直接子项数量", "Direct Children Only"))
			.setDesc(tr("开启后仅统计文件夹的直接子项（子文件夹 + 文件）；关闭后统计所有后代文件数量（递归统计子文件夹内的文件，不统计文件夹）", "When enabled, counts only a folder's direct children (sub-folders + files); when disabled, counts all descendant files (recursively counting files in sub-folders, not the folders themselves)."))
			.addToggle((toggle) => {
				directOnlyToggle = toggle;
				toggle
					.setValue(this.plugin.settings.dirFileCountDirectOnly)
					.onChange(async (value) => {
						this.plugin.settings.dirFileCountDirectOnly = value;
						await this.plugin.saveSettings();
						this.plugin.dirFileCountRefresher.forceRefresh();
					});
				(directOnlyToggle.toggleEl as HTMLInputElement).disabled =
					!this.plugin.settings.showDirFileCount;
			});
	}

	/* ------------------------------------------------------------------ */
	/*  标签页                                                             */
	/* ------------------------------------------------------------------ */

	private buildTabSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('默认新标签页打开', 'Open in New Tab by Default'))
			.setDesc(tr('单击文件目录中的文件时，若标签页已存在则跳转，否则打开新标签页。右键菜单新建文件同样在新标签页中打开', 'When clicking a file in the file explorer, jump to its existing tab if present, otherwise open a new tab. New files created via the context menu also open in a new tab.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.tabEnhancerDefaultOpen)
					.onChange(async (value) => {
						this.plugin.settings.tabEnhancerDefaultOpen = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('新标签页打开双链', 'Open Wiki Links in New Tab'))
			.setDesc(tr('在文档内点击双链时，检测目标文档是否已存在标签页，若存在则跳转，不存在则新建标签页', "When clicking a wiki link in a document, jump to the target's existing tab if present, otherwise open it in a new tab."))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.tabEnhancerOpenLink)
					.onChange(async (value) => {
						this.plugin.settings.tabEnhancerOpenLink = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('新标签页打开书签', 'Open Bookmarks in New Tab'))
			.setDesc(tr('点击 Obsidian 书签中的文件时，检测目标文件是否已存在标签页，若存在则跳转，不存在则新建标签页', 'When clicking a file in Obsidian bookmarks, jump to its existing tab if present, otherwise open it in a new tab.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.tabEnhancerOpenBookmark)
					.onChange(async (value) => {
						this.plugin.settings.tabEnhancerOpenBookmark = value;
						await this.plugin.saveSettings();
					}),
			);

		// 文件列表里「已有打开标签页」的文件行显示关闭符号
		new Setting(panel)
			.setName(tr('文件列表显示关闭按钮', 'Close Buttons in the File List'))
			.setDesc(
				tr(
					'给文件列表中已打开标签页的文件显示关闭符号（×），点击即关闭该标签页；关闭该项后文件列表恢复原生外观',
					'Shows a close (×) button on file-list entries whose tab is already open; click it to close that tab. Turning this off restores the native file list.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.fileListCloseButton)
					.onChange(async (value) => {
						this.plugin.settings.fileListCloseButton = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('垂直标签页', 'Vertical Tabs'))
			.setDesc(
				tr(
					'在左侧边栏以独立标签页列出所有已打开的文件：标签页平铺，可拖拽调整顺序。右键空白处新建标签组；右键标签页可新建组（含该标签页）或加入已有组；标签组为仿 Edge 的彩色胶囊标题，可折叠、编辑名称与颜色、取消组合或删除组（连带关闭组内标签页）。命令「垂直标签页」可随时打开该标签页',
					'Lists every open file as an independent tab in the left sidebar: tabs are flat and can be dragged to reorder. Right-click empty space to create a tab group, right-click a tab to create a group with it or add it to an existing group. Tab groups use an Edge-style colored chip that can be collapsed, renamed/recolored, ungrouped, or deleted together with its tabs. The "Vertical Tabs" command opens the tab at any time.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.verticalTabsEnabled)
					.onChange(async (value) => {
						this.plugin.settings.verticalTabsEnabled = value;
						await this.plugin.saveSettings();
						this.plugin.verticalTabsManager?.refreshUI();
					}),
			);

		// 垂直标签页开启时，启动后是否自动在左侧边栏打开该标签页
		new Setting(panel)
			.setName(tr('启动时自动打开侧边栏标签页', 'Auto-open the Sidebar Tab at Startup'))
			.setDesc(
				tr(
					'开启后，若左侧边栏中没有「垂直标签页」标签页，启动时自动打开；关闭后仅在手动打开（命令面板命令、标签页图标）时显示。仅在「垂直标签页」开启时生效',
					'When enabled, the Vertical Tabs sidebar tab is opened at startup if it is not already in the sidebar; when disabled it only appears when opened manually (command palette or tab icon). Applies only while Vertical Tabs is enabled.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.verticalTabsAutoOpen)
					.onChange(async (value) => {
						this.plugin.settings.verticalTabsAutoOpen = value;
						await this.plugin.saveSettings();
						this.plugin.verticalTabsManager?.refreshUI();
					}),
			);

		// 与「垂直标签页」解耦：不论是否开启垂直标签页，都可以隐藏顶栏横向标签条
		new Setting(panel)
			.setName(tr('隐藏顶栏标签页', 'Hide the Top Tab Bar'))
			.setDesc(
				tr(
					'只隐藏横向标签条本身：顶栏仍保留（可拖动窗口、右侧边栏伸缩按钮仍在，文件标题栏与面包屑不变）。也可用内置标题栏里阅读/编辑按钮左侧的图标按钮快速切换',
					'Hides only the horizontal tab strip: the top bar itself stays (still draggable to move the window, the right sidebar toggle remains, and the file header and breadcrumbs are untouched). Can also be toggled from the icon button left of the reading/editing button in the view header.',
				),
			)
			.addToggle((toggle) => {
				this.hideTopTabBarToggle = toggle;
				toggle
					.setValue(this.plugin.settings.hideTopTabBar)
					.onChange(async (value) => {
						this.plugin.settings.hideTopTabBar = value;
						await this.plugin.saveSettings();
					});
			});

		new Setting(panel)
			.setName(tr('打字机模式', 'Typewriter Mode'))
			.setDesc(
				tr(
					'开启后，编辑文档时光标所在行保持在页面中部区域（范围居中），死区外（顶部/底部 1/8）的行按下方「死区外的不透明度」淡化显示。命令「开启/关闭打字机模式」可绑定快捷键',
					'Keeps the line under the cursor in the middle area of the page while editing; lines outside the dead zone (top/bottom 1/8) are dimmed per the "Opacity Outside Dead Zone" setting below. The "Toggle Typewriter Mode" command can be bound to a hotkey.',
				),
			)
			.addToggle((toggle) => {
				this.typewriterToggle = toggle;
				toggle
					.setValue(this.plugin.settings.typewriterMode)
					.onChange(async (value) => {
						this.plugin.settings.typewriterMode = value;
						await this.plugin.saveSettings();
						this.syncTypewriterFromSettings();
					});
			});

		this.typewriterOpacitySetting = new Setting(panel)
			.setName(tr('死区外的不透明度', 'Opacity Outside Dead Zone'))
			.setDesc(
				tr(
					'打字机模式下，光标所在中部死区（视口 12.5%~87.5%）之外的行（顶部/底部 1/8）的显示不透明度（0-100）。100 为完全不淡化；死区内与当前行保持明亮。仅模式开启时生效',
					'The display opacity (0–100) for lines outside the middle dead zone (12.5%–87.5% of the viewport) under Typewriter Mode. 100 means no dimming at all; lines inside the dead zone and the current line stay bright. Only applies while the mode is on.',
				),
			)
			.addSlider((slider) =>
				slider
					.setLimits(0, 100, 1)
					.setValue(this.plugin.settings.typewriterOpacity)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.typewriterOpacity = value;
						await this.plugin.saveSettings();
					}),
			);

		this.typewriterTopPaddingSetting = new Setting(panel)
			.setName(tr('允许文档头部留存空白区域', 'Allow Top Padding'))
			.setDesc(
				tr(
					'开启后，在文档开头预留视口高度 1/8 的空白，使光标位于文档第一行时也能滚入页面中部区域（死区上沿，否则第一行受滚动顶部边界钳制）。仅模式开启时生效',
					'When enabled, reserves blank space at the top of the document equal to 1/8 of the viewport height so the cursor on the first line can scroll into the middle dead zone (its upper edge; otherwise the first line is pinned by the scroll top boundary). Only applies while the mode is on.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.typewriterTopPadding)
					.onChange(async (value) => {
						this.plugin.settings.typewriterTopPadding = value;
						await this.plugin.saveSettings();
					}),
			);

		this.typewriterDeadZoneJumpSetting = new Setting(panel)
			.setName(tr('死区下沿跳转上沿', 'Jump from Dead-Zone Bottom to Top'))
			.setDesc(
				tr(
					'开启后，光标所在行跨过死区下沿（视口 87.5%）时跳到上沿（视口 12.5%）；关闭时（默认），光标跨过下沿则调整滚回下沿（87.5%）维持视觉位置。上沿（12.5%）的维持行为始终开启。仅模式开启时生效',
					'When enabled, a line crossing the dead zone\'s lower edge (87.5% of the viewport) jumps to the upper edge (12.5%); when disabled (default), crossing the lower edge scrolls back to the lower edge to keep the visual position. The upper-edge (12.5%) keep behavior is always on. Only applies while the mode is on.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.typewriterBottomJumpToTop)
					.onChange(async (value) => {
						this.plugin.settings.typewriterBottomJumpToTop = value;
						await this.plugin.saveSettings();
					}),
			);

		this.applyTypewriterChildVisibility();
	}

	/* ------------------------------------------------------------------ */
	/*  状态栏                                                             */
	/* ------------------------------------------------------------------ */

	private buildStatusSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('工作区切换', 'Workspace Switcher'))
			.setDesc(tr('在右下角状态栏显示工作区切换按钮，点击快速切换工作区', 'Show a workspace switcher button in the status bar at the bottom-right to switch workspaces quickly.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.statusBarEnhancement)
					.onChange(async (value) => {
						this.plugin.settings.statusBarEnhancement = value;
						if (value) {
							this.plugin.statusBarEnhancer?.addButton();
						} else {
							this.plugin.statusBarEnhancer?.removeButton();
						}
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('自动更新工作区布局', 'Auto-Update Workspace Layout'))
			.setDesc(
				tr(
					'切换或加载工作区时，自动保存当前工作区布局。与 Obsidian 原生"加载工作区"功能及本插件工作区切换联动',
					'Automatically save the current layout when switching or loading a workspace. Works together with Obsidian\'s native "Manage workspaces" feature and this plugin\'s workspace switcher.',
				),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoSaveWorkspaceLayout)
					.onChange(async (value) => {
						this.plugin.settings.autoSaveWorkspaceLayout = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('侧边栏伸缩按钮', 'Sidebar Toggle Button'))
			.setDesc(tr('在状态栏最左侧显示按钮，点击一键折叠/展开左右侧边栏。', 'Show a button at the far left of the status bar to collapse/expand both sidebars with one click.'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.sidebarToggleEnabled)
					.onChange(async (value) => {
						this.plugin.settings.sidebarToggleEnabled = value;
						if (value) {
							this.plugin.sidebarToggle?.addButton();
						} else {
							this.plugin.sidebarToggle?.removeButton();
						}
						await this.plugin.saveSettings();
					}),
			);

		new Setting(panel)
			.setName(tr('隐藏样式启闭按钮', 'Toggle Formatting Hiding Button'))
			.setDesc(tr('在状态栏显示按钮，一键开启/关闭各类格式隐藏样式（不包括空格可视化）', 'Show a status-bar button to enable/disable all formatting-hiding styles at once (excluding space visualization).'))
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.formatToggleEnabled)
					.onChange(async (value) => {
						this.plugin.settings.formatToggleEnabled = value;
						if (value) {
							this.plugin.formatToggle?.addButton();
						} else {
							this.plugin.formatToggle?.removeButton();
						}
						await this.plugin.saveSettings();
					}),
			);

		const statusCmdEl = panel.createDiv({ cls: 'mdrazor-ribbon-customization' });
		renderCommandSurfaceSettings(statusCmdEl, this.plugin, 'statusBar');
	}

	/* ------------------------------------------------------------------ */
	/*  懒加载（移植自 Plugin Manager）                                    */
	/* ------------------------------------------------------------------ */

	private buildLazyLoadSection(panel: HTMLElement): void {
		new Setting(panel)
			.setName(tr('懒加载第三方插件', 'Enable Lazy Loading'))
			.setDesc(
				tr(
					'开启后，下方列出此库中检测到的社区插件，可逐项设置各插件的启动延迟（秒）：延迟大于 0 的插件启动时不会随 Obsidian 立即加载，而是等待设定延迟结束后再加载；各插件延迟的相对大小即构成启动顺序。延迟配置与插件启用状态相互独立：在第三方插件设置中关闭某插件时配置保留（输入框变暗表示休眠），重新启用后无需重新设置即可恢复懒加载；已停用的插件不会被本功能擅自启动。本插件自身不参与懒加载。关闭本开关或卸载本插件时，「启用中」的懒加载插件会自动恢复为常规加载，已停用插件保持停用',
					'When enabled, community plugins detected in this vault are listed below so you can set the startup delay (in seconds) per plugin. Plugins with a delay greater than 0 do not load immediately with Obsidian; they load after their configured delay, and the relative delays form the startup order. Delay configs are independent of plugin enable state: disabling a plugin in Settings → Community plugins keeps its config dormant (input dims); re-enabling it later restores lazy loading without re-entering the delay, and disabled plugins are never started by this feature. This plugin itself never participates in lazy loading. Turning this off or unloading this plugin restores enabled lazily-loaded plugins to normal loading; disabled ones stay disabled.',
				),
			)
			.addExtraButton((button) =>
				button
					.setIcon('lucide-timer')
					.setTooltip(tr('立即检查', 'Check now'))
					.onClick(() => {
						new StartupCheckModal(this.app, this.plugin, this.plugin.startupTimings).open();
					}),
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.lazyLoadEnabled)
					.onChange(async (value) => {
						this.plugin.settings.lazyLoadEnabled = value;
						if (value) {
							this.plugin.lazyLoadManager.start();
						} else {
							this.plugin.lazyLoadManager.restore();
						}
						await this.plugin.saveSettings();
						this.refreshLazyList();
					}),
			);

		this.lazyListEl = panel.createDiv({ cls: 'mdrazor-lazy-grid' });
		this.renderLazyPluginList(this.lazyListEl);
	}

	/**
	 * 渲染「懒加载第三方插件」下按名称排序的社区插件懒加载管理列表。
	 * 两栏网格展示，每项：插件名 + 启动延迟（秒）输入（不展示插件简介）。
	 * 已停用的插件条目输入框变暗（配置休眠）：配置保留，重新启用后无需重设。
	 */
	private renderLazyPluginList(listEl: HTMLElement): void {
		listEl.empty();
		if (!this.plugin.settings.lazyLoadEnabled) return;

		const pmAPI = (this.app as unknown as {
			plugins: {
				plugins: Record<string, unknown>;
				manifests: Record<string, PluginManifest>;
				enabledPlugins: Set<string>;
			};
		}).plugins;

		// 社区插件判断：核心插件 manifest 不含 version
		const isCommunityManifest = (m: PluginManifest): boolean =>
			typeof (m as PluginManifest & { version?: string }).version === 'string';

		const entries = Object.entries(pmAPI.manifests)
			.filter(([id, manifest]) => id !== SELF_PLUGIN_ID && isCommunityManifest(manifest))
			.sort((a, b) => a[1].name.localeCompare(b[1].name, undefined, { sensitivity: 'base' }));

		// 清理已不存在插件的遗留配置（插件被卸载/改名后残留）
		let pruned = false;
		for (const id of Object.keys(this.plugin.settings.lazyLoadPlugins)) {
			if (id !== SELF_PLUGIN_ID && !pmAPI.manifests[id]) {
				delete this.plugin.settings.lazyLoadPlugins[id];
				pruned = true;
			}
		}
		if (pruned) void this.plugin.saveSettings();

		if (entries.length === 0) {
			new Setting(listEl)
				.setName(tr('未检测到社区插件', 'No Community Plugins Detected'))
				.setDesc(tr('此库当前没有可管理的第三方社区插件', 'There are currently no third-party community plugins to manage in this vault.'));
			return;
		}

		for (const [id, manifest] of entries) {
			let cfg = this.plugin.settings.lazyLoadPlugins[id];
			if (!cfg) {
				cfg = {
					delay: 0,
				};
				this.plugin.settings.lazyLoadPlugins[id] = cfg;
			}
			// 休眠条目（active === false）：配置保留、待插件重新启用后自动恢复接管；
			// 注意不能用 enabledPlugins 判定（被管理插件持久化开关恒为停用）
			const dormant = cfg.delay > 0 && cfg.active === false;

			const setting = new Setting(listEl).setName(manifest.name);
			if (dormant) setting.setClass('mdrazor-lazy-dormant');
			setting.addText((text) => {
				text.inputEl.type = 'number';
				text.inputEl.min = '0';
				text.inputEl.addClass('mdrazor-lazy-delay-input');
				text.inputEl.title = tr(
					'启动延迟（秒）：0 表示不懒加载',
					'Startup delay (seconds): 0 = no lazy loading',
				);
				if (dormant) {
					text.inputEl.title = tr(
						'插件已停用，配置休眠中；重新启用后无需重新设置即可恢复懒加载',
						'Plugin is disabled; its lazy-load config is dormant and resumes automatically when re-enabled',
					);
				}
				text.setPlaceholder('0');
				text.setValue(cfg.delay === 0 ? '' : String(cfg.delay / 1000));
				text.onChange((input) => {
					const num = Number(input);
					const seconds = Number.isFinite(num) && num > 0 ? num : 0;
					void this.plugin.lazyLoadManager.setDelay(id, Math.round(seconds * 1000));
				});
			});
		}
	}

	/** 重新渲染懒加载插件列表（第三方插件设置中关闭插件后同步刷新） */
	refreshLazyList(): void {
		if (this.lazyListEl) this.renderLazyPluginList(this.lazyListEl);
	}

	/* ------------------------------------------------------------------ */
	/*  共享辅助                                                           */
	/* ------------------------------------------------------------------ */

	/**
	 * 创建标签页容器与面板。
	 *
	 * @param containerEl  父容器
	 * @param labels       各标签页名称（顺序即展示顺序）
	 * @param build        每个面板的内容构建回调（panel, index）
	 */
	private createTabbedSection(
		containerEl: HTMLElement,
		labels: string[],
		build: (panel: HTMLElement, index: number) => void,
	): void {
		const tabsEl = containerEl.createDiv({ cls: 'mdrazor-settings-tabs' });
		const panels: HTMLElement[] = [];
		const buttons: HTMLElement[] = [];

		const activate = (index: number): void => {
			this.activeTabIndex = index;
			buttons.forEach((btn, j) => btn.toggleClass('is-active', j === index));
			panels.forEach((panel, j) => panel.toggleClass('is-active', j === index));
		};

		labels.forEach((label, i) => {
			const panel = containerEl.createDiv({ cls: 'mdrazor-settings-tab-panel' });
			build(panel, i);
			panels.push(panel);

			const btn = tabsEl.createDiv({ cls: 'mdrazor-settings-tab', text: label });
			buttons.push(btn);
			btn.addEventListener('click', () => activate(i));
		});

		activate(this.activeTabIndex);
	}

	/**
	 * 创建受状态栏"隐藏样式启闭按钮"管辖的隐藏样式开关。
	 *
	 * 与按钮双向同步：
	 *   - 开关变化 → 刷新按钮图标（refreshIcon）
	 *   - 按钮一键切换 → 经 syncHideTogglesFromSettings() 反向刷新这些开关显示
	 *
	 * @param hideSection  隐藏样式配置区容器
	 * @param name         开关名称
	 * @param desc         开关描述
	 * @param key          对应的设置键（必须为 boolean 字段）
	 */
	private addHideToggle(
		hideSection: HTMLElement,
		name: string,
		desc: string,
		key: keyof MDRazorSettings,
	): void {
		new Setting(hideSection)
			.setName(name)
			.setDesc(desc)
			.addToggle((toggle) => {
				this.hideToggles.push({ key, toggle });
				toggle
					.setValue(this.plugin.settings[key] as boolean)
					.onChange(async (value) => {
						(this.plugin.settings as unknown as Record<string, boolean>)[key] = value;
						await this.plugin.saveSettings();
						// 单项开关变化 → 同步状态栏一键按钮图标
						this.plugin.formatToggle?.refreshIcon();
					});
			});
	}

	/**
	 * 从当前设置值刷新受一键按钮管辖的隐藏样式开关显示。
	 *
	 * 由按钮/命令一键切换全部隐藏样式后调用，使设置界面的开关
	 * 与按钮（settings 对象）实际状态保持一致。
	 */
	syncHideTogglesFromSettings(): void {
		for (const { key, toggle } of this.hideToggles) {
			toggle.setValue(this.plugin.settings[key] as boolean);
		}
	}

	/**
	 * 打字机模式子设置项显隐：仅模式开启时显示「死区外的不透明度」与
	 * 「允许文档头部留存空白区域」。
	 */
	private applyTypewriterChildVisibility(): void {
		const show = this.plugin.settings.typewriterMode;
		for (const setting of [
			this.typewriterOpacitySetting,
			this.typewriterTopPaddingSetting,
			this.typewriterDeadZoneJumpSetting,
		]) {
			// 用 CSS 类而非内联 style.display（Obsidian 审核规范），规则见 styles.css 的 .mdrazor-hidden
			if (setting) setting.settingEl.toggleClass('mdrazor-hidden', !show);
		}
	}

	/**
	 * 从当前设置值刷新打字机模式开关与子设置项显隐。
	 * 由命令「开启/关闭打字机模式」一键切换后调用，使设置界面与设置对象保持一致。
	 */
	syncTypewriterFromSettings(): void {
		this.typewriterToggle?.setValue(this.plugin.settings.typewriterMode);
		this.applyTypewriterChildVisibility();
	}

	/**
	 * 从当前设置值刷新首行缩进开关与子设置项显隐。
	 * 由命令「开启/关闭首行缩进」一键切换后调用，使设置界面与设置对象保持一致。
	 */
	syncFirstLineIndentFromSettings(): void {
		this.firstLineIndentToggle?.setValue(this.plugin.settings.firstLineIndentEnabled);
		this.applyFirstLineIndentChildVisibility();
	}

	/**
	 * 把设置值回写到「隐藏顶栏标签页」开关上。
	 * 标题栏按钮切换设置时，设置面板若正开着，UI 需要跟着变。
	 */
	syncHideTopTabBarFromSettings(): void {
		this.hideTopTabBarToggle?.setValue(this.plugin.settings.hideTopTabBar);
	}

	/**
	 * 首行缩进子设置项显隐：仅开关开启时显示「首行缩进宽度」。
	 */
	private applyFirstLineIndentChildVisibility(): void {
		const show = this.plugin.settings.firstLineIndentEnabled;
		// 用 CSS 类而非内联 style.display（Obsidian 审核规范），规则见 styles.css 的 .mdrazor-hidden
		this.firstLineIndentSizeSetting?.settingEl.toggleClass('mdrazor-hidden', !show);
	}

	/**
	 * 从当前设置值刷新「侧边栏宽度等比缩放」开关与最小宽度滑块显隐。
	 * 由命令「切换侧边栏宽度等比缩放」一键切换后调用，使设置界面与设置对象保持一致。
	 */
	syncSidebarWidthScaleFromSettings(): void {
		this.sidebarWidthScaleToggle?.setValue(this.plugin.settings.sidebarWidthScale);
		this.applySidebarWidthScaleChildVisibility();
	}

	/**
	 * 侧边栏缩放子设置项显隐：仅开关开启时显示「侧边栏最小宽度」。
	 */
	private applySidebarWidthScaleChildVisibility(): void {
		const show = this.plugin.settings.sidebarWidthScale;
		this.sidebarWidthMinSetting?.settingEl.toggleClass('mdrazor-hidden', !show);
	}
}
