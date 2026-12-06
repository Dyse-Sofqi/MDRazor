/**
 * MDRazor — 侧边栏宽度等比缩放（Sidebar Width Scale）
 *
 * 问题：Obsidian 把侧边栏宽度写成内联固定像素（核心 setElSize → `flex: 0 0 auto;
 * width: 300px`），而官方 app.css 对 `.workspace-split` 没有任何宽度约束
 * （`.workspace-split{width:100%}` 被内联 width 盖掉）。窗口变窄时 flex 从可压缩的
 * 主区里扣空间，两条侧边栏纹丝不动 —— 窄窗口下主区被挤成一条缝。
 *
 * 纯 CSS 不可行的原因：宽度是内联像素值，主题 / 片段读不到；「拖拽 + 等比」需要
 * 在拖拽结束时读取像素结果、再按比例写回，这只有 JS 能做。
 *
 * 实现要点：
 *   1. 用户拖动侧边栏边线 → 核心持续写内联 width → MutationObserver 观察到 →
 *      防抖 200ms 视为一次拖拽结束 → 记录「宽度 ÷ `.workspace` 宽度」为比例；
 *   2. 窗口尺寸变化 → ResizeObserver（观察 `.workspace`，比 window.resize 更贴近
 *      真实布局宽度，且天然覆盖 popout）→ rAF 节流 → 按比例写回 `px = 比例 × 宽度`；
 *   3. 不拦截任何指针事件（仅用捕获阶段的 pointerdown/up 判断「此刻是否在拖拽」），
 *      拖拽手感完全交给核心；拖拽期间绝不写宽度，只在结束后读结果；
 *   4. 折叠态（`is-sidedock-collapsed` / `display:none` / clientWidth 0）不计算、
 *      不写宽度；展开后由 class 变化触发一次按比例恢复；
 *   5. 防自激：自己写入的像素值记进 `written`，观察到的样式变化若与之相同即跳过
 *      （写 → 触发 → 再写在值比较处终止，不会死循环）；
 *   6. 多窗口：每个 `.workspace`（主窗口 / 各 popout）各自一份绑定、各自一套
 *      observer 与比例，互不影响；
 *   7. 移动端跳过（手机上侧边栏是 `.workspace-drawer`，自带宽度变量）。
 *
 * 附件说明：本模块只改 `el.style.width`，绝不动核心写的 `flex: 0 0 auto`
 * （动了会破坏核心的弹性布局假设）；停用 / 卸载时保留最后的像素宽度并断开所有
 * observer —— 这正好回到「原生固定宽度、不随窗口变化」的状态。若把内联 width
 * 清空，`0 0 auto` 的侧边栏会失去宽度、布局直接塌掉，反而不算恢复原生行为。
 */

import { Platform, Plugin } from 'obsidian';
import { tr } from '../../i18n';
import { forEachDocument } from './window-scope';

/** 拖拽结束判定：最后一次宽度写入后静默这么久，视为一次拖拽结束 */
const DRAG_SETTLE_MS = 200;
/** 主区至少保留的宽度（px）：等比写回时不让侧边栏把主区挤没 */
const MIN_MAIN_WIDTH = 80;
/** 「自己刚写的宽度」认定的时间窗（ms）：只覆盖紧随写入的那一批突变 */
const SELF_WRITE_WINDOW_MS = 150;
/** 展开过渡中「类别已解除但还没有盒子」时的重试间隔与次数 */
const EXPAND_RETRY_MS = 120;
const EXPAND_RETRY_MAX = 4;
/** 最小宽度可配置范围（与设置面板滑块一致） */
export const SIDEBAR_MIN_WIDTH_LIMIT = { min: 120, max: 480 } as const;

type Side = 'left' | 'right';

const SIDES: readonly Side[] = ['left', 'right'];

/**
 * 侧边栏判定类名（新旧两套类名同时存在于同一元素上，两套都要认）：
 *   左 → `.mod-left-split`（旧）/ `.mod-primary-split`（新）
 *   右 → `.mod-right-split`（旧）/ `.mod-secondary-split`（新）
 * 只写一套会在某些版本漏匹配。
 */
const SIDE_TOKENS: Record<Side, readonly string[]> = {
	left: ['mod-left-split', 'mod-primary-split'],
	right: ['mod-right-split', 'mod-secondary-split'],
};

/** 单个 `.workspace` 的绑定 */
interface Binding {
	workspace: HTMLElement;
	doc: Document;
	sides: { left: HTMLElement | null; right: HTMLElement | null };
	/** 各侧边栏占 `.workspace` 宽度的比例（0 = 尚未建立基准） */
	ratios: { left: number; right: number };
	/**
	 * 最近一次由本模块写入的像素宽度 + 时间戳，用于识别「这条变化是自己写的」。
	 *
	 * 为什么必须带时间戳：核心在展开侧边栏时会把**自己记的 `size`** 写进
	 * `style.width`，而那个值可能恰好等于我们上次写过的宽度（`syncCoreSize`
	 * 会把核心基准对齐到我们的值）——只看数值相等会把它误判成「自己写的」
	 * 而漏掉一次必要的按比例纠正。加上「刚刚写过」的时间窗后，只有紧随自己
	 * 写入之后（同一次突变批次）的变化才被跳过。
	 */
	written: Map<HTMLElement, { px: number; at: number }>;
	/** 观察 `.workspace` 尺寸变化（窗口 / popout 缩放） */
	ro: ResizeObserver | null;
	/** 观察侧边栏的 style / class 与工作区的子节点变化 */
	mo: MutationObserver | null;
	/** 拖拽结束防抖计时器 */
	settleTimer: number | null;
	/** rAF 节流句柄（隐藏窗口回退为 setTimeout） */
	frame: { id: number; isTimer: boolean } | null;
	/** 展开过渡中「还没有盒子」的重试次数（见 applyWidths 末尾） */
	retry: number;
}

/** 每个 document 一份拖拽状态（指针事件按窗口分发） */
interface DragState {
	/** 指针正按在侧边栏分隔条上 */
	active: boolean;
	/** 最近一次松开的时间戳（0 = 从未拖过） */
	endedAt: number;
	/** 解绑函数 */
	cleanup: () => void;
}

export interface SidebarWidthScaleControl {
	/** 设置变化 / 布局变化后调用：按当前开关与最小宽度重建绑定 */
	sync(): void;
	/** 卸载：断开全部 observer 并解绑指针监听 */
	destroy(): void;
}

export interface SidebarWidthScaleOptions {
	/** 当前是否启用（设置开关） */
	isEnabled(): boolean;
	/** 最小宽度（px，用户可配置） */
	getMinWidth(): number;
	/** 开关变化后写回设置并落盘（命令与设置面板共用） */
	setEnabled(value: boolean): Promise<void>;
}

/**
 * 注册侧边栏宽度等比缩放。
 *
 * 命令与设置项共用同一开关；`sync()` 由 `saveSettings()` 链路（controller/main.ts
 * 的 syncConfig）与 `layout-change` 调用，负责「启用 / 停用 / 改最小宽度 /
 * 新开 popout」四种变化。
 */
export function registerSidebarWidthScale(
	plugin: Plugin,
	options: SidebarWidthScaleOptions,
): SidebarWidthScaleControl {
	const bindings = new Map<HTMLElement, Binding>();
	const dragStates = new Map<Document, DragState>();
	let active = false;
	let destroyed = false;

	/* ------------------------------------------------------------------ */
	/*  尺寸读取                                                           */
	/* ------------------------------------------------------------------ */

	/** 取元素布局宽度（优先 rect：避免 clientWidth 取整误差影响比例） */
	function measureWidth(el: HTMLElement): number {
		const rect = el.getBoundingClientRect().width;
		if (Number.isFinite(rect) && rect > 0) return rect;
		return el.clientWidth;
	}

	/** 读内联 width（`300px` → 300；无内联值 → null） */
	function readInlineWidth(el: HTMLElement): number | null {
		const raw = el.style.width;
		if (!raw) return null;
		const value = Number.parseFloat(raw);
		return Number.isFinite(value) ? value : null;
	}

	/** 读当前实际宽度（先内联值，退化为布局宽度） */
	function readWidth(el: HTMLElement): number {
		const inline = readInlineWidth(el);
		if (inline !== null && inline > 0) return inline;
		const rect = el.getBoundingClientRect().width;
		return Number.isFinite(rect) && rect > 0 ? rect : 0;
	}

	/** 折叠判定：核心折叠时写 `width:0; display:none` 并挂 `.is-sidedock-collapsed` */
	function isDockCollapsed(el: HTMLElement): boolean {
		if (el.classList.contains('is-sidedock-collapsed')) return true;
		return el.style.display === 'none';
	}

	/** 折叠判定（含「尚未布局出盒子」的过渡态：窗口隐藏 / 展开动画中） */
	function isCollapsed(el: HTMLElement): boolean {
		if (isDockCollapsed(el)) return true;
		// 布局尚未就绪 / 窗口隐藏时也是 0：此时既不算比例也不写宽度
		return el.clientWidth === 0;
	}

	/** 用户配置的最小宽度（越界值收敛到滑块范围，脏数据不至于把侧栏写成 0） */
	function resolveMinWidth(): number {
		const raw = options.getMinWidth();
		if (!Number.isFinite(raw)) return 180;
		return Math.min(
			Math.max(Math.round(raw), SIDEBAR_MIN_WIDTH_LIMIT.min),
			SIDEBAR_MIN_WIDTH_LIMIT.max,
		);
	}

	/* ------------------------------------------------------------------ */
	/*  侧边栏定位                                                         */
	/* ------------------------------------------------------------------ */

	/**
	 * 在给定工作区里找某一侧的侧边栏元素。
	 *
	 * 取「最外层」命中项：侧边栏内部还可能嵌着带同族类名的子 split，
	 * 只有最外层那个才是写宽度、能折叠的真侧边栏。
	 */
	function findSidedock(workspace: HTMLElement, side: Side): HTMLElement | null {
		const tokens = SIDE_TOKENS[side];
		const matches = Array.from(
			workspace.querySelectorAll<HTMLElement>('.workspace-split'),
		).filter((el) => tokens.some((token) => el.classList.contains(token)));
		if (matches.length === 0) return null;

		for (const el of matches) {
			let parent: HTMLElement | null = el.parentElement;
			let nested = false;
			while (parent && parent !== workspace) {
				if (matches.includes(parent)) {
					nested = true;
					break;
				}
				parent = parent.parentElement;
			}
			if (!nested) return el;
		}
		return matches[0] ?? null;
	}

	/* ------------------------------------------------------------------ */
	/*  写入 / 比例                                                        */
	/* ------------------------------------------------------------------ */

	/**
	 * 同步核心侧边栏对象内部缓存的宽度（`size`）。
	 *
	 * 为什么必须同步：拖拽分隔条时核心以**自己记的 `size`** 为基准（不是 DOM 的
	 * 实际宽度）。我们只写内联 width，核心的 `size` 还停在窗口缩放前的旧值 ——
	 * 用户下一次按下分隔条只要移动 1px，宽度就会「啪」地跳到旧基准上，拖拽手感
	 * 直接崩掉。核心的 `setSize()` 恰好只更新这个数字、不写 DOM（实测不动
	 * width / flex、也不触发 layout-change），所以先按指令写内联 width，再用它
	 * 把内部基准对齐。
	 *
	 * `setSize` / `size` 均属内部 API（不在 obsidian 类型定义内）：全部带存在性
	 * 守卫与 try/catch，未来版本改名只退回「不同步」而不影响主功能。
	 */
	function syncCoreSize(el: HTMLElement, px: number): void {
		const workspace = plugin.app.workspace as unknown as Record<string, unknown>;
		for (const key of ['leftSplit', 'rightSplit', 'floatingSplit']) {
			const dock = workspace[key] as
				| { containerEl?: HTMLElement; setSize?: (width: number, height: number) => void; size?: number }
				| undefined;
			if (!dock || dock.containerEl !== el) continue;
			try {
				if (typeof dock.setSize === 'function') dock.setSize(px, px);
				else if (typeof dock.size === 'number') dock.size = px;
			} catch {
				// 内部 API 变动：不同步即可，主功能不受影响
			}
			return;
		}
	}

	/**
	 * 写入侧边栏宽度。
	 *
	 * 只改 inline `width`（核心的 `flex: 0 0 auto` 保持原样）；写前先把目标值
	 * 记进 `written`（带时间戳），观察器据此判定「这条 style 变化是自己刚写的」
	 * 并跳过，从根上避免「写 → 触发 → 再写」的自激循环。
	 */
	function writeWidth(binding: Binding, el: HTMLElement, px: number): void {
		binding.written.set(el, { px, at: Date.now() });
		const next = `${px}px`;
		if (el.style.width !== next) {
			el.style.width = next;
			// 同步核心内部基准，保证下一次拖拽从当前宽度起步（见 syncCoreSize）
			syncCoreSize(el, px);
		}
	}

	/** 当前内联宽度是否正是「本模块刚刚写下的值」（自激判据） */
	function isSelfWritten(binding: Binding, el: HTMLElement, current: number | null): boolean {
		if (current === null) return false;
		const mark = binding.written.get(el);
		if (!mark) return false;
		if (Math.abs(mark.px - current) >= 0.5) return false;
		return Date.now() - mark.at < SELF_WRITE_WINDOW_MS;
	}

	/** 按当前内联宽度建立基准比例（启动 / 展开 / 新窗口首次接管时用） */
	function seedRatio(binding: Binding, side: Side, wsWidth: number): boolean {
		const el = binding.sides[side];
		if (!el || !el.isConnected || isCollapsed(el)) return false;
		const current = readWidth(el);
		if (!(current > 0) || !(wsWidth > 0)) return false;
		binding.ratios[side] = current / wsWidth;
		// 以当前宽度为基准：记进 written，紧随其后的同值变化不会被误判成拖拽
		binding.written.set(el, { px: current, at: Date.now() });
		return true;
	}

	/** 把当前实际宽度记为比例（拖拽结束后调用） */
	function commitRatios(binding: Binding): void {
		const wsWidth = measureWidth(binding.workspace);
		if (!(wsWidth > 0)) return;
		for (const side of SIDES) {
			const el = binding.sides[side];
			if (!el || !el.isConnected || isCollapsed(el)) continue;
			const current = readWidth(el);
			if (!(current > 0)) continue;
			// 与自己刚写的值一致 → 不是用户拖拽的结果，别把比例算歪
			if (isSelfWritten(binding, el, current)) continue;
			binding.ratios[side] = current / wsWidth;
		}
	}

	/** 按比例写回两侧宽度（折叠的一侧跳过；比例未建立时先取基准） */
	function applyWidths(binding: Binding): void {
		// 有未提交的拖拽宽度时不动手：否则会把旧比例写回去，拖拽手感被打断
		if (binding.settleTimer !== null) return;
		if (!binding.workspace.isConnected) return;
		const wsWidth = measureWidth(binding.workspace);
		if (!(wsWidth > 0)) return;

		const minWidth = resolveMinWidth();
		// 上限：给主区留出 MIN_MAIN_WIDTH，避免极窄窗口被两条侧栏吃光
		const upper = Math.max(minWidth, wsWidth - MIN_MAIN_WIDTH);
		// 「已解除折叠但还没盒子」= 展开过渡中，核心稍后才写回宽度：稍后重试
		let waitingForBox = false;

		for (const side of SIDES) {
			const el = binding.sides[side];
			if (!el || !el.isConnected) continue;
			if (isCollapsed(el)) {
				if (!isDockCollapsed(el)) waitingForBox = true;
				continue;
			}
			const ratio = binding.ratios[side];
			if (!(ratio > 0)) {
				seedRatio(binding, side, wsWidth);
				continue;
			}
			const target = Math.min(Math.max(Math.round(ratio * wsWidth), minWidth), upper);
			writeWidth(binding, el, target);
		}

		// 展开后核心才把宽度写回来（实测可晚 100ms+）：次数受限地重试，
		// 避免「展开后停在折叠前的宽度」；成功后计数归零。
		const win = binding.doc.defaultView;
		if (waitingForBox && win && binding.retry < EXPAND_RETRY_MAX) {
			binding.retry += 1;
			win.setTimeout(() => scheduleApply(binding), EXPAND_RETRY_MS);
		} else if (!waitingForBox) {
			binding.retry = 0;
		}
	}

	/* ------------------------------------------------------------------ */
	/*  调度                                                               */
	/* ------------------------------------------------------------------ */

	/** rAF 节流（窗口被最小化 / 隐藏时 rAF 可能永不触发，回退 setTimeout） */
	function scheduleApply(binding: Binding): void {
		if (binding.frame) return;
		const win = binding.doc.defaultView;
		if (!win) return;
		const run = (): void => {
			binding.frame = null;
			applyWidths(binding);
		};
		binding.frame =
			binding.doc.visibilityState === 'hidden'
				? { id: win.setTimeout(run, 16), isTimer: true }
				: { id: win.requestAnimationFrame(run), isTimer: false };
	}

	/** 拖拽结束防抖：合并拖拽过程中的连续宽度写入，只认最后一次 */
	function scheduleCommit(binding: Binding): void {
		const win = binding.doc.defaultView;
		if (!win) return;
		if (binding.settleTimer !== null) win.clearTimeout(binding.settleTimer);
		binding.settleTimer = win.setTimeout(() => {
			binding.settleTimer = null;
			commitRatios(binding);
			applyWidths(binding);
		}, DRAG_SETTLE_MS);
	}

	/* ------------------------------------------------------------------ */
	/*  突变处理                                                           */
	/* ------------------------------------------------------------------ */

	/**
	 * 处理一批 DOM 突变。
	 *
	 * 分类：
	 *   - 侧边栏 style 变化 → 可能是用户拖拽（记比例）或核心重写（用现比例纠正）
	 *   - 侧边栏 / 工作区 class、工作区子节点变化 → 折叠 / 展开 / 布局重建（重新套用）
	 */
	function handleMutations(binding: Binding, records: MutationRecord[]): void {
		let needApply = false;
		let needCommit = false;
		const drag = dragStates.get(binding.doc);

		for (const record of records) {
			const target = record.target as HTMLElement;
			// 只关心「工作区本身」与「两条侧边栏」的突变：编辑器里的类名 /
			// 内联样式变化（光标行、widget 等）一律忽略，避免无谓的 rAF 调度
			const isTracked =
				target === binding.workspace ||
				target === binding.sides.left ||
				target === binding.sides.right;
			if (!isTracked) continue;

			if (record.type === 'attributes') {
				if (record.attributeName === 'class') {
					// 折叠 / 展开、is-*-sidedock-open 变化：重新套用比例宽度
					needApply = true;
					continue;
				}
				if (record.attributeName !== 'style') continue;
				if (target === binding.workspace) {
					// 工作区自身的内联样式（宽度）变了 → 布局尺寸变化，重新套用
					needApply = true;
					continue;
				}
				const current = readInlineWidth(target);
				// 自己刚写的值：跳过（防自激的核心一步）
				if (isSelfWritten(binding, target, current)) continue;
				const dragging =
					drag !== undefined &&
					(drag.active || Date.now() - drag.endedAt < DRAG_SETTLE_MS * 2);
				if (dragging) {
					// 拖拽进行中：等静默后再取最终值作为比例
					needCommit = true;
				} else {
					// 非拖拽（核心重写 / 外部写入）：按现有比例纠正
					needApply = true;
				}
				continue;
			}
			// childList：侧边栏节点被替换、布局重建
			if (target === binding.workspace) needApply = true;
		}

		if (needCommit) scheduleCommit(binding);
		if (needApply) scheduleApply(binding);
	}

	/* ------------------------------------------------------------------ */
	/*  绑定生命周期                                                       */
	/* ------------------------------------------------------------------ */

	function observeBinding(binding: Binding): void {
		const win = binding.doc.defaultView;
		const MO = win?.MutationObserver ?? MutationObserver;
		const RO = win?.ResizeObserver ?? ResizeObserver;

		const mo = new MO((records) => handleMutations(binding, records));
		mo.observe(binding.workspace, {
			subtree: true,
			attributes: true,
			attributeFilter: ['style', 'class'],
			childList: true,
		});
		binding.mo = mo;

		// 观察 .workspace 本身：窗口 / popout 改变尺寸时它会跟着变（比 window.resize
		// 更贴近真实布局宽度，且天然覆盖每个 popout 自己的窗口）
		const ro = new RO(() => scheduleApply(binding));
		ro.observe(binding.workspace);
		binding.ro = ro;
	}

	function createBinding(workspace: HTMLElement): void {
		const doc = workspace.ownerDocument;
		const left = findSidedock(workspace, 'left');
		const right = findSidedock(workspace, 'right');
		if (!left && !right) return;
		const binding: Binding = {
			workspace,
			doc,
			sides: { left, right },
			ratios: { left: 0, right: 0 },
			written: new Map(),
			ro: null,
			mo: null,
			settleTimer: null,
			frame: null,
			retry: 0,
		};
		bindings.set(workspace, binding);
		installDocumentListeners(doc);
		observeBinding(binding);
		scheduleApply(binding);
	}

	function disposeBinding(binding: Binding): void {
		binding.mo?.disconnect();
		binding.ro?.disconnect();
		binding.mo = null;
		binding.ro = null;
		const win = binding.doc.defaultView;
		if (win) {
			if (binding.settleTimer !== null) win.clearTimeout(binding.settleTimer);
			if (binding.frame) {
				if (binding.frame.isTimer) win.clearTimeout(binding.frame.id);
				else win.cancelAnimationFrame(binding.frame.id);
			}
		}
		binding.settleTimer = null;
		binding.frame = null;
		// 注意：故意不清空 el.style.width —— 见文件头「附件说明」，
		// 保留最后像素值才是原生固定宽度行为，清空会让侧边栏失去宽度。
		bindings.delete(binding.workspace);
	}

	/* ------------------------------------------------------------------ */
	/*  指针监听（只用于判断「此刻是否在拖拽」，不拦截事件）                */
	/* ------------------------------------------------------------------ */

	function installDocumentListeners(doc: Document): void {
		if (dragStates.has(doc)) return;
		const state: DragState = { active: false, endedAt: 0, cleanup: () => {} };

		/** 拖拽结束：提交比例并按新比例套用（同一帧内完成，避免被 layout-change 抢先） */
		const endDrag = (): void => {
			if (!state.active) return;
			state.active = false;
			state.endedAt = Date.now();
			const win = doc.defaultView;
			if (!win) return;
			for (const binding of bindings.values()) {
				if (binding.doc !== doc) continue;
				// 撤掉可能已排队的「按旧比例套用」，改排「先提交、再套用」
				if (binding.frame) {
					if (binding.frame.isTimer) win.clearTimeout(binding.frame.id);
					else win.cancelAnimationFrame(binding.frame.id);
					binding.frame = null;
				}
				binding.frame = {
					id: win.requestAnimationFrame(() => {
						binding.frame = null;
						commitRatios(binding);
						applyWidths(binding);
					}),
					isTimer: false,
				};
			}
		};

		const onPointerDown = (ev: Event): void => {
			const target = ev.target as Element | null;
			// 不用 instanceof Element 判定：popout 的节点来自另一个 realm，
			// 跨 realm 的 instanceof 会失败，这里走鸭子判定
			if (!target || typeof target.closest !== 'function') return;
			const handle = target.closest('[class*="resize-handle"]');
			// 只认侧边栏的分隔条：主区分栏的拖拽不影响侧边栏宽度
			if (!handle || !handle.closest('.mod-sidedock')) return;
			state.active = true;
			state.endedAt = 0;
		};
		const onPointerMove = (ev: PointerEvent): void => {
			// 指针在窗口外松开时收不到 pointerup，用「移动时已无按键」兜底
			if (state.active && ev.buttons === 0) endDrag();
		};
		const onPointerUp = (): void => endDrag();

		doc.addEventListener('pointerdown', onPointerDown, true);
		doc.addEventListener('pointermove', onPointerMove, true);
		doc.addEventListener('pointerup', onPointerUp, true);
		doc.addEventListener('pointercancel', onPointerUp, true);

		state.cleanup = (): void => {
			doc.removeEventListener('pointerdown', onPointerDown, true);
			doc.removeEventListener('pointermove', onPointerMove, true);
			doc.removeEventListener('pointerup', onPointerUp, true);
			doc.removeEventListener('pointercancel', onPointerUp, true);
		};
		dragStates.set(doc, state);
	}

	function uninstallDocumentListeners(): void {
		for (const [doc, state] of dragStates) {
			state.cleanup();
			dragStates.delete(doc);
		}
	}

	/* ------------------------------------------------------------------ */
	/*  扫描 / 启用停用                                                    */
	/* ------------------------------------------------------------------ */

	/** 扫描所有窗口的 `.workspace`：新窗口建档、失效窗口拆档 */
	function scan(): void {
		if (!active) return;
		const alive = new Set<HTMLElement>();
		forEachDocument(plugin.app, (doc) => {
			doc.querySelectorAll<HTMLElement>('.workspace').forEach((workspace) => {
				alive.add(workspace);
				if (!bindings.has(workspace)) createBinding(workspace);
			});
		});
		for (const [workspace, binding] of Array.from(bindings)) {
			if (alive.has(workspace) && workspace.isConnected) continue;
			disposeBinding(binding);
		}
		// 关掉的 popout 窗口：document 已销毁（defaultView 归 null）且不再有绑定，
		// 顺手摘掉它的事件监听与状态，避免 dragStates 长期持有死 document
		for (const [doc, state] of Array.from(dragStates)) {
			if (doc.defaultView) continue;
			let stillUsed = false;
			for (const binding of bindings.values()) {
				if (binding.doc === doc) {
					stillUsed = true;
					break;
				}
			}
			if (stillUsed) continue;
			state.cleanup();
			dragStates.delete(doc);
		}
	}

	function enable(): void {
		if (active) return;
		// 移动端侧边栏是 .workspace-drawer（自带宽度变量），整段逻辑不适用
		if (Platform.isMobile) return;
		active = true;
		scan();
	}

	function disable(): void {
		if (!active) return;
		active = false;
		for (const binding of Array.from(bindings.values())) disposeBinding(binding);
		uninstallDocumentListeners();
	}

	/** 设置变化（启用 / 停用 / 最小宽度）与布局变化统一入口 */
	function sync(): void {
		if (destroyed) return;
		const want = options.isEnabled() && !Platform.isMobile;
		if (!want) {
			disable();
			return;
		}
		if (!active) {
			enable();
			return;
		}
		// 已启用：重新扫描（新开 popout / 侧边栏重建）并重新套用（最小宽度可能变了）
		scan();
		for (const binding of bindings.values()) scheduleApply(binding);
	}

	/* ------------------------------------------------------------------ */
	/*  命令与生命周期                                                     */
	/* ------------------------------------------------------------------ */

	plugin.addCommand({
		id: 'mdrazor-toggle-sidebar-width-scale',
		name: tr('切换侧边栏宽度等比缩放', 'Toggle Sidebar Width Scaling'),
		icon: 'move-horizontal',
		callback: () => {
			void options.setEnabled(!options.isEnabled());
		},
	});

	// 布局变化（新开 / 关闭 popout、切换工作区）后重新扫描并套用 ——
	// 核心此时可能重写过侧边栏宽度，必须按比例纠正回来
	plugin.registerEvent(
		plugin.app.workspace.on('layout-change', () => {
			if (!active) return;
			scan();
			for (const binding of bindings.values()) scheduleApply(binding);
		}),
	);

	// 首帧即可生效：设置里默认开启，无需等第一次窗口缩放
	sync();

	plugin.register(() => destroy());

	function destroy(): void {
		if (destroyed) return;
		destroyed = true;
		disable();
	}

	return { sync, destroy };
}
