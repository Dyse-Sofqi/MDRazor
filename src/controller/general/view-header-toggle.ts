/**
 * MDRazor — 视图标题栏里的「隐藏 / 显示顶栏标签页」按钮
 *
 * 用户希望在**内置标题栏**（`.view-header`）里有一个图标按钮，位置在阅读 / 编辑
 * 视图按钮的左侧，点一下就能切换顶栏横向标签条的显示与隐藏，不必进设置。
 *
 * 为什么用 `view.addAction()`：Obsidian 的 `View.addAction(icon, title, cb)` 会
 * `this.actionsEl.prepend(btn)` —— **每次插到最左边**。而阅读/编辑按钮是
 * `MarkdownView` 自己用 `addAction("lucide-book-open", ...)` 加的、⋮ 是基类先加的，
 * 所以后加的 plugin action 天然落在「阅读按钮的左侧」，正好是截图里红框的位置。
 *
 * 状态**只靠图标形状**表达，不用颜色 / 底色变化：
 * - 顶栏标签条可见 → `square-padding-top`（方框 + 顶部短横，表示这条顶栏还在）；
 * - 顶栏标签条隐藏 → `square`（朴素方框，顶栏已收起）。
 * 两个图标都是 lucide 原生的；老版本 Obsidian 的 lucide 若缺 `square-padding-top`
 * （1.66.0 起才有），就用 `addIcon()` 注册等价兜底（按 Obsidian 自定义图标的
 * 100×100 网格画）。
 */

import { addIcon, getIcon, setIcon, type Plugin, type WorkspaceLeaf } from 'obsidian';
import { tr } from '../../i18n';

/** 隐藏态：顶栏已收起 → 朴素方框 square */
const HIDDEN_LUCIDE_ICON = 'lucide-square';
const HIDDEN_FALLBACK_ICON = 'mdrazor-square';

/** 显示态：顶栏标签条还在 → square-padding-top（方框 + 顶部短横） */
const SHOWN_LUCIDE_ICON = 'lucide-square-padding-top';
const SHOWN_FALLBACK_ICON = 'mdrazor-square-padding-top';

/**
 * 注意 Obsidian 的自定义图标是塞进 `<svg viewBox="0 0 100 100">` 的 **innerHTML**，
 * 所以坐标必须按 100×100 画（lucide 是 24×24，等比放大 100/24 ≈ 4.1667，线宽 2 → 8.3）。
 * 整段 `<svg>` 贴进去会变成嵌套 svg，图标被压到按钮左上角、还撑大按钮 —— 别这么干。
 */
/** 与 lucide `square` 等价的内容：只有圆角方框 */
const HIDDEN_FALLBACK_SVG =
	'<rect x="12.5" y="12.5" width="75" height="75" rx="8.5" fill="none" stroke="currentColor"' +
	' stroke-width="8.3" stroke-linecap="round" stroke-linejoin="round"/>';

/** 与 lucide `square-padding-top` 等价的内容：圆角方框 + 顶部居中的短横 */
const SHOWN_FALLBACK_SVG =
	'<rect x="12.5" y="12.5" width="75" height="75" rx="8.5" fill="none" stroke="currentColor"' +
	' stroke-width="8.3" stroke-linecap="round" stroke-linejoin="round"/>' +
	'<path d="M33.3 29.2h33.4" fill="none" stroke="currentColor" stroke-width="8.3"' +
	' stroke-linecap="round" stroke-linejoin="round"/>';

/** 按钮类名：视图侧凭它找回自己的按钮，设置 / 命令切换后靠它同步状态 */
export const TAB_BAR_TOGGLE_CLASS = 'mdrazor-tab-bar-toggle';

export interface ViewHeaderToggleManager {
	/** 重新扫描所有主区视图：缺按钮的补上，已有的同步状态 */
	refresh(): void;
	/** 插件卸载时把注入的按钮摘掉（视图本身不会被销毁） */
	destroy(): void;
}

export interface ViewHeaderToggleOptions {
	/** 顶栏标签条当前是否隐藏 */
	isHidden(): boolean;
	/** 切换显示 / 隐藏（由插件实现：改设置 + 落盘 + 应用运行态） */
	toggle(): void;
}

export function registerViewHeaderToggle(
	plugin: Plugin,
	options: ViewHeaderToggleOptions,
): ViewHeaderToggleManager {
	addIcon(HIDDEN_FALLBACK_ICON, HIDDEN_FALLBACK_SVG);
	addIcon(SHOWN_FALLBACK_ICON, SHOWN_FALLBACK_SVG);
	// 优先用官方 lucide 字形；老版 lucide 缺 square-padding-top 时用兜底
	const iconWhenHidden = getIcon(HIDDEN_LUCIDE_ICON) ? HIDDEN_LUCIDE_ICON : HIDDEN_FALLBACK_ICON;
	const iconWhenShown = getIcon(SHOWN_LUCIDE_ICON) ? SHOWN_LUCIDE_ICON : SHOWN_FALLBACK_ICON;

	const label = (): string =>
		options.isHidden()
			? tr('显示顶栏标签页', 'Show the top tab bar')
			: tr('隐藏顶栏标签页', 'Hide the top tab bar');

	/** 只处理主工作区（含 popout 的根分栏），侧边栏里的视图不加这个按钮 */
	const isMainArea = (leaf: WorkspaceLeaf): boolean => {
		const root = leaf.getRoot();
		return root !== plugin.app.workspace.leftSplit && root !== plugin.app.workspace.rightSplit;
	};

	const syncButton = (btn: HTMLElement): void => {
		const hidden = options.isHidden();
		// 状态只靠图标表达：隐藏 → square，显示 → square-padding-top。
		// 不再用 is-active / aria-pressed（官方按下态会带来颜色与底色变化）。
		const icon = hidden ? iconWhenHidden : iconWhenShown;
		if (btn.getAttribute('data-mdrazor-icon') !== icon) {
			setIcon(btn, icon);
			btn.setAttribute('data-mdrazor-icon', icon);
		}
		btn.removeClass('is-active');
		btn.removeAttribute('aria-pressed');
		// 工具提示读的是 aria-label，改了它就等于改了提示文案
		btn.setAttribute('aria-label', label());
	};

	const ensureLeaf = (leaf: WorkspaceLeaf): void => {
		if (!isMainArea(leaf)) return;
		const view = leaf.view;
		if (!view) return;
		const actions = view.containerEl.querySelector<HTMLElement>(
			':scope > .view-header > .view-actions',
		);
		if (!actions) return;

		const existing = actions.querySelector<HTMLElement>('.' + TAB_BAR_TOGGLE_CLASS);
		if (existing) {
			syncButton(existing);
			return;
		}

		// 手写 View.addAction 的等价实现：它就是 `actionsEl.prepend(...)`，
		// 正好把按钮放到最左边 —— 阅读 / 编辑按钮的左侧。
		// （addAction 没有进公开 typings，这里自己建更可控。）
		const btn = createEl('button', {
			cls: 'clickable-icon view-action ' + TAB_BAR_TOGGLE_CLASS,
		});
		btn.addEventListener('mousedown', (e) => e.preventDefault());
		btn.addEventListener('click', (e) => {
			e.preventDefault();
			// 标题栏空白处用于拖动窗口，别让点击冒泡过去
			e.stopPropagation();
			options.toggle();
		});
		actions.prepend(btn);
		syncButton(btn);
	};

	const refresh = (): void => {
		plugin.app.workspace.iterateAllLeaves(ensureLeaf);
	};

	// 布局变化（新建 / 关闭 / 移动叶子、切换分栏）时补按钮；标题栏也可能重建
	plugin.registerEvent(plugin.app.workspace.on('layout-change', refresh));
	plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', refresh));
	plugin.app.workspace.onLayoutReady(refresh);

	return {
		refresh,
		destroy: () => {
			plugin.app.workspace.iterateAllLeaves((leaf) => {
				leaf.view?.containerEl
					.querySelectorAll<HTMLElement>(`.${TAB_BAR_TOGGLE_CLASS}`)
					.forEach((el) => el.remove());
			});
		},
	};
}
