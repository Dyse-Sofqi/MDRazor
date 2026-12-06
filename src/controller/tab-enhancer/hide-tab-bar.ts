/**
 * MDRazor — 隐藏顶栏标签页
 *
 * 开启垂直标签页后，主区域顶部那条横向标签栏其实是冗余的：同一批标签页已经
 * 在左侧边栏里按顺序列出。这里用 body 开关类（`mdrazor-hide-tab-bar`）只隐藏
 * **主区域**顶栏里的标签相关元素（`.workspace-tab-header-container-inner` 标签条、
 * `-new-tab`、`-tab-list`），**保留顶栏容器本身**：它同时承载窗口拖拽区
 * （`.workspace-tab-header-spacer`）与最右侧的侧边栏伸缩按钮
 * （`.sidebar-toggle-button`）—— 整条隐藏会让伸缩按钮消失、顶栏被下方
 * `.view-header` 顶上来，且再也拖不动窗口。
 * 选择器限定在 `.workspace-split.mod-root` 内，侧边栏自己的标签头不受影响。
 *
 * 运行态挂到所有窗口的 body 上（popout / 悬浮编辑器窗口同样生效），
 * `applyRuntimeClasses()` 在设置变化与 layout-change 时重放，幂等。
 */

import type { App } from 'obsidian';
import { forEachDocument } from '../general/window-scope';

/** body 上的开关类名（styles.css 以 body.<类> 限定规则） */
export const HIDE_TAB_BAR_CLASS = 'mdrazor-hide-tab-bar';

/** 应用 / 移除「隐藏顶栏标签页」运行态（幂等，可重复调用） */
export function applyHideTopTabBar(app: App, enabled: boolean): void {
	forEachDocument(app, (doc) => {
		doc.body.classList.toggle(HIDE_TAB_BAR_CLASS, enabled);
	});
}
