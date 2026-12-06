/**
 * MDRazor — 垂直标签页视图
 *
 * 独立注册为左侧边栏的视图（不注入核心插件「文件列表」）。2.8.2 起不再
 * 展示文件目录层级，而是「标签页平铺 + 自定义标签组」：
 *   - 未分组标签页平铺在最上方，按用户拖拽出的顺序排列；
 *   - 标签组单一层级、不能嵌套，一个标签页最多属于一个组；
 *   - 右键空白处新建组；右键标签页可新建组（含该标签页）或加入已有组；
 *   - 右键标签组可重命名 / 取消组合 / 删除组并连带注销组内标签页；
 *   - 标签页可拖拽排序，也可拖进 / 拖出标签组。
 *
 * 交互全部委派在持久的根容器上（重建只换列表内部节点，监听器不重挂）；
 * 使用原生 `.tree-item` / `.nav-file-title` 等类名，自动继承主题样式。
 */

import { ItemView, type WorkspaceLeaf, setIcon } from 'obsidian';
import { tr } from '../i18n';
import {
	cloneLayout,
	closeOtherTabs,
	closeTab,
	closeTabs,
	closeTabsAfter,
	createGroup,
	getActiveTabKey,
	getOpenTabs,
	getOrderedOpenKeys,
	layoutSignature,
	moveGroup,
	moveTab,
	normalizeLayout,
	openKeysKey,
	openOrSwitchTab,
	suggestGroupColor,
	suggestGroupName,
	type OpenTabIdentity,
	type VerticalTabDropTarget,
	type VerticalTabLayout,
} from '../controller/tab-enhancer/vertical-tabs-data';
import { isViewTabKey, tabNameFromPath } from '../controller/tab-enhancer/tab-utils';
import { VerticalTabsDragController, type VerticalTabDragPayload } from './vertical-tabs-drag';
import { VerticalTabGroupEditModal } from './vertical-tabs-group-modal';
import {
	showAddTabsMenu,
	showBlankAreaMenu,
	showGroupContextMenu,
	showTabContextMenu,
	type VerticalTabMenuActions,
} from './vertical-tabs-menu';

/** 视图类型 ID（工作区布局持久化用，发布后不可更改） */
export const VERTICAL_TABS_VIEW_TYPE = 'md-razor-vertical-tabs';

/** 视图需要宿主提供的能力：布局读写 + 静默落盘 */
export interface VerticalTabsHost {
	getLayout(): VerticalTabLayout;
	setLayout(layout: VerticalTabLayout): void;
	/** 静默保存（只写设置文件，不触发编辑器重绘） */
	persist(): void;
}

/** 滚动锚点：整表重建后按标签页键还原滚动位置 */
interface ScrollAnchor {
	key: string | null;
	fallbackTop: number;
}

export class VerticalTabsView extends ItemView {
	private rootEl: HTMLElement | null = null;
	private listEl: HTMLElement | null = null;
	private emptyEl: HTMLElement | null = null;

	/** 上次渲染的签名（打开集合 + 组结构） */
	private lastKey: string | null = null;
	/** 上次高亮的标签页键：活动叶子不是标签页（焦点在侧边栏等）时沿用 */
	private lastActiveKey: string | null = null;
	/** 本帧的标签页身份（键 → 身份），供标题 / 文件菜单判定使用 */
	private tabs = new Map<string, OpenTabIdentity>();

	/** 拖拽开始时的布局快照（取消拖拽时回滚） */
	private dragSnapshot: VerticalTabLayout | null = null;

	private refreshTimer: number | null = null;
	private saveTimer: number | null = null;
	/** 指针按住期间为 true —— 此时绝不重建列表（否则该次点击被吞） */
	private pointerInFlight = false;
	private pendingRefresh = false;

	private readonly drag: VerticalTabsDragController;

	constructor(leaf: WorkspaceLeaf, private readonly host: VerticalTabsHost) {
		super(leaf);
		this.navigation = false;
		this.drag = new VerticalTabsDragController(
			() => this.listEl,
			{
				beginDrag: () => {
					this.dragSnapshot = this.readLayout();
				},
				activate: (payload) => this.activateDragSource(payload),
				applyMove: (payload, plan) => this.applyLiveMove(payload, plan),
				commit: () => this.commitDrag(),
				abort: () => this.abortDrag(),
			},
			(dragging) => this.onDraggingChange(dragging),
		);
	}

	getViewType(): string {
		return VERTICAL_TABS_VIEW_TYPE;
	}

	getDisplayText(): string {
		return tr('垂直标签页', 'Vertical Tabs');
	}

	getIcon(): string {
		return 'folder-open';
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.rootEl = this.contentEl.createDiv({ cls: 'mdr-vt-root' });
		this.listEl = this.rootEl.createDiv({ cls: 'nav-files-container mdr-vt-list' });
		this.emptyEl = this.rootEl.createDiv({
			cls: 'mdr-vt-empty',
			text: tr('暂无打开的标签页，右键可新建标签组', 'No open tabs — right-click to create a tab group'),
		});

		this.registerDomEvent(this.rootEl, 'click', this.handleClick);
		this.registerDomEvent(this.rootEl, 'auxclick', this.handleAuxClick);
		this.registerDomEvent(this.rootEl, 'contextmenu', this.handleContextMenu);
		this.registerDomEvent(this.rootEl, 'pointerdown', this.onPointerDown, { capture: true });
		const doc = this.rootEl.ownerDocument;
		this.registerDomEvent(doc, 'pointermove', (e: PointerEvent) => this.drag.handlePointerMove(e), {
			capture: true,
		});
		this.registerDomEvent(doc, 'pointerup', this.onPointerUp, { capture: true });
		this.registerDomEvent(doc, 'pointercancel', this.onPointerCancel, { capture: true });

		this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.onLeafChange()));
		this.registerEvent(this.app.workspace.on('layout-change', () => this.onLeafChange()));
		this.registerEvent(this.app.workspace.on('file-open', () => this.onLeafChange()));
		// 主题 / CSS 片段变化会重新定义文件列表行的内边距：重新对齐一次
		this.registerEvent(this.app.workspace.on('css-change', () => this.syncNavMetrics()));
		// 改名：先把布局里的旧路径换成新路径（保住组归属与顺序），再重建
		// （标签页显示名也随路径变化）；找不到路径时归一逻辑会自行剔除。
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.remapPath(oldPath, file.path);
				this.lastKey = null;
				this.scheduleRefresh();
			}),
		);
		this.registerEvent(this.app.vault.on('delete', () => this.scheduleRefresh()));

		// 先对齐文件列表的行内边距再首帧渲染，避免第一帧「文字偏右」再跳回
		this.syncNavMetrics();
		this.renderNow();
	}

	/**
	 * 行内边距对齐「文件列表」。
	 *
	 * 主题与 CSS 片段常用 `[data-type="file-explorer"]` 限定文件列表的紧凑排版
	 * （例：`.workspace-leaf-content[data-type="file-explorer"] .nav-file-title
	 * { padding: 3px 0 3px 8px }` + 容器 `padding: 1px`）。这些选择器**不会**
	 * 命中外挂视图 —— 我们的 `data-type` 是插件自己的视图类型，于是行会退回
	 * `.tree-item-self` 的默认左内边距（24px），文字比文件列表右出一截。
	 *
	 * 这里直接读取文件列表容器与行的计算值写进 CSS 变量，让两边的视觉起点
	 * 一致，且跟随主题/片段变化（`css-change` 事件里重算）；文件列表被禁用或
	 * 尚未创建时保持 CSS 里的默认值。
	 */
	private syncNavMetrics(): void {
		if (!this.rootEl) return;
		const leaf = this.app.workspace.getLeavesOfType('file-explorer')[0];
		const row = leaf?.view.containerEl.querySelector<HTMLElement>('.nav-file-title');
		const list = leaf?.view.containerEl.querySelector<HTMLElement>('.nav-files-container');
		if (!row || !list) return;
		const rowStyle = window.getComputedStyle(row);
		const listStyle = window.getComputedStyle(list);
		const style = this.rootEl.style;
		style.setProperty('--mdr-vt-row-pad-start', rowStyle.paddingLeft);
		style.setProperty('--mdr-vt-list-pad-start', listStyle.paddingLeft);
		style.setProperty('--mdr-vt-list-pad-end', listStyle.paddingRight);
	}

	async onClose(): Promise<void> {
		if (this.refreshTimer !== null) {
			window.clearTimeout(this.refreshTimer);
			this.refreshTimer = null;
		}
		// 关掉视图时不能把最后 250ms 内的布局改动丢掉：立即补一次落盘
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
			this.host.persist();
		}
		this.drag.handlePointerCancel();
		this.rootEl = null;
		this.listEl = null;
		this.emptyEl = null;
	}

	/* ------------------------------------------------------------------ */
	/*  布局读写                                                           */
	/* ------------------------------------------------------------------ */

	private readLayout(): VerticalTabLayout {
		return cloneLayout(this.host.getLayout());
	}

	private writeLayout(layout: VerticalTabLayout): void {
		this.host.setLayout(layout);
		this.scheduleSave();
	}

	/** 文件改名：布局里所有旧路径就地换成新路径（保留组归属与顺序） */
	private remapPath(oldPath: string, newPath: string): void {
		if (oldPath === newPath) return;
		const layout = this.readLayout();
		let changed = false;

		const nextEntries = layout.layout.map((entry) =>
			entry.type === 'tab' && entry.path === oldPath ? { type: 'tab' as const, path: newPath } : entry,
		);
		if (
			nextEntries.some((entry, index) => {
				const old = layout.layout[index];
				return !old || entry.type !== old.type || (entry.type === 'tab' && old.type === 'tab' && entry.path !== old.path);
			})
		) {
			layout.layout = nextEntries;
			changed = true;
		}
		for (const group of layout.groups) {
			const nextPaths = group.paths.map((path) => (path === oldPath ? newPath : path));
			if (nextPaths.some((path, index) => path !== group.paths[index])) {
				group.paths = nextPaths;
				changed = true;
			}
		}

		if (changed) this.writeLayout(layout);
	}

	/** 静默落盘（合并连续改动，如拖拽时的多次写回） */
	private scheduleSave(): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			this.host.persist();
		}, 250);
	}

	/* ------------------------------------------------------------------ */
	/*  渲染                                                              */
	/* ------------------------------------------------------------------ */

	private scheduleRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => {
			this.refreshTimer = null;
			this.runRender();
		}, 100);
	}

	private runRender(): void {
		// 指针按住或拖拽中重建会换掉被点/被拖的节点（click 丢失、拖拽中断）
		if (this.pointerInFlight || this.drag.dragging) {
			this.pendingRefresh = true;
			return;
		}
		this.renderNow();
	}

	private renderNow(): void {
		if (!this.listEl || !this.emptyEl) return;
		const anchor = this.captureScrollAnchor();

		this.tabs = getOpenTabs(this.app);
		const openKeys = new Set(this.tabs.keys());
		const layout = this.readLayout();
		if (normalizeLayout(layout, openKeys, getOrderedOpenKeys(this.app))) {
			this.writeLayout(layout);
		}
		this.lastKey = `${openKeysKey(openKeys)}|${layoutSignature(layout)}`;

		const activeKey = getActiveTabKey(this.app) ?? this.lastActiveKey;
		this.lastActiveKey = activeKey;

		this.listEl.empty();
		const hasContent = openKeys.size > 0 || layout.groups.length > 0;
		this.listEl.toggleClass('mdr-vt-hidden', !hasContent);
		this.emptyEl.toggleClass('mdr-vt-hidden', hasContent);
		if (!hasContent) return;

		for (const entry of layout.layout) {
			if (entry.type === 'tab') {
				this.listEl.appendChild(this.buildRow(entry.path, activeKey));
				continue;
			}
			const group = layout.groups.find((item) => item.id === entry.id);
			if (group) this.listEl.appendChild(this.buildGroup(group, activeKey));
		}
		this.restoreScrollAnchor(anchor);
	}

	/** 标签页显示名：优先视图自己的标题，文件标签退化为文件名 */
	private titleOf(key: string): string {
		const identity = this.tabs.get(key);
		if (identity) return identity.title;
		return isViewTabKey(key) ? key.slice(key.indexOf(':') + 1) : tabNameFromPath(key);
	}

	private buildRow(key: string, activeKey: string | null): HTMLElement {
		const rowEl = createDiv({ cls: 'tree-item nav-file mdr-vt-tab' });
		rowEl.setAttribute('data-tab-key', key);

		const titleEl = rowEl.createDiv({ cls: 'tree-item-self is-clickable nav-file-title' });
		if (key === activeKey) titleEl.addClass('is-active');
		// 文件标签的悬浮提示显示完整路径，自定义视图只显示标题（没有路径可言）
		const identity = this.tabs.get(key);
		titleEl.setAttribute('aria-label', identity?.path ?? this.titleOf(key));
		titleEl.createDiv({ cls: 'tree-item-inner nav-file-title-content', text: this.titleOf(key) });

		const closeEl = titleEl.createSpan({ cls: 'mdr-vertical-tab-close' });
		closeEl.setAttribute('aria-label', tr('关闭标签页', 'Close tab'));
		setIcon(closeEl, 'x');
		return rowEl;
	}

	/**
	 * 标签组：仿 Edge —— 标题是一枚带配色的胶囊（折叠箭头 + 组名），右侧悬停
	 * 出现「+（把未分组标签页加进来）」与「✎（改名称/颜色）」；组内标签左侧
	 * 由一条同色竖线串起来。
	 */
	private buildGroup(group: VerticalTabLayout['groups'][number], activeKey: string | null): HTMLElement {
		const groupEl = createDiv({ cls: 'mdr-vt-group' });
		groupEl.setAttribute('data-group-id', group.id);
		groupEl.setAttribute('data-color', group.color);
		groupEl.toggleClass('is-collapsed', group.collapsed);

		const headerEl = groupEl.createDiv({ cls: 'mdr-vt-group-header' });
		// 拖动整组的把手（拖拽由指针实现，见 vertical-tabs-drag.ts）
		const chipEl = headerEl.createDiv({
			cls: 'mdr-vt-group-chip',
			attr: {
				'data-group-id': group.id,
				'aria-label': tr(
					`${group.name}（${group.paths.length} 个标签页）`,
					`${group.name} (${group.paths.length} tabs)`,
				),
			},
		});
		const chevronEl = chipEl.createSpan({ cls: 'mdr-vt-group-chevron' });
		setIcon(chevronEl, group.collapsed ? 'chevron-right' : 'chevron-down');
		chipEl.createSpan({ cls: 'mdr-vt-group-name', text: group.name });

		const actionsEl = headerEl.createDiv({ cls: 'mdr-vt-group-actions' });
		const addEl = actionsEl.createSpan({
			cls: 'clickable-icon mdr-vt-group-action',
			attr: { 'data-group-action': 'add', 'aria-label': tr('把标签页加入此组', 'Add a tab to this group') },
		});
		setIcon(addEl, 'plus');
		const editEl = actionsEl.createSpan({
			cls: 'clickable-icon mdr-vt-group-action',
			attr: { 'data-group-action': 'edit', 'aria-label': tr('编辑标签组', 'Edit tab group') },
		});
		setIcon(editEl, 'pencil');

		const bodyEl = groupEl.createDiv({ cls: 'mdr-vt-group-body' });
		if (group.paths.length === 0) {
			bodyEl.createDiv({
				cls: 'mdr-vt-group-empty',
				text: tr('空标签组（把标签页拖到这里）', 'Empty group — drop tabs here'),
			});
			return groupEl;
		}
		for (const key of group.paths) bodyEl.appendChild(this.buildRow(key, activeKey));
		return groupEl;
	}

	private applyHighlight(key: string | null): void {
		if (!this.listEl) return;
		this.listEl
			.querySelector<HTMLElement>('.nav-file-title.is-active')
			?.classList.remove('is-active');
		this.lastActiveKey = key;
		if (!key) return;
		this.listEl
			.querySelector<HTMLElement>(`.mdr-vt-tab[data-tab-key="${CSS.escape(key)}"] > .nav-file-title`)
			?.classList.add('is-active');
	}

	/* ------------------------------------------------------------------ */
	/*  工作区事件                                                         */
	/* ------------------------------------------------------------------ */

	private onLeafChange(): void {
		const tabs = getOpenTabs(this.app);
		const key = `${openKeysKey(tabs.keys())}|${layoutSignature(this.readLayout())}`;
		if (key === this.lastKey && this.listEl) {
			// 只是切换活动标签页 / 焦点落到侧栏：更新高亮即可，不重建
			this.applyHighlight(getActiveTabKey(this.app) ?? this.lastActiveKey);
			return;
		}
		this.scheduleRefresh();
	}

	/* ------------------------------------------------------------------ */
	/*  指针状态                                                           */
	/* ------------------------------------------------------------------ */

	private onPointerDown = (e: PointerEvent): void => {
		this.pointerInFlight = true;
		// 拖拽是指针实现（原生 HTML5 拖放按下即拖时经常不派发 dragstart）
		this.drag.handlePointerDown(e);
	};

	private onPointerUp = (e: PointerEvent): void => {
		// 先结束拖拽（落下会直接重建），再解锁并补跑被推迟的重建
		this.drag.handlePointerUp(e);
		if (!this.pointerInFlight) return;
		this.pointerInFlight = false;
		this.flushPending();
	};

	private onPointerCancel = (): void => {
		this.drag.handlePointerCancel();
		if (!this.pointerInFlight) return;
		this.pointerInFlight = false;
		this.flushPending();
	};

	private flushPending(): void {
		if (!this.pendingRefresh) return;
		this.pendingRefresh = false;
		this.renderNow();
	}

	private onDraggingChange(dragging: boolean): void {
		// 拖拽期间视图不重建（runRender 依据 drag.dragging 自行推迟）；
		// 结束时的重建由 commitDrag / restoreDrag 负责。
		this.pointerInFlight = false;
		if (!dragging) this.flushPending();
	}

	/* ------------------------------------------------------------------ */
	/*  交互                                                               */
	/* ------------------------------------------------------------------ */

	private handleClick = (e: MouseEvent): void => {
		this.handleActivate(e, false);
	};

	private handleAuxClick = (e: MouseEvent): void => {
		if (e.button !== 1) return;
		this.handleActivate(e, true);
	};

	private handleActivate(e: MouseEvent, newTab: boolean): void {
		// 刚拖完的那一次 click 要吞掉：否则松手会顺带切换/折叠，观感像「拖拽没生效」
		if (this.drag.consumeClickSuppression()) {
			e.preventDefault();
			e.stopPropagation();
			return;
		}
		const target = e.target as HTMLElement | null;
		if (!target || !this.listEl || !this.listEl.contains(target)) return;

		const closeEl = target.closest('.mdr-vertical-tab-close');
		if (closeEl) {
			e.preventDefault();
			e.stopPropagation();
			const key = closeEl.closest<HTMLElement>('.mdr-vt-tab')?.getAttribute('data-tab-key');
			if (key) {
				closeTab(this.app, key);
				this.scheduleRefresh();
			}
			return;
		}

		// 组标题右侧的动作按钮（+ 加入标签页 / ✎ 编辑组）
		const actionEl = target.closest<HTMLElement>('.mdr-vt-group-action');
		if (actionEl) {
			e.preventDefault();
			e.stopPropagation();
			const groupId = actionEl.closest<HTMLElement>('.mdr-vt-group')?.getAttribute('data-group-id');
			if (!groupId) return;
			if (actionEl.getAttribute('data-group-action') === 'add') {
				showAddTabsMenu(e, this.readLayout(), groupId, this.menuActions, (k) =>
					this.titleOf(k),
				);
			} else {
				this.editGroup(groupId);
			}
			return;
		}

		// 动作区（含按钮之间的空隙）不参与折叠，避免点空档误折叠
		if (target.closest('.mdr-vt-group-actions')) return;

		// 组标题整行都可折叠/展开（动作按钮在上面已先行拦截）
		const headerEl = target.closest('.mdr-vt-group-header');
		if (headerEl) {
			const groupId = headerEl.closest<HTMLElement>('.mdr-vt-group')?.getAttribute('data-group-id');
			if (groupId) this.toggleGroupCollapsed(groupId);
			return;
		}

		const rowEl = target.closest<HTMLElement>('.mdr-vt-tab');
		const key = rowEl?.getAttribute('data-tab-key');
		if (!key) return;
		if (newTab || e.ctrlKey || e.metaKey) {
			// 文件标签可以再开一个同名标签页；自定义视图没有文件可开，只能切过去
			if (isViewTabKey(key)) openOrSwitchTab(this.app, key);
			else void this.app.workspace.openLinkText(key, '', 'tab');
		} else {
			openOrSwitchTab(this.app, key);
			this.applyHighlight(key);
		}
	}

	/* ------------------------------------------------------------------ */
	/*  右键菜单                                                           */
	/* ------------------------------------------------------------------ */

	private handleContextMenu = (e: MouseEvent): void => {
		const target = e.target as HTMLElement | null;
		if (!target || !this.rootEl || !this.rootEl.contains(target)) return;
		e.preventDefault();
		e.stopPropagation();

		const rowEl = target.closest<HTMLElement>('.mdr-vt-tab');
		const key = rowEl?.getAttribute('data-tab-key');
		if (key) {
			showTabContextMenu(e, this.app, this.readLayout(), key, this.menuActions);
			return;
		}
		const groupId = target
			.closest<HTMLElement>('.mdr-vt-group')
			?.getAttribute('data-group-id');
		if (groupId) {
			const group = this.readLayout().groups.find((item) => item.id === groupId);
			if (group) {
				showGroupContextMenu(e, group, this.menuActions);
				return;
			}
		}
		showBlankAreaMenu(e, this.menuActions);
	};

	/** 菜单动作全部回到视图方法上 */
	private readonly menuActions: VerticalTabMenuActions = {
		createGroupWith: (keys: string[]) => this.createGroupWith(keys),
		moveIntoTarget: (key: string, groupId: string | null) => this.moveIntoTarget(key, groupId),
		editGroup: (groupId: string) => this.editGroup(groupId),
		ungroup: (groupId: string) => this.ungroup(groupId),
		deleteGroup: (groupId: string) => this.deleteGroup(groupId),
		closeTabAt: (key: string) => {
			closeTab(this.app, key);
			this.scheduleRefresh();
		},
		closeOthers: (key: string) => {
			closeOtherTabs(this.app, key);
			this.scheduleRefresh();
		},
		closeAfter: (key: string) => {
			closeTabsAfter(this.app, key);
			this.scheduleRefresh();
		},
		addTabToGroup: (key: string, groupId: string) => this.moveIntoTarget(key, groupId),
	};

	/* ------------------------------------------------------------------ */
	/*  标签组操作                                                         */
	/* ------------------------------------------------------------------ */

	private createGroupWith(keys: string[]): void {
		const layout = this.readLayout();
		const group = createGroup(
			suggestGroupName(layout.groups, tr('标签组', 'Tab group')),
			[],
			suggestGroupColor(layout.groups),
		);
		layout.groups.push(group);
		// 组作为一个顶层条目追加到末尾（与标签页同级，可再拖动排序）
		layout.layout.push({ type: 'group', id: group.id });
		for (const key of keys) {
			moveTab(layout, key, { kind: 'group', groupId: group.id, index: group.paths.length });
		}
		this.writeLayout(layout);
		this.renderNow();
	}

	private moveIntoTarget(key: string, groupId: string | null): void {
		const layout = this.readLayout();
		const target = groupId
			? {
					kind: 'group' as const,
					groupId,
					index: layout.groups.find((group) => group.id === groupId)?.paths.length ?? 0,
				}
			: { kind: 'top' as const, index: layout.layout.length };
		moveTab(layout, key, target);
		this.writeLayout(layout);
		this.renderNow();
	}

	private toggleGroupCollapsed(groupId: string): void {
		const layout = this.readLayout();
		const group = layout.groups.find((item) => item.id === groupId);
		if (!group) return;
		group.collapsed = !group.collapsed;
		this.writeLayout(layout);
		this.renderNow();
	}

	/** 编辑组：名称 + 配色（仿 Edge 标签组的编辑弹层） */
	private editGroup(groupId: string): void {
		const layout = this.readLayout();
		const group = layout.groups.find((item) => item.id === groupId);
		if (!group) return;
		new VerticalTabGroupEditModal(this.app, group, (result) => {
			const next = this.readLayout();
			const target = next.groups.find((item) => item.id === groupId);
			if (!target) return;
			target.name = result.name;
			target.color = result.color;
			this.writeLayout(next);
			this.renderNow();
		}).open();
	}

	private ungroup(groupId: string): void {
		const layout = this.readLayout();
		const index = layout.groups.findIndex((item) => item.id === groupId);
		if (index < 0) return;
		const [group] = layout.groups.splice(index, 1);
		layout.layout = layout.layout.filter(
			(entry) => !(entry.type === 'group' && entry.id === groupId),
		);
		// 组内标签页变回未分组，追加到顶层末尾
		if (group) {
			for (const path of group.paths) layout.layout.push({ type: 'tab', path });
		}
		this.writeLayout(layout);
		this.renderNow();
	}

	private deleteGroup(groupId: string): void {
		const layout = this.readLayout();
		const group = layout.groups.find((item) => item.id === groupId);
		if (!group) return;
		const closing = [...group.paths];
		layout.groups = layout.groups.filter((item) => item.id !== groupId);
		layout.layout = layout.layout.filter(
			(entry) => !(entry.type === 'group' && entry.id === groupId),
		);
		this.writeLayout(layout);
		this.renderNow();
		// 先重建列表再关标签页：关闭会触发 layout-change，届时列表里已无该组
		closeTabs(this.app, closing);
	}

	/* ------------------------------------------------------------------ */
	/*  拖拽落点                                                           */
	/* ------------------------------------------------------------------ */

	/**
	 * 拖拽开始时切换到被拖的标签页（Edge 行为）：拖一个「不是当前页」的标签，
	 * 会先把它激活；激活引发的事件会被拖拽状态挡住，不会重建列表。
	 */
	private activateDragSource(payload: VerticalTabDragPayload): void {
		if (payload.kind !== 'tab') return;
		if (getActiveTabKey(this.app) === payload.key) return;
		openOrSwitchTab(this.app, payload.key);
		this.applyHighlight(payload.key);
	}

	/**
	 * 拖动中的实时移动：只改内存里的布局（与已经换好位的 DOM 保持一致），
	 * **不重建、不落盘**（落盘留到松手时 commitDrag）。
	 */
	private applyLiveMove(payload: VerticalTabDragPayload, plan: VerticalTabDropTarget): void {
		const layout = this.readLayout();
		if (payload.kind === 'tab') {
			moveTab(layout, payload.key, plan);
		} else if (plan.kind === 'top') {
			moveGroup(layout, payload.groupId, plan.index);
		} else {
			// 拖整个组时理论上不会得到「组内」落点；兜底放到该组之后
			const index = layout.layout.findIndex(
				(entry) => entry.type === 'group' && entry.id === plan.groupId,
			);
			moveGroup(layout, payload.groupId, index >= 0 ? index + 1 : layout.layout.length);
		}
		this.host.setLayout(layout);
	}

	/** 松手：布局已是最终状态，立即落盘并重建一次（DOM 顺序与数据一致） */
	private commitDrag(): void {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		this.host.persist();
		this.renderNow();
	}

	/** 取消拖拽：把布局恢复成快照并重建（DOM 的临时换位一并撤掉） */
	private abortDrag(): void {
		const snapshot = this.dragSnapshot;
		this.dragSnapshot = null;
		if (snapshot) this.host.setLayout(snapshot);
		this.renderNow();
	}

	/* ------------------------------------------------------------------ */
	/*  滚动位置                                                           */
	/* ------------------------------------------------------------------ */

	private captureScrollAnchor(): ScrollAnchor | null {
		const list = this.listEl;
		if (!list) return null;
		const top = list.scrollTop;
		const listTop = list.getBoundingClientRect().top;
		let key: string | null = null;
		for (const el of Array.from(list.querySelectorAll<HTMLElement>('.mdr-vt-tab'))) {
			const rect = el.getBoundingClientRect();
			if (rect.height === 0) continue;
			const elTop = rect.top - listTop + top;
			if (elTop <= top + 1) key = el.getAttribute('data-tab-key');
			else break;
		}
		return { key, fallbackTop: top };
	}

	private restoreScrollAnchor(anchor: ScrollAnchor | null): void {
		const list = this.listEl;
		if (!anchor || !list) return;
		if (anchor.key) {
			const el = list.querySelector<HTMLElement>(
				`.mdr-vt-tab[data-tab-key="${CSS.escape(anchor.key)}"]`,
			);
			if (el) {
				list.scrollTop =
					el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
				return;
			}
		}
		list.scrollTop = anchor.fallbackTop;
	}
}

