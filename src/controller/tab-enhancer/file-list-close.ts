/**
 * MDRazor — 文件列表关闭按钮
 *
 * 给核心「文件列表」里**已有打开标签页**的文件行追加一个 ×：点它直接关掉
 * 对应标签页。2.8.1 及以前这段逻辑长在 vertical-tabs.ts 里，2.8.2 把垂直
 * 标签页改成独立侧边栏视图时，文件列表随「恢复原生行为」一并失去了关闭符号。
 * 本模块把它单独收回来，并由设置项「文件列表关闭按钮」控制去留。
 *
 * 两个实现要点：
 *   1. 文件列表是虚拟滚动 + React 复用行节点 —— 用 MutationObserver 增量补挂，
 *      并在行节点的 data-path 被改写时同步按钮上的路径（同一按钮会换文件）。
 *   2. 打开集合只在 workspace / vault 事件里整表重扫，滚动与行复用走增量，
 *      避免每帧全量 iterateAllLeaves。
 *
 * 按钮复用垂直标签页视图的 `.mdr-vertical-tab-close` 类名与样式（styles.css
 * 里已有完整定义，无需新增）；tab-enhancer 挂在文件列表 capture 阶段的点击
 * 路由会跳过该类，所以点 × 不会被当成「打开 / 切换标签页」。
 */

import { type Plugin, setIcon } from 'obsidian';
import { tr } from '../../i18n';
import { closeTab, getOpenTabKeys } from './vertical-tabs-data';

/** 与垂直标签页视图共用外观（styles.css 中已定义） */
const SHARED_BTN_CLASS = 'mdr-vertical-tab-close';
/** 本模块自己的标记：只查询 / 清理自己注入的按钮 */
const BTN_CLASS = 'mdr-file-list-close';
const BTN_SELECTOR = `.${BTN_CLASS}`;

/** 供设置面板 / 生命周期调用的控制句柄 */
export interface FileListCloseControl {
	/** 按当前开关重扫：开启即注入，关闭即摘除全部按钮并停掉观察器 */
	refresh: () => void;
}

export function registerFileListClose(
	plugin: Plugin,
	enabled: () => boolean,
): FileListCloseControl {
	const { app } = plugin;

	let containerEl: HTMLElement | null = null;
	let observer: MutationObserver | null = null;
	let clickHandler: ((e: MouseEvent) => void) | null = null;
	let syncTimer: number | null = null;
	/** 打开集合缓存：只在 workspace / vault 事件后失效，避免行重建时逐行全量遍历 */
	let cachedOpenKeys: Set<string> | null = null;

	const currentOpenKeys = (): Set<string> => {
		if (!cachedOpenKeys) cachedOpenKeys = getOpenTabKeys(app);
		return cachedOpenKeys;
	};

	/** 打开集合可能已变：作废缓存（下一次同步重新遍历标签页） */
	const invalidate = (): void => {
		cachedOpenKeys = null;
	};

	/* ---- 定位文件列表（与 dir-file-count 一致：取第一个 file-explorer 叶子） ---- */

	const findContainer = (): boolean => {
		const leaf = app.workspace.getLeavesOfType('file-explorer')[0];
		if (!leaf) return false;
		containerEl = leaf.view.containerEl;
		return true;
	};

	/** 行元素 → 库内路径（data-path 可能在标题上，也可能在父级 .nav-file 上） */
	const pathOfTitle = (titleEl: HTMLElement): string | null =>
		titleEl.getAttribute('data-path') ??
		titleEl.closest('.nav-file')?.getAttribute('data-path') ??
		null;

	/* ---- 按钮 ---- */

	const buildButton = (path: string): HTMLElement => {
		// 游离节点（由调用方插入标题）：用独立导出的 createSpan()（审核取向 prefer-create-el）
		const btn = createSpan({ cls: `${SHARED_BTN_CLASS} ${BTN_CLASS}` });
		btn.setAttribute('data-path', path);
		btn.setAttribute('aria-label', tr('关闭标签页', 'Close tab'));
		setIcon(btn, 'x');
		return btn;
	};

	/** 单个行：按打开集合决定保留 / 新建 / 摘除按钮 */
	const syncTitle = (titleEl: HTMLElement, openKeys: Set<string>): void => {
		const path = pathOfTitle(titleEl);
		const existing = titleEl.querySelector<HTMLElement>(BTN_SELECTOR);
		if (!path || !openKeys.has(path)) {
			existing?.remove();
			return;
		}
		if (!existing) {
			titleEl.appendChild(buildButton(path));
			return;
		}
		// 行被复用时按钮跟着换路径。值相同时**必须不写**：setAttribute 即使写入
		// 同一个值也会产生一条 attributes mutation，会和我们自己的观察器互相自激。
		if (existing.getAttribute('data-path') !== path) existing.setAttribute('data-path', path);
	};

	const removeAll = (host: HTMLElement | null = containerEl): void => {
		if (!host) return;
		host.querySelectorAll<HTMLElement>(BTN_SELECTOR).forEach((btn) => btn.remove());
	};

	const syncAll = (): void => {
		if (!containerEl) return;
		if (!enabled()) {
			removeAll();
			return;
		}
		const openKeys = currentOpenKeys();
		containerEl.querySelectorAll<HTMLElement>('.nav-file-title').forEach((titleEl) => {
			syncTitle(titleEl, openKeys);
		});
	};

	/**
	 * 合并同一轮的多次事件（打开文件会连着发 file-open 与 layout-change），
	 * 只排一次整表重扫。延迟取 0 而不是 100ms：× 晚 100ms 才出现/消失
	 * 会被看成「闪一下」，和列表跳动是同一类观感问题。
	 */
	const scheduleSync = (): void => {
		if (syncTimer !== null) return;
		syncTimer = window.setTimeout(() => {
			syncTimer = null;
			syncAll();
		}, 0);
	};

	/* ---- 观察器 + 点击委托 ---- */

	const stopObserver = (): void => {
		if (observer) {
			observer.disconnect();
			observer = null;
		}
		if (clickHandler && containerEl) containerEl.removeEventListener('click', clickHandler, true);
		clickHandler = null;
		if (syncTimer !== null) {
			window.clearTimeout(syncTimer);
			syncTimer = null;
		}
	};

	const startObserver = (): void => {
		if (!containerEl) return;
		stopObserver();

		// 委托在容器上（按钮随虚拟滚动反复创建，逐个挂监听器容易漏清理）
		clickHandler = (e: MouseEvent) => {
			const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>(BTN_SELECTOR);
			if (!btn) return;
			e.preventDefault();
			e.stopPropagation();
			const path = btn.getAttribute('data-path');
			if (!path) return;
			// 先让符号立刻消失再关标签页：等下一轮重扫才移除，用户会看到
			// 「标签页已经关了、符号还挂着」再突然消失。
			btn.remove();
			closeTab(app, path);
			invalidate();
			scheduleSync();
		};
		containerEl.addEventListener('click', clickHandler, true);

		observer = new MutationObserver((mutations) => {
			if (!enabled()) return;
			const titles = new Set<HTMLElement>();
			for (const mutation of mutations) {
				if (mutation.type === 'attributes') {
					// 行节点被复用：data-path 改写后按钮要跟着换目标
					if (
						mutation.target.instanceOf(HTMLElement) &&
						mutation.target.matches('.nav-file-title')
					) {
						titles.add(mutation.target);
					}
					continue;
				}
				for (const node of mutation.addedNodes) {
					// instanceOf 是跨窗口安全的 instanceof（popout 窗口的节点也能正确判定）
					if (!node.instanceOf(HTMLElement)) continue;
					if (node.matches('.nav-file-title')) {
						titles.add(node);
						continue;
					}
					node.querySelectorAll<HTMLElement>('.nav-file-title').forEach((titleEl) =>
						titles.add(titleEl),
					);
				}
			}
			if (titles.size === 0) return;
			// 立即补挂，不等防抖：行被 React 重建时 × 若晚 100ms 才回来，
			// 用户看到的就是「符号闪一下」，和列表跳动是一回事。
			const openKeys = currentOpenKeys();
			titles.forEach((titleEl) => {
				if (titleEl.isConnected) syncTitle(titleEl, openKeys);
			});
		});
		observer.observe(containerEl, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['data-path'],
		});
	};

	/* ---- 布局重建：换容器、重挂观察器 ---- */

	/**
	 * layout-change 在「打开 / 关闭标签页、切换活动叶子、拖动分栏」时都会触发，
	 * 而文件列表容器通常根本没换。旧写法无条件 removeAll + 重注入（晚 100ms），
	 * 于是整列 × 先消失再出现、行内文字宽度二次变化 —— 观感就是列表「跳一下」。
	 * 现在只有容器真的被销毁重建时才拆按钮，否则只按打开集合增量同步。
	 */
	const reattach = (): void => {
		if (containerEl?.isConnected) {
			scheduleSync();
			return;
		}
		const previous = containerEl;
		stopObserver();
		removeAll(previous);
		containerEl = null;
		if (!enabled()) return;
		if (findContainer()) startObserver();
		scheduleSync();
	};

	/* ---- 初始 setup（layout-ready + 重试，等待文件列表出现） ---- */

	app.workspace.onLayoutReady(() => {
		if (!enabled()) return;
		if (!findContainer()) {
			let retries = 0;
			const interval = window.setInterval(() => {
				if (retries++ >= 3) {
					window.clearInterval(interval);
					return;
				}
				if (findContainer()) {
					window.clearInterval(interval);
					startObserver();
					scheduleSync();
				}
			}, 500);
			return;
		}
		startObserver();
		scheduleSync();
	});

	/* ---- 打开集合 / 文件系统变化 ---- */

	plugin.registerEvent(
		app.workspace.on('layout-change', () => {
			invalidate();
			reattach();
		}),
	);
	plugin.registerEvent(
		app.workspace.on('file-open', () => {
			invalidate();
			scheduleSync();
		}),
	);
	plugin.registerEvent(
		app.vault.on('rename', () => {
			invalidate();
			scheduleSync();
		}),
	);
	plugin.registerEvent(
		app.vault.on('delete', () => {
			invalidate();
			scheduleSync();
		}),
	);

	/* ---- cleanup ---- */

	plugin.register(() => {
		const previous = containerEl;
		stopObserver();
		removeAll(previous);
		containerEl = null;
	});

	/* ---- 设置开关切换 ---- */

	const refresh = (): void => {
		invalidate();
		if (!enabled()) {
			const previous = containerEl;
			stopObserver();
			removeAll(previous);
			return;
		}
		if (!containerEl?.isConnected && !findContainer()) return;
		startObserver();
		syncAll();
	};

	return { refresh };
}
