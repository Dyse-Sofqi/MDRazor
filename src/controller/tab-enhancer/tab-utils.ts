/**
 * MDRazor — file-tab detection shared by the tab-enhancer modules
 *
 * A "file tab" is a leaf in the main workspace area that actually DISPLAYS
 * a file:
 *   - `view.file` is set (markdown / image / pdf / canvas / ...), or
 *   - it is a markdown view whose view state already references a file
 *     (view.file is still null while the file is loading).
 *
 * Sidebar views (backlink, file-properties, outline, search, ...) also
 * carry a `state.file` in their view state — they REFERENCE a file
 * without showing a tab. Treating them as open tabs leaks phantom
 * entries into the vertical-tab list: the file still renders there after
 * its tab was closed, clicking it only focuses the sidebar view, and the
 * close button can never detach anything (closeTab skips non-main-area
 * leaves). Every leaf lookup in this feature therefore goes through
 * getFileTabPath() so the notion of "open file" stays consistent.
 */

import { type App, type WorkspaceLeaf, TFile } from 'obsidian';

/** True when the leaf lives inside the main (root) workspace split. */
function isInMainArea(app: App, leaf: WorkspaceLeaf): boolean {
	const rootEl = app.workspace.containerEl.querySelector('.workspace-split.mod-root');
	return !rootEl || rootEl.contains(leaf.view.containerEl);
}

/**
 * Path of the file displayed by the leaf, or null when the leaf is not a
 * real file tab in the main area (sidebar views, popouts, empty leaves).
 */
export function getFileTabPath(app: App, leaf: WorkspaceLeaf): string | null {
	if (!isInMainArea(app, leaf)) return null;

	const file = (leaf.view as { file?: TFile | null })?.file;
	if (file instanceof TFile) return file.path;

	// Markdown views reloading a file: view.file is null for a moment —
	// fall back to the declared view state. Restrict to markdown: sidebar
	// views such as backlink/file-properties also declare state.file but
	// are NOT tabs.
	if (leaf.view.getViewType?.() !== 'markdown') return null;
	try {
		const vs = leaf.getViewState?.();
		const p = vs?.state?.file;
		return typeof p === 'string' && p.length > 0 ? p : null;
	} catch {
		return null;
	}
}

/* ------------------------------------------------------------------ */
/*  标签页身份（垂直标签页专用）                                        */
/* ------------------------------------------------------------------ */

/**
 * 非文件标签的键前缀。
 *
 * 插件或核心自建的视图（Graph、各插件面板等）在主区里是一个**真正的标签页**，
 * 但背后没有文件，拿不到路径。这类标签页用视图类型作身份：`view:<viewType>`。
 * 同一视图类型开了多个标签页时合并成一行 —— 与「同一文件开多个标签页只显示
 * 一行」的既有模型一致。前缀含 `:`，Windows 路径不允许该字符，正常库文件不会
 * 撞上；万一真的撞上，调用方读取前会用 `getAbstractFileByPath` 复核。
 */
export const VIEW_TAB_KEY_PREFIX = 'view:';

/** 一个打开中的标签页（垂直标签页视角） */
export interface OpenTabIdentity {
	/** 稳定键：文件标签 = 文件路径；非文件标签 = `view:<viewType>` */
	key: string;
	/** 文件标签的真实路径；非文件标签为 null（此时不可「重新打开」，只能激活已存在的） */
	path: string | null;
	/** 视图类型：`markdown` / `graph` / 插件自定义… */
	viewType: string;
	/** 显示名：优先视图自己给的标题，文件标签退化为文件名（去扩展名） */
	title: string;
}

/** 键是否代表「没有文件的自定义视图」 */
export function isViewTabKey(key: string): boolean {
	return key.startsWith(VIEW_TAB_KEY_PREFIX);
}

/** 文件路径 → 标签显示名（取文件名去扩展名，与原生标签页一致） */
export function tabNameFromPath(path: string): string {
	const name = path.split('/').pop() ?? path;
	return name.replace(/\.[^/.]+$/, '');
}

/**
 * 主区标签页的身份：文件标签走路径，其余（插件 / 核心自定义视图）走视图类型。
 *
 * 返回 null 表示这一叶根本不是标签页（侧边栏视图、popout、空叶子）。
 */
export function getTabIdentity(app: App, leaf: WorkspaceLeaf): OpenTabIdentity | null {
	const path = getFileTabPath(app, leaf);
	if (path) {
		return {
			key: path,
			path,
			viewType: leaf.view.getViewType?.() ?? 'markdown',
			title: tabNameFromPath(path),
		};
	}
	// 非文件标签：同样必须落在主区（getFileTabPath 的 null 也可能是主区里的
	// markdown 加载中态，统一再判一次以免把侧边栏视图收进来）
	if (!isInMainArea(app, leaf)) return null;

	const view = leaf.view as
		| { getViewType?: () => string; getDisplayText?: () => string }
		| null
		| undefined;
	const viewType = view?.getViewType?.() ?? '';
	// 空叶子（刚拖出来的空标签）不是标签页
	if (!viewType || viewType === 'empty') return null;
	let title = '';
	try {
		title = view?.getDisplayText?.()?.trim() ?? '';
	} catch {
		title = '';
	}
	return {
		key: `${VIEW_TAB_KEY_PREFIX}${viewType}`,
		path: null,
		viewType,
		title: title || viewType,
	};
}

