/**
 * MDRazor — 垂直标签页拖拽排序（指针实现 + 实时互换，仿 Edge）
 *
 * 交互与 Edge 的垂直标签栏一致：
 *  - 拖拽方向**只有纵向**：被拖的标签跟着光标上下移动，横向位移被忽略；
 *  - 悬浮副本（`position: fixed`）跟手，原位置的行同步淡化；
 *  - **没有虚线占位框**：越过邻居的中线时，被拖的行直接与邻居**互换位置**
 *    （真实 DOM 重排），其余兄弟行用 FLIP 动画平滑滑动 —— 所以拖动过程中
 *    列表高度不变，只有「谁在上面」在变。
 *  - 不画任何落点线 / 描边，拖到顶部、底部也不会出现整块边框变色。
 *
 * 为什么用 Pointer Events 而不是原生 HTML5 拖放：
 *  - 原生 dragstart 要等浏览器判定「拖拽已经开始」，按下后立刻移动时经常
 *    根本不派发（用户报告「直接点击拖拽经常没反应」），拖拽期间还不派发
 *    pointerup；指针实现按下即记录、位移超过 4px 即进入拖拽，稳定可控，
 *    也才能自己画悬浮副本、自己控制实时重排。
 *
 * **实时改数据，松手只落盘**：既然拖动中行已经在换位，布局数据必须同步跟着
 * 变（`host.applyMove`），否则「DOM 已换位、数据还是旧的」会让后续落点下标
 * 对不上。取消拖拽时用拖拽开始时的快照回滚（`host.restore`）。
 */

import type { VerticalTabDropTarget } from '../controller/tab-enhancer/vertical-tabs-data';

/** 被拖拽的对象：未分组标签页（键：路径或 `view:<type>`），或整个标签组 */
export type VerticalTabDragPayload =
	| { kind: 'tab'; key: string }
	| { kind: 'group'; groupId: string };

/** 视图提供给拖拽层的数据回调 */
export interface VerticalTabsDragHost {
	/** 拖拽开始：视图在此记录布局快照（取消时回滚用） */
	beginDrag(): void;
	/** 拖拽真正开始时，若被拖的不是当前标签页，先切换过去（Edge 的行为） */
	activate(payload: VerticalTabDragPayload): void;
	/** 拖动中实时应用一次移动：只改内存布局，不重建视图、不落盘 */
	applyMove(payload: VerticalTabDragPayload, plan: VerticalTabDropTarget): void;
	/** 松手：布局已是最终状态，落盘并重建一次 */
	commit(): void;
	/** 取消（拖到列表外松手 / pointercancel）：回滚到快照并重建 */
	abort(): void;
}

/** 指针位移超过这个距离才判定为拖拽（否则视为点击） */
const DRAG_THRESHOLD = 4;
/** 距列表上下边缘多少像素开始自动滚动 */
const SCROLL_EDGE = 28;
/** 自动滚动每帧的步长 */
const SCROLL_STEP = 12;

/** 插入位置：贴在 `before` 之前；`before` 为 null 表示末尾 */
interface InsertPosition {
	parent: HTMLElement;
	before: HTMLElement | null;
}

/** 指针停在被拖元素自己身上：保持当前落点，不做任何改判 */
const KEEP = Symbol('keep');

export class VerticalTabsDragController {
	private pending: { el: HTMLElement; payload: VerticalTabDragPayload } | null = null;
	private payload: VerticalTabDragPayload | null = null;
	private dragEl: HTMLElement | null = null;
	/** 当前落点（下标口径与 DOM 一致：包含被拖元素本身） */
	private plan: VerticalTabDropTarget | null = null;
	/** 被拖元素当前在 DOM 里的位置（用于判断是否需要移动） */
	private currentPos: InsertPosition | null = null;

	private pointerId: number | null = null;
	private startX = 0;
	private startY = 0;
	private lastX = 0;
	private lastY = 0;

	/** 跟随光标的悬浮副本 */
	private ghostEl: HTMLElement | null = null;
	/** 悬浮副本的横向位置：只随落点所在列（顶层 / 组内缩进）变化，不跟随鼠标横向位移 */
	private ghostX = 0;
	private grabDY = 0;

	/** 拖拽期间挂了 is-grabbing 的 body（松手时只移除自己挂的那次） */
	private bodyEl: HTMLElement | null = null;

	private scrollFrame: number | null = null;
	/** 拖拽结束后浏览器还会派发一次 click：视图据此吞掉它 */
	private clickSuppressed = false;

	constructor(
		private readonly listEl: () => HTMLElement | null,
		private readonly host: VerticalTabsDragHost,
		private readonly onDraggingChange: (dragging: boolean) => void,
	) {}

	/** 是否正在拖拽（拖拽期间视图不重建） */
	get dragging(): boolean {
		return this.payload !== null;
	}

	/** 取走「刚刚拖拽过」的标记：用来吞掉拖拽尾随的那一次 click */
	consumeClickSuppression(): boolean {
		const value = this.clickSuppressed;
		this.clickSuppressed = false;
		return value;
	}

	/* ------------------------------------------------------------------ */
	/*  指针事件                                                          */
	/* ------------------------------------------------------------------ */

	handlePointerDown(e: PointerEvent): void {
		// 只接左键；触屏留给滚动（拖拽需要长按，本版不做，避免和滚动抢手势）
		if (e.button !== 0 || e.pointerType === 'touch') return;
		// 新手势开始：清掉上回拖拽留下的点击抑制
		this.clickSuppressed = false;
		this.cancel();

		const target = e.target as HTMLElement | null;
		if (!target) return;
		// 关闭按钮、组标题上的动作按钮（+ / ✎）不参与拖拽
		if (target.closest('.mdr-vertical-tab-close')) return;
		if (target.closest('.mdr-vt-group-actions')) return;

		const header = target.closest<HTMLElement>('.mdr-vt-group-header');
		if (header) {
			const groupEl = header.closest<HTMLElement>('.mdr-vt-group');
			const groupId = groupEl?.getAttribute('data-group-id');
			if (!groupEl || !groupId) return;
			this.beginPending(e, groupEl, { kind: 'group', groupId });
			return;
		}

		const row = target.closest<HTMLElement>('.mdr-vt-tab');
		const key = row?.getAttribute('data-tab-key');
		if (!row || !key) return;
		this.beginPending(e, row, { kind: 'tab', key });
	}

	handlePointerMove(e: PointerEvent): void {
		if (this.pointerId !== null && e.pointerId !== this.pointerId) return;
		this.lastX = e.clientX;
		this.lastY = e.clientY;

		if (!this.payload) {
			const pending = this.pending;
			if (!pending) return;
			if (Math.hypot(e.clientX - this.startX, e.clientY - this.startY) < DRAG_THRESHOLD) return;
			this.startDrag(pending, e.clientX, e.clientY);
		}

		// 在窗口外松开（拿不到 pointerup）时，用「左键已松开」兜底结束
		if ((e.buttons & 1) === 0) {
			this.handlePointerUp(e);
			return;
		}
		// 横向位移被忽略（只跟纵向）；但落点换到组内/组外时，卡片要对齐那一列的缩进
		this.resolveAndMove(e.clientX, e.clientY);
		this.updateGhost(e.clientY);
	}

	handlePointerUp(e: PointerEvent): void {
		if (this.pointerId !== null && e.pointerId !== this.pointerId) return;
		const payload = this.payload;
		const plan = this.plan;
		const wasDragging = payload !== null;
		this.resetState();
		if (!wasDragging || !payload) {
			this.pending = null;
			return;
		}
		// 只要真的拖过，就吞掉尾随的 click：否则「拖回原处」会顺手折叠组 /
		// 切换标签，观感像拖拽没生效。
		this.clickSuppressed = true;
		this.onDraggingChange(false);
		if (plan) this.host.commit();
		else this.host.abort();
	}

	handlePointerCancel(): void {
		this.cancel();
	}

	/* ------------------------------------------------------------------ */
	/*  拖拽生命周期                                                      */
	/* ------------------------------------------------------------------ */

	private beginPending(e: PointerEvent, el: HTMLElement, payload: VerticalTabDragPayload): void {
		this.pending = { el, payload };
		this.pointerId = e.pointerId;
		this.startX = e.clientX;
		this.startY = e.clientY;
		this.lastX = e.clientX;
		this.lastY = e.clientY;
	}

	private startDrag(source: { el: HTMLElement; payload: VerticalTabDragPayload }, x: number, y: number): void {
		this.pending = null;
		this.payload = source.payload;
		this.dragEl = source.el;
		this.dragEl.addClass('is-dragging');
		// 拖拽期间给 body 挂 is-grabbing：Obsidian 的悬停样式与 tooltip 都以
		// `body:not(.is-grabbing)` / `body.is-grabbing` 为开关，挂上之后途经其它标签
		// 不会再出现悬停底色、也不会弹文件名提示（与原生拖拽的行为一致）。
		this.bodyEl = this.listEl()?.ownerDocument.body ?? null;
		this.bodyEl?.addClass('is-grabbing');
		this.listEl()?.addClass('is-dragging');
		this.host.beginDrag();
		// Edge 的行为：拿起一个「不是当前页」的标签时，先切到它
		this.host.activate(source.payload);

		const rect = source.el.getBoundingClientRect();
		this.ghostX = rect.left;
		this.grabDY = y - rect.top;
		this.currentPos = {
			parent: source.el.parentElement as HTMLElement,
			before: source.el.nextElementSibling as HTMLElement | null,
		};

		this.createGhost(source, rect.width);
		this.updateGhost(y);

		this.onDraggingChange(true);
		this.startAutoScroll();
	}

	/** 悬浮副本：标签页复制整行，标签组复制标题胶囊 */
	private createGhost(source: { el: HTMLElement; payload: VerticalTabDragPayload }, width: number): void {
		const doc = this.listEl()?.ownerDocument;
		if (!doc) return;
		this.removeGhost();

		let ghost: HTMLElement;
		if (source.payload.kind === 'tab') {
			ghost = source.el.cloneNode(true) as HTMLElement;
			ghost.removeClass('is-dragging');
			// 副本是「被拿起来的卡片」，不要沿用原行的选中态（会带上内描边）
			ghost.querySelectorAll('.is-active').forEach((el) => el.classList.remove('is-active'));
		} else {
			const header = source.el.querySelector<HTMLElement>(':scope > .mdr-vt-group-header');
			if (!header) return;
			ghost = header.cloneNode(true) as HTMLElement;
			ghost.addClass('is-group');
			// 组配色定义在 .mdr-vt-group 上，克隆到 body 后要手动带上
			const color = window.getComputedStyle(source.el).getPropertyValue('--mdr-vt-group-color');
			if (color) ghost.setCssProps({ '--mdr-vt-group-color': color.trim() });
		}
		ghost.addClass('mdr-vt-drag-ghost');
		ghost.setCssProps({ width: `${width}px` });
		// 副本挂在 body 上，继承不到视图容器内联的 --mdr-vt-* 变量（行内边距会回落到
		// 24px 默认值，文字比原行右出一截），这里按列表的解析值补上
		this.copyMetrics(ghost);
		ghost.setAttribute('aria-hidden', 'true');
		doc.body.appendChild(ghost);
		this.ghostEl = ghost;
	}

	/** 把列表上解析出的排版变量抄到副本：副本在 body 上，继承不到视图容器的内联变量 */
	private copyMetrics(ghost: HTMLElement): void {
		const list = this.listEl();
		if (!list) return;
		const cs = window.getComputedStyle(list);
		for (const name of ['--mdr-vt-row-pad-start', '--mdr-vt-list-pad-start', '--mdr-vt-list-pad-end']) {
			const value = cs.getPropertyValue(name).trim();
			if (value) ghost.setCssProps({ [name]: value });
		}
	}

	private updateGhost(y: number): void {
		if (!this.ghostEl) return;
		this.ghostEl.setCssProps({
			'--mdr-vt-ghost-x': `${this.ghostX}px`,
			'--mdr-vt-ghost-y': `${y - this.grabDY}px`,
		});
	}

	private removeGhost(): void {
		this.ghostEl?.remove();
		this.ghostEl = null;
	}

	private cancel(): void {
		const wasDragging = this.payload !== null;
		this.resetState();
		this.pending = null;
		if (!wasDragging) return;
		this.onDraggingChange(false);
		this.host.abort();
	}

	/** 只做 DOM / 内部状态清理，不触发视图回调（结束路径自己决定 commit 还是 restore） */
	private resetState(): void {
		this.payload = null;
		this.plan = null;
		this.currentPos = null;
		this.dragEl?.removeClass('is-dragging');
		this.dragEl = null;
		this.removeGhost();
		// 拖拽期间为看清组内落点而临时展开的组：恢复原折叠状态
		this.listEl()
			?.querySelectorAll<HTMLElement>('.mdr-vt-group.is-drag-expanded')
			.forEach((el) => el.removeClass('is-drag-expanded'));
		// FLIP 留下的内联变量 / 类要清掉，避免影响后续渲染
		this.listEl()
			?.querySelectorAll<HTMLElement>('.mdr-vt-tab, .mdr-vt-group')
			.forEach((el) => {
				el.removeClass('mdr-vt-flipping');
				el.setCssProps({ '--mdr-vt-shift': '' });
			});
		this.bodyEl?.removeClass('is-grabbing');
		this.bodyEl = null;
		this.stopAutoScroll();
		this.pointerId = null;
		this.listEl()?.removeClass('is-dragging');
	}

	/* ------------------------------------------------------------------ */
	/*  落点判定与实时互换                                                */
	/* ------------------------------------------------------------------ */

	private resolveAndMove(x: number, y: number): void {
		const payload = this.payload;
		if (!payload) return;
		const result = this.resolveDrop(x, y);
		if (result === KEEP) return;
		this.plan = result;
		if (!result) return;

		const pos = this.insertPosition(result);
		if (!pos) return;
		const current = this.currentPos;
		if (current && current.parent === pos.parent && current.before === pos.before) return;

		// 先改内存里的布局（与 DOM 保持一致），再移动 DOM
		this.host.applyMove(payload, result);
		this.moveDraggedTo(pos);
	}

	private resolveDrop(x: number, y: number): VerticalTabDropTarget | null | typeof KEEP {
		const payload = this.payload;
		const list = this.listEl();
		if (!payload || !list) return null;

		const el = this.elementAt(x, y);
		if (!el) return null;
		// 指针还在自己身上（含组块的任意子节点）：保持当前落点，不改判
		if (this.dragEl && (this.dragEl === el || this.dragEl.contains(el))) return KEEP;
		// 指针离开列表（拖到侧边栏 / 编辑器上）：不给落点
		if (!list.contains(el) && el !== list) return null;

		const draggingGroupId = payload.kind === 'group' ? payload.groupId : null;

		// 1) 标签行
		const row = el.closest<HTMLElement>('.mdr-vt-tab');
		if (row && row !== this.dragEl) {
			const container = row.parentElement;
			const groupEl = container?.closest<HTMLElement>('.mdr-vt-group') ?? null;
			const after = this.isAfter(row, y);

			if (groupEl) {
				// 组内的标签行
				if (payload.kind === 'group') {
					// 拖的是整个组：按这一整块的中线决定放在该组之前/之后（顶层）
					return this.topDropAt(groupEl, y);
				}
				const groupId = groupEl.getAttribute('data-group-id');
				if (!groupId || groupId === draggingGroupId) return null;
				const rows = this.tabRows(container as HTMLElement);
				return { kind: 'group', groupId, index: rows.indexOf(row) + (after ? 1 : 0) };
			}

			// 顶层标签行：与组同级，插在它前/后
			return { kind: 'top', index: this.topIndex(row) + (after ? 1 : 0) };
		}

		// 2) 组块（标题 / 组体空白）：拖整组时按块中线决定前后；拖标签页时追加进组
		const groupEl = el.closest<HTMLElement>('.mdr-vt-group');
		if (groupEl && groupEl !== this.dragEl) {
			if (payload.kind === 'group') return this.topDropAt(groupEl, y);
			const groupId = groupEl.getAttribute('data-group-id');
			if (groupId && groupId !== draggingGroupId) {
				const bodyEl = groupEl.querySelector<HTMLElement>(':scope > .mdr-vt-group-body');
				return {
					kind: 'group',
					groupId,
					index: bodyEl ? this.tabRows(bodyEl).length : 0,
				};
			}
		}

		// 3) 列表空白（块与块之间的空隙、列表末尾）：插到最近的顶层边界。
		//    「组后面」就是靠这里表达的 —— 组与下一个块之间、或列表末尾。
		return { kind: 'top', index: this.nearestTopIndex(y) };
	}

	/** 拖整个组时落在某个组块上：按块的中线决定插在该组之前还是之后（顶层下标） */
	private topDropAt(groupEl: HTMLElement, y: number): VerticalTabDropTarget | null {
		const rect = groupEl.getBoundingClientRect();
		const after = y > rect.top + rect.height / 2;
		return { kind: 'top', index: this.topIndex(groupEl) + (after ? 1 : 0) };
	}

	/**
	 * 空白处的最近顶层边界：取第一个「中点在指针下方」的块的下标；
	 * 都不满足就是末尾。这样块与块之间的空隙、列表末尾都能落。
	 */
	private nearestTopIndex(y: number): number {
		const blocks = this.topBlocks();
		for (let index = 0; index < blocks.length; index += 1) {
			const rect = (blocks[index] as HTMLElement).getBoundingClientRect();
			if (y < rect.top + rect.height / 2) return index;
		}
		return blocks.length;
	}

	/** 当前落点对应的插入位置（贴在谁之前；null 表示末尾） */
	private insertPosition(plan: VerticalTabDropTarget): InsertPosition | null {
		const list = this.listEl();
		if (!list) return null;
		if (plan.kind === 'top') {
			const blocks = this.topBlocks();
			return { parent: list, before: this.normalizeBefore(blocks[plan.index] ?? null) };
		}
		const groupEl = this.findGroupEl(plan.groupId);
		const bodyEl = groupEl?.querySelector<HTMLElement>(':scope > .mdr-vt-group-body');
		if (!groupEl || !bodyEl) return null;
		// 折叠组：拖拽时临时展开，否则看不见落点
		if (groupEl.classList.contains('is-collapsed')) groupEl.addClass('is-drag-expanded');
		const rows = this.tabRows(bodyEl);
		const anchor = rows[plan.index] ?? bodyEl.querySelector<HTMLElement>(':scope > .mdr-vt-group-empty');
		return { parent: bodyEl, before: this.normalizeBefore(anchor) };
	}

	/** 落点锚点若正好是被拖元素自己，等价于「它后面」，避免 insertBefore(node, node) 的空操作 */
	private normalizeBefore(el: HTMLElement | null): HTMLElement | null {
		if (!el || el !== this.dragEl) return el;
		return this.dragEl.nextElementSibling as HTMLElement | null;
	}

	/**
	 * 把被拖元素移到落点（**实时互换**，不插入占位块）。
	 * 用 FLIP 让同容器的兄弟行平滑滑动，形成「上下的标签页互换位置」的观感。
	 */
	private moveDraggedTo(pos: InsertPosition): void {
		const dragEl = this.dragEl;
		if (!dragEl) return;
		const oldParent = dragEl.parentElement;
		if (!oldParent) return;

		// 记录两个受影响容器的直接子元素（被拖元素除外）移动前的位置
		const parents = new Set<HTMLElement>([oldParent, pos.parent]);
		const before = new Map<HTMLElement, number>();
		for (const parentEl of parents) {
			for (const child of Array.from(parentEl.children)) {
				if (child === dragEl || !child.instanceOf(HTMLElement)) continue;
				before.set(child, child.getBoundingClientRect().top);
			}
		}

		pos.parent.insertBefore(dragEl, pos.before);
		this.currentPos = pos;
		// 卡片对齐到「留空的那一格」：同层拖动位置不动，进/出标签组时才跳到该列的缩进与宽度
		const rect = dragEl.getBoundingClientRect();
		this.ghostX = rect.left;
		this.ghostEl?.setCssProps({ width: `${rect.width}px` });
		this.updateGhost(this.lastY);

		for (const [el, oldTop] of before) {
			if (!el.isConnected) continue;
			const delta = oldTop - el.getBoundingClientRect().top;
			if (Math.abs(delta) < 0.5) continue;
			this.animateShift(el, delta);
		}
	}

	/** FLIP：先无过渡地摆到旧位置，再开过渡滑回 0，让「互换」看起来是滑过去的 */
	private animateShift(el: HTMLElement, delta: number): void {
		el.removeClass('mdr-vt-flipping');
		el.setCssProps({ '--mdr-vt-shift': `${delta}px` });
		// 强制一次样式计算，确保过渡起点被记录
		void el.getBoundingClientRect();
		el.addClass('mdr-vt-flipping');
		el.setCssProps({ '--mdr-vt-shift': '0px' });
		el.addEventListener(
			'transitionend',
			() => {
				el.removeClass('mdr-vt-flipping');
				el.setCssProps({ '--mdr-vt-shift': '' });
			},
			{ once: true },
		);
	}

	/* ------------------------------------------------------------------ */
	/*  命中测试辅助                                                      */
	/* ------------------------------------------------------------------ */

	/** 指针下最深的元素（悬浮副本不接收指针事件，不会挡路） */
	private elementAt(x: number, y: number): HTMLElement | null {
		const el = this.listEl()?.ownerDocument.elementFromPoint(x, y);
		if (!el || !el.instanceOf(HTMLElement)) return null;
		return el;
	}

	private findGroupEl(groupId: string): HTMLElement | null {
		return this.listEl()?.querySelector<HTMLElement>(`.mdr-vt-group[data-group-id="${groupId}"]`) ?? null;
	}

	private isAfter(el: HTMLElement, y: number): boolean {
		const rect = el.getBoundingClientRect();
		return y > rect.top + rect.height / 2;
	}

	/**
	 * 容器内可视的标签行。**包含被拖元素**：落点下标与 DOM / 布局用同一口径，
	 * `moveTab` 自己会处理「从当前位置移除后再插入」的下标修正。
	 */
	private tabRows(containerEl: HTMLElement): HTMLElement[] {
		return Array.from(containerEl.children).filter(
			(el): el is HTMLElement => el.instanceOf(HTMLElement) && el.classList.contains('mdr-vt-tab'),
		);
	}

	/** 顶层块（标签行 / 组），同样包含被拖元素 */
	private topBlocks(): HTMLElement[] {
		const list = this.listEl();
		if (!list) return [];
		return Array.from(list.children).filter(
			(el): el is HTMLElement =>
				el.instanceOf(HTMLElement) &&
				(el.classList.contains('mdr-vt-tab') || el.classList.contains('mdr-vt-group')),
		);
	}

	/** 某个顶层块在「含被拖元素」口径下的下标 */
	private topIndex(el: HTMLElement): number {
		return this.topBlocks().indexOf(el);
	}

	/* ------------------------------------------------------------------ */
	/*  自动滚动                                                          */
	/* ------------------------------------------------------------------ */

	private startAutoScroll(): void {
		if (this.scrollFrame !== null) return;
		const tick = (): void => {
			this.scrollFrame = null;
			if (!this.payload) return;
			this.autoScroll();
			this.scrollFrame = window.requestAnimationFrame(tick);
		};
		this.scrollFrame = window.requestAnimationFrame(tick);
	}

	private stopAutoScroll(): void {
		if (this.scrollFrame === null) return;
		window.cancelAnimationFrame(this.scrollFrame);
		this.scrollFrame = null;
	}

	/** 靠近上下边缘时自动滚动；滚动后落点要按新位置重算 */
	private autoScroll(): void {
		const list = this.listEl();
		if (!list) return;
		const rect = list.getBoundingClientRect();
		let delta = 0;
		if (this.lastY < rect.top + SCROLL_EDGE) delta = -SCROLL_STEP;
		else if (this.lastY > rect.bottom - SCROLL_EDGE) delta = SCROLL_STEP;
		if (delta === 0) return;
		const before = list.scrollTop;
		list.scrollTop = before + delta;
		if (list.scrollTop !== before) this.resolveAndMove(this.lastX, this.lastY);
	}
}
