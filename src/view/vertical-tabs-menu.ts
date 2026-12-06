/**
 * MDRazor — 垂直标签页右键菜单
 *
 * 四种形态：空白处（新建组）、标签页（关闭 / 关闭其他 / 关闭右侧 + 归组 + 原生文件菜单）、
 * 标签组（编辑名称与配色 / 取消组合 / 删除组并关闭组内标签页）、组的「+」按钮
 * （把未分组标签页加进来）。
 *
 * 只负责拼菜单，动作全部回调给视图。typings 里的 MenuItem 没有 `setSubmenu()`，
 * 所以「添加到组」不做二级菜单，按组逐个平铺成「添加到「组名」」。
 */

import { Menu, type App } from 'obsidian';
import { tr } from '../i18n';
import {
	groupIdOfPath,
	type VerticalTabLayout,
} from '../controller/tab-enhancer/vertical-tabs-data';
import { isViewTabKey } from '../controller/tab-enhancer/tab-utils';

/** 菜单动作回调（由视图实现）。参数是标签页键：文件路径或 `view:<viewType>` */
export interface VerticalTabMenuActions {
	/** 新建组，并把给定标签页移入 */
	createGroupWith(keys: string[]): void;
	/** 把标签页移到目标组（null = 未分组末尾） */
	moveIntoTarget(key: string, groupId: string | null): void;
	/** 编辑组（名称 + 配色） */
	editGroup(groupId: string): void;
	ungroup(groupId: string): void;
	deleteGroup(groupId: string): void;
	/** 关闭标签页 */
	closeTabAt(key: string): void;
	/** 关闭其他标签页（保留当前） */
	closeOthers(key: string): void;
	/** 关闭右侧标签页（按标签栏顺序） */
	closeAfter(key: string): void;
	/** 把某个未分组标签页加进指定组（组标题「+」菜单） */
	addTabToGroup(key: string, groupId: string): void;
}

/** 空白区域：新建标签组 */
export function showBlankAreaMenu(e: MouseEvent, actions: VerticalTabMenuActions): void {
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle(tr('新建标签组', 'New tab group'))
			.setIcon('folder-plus')
			.onClick(() => actions.createGroupWith([])),
	);
	menu.showAtMouseEvent(e);
}

/** 标签页：原生文件菜单（仅文件标签）+ 归组动作 */
export function showTabContextMenu(
	e: MouseEvent,
	app: App,
	layout: VerticalTabLayout,
	key: string,
	actions: VerticalTabMenuActions,
): void {
	const currentGroupId = groupIdOfPath(layout, key);
	const menu = new Menu();

	// 1) 标签页操作：补齐顶栏标签右键菜单里的关键项（关闭 / 关闭其他 / 关闭右侧）
	menu.addItem((item) =>
		item
			.setTitle(tr('关闭标签页', 'Close tab'))
			.setIcon('x')
			.onClick(() => actions.closeTabAt(key)),
	);
	menu.addItem((item) =>
		item
			.setTitle(tr('关闭其他标签页', 'Close other tabs'))
			.setIcon('x')
			.onClick(() => actions.closeOthers(key)),
	);
	menu.addItem((item) =>
		item
			.setTitle(tr('关闭右侧标签页', 'Close tabs to the right'))
			.setIcon('x')
			.onClick(() => actions.closeAfter(key)),
	);
	menu.addSeparator();

	// 2) 归组操作
	menu.addItem((item) =>
		item
			.setTitle(tr('新建标签组（含此标签页）', 'New group with this tab'))
			.setIcon('folder-plus')
			.onClick(() => actions.createGroupWith([key])),
	);
	for (const group of layout.groups) {
		menu.addItem((item) =>
			item
				.setTitle(tr(`添加到「${group.name}」`, `Add to "${group.name}"`))
				.setIcon('folder-input')
				.setChecked(group.id === currentGroupId)
				.onClick(() => actions.moveIntoTarget(key, group.id)),
		);
	}
	if (currentGroupId) {
		menu.addItem((item) =>
			item
				.setTitle(tr('从标签组移出', 'Remove from group'))
				.setIcon('folder-minus')
				.onClick(() => actions.moveIntoTarget(key, null)),
		);
	}

	// 3) 原生文件菜单项（打开、在新标签页打开、在文件列表中显示、重命名、删除……）
	//    自定义视图（`view:<type>`）背后没有文件，这一段自然为空，只留上面的通用项
	const abstractFile = isViewTabKey(key) ? null : app.vault.getAbstractFileByPath(key);
	if (abstractFile) {
		menu.addSeparator();
		app.workspace.trigger('file-menu', menu, abstractFile, 'file-explorer');
	}
	menu.showAtMouseEvent(e);
}

/** 标签组：编辑名称与配色 / 取消组合 / 删除组并关闭组内标签页 */
export function showGroupContextMenu(
	e: MouseEvent,
	group: { id: string; name: string; paths: string[] },
	actions: VerticalTabMenuActions,
): void {
	const menu = new Menu();
	menu.addItem((item) =>
		item
			.setTitle(tr('编辑标签组（名称与颜色）', 'Edit group (name & color)'))
			.setIcon('pencil')
			.onClick(() => actions.editGroup(group.id)),
	);
	menu.addItem((item) =>
		item
			.setTitle(tr('取消组合（保留标签页）', 'Ungroup (keep tabs)'))
			.setIcon('folder-minus')
			.onClick(() => actions.ungroup(group.id)),
	);
	menu.addSeparator();
	menu.addItem((item) =>
		item
			.setTitle(
				tr(
					`删除标签组并关闭 ${group.paths.length} 个标签页`,
					`Delete group and close ${group.paths.length} tab(s)`,
				),
			)
			.setIcon('trash-2')
			.setWarning(true)
			.onClick(() => actions.deleteGroup(group.id)),
	);
	menu.showAtMouseEvent(e);
}

/** 组标题「+」：把未分组的标签页加进该组 */
export function showAddTabsMenu(
	e: MouseEvent,
	layout: VerticalTabLayout,
	groupId: string,
	actions: VerticalTabMenuActions,
	titleOf: (key: string) => string,
): void {
	const menu = new Menu();
	// 顶层 tab 条目即「未分组且仍打开」的标签页，天然就是候选集
	const candidates = layout.layout
		.filter((entry) => entry.type === 'tab')
		.map((entry) => entry.path);
	if (candidates.length === 0) {
		menu.addItem((item) =>
			item.setTitle(tr('没有可加入的标签页', 'No tabs to add')).setIcon('minus').setDisabled(true),
		);
	}
	for (const key of candidates) {
		menu.addItem((item) =>
			item
				.setTitle(titleOf(key))
				.setIcon(isViewTabKey(key) ? 'layout-template' : 'file')
				.onClick(() => actions.addTabToGroup(key, groupId)),
		);
	}
	menu.showAtMouseEvent(e);
}
