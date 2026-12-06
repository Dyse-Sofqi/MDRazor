/**
 * MDRazor — 垂直标签页数据层
 *
 * 2.8.2 起垂直标签页不再按文件目录层级展示，而是「标签页 + 自定义标签组」：
 *   - 顶层是一条**统一的顺序**：每一项要么是一个未分组标签页，要么是一个标签组
 *     （`layout.layout`）——标签组与标签页同级，可以互相排序、也可以在组前后
 *     插入未分组标签页；
 *   - 标签组单一层级、不能嵌套；一个标签页最多属于一个组（组内顺序 `group.paths`）；
 *   - `layout.groups` 只是标签组的定义表（名称/配色），展示顺序看 `layout.layout`。
 *
 * 本模块只做数据换算（打开集合 / 顺序 / 归组 / 移动 / 关闭），不碰 DOM
 * （渲染与交互见 view/vertical-tabs-view.ts）。
 *
 * 「打开的标签页」一律经 tab-utils.getTabIdentity() 判定：侧边栏视图
 * （反向链接、笔记属性、大纲……）也带 state.file，但不是在主区域显示
 * 文件的标签页，不能混进标签页列表；而插件 / 核心自建的自定义视图
 * （Graph、插件面板……）没有文件却有真实的标签页，用 `view:<viewType>`
 * 作键一并收进来，不能再按「有没有文件」过滤。
 */

import { type App, type WorkspaceLeaf, TFile } from 'obsidian';
import {
	VERTICAL_TAB_GROUP_COLORS,
	type VerticalTabGroup,
	type VerticalTabGroupColor,
	type VerticalTabLayoutEntry,
} from '../../model/settings';
import { getTabIdentity, isViewTabKey, type OpenTabIdentity } from './tab-utils';

export { VERTICAL_TAB_GROUP_COLORS };
export type { VerticalTabGroup, VerticalTabGroupColor, VerticalTabLayoutEntry, OpenTabIdentity };

/** 垂直标签页布局（持久化在插件设置里） */
export interface VerticalTabLayout {
	/** 顶层顺序：未分组标签页与标签组同级混排 */
	layout: VerticalTabLayoutEntry[];
	/** 标签组定义表（名称 / 配色 / 成员） */
	groups: VerticalTabGroup[];
}

/** 落点：顶层插槽（标签页之间 / 组前后），或某个组内部的插槽 */
export type VerticalTabDropTarget =
	| { kind: 'top'; index: number }
	| { kind: 'group'; groupId: string; index: number };

/** 工作区分栏节点（typings 未暴露 children） */
interface WorkspaceSplitNode {
	children?: WorkspaceSplitNode[];
	view?: unknown;
}

/* ------------------------------------------------------------------ */
/*  工作区状态                                                         */
/* ------------------------------------------------------------------ */

/** 全部打开的主区标签页（键 → 身份），叶子遍历顺序 */
export function getOpenTabs(app: App): Map<string, OpenTabIdentity> {
	const tabs = new Map<string, OpenTabIdentity>();
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const identity = getTabIdentity(app, leaf);
		if (identity) tabs.set(identity.key, identity);
	});
	return tabs;
}

/** 全部打开的标签页键（集合，与顺序无关） */
export function getOpenTabKeys(app: App): Set<string> {
	return new Set(getOpenTabs(app).keys());
}

/** 打开集合签名：集合没变就不必重建列表 DOM */
export function openKeysKey(keys: Iterable<string>): string {
	return [...keys].sort().join('\n');
}

/** 打开的标签页键，按标签栏视觉顺序（从左到右）排列 */
export function getOrderedOpenKeys(app: App): string[] {
	const keys: string[] = [];
	const walk = (item: WorkspaceSplitNode | undefined): void => {
		if (!item) return;
		if (Array.isArray(item.children)) {
			for (const child of item.children) walk(child);
			return;
		}
		if ('view' in item) {
			const identity = getTabIdentity(app, item as unknown as WorkspaceLeaf);
			if (identity) keys.push(identity.key);
		}
	};
	walk(app.workspace.rootSplit as unknown as WorkspaceSplitNode);
	return keys;
}

/** 当前活动（正在显示）标签页的键 */
export function getActiveTabKey(app: App): string | null {
	const leaf = app.workspace.getMostRecentLeaf();
	return leaf ? (getTabIdentity(app, leaf)?.key ?? null) : null;
}

/* ------------------------------------------------------------------ */
/*  布局                                                               */
/* ------------------------------------------------------------------ */

export function cloneLayout(layout: VerticalTabLayout): VerticalTabLayout {
	return {
		layout: layout.layout.map((entry) => ({ ...entry })),
		groups: layout.groups.map((group) => ({ ...group, paths: [...group.paths] })),
	};
}

/** 布局签名：顶层顺序 / 组定义 / 成员都变了才需要重建 */
export function layoutSignature(layout: VerticalTabLayout): string {
	const entries = layout.layout
		.map((entry) => (entry.type === 'tab' ? `t:${entry.path}` : `g:${entry.id}`))
		.join('>');
	const groups = layout.groups
		.map((group) => `${group.id}:${group.collapsed ? 1 : 0}:${group.name}:${group.color}=${group.paths.join(',')}`)
		.join('|');
	return `${entries}#${groups}`;
}

/**
 * 就地整理布局（返回是否发生改动）：
 *   1. 组内只保留仍打开的文件、且同一路径只留在第一个包含它的组里；
 *   2. 顶层只保留：仍打开且未分组的标签页条目、仍存在的组条目；同一路径 / 同一个组
 *      只保留第一次出现；
 *   3. 补齐：定义表里有、顶层还没排位的组按定义顺序追加；仍打开但没排位的未分组
 *      标签页按标签栏顺序追加（其余按集合顺序兜底）。
 *
 * 这样渲染、拖拽下标、持久化都只需要读 `layout.layout`，不必每处再算一遍。
 */
export function normalizeLayout(
	layout: VerticalTabLayout,
	openKeys: Set<string>,
	workspaceOrder: string[],
): boolean {
	let changed = false;
	const grouped = new Set<string>();

	for (const group of layout.groups) {
		const kept = group.paths.filter((path) => {
			if (!openKeys.has(path) || grouped.has(path)) return false;
			grouped.add(path);
			return true;
		});
		if (kept.length !== group.paths.length) {
			group.paths = kept;
			changed = true;
		}
	}

	const groupIds = new Set(layout.groups.map((group) => group.id));
	const nextEntries: VerticalTabLayoutEntry[] = [];
	const seenTabs = new Set<string>();
	const seenGroups = new Set<string>();
	for (const entry of layout.layout) {
		if (entry.type === 'tab') {
			if (!openKeys.has(entry.path) || grouped.has(entry.path) || seenTabs.has(entry.path)) {
				changed = true;
				continue;
			}
			seenTabs.add(entry.path);
			nextEntries.push({ type: 'tab', path: entry.path });
			continue;
		}
		if (!groupIds.has(entry.id) || seenGroups.has(entry.id)) {
			changed = true;
			continue;
		}
		seenGroups.add(entry.id);
		nextEntries.push({ type: 'group', id: entry.id });
	}

	for (const group of layout.groups) {
		if (seenGroups.has(group.id)) continue;
		seenGroups.add(group.id);
		nextEntries.push({ type: 'group', id: group.id });
		changed = true;
	}

	const appendTab = (path: string): void => {
		if (seenTabs.has(path) || grouped.has(path) || !openKeys.has(path)) return;
		seenTabs.add(path);
		nextEntries.push({ type: 'tab', path });
		changed = true;
	};
	for (const path of workspaceOrder) appendTab(path);
	for (const path of openKeys) appendTab(path);

	if (
		nextEntries.length !== layout.layout.length ||
		nextEntries.some((entry, index) => {
			const old = layout.layout[index];
			if (!old || old.type !== entry.type) return true;
			return entry.type === 'tab'
				? old.type === 'tab' && old.path !== entry.path
				: old.type === 'group' && old.id !== entry.id;
		})
	) {
		layout.layout = nextEntries;
		changed = true;
	}

	return changed;
}

/** 路径所属的组 ID（未分组返回 null） */
export function groupIdOfPath(layout: VerticalTabLayout, path: string): string | null {
	for (const group of layout.groups) {
		if (group.paths.includes(path)) return group.id;
	}
	return null;
}

/** 默认组名：「<前缀> N」（默认前缀「标签组」），N 取最小的未占用序号 */
export function suggestGroupName(groups: VerticalTabGroup[], prefix = '标签组'): string {
	const used = new Set<string>();
	const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const pattern = new RegExp(`^${escaped}\\s+(\\d+)$`);
	for (const group of groups) {
		const match = pattern.exec(group.name);
		if (match) used.add(match[1] as string);
	}
	let index = 1;
	while (used.has(String(index))) index += 1;
	return `${prefix} ${index}`;
}

/** 新建组对象（ID 仅要求在本机唯一） */
export function createGroup(
	name: string,
	paths: string[],
	color: VerticalTabGroupColor = 'blue',
): VerticalTabGroup {
	return {
		id: `vtg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		name,
		paths: [...paths],
		collapsed: false,
		color,
	};
}

/** 新组的默认配色：取当前用得最少的一种（并列时按调色板顺序，视觉上轮转分布） */
export function suggestGroupColor(groups: VerticalTabGroup[]): VerticalTabGroupColor {
	const usage = new Map<VerticalTabGroupColor, number>();
	for (const color of VERTICAL_TAB_GROUP_COLORS) usage.set(color, 0);
	for (const group of groups) usage.set(group.color, (usage.get(group.color) ?? 0) + 1);
	let best: VerticalTabGroupColor = VERTICAL_TAB_GROUP_COLORS[0];
	for (const color of VERTICAL_TAB_GROUP_COLORS) {
		if ((usage.get(color) ?? 0) < (usage.get(best) ?? 0)) best = color;
	}
	return best;
}

/**
 * 把一个未分组标签页移动到目标位置（顶层插槽或组内插槽）。
 * `target.index` 是「移动前」目标容器中的插入下标；同容器内后移时下标要减一
 * （移动前的列表包含被拖拽项自身）。
 */
export function moveTab(
	layout: VerticalTabLayout,
	path: string,
	target: VerticalTabDropTarget,
): void {
	const fromGroupId = groupIdOfPath(layout, path);
	const fromGroupIndex = fromGroupId
		? (layout.groups.find((group) => group.id === fromGroupId)?.paths.indexOf(path) ?? -1)
		: -1;
	const fromTopIndex = layout.layout.findIndex(
		(entry) => entry.type === 'tab' && entry.path === path,
	);

	for (const group of layout.groups) group.paths = group.paths.filter((p) => p !== path);
	layout.layout = layout.layout.filter(
		(entry) => !(entry.type === 'tab' && entry.path === path),
	);

	let index = Math.max(0, Math.round(target.index));
	if (target.kind === 'group') {
		if (fromGroupId === target.groupId && fromGroupIndex >= 0 && fromGroupIndex < index) index -= 1;
		const group = layout.groups.find((item) => item.id === target.groupId);
		if (group) {
			group.paths.splice(Math.min(index, group.paths.length), 0, path);
			return;
		}
		// 目标组不存在：退回顶层末尾
		layout.layout.push({ type: 'tab', path });
		return;
	}

	if (fromTopIndex >= 0 && fromTopIndex < index) index -= 1;
	index = Math.min(index, layout.layout.length);
	layout.layout.splice(index, 0, { type: 'tab', path });
}

/** 把一个标签组移动到顶层目标下标（标签组与标签页同级，可互相排序） */
export function moveGroup(layout: VerticalTabLayout, groupId: string, targetIndex: number): void {
	const from = layout.layout.findIndex((entry) => entry.type === 'group' && entry.id === groupId);
	if (from < 0) return;
	let index = Math.max(0, Math.round(targetIndex));
	if (from < index) index -= 1;
	layout.layout.splice(from, 1);
	index = Math.min(index, layout.layout.length);
	layout.layout.splice(index, 0, { type: 'group', id: groupId });
}

/* ------------------------------------------------------------------ */
/*  标签页动作                                                         */
/* ------------------------------------------------------------------ */

/** 关闭一个标签页；关闭的是活动标签页时按标签栏顺序聚焦上一个 */
export function closeTab(app: App, key: string): void {
	const orderedKeys = getOrderedOpenKeys(app);
	const closedIndex = orderedKeys.indexOf(key);
	const wasActive = getActiveTabKey(app) === key;

	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		if (getTabIdentity(app, leaf)?.key === key) leaf.detach();
	});

	if (wasActive && closedIndex >= 0) {
		const targetIdx =
			closedIndex > 0 ? closedIndex - 1 : orderedKeys.length > 1 ? closedIndex + 1 : -1;
		const prevKey = orderedKeys[targetIdx];
		if (prevKey) openOrSwitchTab(app, prevKey);
	}
}

/** 关闭除指定标签页之外的所有标签页（顶栏标签菜单同款「关闭其他」） */
export function closeOtherTabs(app: App, keepKey: string): void {
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const key = getTabIdentity(app, leaf)?.key;
		if (key && key !== keepKey) leaf.detach();
	});
}

/** 关闭排在指定标签页之后的标签页（按标签栏视觉顺序，即「关闭右侧标签页」） */
export function closeTabsAfter(app: App, key: string): void {
	const ordered = getOrderedOpenKeys(app);
	const index = ordered.indexOf(key);
	if (index < 0) return;
	const closing = new Set(ordered.slice(index + 1));
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const current = getTabIdentity(app, leaf)?.key;
		if (current && closing.has(current)) leaf.detach();
	});
}

/** 批量关闭标签页（删除标签组时连带注销组内标签页） */
export function closeTabs(app: App, keys: string[]): void {
	if (keys.length === 0) return;
	const closing = new Set(keys);
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		const key = getTabIdentity(app, leaf)?.key;
		if (key && closing.has(key)) leaf.detach();
	});
}

/**
 * 已有标签页则跳转，否则打开。
 *
 * 文件标签照旧走 openLinkText；自定义视图（`view:<viewType>`）背后没有文件，
 * 被关掉后无法凭空重开（它的视图状态只有叶子自己知道），因此只在已存在时激活。
 */
export function openOrSwitchTab(app: App, key: string): void {
	let existingLeaf: WorkspaceLeaf | null = null;
	app.workspace.iterateAllLeaves((leaf: WorkspaceLeaf) => {
		if (existingLeaf) return;
		if (getTabIdentity(app, leaf)?.key === key) existingLeaf = leaf;
	});
	if (existingLeaf) {
		void app.workspace.setActiveLeaf(existingLeaf, { focus: true });
		return;
	}
	if (isViewTabKey(key)) return;
	void app.workspace.openLinkText(key, '', false);
}

/** 文件是否真实存在（右键菜单 / 打开前校验用） */
export function fileExists(app: App, path: string): boolean {
	return app.vault.getAbstractFileByPath(path) instanceof TFile;
}

