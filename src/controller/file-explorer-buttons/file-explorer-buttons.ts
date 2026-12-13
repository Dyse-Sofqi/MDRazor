/**
 * MDRazor — 文件列表（File Explorer）顶部按钮栏的自定义命令
 *
 * 需求（issue #30）：把左功能区已有的「自定义命令 + 图标选择 + 显隐 / 排序」
 * 顺带到**文件列表顶部按钮栏**（`.nav-buttons-container`，即 `.clickable-icon.nav-action-button`
 * 那一排：「新建笔记 / 新建文件夹 / 排序 / 折叠全部」所在处）。「隐藏文件夹」这类与文件
 * 管理强相关的命令放在这里比放在最左侧功能区更顺手，也就不必再装一个 Commander。
 *
 * 实现要点：
 *   - 每个 file-explorer 叶子各注入一份（含 popout 窗口），按钮带
 *     `clickable-icon nav-action-button` 类，外观 / 悬停行为与原生按钮一致；
 *   - 注入是「核对后用」的幂等同步：容器里的自定义按钮序列与设置一致即跳过，
 *     不做无谓的摘除 / 重插 —— 文件列表按钮栏里的任何重排都会带着下方列表跳动；
 *   - 原生按钮同样支持隐藏 / 排序，隐藏走 `.mdrazor-hidden` 类
 *     （不写内联样式，符合 Obsidian 插件审核规范）；
 *   - 布局变化（新建 / 关闭叶子、切换工作区、重开文件列表）时重新同步，
 *     容器若被核心重建则整排补注入。
 */

import { setIcon, type WorkspaceLeaf } from 'obsidian';
import type MDRazorPlugin from '../main';
import type { CustomRibbonCommand } from '../../model/settings';
import type { SurfaceCommandManager, SurfaceItemInfo } from '../command-surface/command-surface';
import { listAppCommands, runCommand, type AppCommandInfo } from '../shared/execute-command';

/** 自定义按钮上记录条目 ID 的属性 */
const CUSTOM_ATTR = 'data-mdrazor-nav-id';
/** 自定义按钮类名（只用于「这一排里哪些是我们加的」判定） */
const CUSTOM_CLASS = 'mdrazor-nav-button';
/** 自定义条目的 key 前缀（与原生 key 区分） */
const CUSTOM_KEY_PREFIX = 'navcustom:';

export interface FileExplorerButtonsManager extends SurfaceCommandManager {
	/** 插件卸载时摘掉注入的按钮并撤销全部隐藏类（视图本身不会被销毁） */
	destroy(): void;
}

function genId(): string {
	return `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 从按钮上读显示名与图标（原生按钮没有数据接口，只能从 DOM 反推） */
function readButtonMeta(el: HTMLElement): { name: string; icon: string } {
	const name =
		el.getAttribute('aria-label') ||
		el.getAttribute('data-tooltip') ||
		el.getAttribute('title') ||
		el.textContent?.trim() ||
		'';
	const svg = el.querySelector('svg');
	const svgClass = svg?.getAttribute('class') ?? '';
	const icon =
		el.getAttribute('data-icon') ||
		svg?.getAttribute('data-lucide') ||
		svgClass.match(/lucide-([a-z0-9-]+)/)?.[1] ||
		'command';
	return { name, icon };
}

/** 原生条目的稳定 key：图标 + 显示名（与功能区同一套规则） */
function nativeKey(name: string, icon: string): string {
	return `nav:${icon}:${name}`;
}

export function registerFileExplorerButtons(plugin: MDRazorPlugin): FileExplorerButtonsManager {
	const getCustomCommands = (): CustomRibbonCommand[] =>
		plugin.settings.customFileExplorerCommands ?? [];
	const setCustomCommands = (list: CustomRibbonCommand[]): void => {
		plugin.settings.customFileExplorerCommands = list;
	};
	const getHiddenMap = (): Record<string, boolean> =>
		plugin.settings.hiddenFileExplorerCommands ?? {};
	const setHiddenMap = (map: Record<string, boolean>): void => {
		plugin.settings.hiddenFileExplorerCommands = map;
	};
	const getOrder = (): string[] => plugin.settings.fileExplorerCommandOrder ?? [];
	const setOrder = (order: string[]): void => {
		plugin.settings.fileExplorerCommandOrder = order;
	};

	const customKey = (id: string): string => CUSTOM_KEY_PREFIX + id;
	const isHidden = (key: string): boolean => Boolean(getHiddenMap()[key]);

	/** 文件列表视图顶部按钮栏容器（兼容不同版本的 DOM 层级） */
	let warnedMissingContainer = false;
	const findContainer = (leaf: WorkspaceLeaf): HTMLElement | null => {
		const root = leaf.view?.containerEl;
		if (!root) return null;
		const container =
			root.querySelector<HTMLElement>('.nav-header .nav-buttons-container') ??
			root.querySelector<HTMLElement>('.nav-buttons-container');
		if (container) return container;
		// 只提示一次：核心改了 DOM 结构时便于定位（否则表现是「按钮凭空不见了」）
		if (!warnedMissingContainer) {
			warnedMissingContainer = true;
			console.warn('MDRazor: file explorer nav-buttons-container not found; custom toolbar buttons skipped');
		}
		return null;
	};

	/** 所有已打开的文件列表视图的按钮栏（主窗口 + popout） */
	const getContainers = (): HTMLElement[] => {
		const containers: HTMLElement[] = [];
		for (const leaf of plugin.app.workspace.getLeavesOfType('file-explorer')) {
			const container = findContainer(leaf);
			if (container) containers.push(container);
		}
		return containers;
	};

	/**
	 * 按钮栏里的条目（只看直接子元素里像按钮的那些）。
	 * 不用 `instanceof HTMLElement`：popout 窗口的元素来自另一个 realm，会判false。
	 */
	const getNavButtons = (container: HTMLElement): HTMLElement[] =>
		(Array.from(container.children) as HTMLElement[]).filter(
			(el) => el.hasClass('clickable-icon') || el.hasClass('nav-action-button'),
		);

	const getItemKey = (el: HTMLElement): string | null => {
		const customId = el.getAttribute(CUSTOM_ATTR);
		if (customId) return customKey(customId);
		const { name, icon } = readButtonMeta(el);
		return name ? nativeKey(name, icon) : null;
	};

	const createCustomButton = (cmd: CustomRibbonCommand): HTMLElement => {
		// 与原生按钮同标签同class（核心用 `createDiv("clickable-icon nav-action-button")`）：
		// 换成 <button> 会多出一层浏览器默认样式，尺寸 / 底色与邻位按钮对不齐
		const btn = createDiv({ cls: `clickable-icon nav-action-button ${CUSTOM_CLASS}` });
		btn.setAttribute(CUSTOM_ATTR, cmd.id);
		btn.setAttribute('role', 'button');
		btn.setAttribute('tabindex', '0');
		// 悬停提示读的是 aria-label；title 兜底老版本 / 自定义主题
		btn.setAttribute('aria-label', cmd.name);
		btn.setAttribute('title', cmd.name);
		setIcon(btn, cmd.icon || 'command');
		const activate = (e: Event): void => {
			e.preventDefault();
			e.stopPropagation();
			void runCommand(plugin.app, cmd.commandId);
		};
		// 与原生按钮一致：按下不抢焦点（否则按钮栏闪烁、文件列表失去高亮）
		btn.addEventListener('mousedown', (e) => e.preventDefault());
		btn.addEventListener('click', activate);
		btn.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') activate(e);
		});
		return btn;
	};

	/** 按设置补齐 / 摘除这一排里的自定义按钮；序列一致时零操作 */
	const reconcileCustom = (container: HTMLElement): void => {
		const desired = getCustomCommands()
			.filter((cmd) => !isHidden(customKey(cmd.id)))
			.map((cmd) => cmd.id);
		const existing = Array.from(container.querySelectorAll<HTMLElement>(`.${CUSTOM_CLASS}`));
		const upToDate =
			existing.length === desired.length &&
			existing.every((el, index) => el.getAttribute(CUSTOM_ATTR) === desired[index]);
		if (upToDate) return;

		for (const el of existing) el.remove();
		const byId = new Map(getCustomCommands().map((cmd) => [cmd.id, cmd]));
		for (const id of desired) {
			const cmd = byId.get(id);
			if (cmd) container.appendChild(createCustomButton(cmd));
		}
	};

	/** 按 fileExplorerCommandOrder 重排这一排（顺序未记录 / 已一致时零操作） */
	const applyOrder = (container: HTMLElement): void => {
		const order = getOrder();
		if (order.length === 0) return;
		const buttons = getNavButtons(container);
		if (buttons.length < 2) return;

		const byKey = new Map<string, HTMLElement>();
		for (const el of buttons) {
			const key = getItemKey(el);
			if (key && !byKey.has(key)) byKey.set(key, el);
		}
		const ordered: HTMLElement[] = [];
		const used = new Set<HTMLElement>();
		for (const key of order) {
			const el = byKey.get(key);
			if (el && !used.has(el)) {
				ordered.push(el);
				used.add(el);
			}
		}
		// 未记录的新条目（核心新增的原生按钮 / 新加的自定义命令）保留在末尾
		for (const el of buttons) if (!used.has(el)) ordered.push(el);

		if (ordered.every((el, index) => el === buttons[index])) return;
		for (const el of ordered) container.appendChild(el);
	};

	/** 原生按钮的显隐（自定义按钮不参与：隐藏的自定义命令根本不会被注入） */
	const applyVisibility = (container: HTMLElement, forceShow = false): void => {
		for (const el of getNavButtons(container)) {
			if (el.hasClass(CUSTOM_CLASS)) continue;
			const key = getItemKey(el);
			el.toggleClass('mdrazor-hidden', Boolean(key) && !forceShow && isHidden(key!));
		}
	};

	const refresh = (): void => {
		for (const container of getContainers()) {
			reconcileCustom(container);
			applyOrder(container);
			applyVisibility(container);
		}
	};

	/** 按按钮栏当前顺序返回所有条目（隐藏的自定义命令也包含） */
	const getItems = (): SurfaceItemInfo[] => {
		const result: SurfaceItemInfo[] = [];
		const customById = new Map(getCustomCommands().map((cmd) => [cmd.id, cmd]));
		const seenCustom = new Set<string>();
		const seenNative = new Set<string>();

		for (const container of getContainers()) {
			for (const el of getNavButtons(container)) {
				const customId = el.getAttribute(CUSTOM_ATTR);
				if (customId && customById.has(customId)) {
					if (seenCustom.has(customId)) continue;
					const cmd = customById.get(customId)!;
					seenCustom.add(customId);
					const key = customKey(customId);
					result.push({
						key,
						name: cmd.name,
						icon: cmd.icon,
						hidden: isHidden(key),
						isCustom: true,
						customId,
						commandId: cmd.commandId,
						el,
					});
					continue;
				}
				const { name, icon } = readButtonMeta(el);
				if (!name) continue;
				const key = nativeKey(name, icon);
				if (seenNative.has(key)) continue;
				seenNative.add(key);
				result.push({ key, name, icon, hidden: isHidden(key), isCustom: false, el });
			}
		}

		// 隐藏的自定义命令不在 DOM 中，仍需出现在「隐藏命令」列表里
		for (const cmd of getCustomCommands()) {
			if (seenCustom.has(cmd.id)) continue;
			const key = customKey(cmd.id);
			result.push({
				key,
				name: cmd.name,
				icon: cmd.icon,
				hidden: isHidden(key),
				isCustom: true,
				customId: cmd.id,
				commandId: cmd.commandId,
			});
		}

		const order = getOrder();
		if (order.length === 0) return result;
		const byKey = new Map<string, SurfaceItemInfo>();
		for (const item of result) byKey.set(item.key, item);
		const ordered: SurfaceItemInfo[] = [];
		const used = new Set<SurfaceItemInfo>();
		for (const key of order) {
			const item = byKey.get(key);
			if (item && !used.has(item)) {
				ordered.push(item);
				used.add(item);
			}
		}
		for (const item of result) if (!used.has(item)) ordered.push(item);
		return ordered;
	};

	/** 自定义命令数组变化后，把 order 里的 navcustom:* 键同步为新顺序 */
	const syncOrderWithCustomArray = (): void => {
		const current = [...getOrder()];
		const base = current.length > 0 ? current : getItems().map((item) => item.key);
		const customKeysInBase = base.filter((key) => key.startsWith(CUSTOM_KEY_PREFIX));
		const desired = getCustomCommands().map((cmd) => customKey(cmd.id));
		const customSet = new Set(customKeysInBase);

		const result: string[] = [];
		let desiredIndex = 0;
		for (const key of base) {
			if (customSet.has(key)) {
				const next = desired[desiredIndex];
				if (next) {
					result.push(next);
					desiredIndex++;
				}
			} else {
				result.push(key);
			}
		}
		for (const key of desired) if (!result.includes(key)) result.push(key);
		setOrder(result);
	};

	const syncCustomArrayFromOrder = (items: SurfaceItemInfo[]): void => {
		const customOrder = items.filter((item) => item.isCustom && item.customId).map((item) => item.customId!);
		const byId = new Map(getCustomCommands().map((cmd) => [cmd.id, cmd]));
		const sorted: CustomRibbonCommand[] = [];
		for (const id of customOrder) {
			const cmd = byId.get(id);
			if (cmd) sorted.push(cmd);
		}
		for (const cmd of getCustomCommands()) {
			if (!customOrder.includes(cmd.id)) sorted.push(cmd);
		}
		setCustomCommands(sorted);
	};

	const addCustom = async (entry: Omit<CustomRibbonCommand, 'id'>): Promise<void> => {
		const cmd: CustomRibbonCommand = { ...entry, id: genId() };
		setCustomCommands([...getCustomCommands(), cmd]);
		syncOrderWithCustomArray();
		await plugin.saveSettings();
		refresh();
	};

	const removeCustom = async (id: string): Promise<void> => {
		setCustomCommands(getCustomCommands().filter((cmd) => cmd.id !== id));
		const map = { ...getHiddenMap() };
		delete map[customKey(id)];
		setHiddenMap(map);
		syncOrderWithCustomArray();
		await plugin.saveSettings();
		refresh();
	};

	const reorderCustom = async (from: number, to: number): Promise<void> => {
		const list = [...getCustomCommands()];
		const [moved] = list.splice(from, 1);
		if (!moved) return;
		list.splice(to, 0, moved);
		setCustomCommands(list);
		syncOrderWithCustomArray();
		await plugin.saveSettings();
		refresh();
	};

	const reorderSurfaceItem = async (
		draggedKey: string,
		targetKey: string,
		after: boolean,
	): Promise<void> => {
		if (draggedKey === targetKey) return;
		const list = getItems();
		const from = list.findIndex((item) => item.key === draggedKey);
		const to = list.findIndex((item) => item.key === targetKey);
		if (from < 0 || to < 0) return;

		const next = [...list];
		const [moved] = next.splice(from, 1);
		if (!moved) return;
		let insertIndex = to;
		if (after) insertIndex = to + 1;
		if (from < insertIndex) insertIndex -= 1;
		next.splice(insertIndex, 0, moved);

		setOrder(next.map((item) => item.key));
		syncCustomArrayFromOrder(next);
		await plugin.saveSettings();
		refresh();
	};

	const setHidden = async (key: string, hidden: boolean): Promise<void> => {
		const map = { ...getHiddenMap() };
		if (hidden) map[key] = true;
		else delete map[key];
		setHiddenMap(map);
		await plugin.saveSettings();
		refresh();
	};

	/* ---------------- 注册 ---------------- */

	// 布局变化即重新同步：新建 / 关闭叶子、切换工作区、重开文件列表都可能重建按钮栏
	plugin.registerEvent(plugin.app.workspace.on('layout-change', refresh));
	plugin.app.workspace.onLayoutReady(refresh);
	// 启动 1 秒后再兜底一次：核心把文件列表视图补挂到侧边栏的时刻可能晚于 onLayoutReady
	const fallbackTimer = window.setTimeout(refresh, 1000);
	plugin.register(() => window.clearTimeout(fallbackTimer));

	refresh();

	return {
		refresh,
		getItems,
		addCustom,
		removeCustom,
		reorderCustom,
		reorderSurfaceItem,
		setHidden,
		getCustomCommands,
		getCommands: (): AppCommandInfo[] => listAppCommands(plugin.app),
		destroy: () => {
			for (const container of getContainers()) {
				container.querySelectorAll<HTMLElement>(`.${CUSTOM_CLASS}`).forEach((el) => el.remove());
				applyVisibility(container, true);
			}
		},
	};
}
