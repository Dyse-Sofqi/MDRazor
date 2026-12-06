/**
 * MDRazor — 垂直标签页（控制器）
 *
 * 垂直标签页不注入核心插件「文件列表」，而是注册为独立的左侧边栏视图
 * （view/vertical-tabs-view.ts）。本模块只负责：
 *   1. registerView：把视图类型登记到 Obsidian（布局持久化依赖它）
 *   2. openView：在左侧边栏打开 / 前置该标签页
 *   3. 启动时按「启动时自动打开侧边栏标签页」自动打开，功能关闭时摘除
 *
 * 布局数据（标签组 / 未分组顺序）存在插件设置里，由宿主通过 options
 * 提供读写与静默落盘；标签页数据、渲染、拖拽分别见 vertical-tabs-data.ts、
 * view/vertical-tabs-view.ts、view/vertical-tabs-drag.ts。
 */

import { type Plugin, type WorkspaceLeaf } from 'obsidian';
import type { VerticalTabLayout } from './vertical-tabs-data';
import {
	VerticalTabsView,
	VERTICAL_TABS_VIEW_TYPE,
	type VerticalTabsHost,
} from '../../view/vertical-tabs-view';

/** 供命令与设置面板调用的控制句柄 */
export interface VerticalTabsManager {
	/** 在左侧边栏打开（已打开则前置）标签页视图；功能关闭时为空操作 */
	openView: () => Promise<void>;
	/** 依据当前设置补挂 / 摘除侧边栏标签页（开关变化后调用） */
	refreshUI: () => void;
}

/** 视图挂载所需的宿主能力（由插件主类注入，避免视图反向依赖 Plugin） */
export interface VerticalTabsOptions {
	enabled: () => boolean;
	autoOpen: () => boolean;
	getLayout: () => VerticalTabLayout;
	setLayout: (layout: VerticalTabLayout) => void;
	/** 静默保存设置（不触发编辑器重绘） */
	persist: () => void;
}

export function registerVerticalTabs(
	plugin: Plugin,
	options: VerticalTabsOptions,
): VerticalTabsManager {
	const { app } = plugin;
	const { enabled, autoOpen } = options;
	const host: VerticalTabsHost = {
		getLayout: options.getLayout,
		setLayout: options.setLayout,
		persist: options.persist,
	};

	plugin.registerView(VERTICAL_TABS_VIEW_TYPE, (leaf: WorkspaceLeaf) => new VerticalTabsView(leaf, host));

	/** 已存在的本视图叶子（用户可能已在布局里打开过） */
	const findLeaf = (): WorkspaceLeaf | null =>
		app.workspace.getLeavesOfType(VERTICAL_TABS_VIEW_TYPE)[0] ?? null;

	/** revealLeaf 自 1.7.2 才提供（minAppVersion 仍为 1.6.6）：低版本只切换活动叶子 */
	const reveal = async (leaf: WorkspaceLeaf): Promise<void> => {
		const workspace = app.workspace as unknown as {
			revealLeaf?: (target: WorkspaceLeaf) => Promise<void>;
		};
		if (typeof workspace.revealLeaf === 'function') {
			await workspace.revealLeaf(leaf);
			return;
		}
		app.workspace.setActiveLeaf(leaf, { focus: true });
	};

	const openView = async (): Promise<void> => {
		if (!enabled()) return;
		let leaf = findLeaf();
		if (!leaf) {
			// getLeftLeaf(false)：在左侧边栏新建一个叶子（即一个新标签页），
			// 不会顶掉原有的「文件列表」标签页。移动端等少数环境左侧不可用
			// 时退回右侧边栏，保证标签页仍能打开。
			leaf = app.workspace.getLeftLeaf(false) ?? app.workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: VERTICAL_TABS_VIEW_TYPE, active: true });
		}
		await reveal(leaf);
	};

	const closeView = (): void => {
		app.workspace.detachLeavesOfType(VERTICAL_TABS_VIEW_TYPE);
	};

	// 布局就绪后：功能已关闭则摘掉可能被布局恢复的标签页；否则按设置自动打开
	// （已有叶子时只是前置，不新建）。
	app.workspace.onLayoutReady(() => {
		if (!enabled()) {
			closeView();
			return;
		}
		if (autoOpen() && !findLeaf()) void openView();
	});

	plugin.register(() => closeView());

	return {
		openView,
		refreshUI: () => {
			if (!enabled()) {
				closeView();
				return;
			}
			if (autoOpen() && !findLeaf()) void openView();
		},
	};
}
