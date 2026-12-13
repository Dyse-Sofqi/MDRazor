/**
 * MDRazor — 文件列表顶部按钮栏（issue #30）回归
 *
 * 用法：`node scripts/verify-explorer-buttons.mjs`（或 `npm run verify:explorer-buttons`）
 *
 * 覆盖的宿主语义（asar 实证的 File Explorer 结构）：
 *   `view.containerEl > .nav-header > .nav-buttons-container > .clickable-icon.nav-action-button`
 * 断言覆盖这些容易写错、且错了会「看起来没反应」或「列表跟着跳」的点：
 *   ① 文件列表未打开时不得抛错（启动早期 / 用户关掉文件列表）；
 *   ② 自定义按钮注入到这一排末尾，类名与原生一致，点击执行对应命令；
 *   ③ 注入是幂等的 —— 重复 refresh（layout-change）不得摘除重插（按钮对象恒等）；
 *   ④ 隐藏自定义命令 → 按钮被摘掉，但仍留在「隐藏命令」列表里；
 *   ⑤ 隐藏 / 显示原生按钮走 mdrazor-hidden 类，且不误伤自定义按钮；
 *   ⑥ 拖拽排序生效（自定义按钮可排到原生按钮之前）；
 *   ⑦ 多个文件列表视图（popout）各注入一份，列表项不重复；
 *   ⑧ 容器被核心重建（header 重建 / 视图重建）后重新补注入；
 *   ⑨ 命令被改名 / 卸载后点击给出「命令不存在」提示，而不是静默失效；
 *   ⑩ 卸载时摘干净：按钮移除、隐藏类撤销。
 */

import esbuild from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outdir = join(tmpdir(), 'mdrazor-explorer-buttons');

/* ------------------------------------------------------------------ */
/*  打包：obsidian 替换为桩模块                                         */
/* ------------------------------------------------------------------ */

const stubPlugin = {
	name: 'stub-obsidian',
	setup(build) {
		build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub-obs' }));
		build.onLoad({ filter: /.*/, namespace: 'stub-obs' }, () => ({
			contents: `
				// Notice 把消息记进 globalThis.__mdrazorNotices，供断言「命令缺失时是否有提示」
				export class Notice {
					constructor(message) { (globalThis.__mdrazorNotices ??= []).push(String(message ?? '')); }
					setMessage(m) { (globalThis.__mdrazorNotices ??= []).push(String(m ?? '')); }
					hide() {}
				}
				export class Plugin {}
				// 对齐 Obsidian setIcon：写入 data-icon 并渲染 <svg class="svg-icon lucide-x" data-lucide="x">
				export const setIcon = (el, icon) => {
					el.setAttribute('data-icon', icon);
					const old = el.querySelector('svg');
					if (old) old.remove();
					const svg = globalThis.createEl('svg', { cls: 'svg-icon lucide-' + icon });
					svg.setAttribute('data-lucide', icon);
					el.appendChild(svg);
				};
				// i18n 走 requireApiVersion('1.8.7') → getLanguage()，固定中文便于断言文案
				export const getLanguage = () => 'zh';
				export const requireApiVersion = () => true;
			`,
			loader: 'js',
		}));
	},
};

const outfile = join(outdir, 'file-explorer-buttons.cjs');
await esbuild.build({
	entryPoints: [join(root, 'src/controller/file-explorer-buttons/file-explorer-buttons.ts')],
	outfile,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	logLevel: 'warning',
	plugins: [stubPlugin],
});
const mod = await import(pathToFileURL(outfile).href);

/* ------------------------------------------------------------------ */
/*  最小 DOM 桩                                                        */
/* ------------------------------------------------------------------ */

/**
 * 选择器匹配：支持 `tag`、`.a.b`、以及空格分隔的后代选择器
 * （模块里用 `.nav-header .nav-buttons-container` 优先定位，回退到裸 `.nav-buttons-container`）。
 */
function matches(el, selectorList) {
	for (const part of selectorList.split(',')) {
		const sel = part.trim();
		if (!sel) continue;
		const steps = sel.split(/\s+/);
		const last = steps[steps.length - 1];
		if (!matchesSimple(el, last)) continue;
		// 逐级回溯祖先，满足所有前置步骤才算命中
		let cursor = el;
		let ok = true;
		for (let i = steps.length - 2; i >= 0; i--) {
			cursor = cursor.parent;
			while (cursor && !matchesSimple(cursor, steps[i])) cursor = cursor.parent;
			if (!cursor) {
				ok = false;
				break;
			}
		}
		if (ok) return true;
	}
	return false;
}

function matchesSimple(el, sel) {
	if (sel.startsWith('.')) {
		const need = sel.slice(1).split('.').filter(Boolean);
		return need.length > 0 && need.every((c) => el.classes.has(c));
	}
	return el.tagName === sel.toUpperCase();
}

class MiniElement {
	constructor(tag, classes = [], attrs = {}) {
		this.tagName = tag.toUpperCase();
		this.classes = new Set(classes);
		this.attrs = new Map(Object.entries(attrs));
		this.children = [];
		this.parent = null;
		this.listeners = new Map();
	}

	/** DOM 语义：appendChild 是「移动」，先从前一个父节点摘除、再从当前父节点末尾插入 */
	append(...kids) {
		for (const k of kids) {
			if (k.parent) k.parent.children = k.parent.children.filter((c) => c !== k);
			k.parent = this;
			this.children.push(k);
		}
		return this;
	}

	appendChild(k) {
		return this.append(k);
	}

	get parentElement() {
		return this.parent;
	}

	setAttribute(name, value) {
		this.attrs.set(name, value);
		return this;
	}

	getAttribute(name) {
		return this.attrs.get(name) ?? null;
	}

	addClass(c) {
		this.classes.add(c);
		return this;
	}

	toggleClass(c, on) {
		if (on) this.classes.add(c);
		else this.classes.delete(c);
		return this;
	}

	hasClass(c) {
		return this.classes.has(c);
	}

	remove() {
		if (this.parent) {
			this.parent.children = this.parent.children.filter((c) => c !== this);
			this.parent = null;
		}
		return this;
	}

	addEventListener(type, fn) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(fn);
	}

	/** 模拟点击：事件对象带 preventDefault / stopPropagation，便于断言「不冒泡」 */
	click() {
		const ev = {
			type: 'click',
			target: this,
			prevented: false,
			stopped: false,
			preventDefault() {
				this.prevented = true;
			},
			stopPropagation() {
				this.stopped = true;
			},
		};
		for (const fn of this.listeners.get('click') ?? []) fn(ev);
		return ev;
	}

	querySelector(selector) {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector) {
		const out = [];
		const walk = (node) => {
			for (const c of node.children) {
				if (matches(c, selector)) out.push(c);
				walk(c);
			}
		};
		walk(this);
		return out;
	}
}

globalThis.createEl = (tag, opts = {}) =>
	new MiniElement(tag, String(opts.cls ?? '').split(/\s+/).filter(Boolean));
globalThis.createDiv = (opts = {}) =>
	new MiniElement('div', String(opts.cls ?? '').split(/\s+/).filter(Boolean));
globalThis.window = { setTimeout: () => 0, clearTimeout: () => {} };

/* ------------------------------------------------------------------ */
/*  宿主桩：File Explorer 视图 + 命令表                                */
/* ------------------------------------------------------------------ */

function makeNavButton(icon, label, tag = 'div', cls = ['clickable-icon', 'nav-action-button']) {
	const el = new MiniElement(tag, [...cls]);
	el.setAttribute('aria-label', label);
	el.setAttribute('data-icon', icon);
	const svg = new MiniElement('svg', [`svg-icon`, `lucide-${icon}`], { 'data-lucide': icon });
	el.append(svg);
	return el;
}

/** 对齐 Obsidian 的 File Explorer 视图结构 */
function makeExplorerLeaf(natives) {
	const containerEl = new MiniElement('div', ['workspace-leaf-content']);
	const header = new MiniElement('div', ['nav-header']);
	const buttons = new MiniElement('div', ['nav-buttons-container']);
	for (const n of natives) buttons.append(makeNavButton(n.icon, n.label));
	header.append(buttons);
	containerEl.append(header, new MiniElement('div', ['nav-files-container']));
	return { view: { containerEl }, header, buttons };
}

/** 对齐 asar 的命令表：findCommand 纯查表；executeCommandById 找不到 / 回调抛错都返回 false */
function makeCommands(registry = {}) {
	return {
		commands: registry,
		findCommand(id) {
			return registry[id];
		},
		executeCommandById(id) {
			const cmd = registry[id];
			if (!cmd) return false;
			try {
				cmd.callback?.();
			} catch {
				return false;
			}
			return true;
		},
	};
}

function buildHarness(options = {}) {
	const natives = options.natives ?? [
		{ icon: 'pen-line', label: '新建笔记' },
		{ icon: 'folder-plus', label: '新建文件夹' },
	];
	const leaves = (options.leafCount ?? 1) === 0 ? [] : [makeExplorerLeaf(natives)];
	const layoutListeners = [];

	const settings = {
		customFileExplorerCommands: [],
		hiddenFileExplorerCommands: {},
		fileExplorerCommandOrder: [],
	};
	const registry = options.registry ?? {
		'hide-folders:toggle': { id: 'hide-folders:toggle', name: '隐藏文件夹', callback: () => {} },
		'workspace:switch': { id: 'workspace:switch', name: '工作区管理', callback: () => {} },
	};
	const executed = [];
	for (const [id, cmd] of Object.entries(registry)) {
		const original = cmd.callback;
		cmd.callback = () => {
			executed.push(id);
			original?.();
		};
	}

	const plugin = {
		manifest: { id: 'md-razor' },
		settings,
		app: {
			workspace: {
				getLeavesOfType: (type) => (type === 'file-explorer' ? leaves : []),
				on: (name, cb) => {
					if (name === 'layout-change') layoutListeners.push(cb);
					return {};
				},
				onLayoutReady: () => {},
			},
			commands: makeCommands(registry),
		},
		registerEvent() {},
		register() {},
		saveSettings: async () => {},
	};

	const manager = mod.registerFileExplorerButtons(plugin);
	const add = async (entry) => manager.addCustom(entry);
	return {
		plugin,
		manager,
		settings,
		leaves,
		executed,
		add,
		/** 模拟布局变化（核心重建 header / 新建叶子后触发） */
		fireLayoutChange: () => {
			for (const cb of layoutListeners) cb();
		},
	};
}

const CUSTOM_ATTR = 'data-mdrazor-nav-id';
const buttons = (leaf) => leaf.buttons.children;
const customButtons = (leaf) => buttons(leaf).filter((el) => el.hasClass('mdrazor-nav-button'));
const nativeButtons = (leaf) => buttons(leaf).filter((el) => !el.hasClass('mdrazor-nav-button'));

const notices = () => globalThis.__mdrazorNotices ?? [];
const tick = () => new Promise((r) => setTimeout(r, 0));

/* ------------------------------------------------------------------ */
/*  断言                                                              */
/* ------------------------------------------------------------------ */

let passed = 0;
const failures = [];
function check(label, cond) {
	if (cond) passed++;
	else {
		failures.push(label);
		console.log(`  ✗ ${label}`);
	}
}

/* ── ① 文件列表未打开：不抛错、为空 ── */
{
	console.log('① 文件列表未打开');
	let threw = false;
	let h;
	try {
		h = buildHarness({ leafCount: 0 });
		h.manager.refresh();
	} catch (e) {
		threw = true;
		console.log(e);
	}
	check('无文件列表视图时不抛错', !threw);
	check('列表为空', (h?.manager.getItems() ?? []).length === 0);
}

/* ── ② 注入位置与外观 ── */
{
	console.log('② 注入自定义按钮');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const leaf = h.leaves[0];

	check('按钮已注入这一排', customButtons(leaf).length === 1);
	const btn = customButtons(leaf)[0];
	check('排在原生按钮之后（末尾）', buttons(leaf)[buttons(leaf).length - 1] === btn);
	check('类名与原生一致（clickable-icon / nav-action-button）', btn.hasClass('clickable-icon') && btn.hasClass('nav-action-button'));
	check('aria-label = 自定义名称', btn.getAttribute('aria-label') === '隐藏文件夹');
	check('可键盘访问（role / tabindex）', btn.getAttribute('role') === 'button' && btn.getAttribute('tabindex') === '0');
	check('图标已渲染', btn.getAttribute('data-icon') === 'folder-minus');
	check('条目 ID 已标记', Boolean(btn.getAttribute(CUSTOM_ATTR)));
	check('原生按钮未被动过', nativeButtons(leaf).length === 2);

	const ev = btn.click();
	await tick();
	check('点击执行了对应命令', h.executed.includes('hide-folders:toggle'));
	check('点击阻止了默认行为与冒泡（不触发文件行点击）', ev.prevented && ev.stopped);
}

/* ── ③ 幂等：layout-change 不摘除重插 ── */
{
	console.log('③ 幂等（layout-change 重复同步）');
	const h = buildHarness();
	await h.add({ commandId: 'workspace:switch', name: '工作区管理', icon: 'layers' });
	const leaf = h.leaves[0];
	const before = customButtons(leaf)[0];

	for (let i = 0; i < 3; i++) h.fireLayoutChange();
	h.manager.refresh();

	check('按钮数量仍为 1（不重复注入）', customButtons(leaf).length === 1);
	check('按钮是同一个 DOM 对象（未被摘除重插）', customButtons(leaf)[0] === before);
	check('位置仍在末尾', buttons(leaf)[buttons(leaf).length - 1] === before);
}

/* ── ④ 隐藏 / 显示自定义命令 ── */
{
	console.log('④ 隐藏自定义命令');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const leaf = h.leaves[0];
	const cmd = h.manager.getCustomCommands()[0];
	const key = `navcustom:${cmd.id}`;

	await h.manager.setHidden(key, true);
	check('隐藏后按钮被摘掉', customButtons(leaf).length === 0);
	const item = h.manager.getItems().find((i) => i.key === key);
	check('仍出现在「隐藏命令」列表里', Boolean(item));
	check('列表项标记为已隐藏', item?.hidden === true);

	await h.manager.setHidden(key, false);
	check('恢复显示后按钮回来', customButtons(leaf).length === 1);
	check('列表项恢复为未隐藏', h.manager.getItems().find((i) => i.key === key)?.hidden === false);
}

/* ── ⑤ 隐藏原生按钮 ── */
{
	console.log('⑤ 隐藏原生按钮');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const leaf = h.leaves[0];
	const nativeKey = 'nav:pen-line:新建笔记';

	const item = h.manager.getItems().find((i) => i.key === nativeKey);
	check('原生按钮出现在可管理列表里', Boolean(item));
	check('原生按钮默认可见', item?.hidden === false);

	await h.manager.setHidden(nativeKey, true);
	const penBtn = nativeButtons(leaf).find((el) => el.getAttribute('aria-label') === '新建笔记');
	check('原生按钮打上 mdrazor-hidden', penBtn?.hasClass('mdrazor-hidden') === true);
	check('其他原生按钮不受影响', nativeButtons(leaf).filter((el) => el.hasClass('mdrazor-hidden')).length === 1);
	check('自定义按钮不受影响（不走隐藏判断）', customButtons(leaf).length === 1 && !customButtons(leaf)[0].hasClass('mdrazor-hidden'));

	await h.manager.setHidden(nativeKey, false);
	check('恢复后隐藏类被撤销', penBtn?.hasClass('mdrazor-hidden') === false);
}

/* ── ⑥ 排序 ── */
{
	console.log('⑥ 拖拽排序');
	const h = buildHarness();
	await h.add({ commandId: 'workspace:switch', name: '工作区管理', icon: 'layers' });
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const leaf = h.leaves[0];
	const custom = customButtons(leaf);
	check('两个自定义按钮按添加顺序排列', custom.length === 2 && custom[1].getAttribute('aria-label') === '隐藏文件夹');

	const labels = () => buttons(leaf).map((el) => el.getAttribute('aria-label'));
	// 把第二个自定义按钮拖到第一个原生按钮之前
	await h.manager.reorderSurfaceItem(
		`navcustom:${h.manager.getCustomCommands()[1].id}`,
		'nav:pen-line:新建笔记',
		false,
	);
	const after = labels();
	check('自定义按钮已排到原生按钮之前', after[0] === '隐藏文件夹' && after[1] === '新建笔记');
	check('另一个自定义按钮仍在最后', after[after.length - 1] === '工作区管理');

	// 顺序落盘后再同步一次不应再变动
	const snapshot = labels().join('|');
	h.fireLayoutChange();
	check('已落盘顺序在重同步后稳定', labels().join('|') === snapshot);
}

/* ── ⑦ 多个文件列表视图（popout） ── */
{
	console.log('⑦ 多个文件列表视图');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const second = makeExplorerLeaf([
		{ icon: 'pen-line', label: '新建笔记' },
		{ icon: 'folder-plus', label: '新建文件夹' },
	]);
	h.leaves.push(second);
	h.fireLayoutChange();

	check('新视图也注入了按钮', customButtons(second).length === 1);
	check('原视图仍只有一个', customButtons(h.leaves[0]).length === 1);
	const customs = h.manager.getItems().filter((i) => i.isCustom);
	const natives = h.manager.getItems().filter((i) => !i.isCustom);
	check('自定义条目在列表中不重复', customs.length === 1);
	check('原生条目跨视图去重（2 个）', natives.length === 2);

	// 隐藏状态对两个视图同时生效
	await h.manager.setHidden('nav:pen-line:新建笔记', true);
	check('隐藏对两个视图同时生效', [h.leaves[0], second].every((leaf) =>
		nativeButtons(leaf).some((el) => el.hasClass('mdrazor-hidden')),
	));
}

/* ── ⑧ 容器被核心重建 ── */
{
	console.log('⑧ 按钮栏被重建');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	const leaf = h.leaves[0];
	// 模拟核心重建 header：整排按钮换新
	leaf.buttons.children.length = 0;
	leaf.buttons.append(
		makeNavButton('pen-line', '新建笔记'),
		makeNavButton('folder-plus', '新建文件夹'),
	);
	check('重建后自定义按钮消失（夹具有效）', customButtons(leaf).length === 0);

	h.fireLayoutChange();
	check('layout-change 后重新补注入', customButtons(leaf).length === 1);
	check('补注入后仍在末尾', buttons(leaf)[buttons(leaf).length - 1] === customButtons(leaf)[0]);
}

/* ── ⑨ 命令已改名 / 卸载 ── */
{
	console.log('⑨ 命令缺失时的提示');
	globalThis.__mdrazorNotices = [];
	const h = buildHarness({ registry: {} });
	await h.add({ commandId: 'gone:cmd', name: '已卸载的命令', icon: 'ghost' });
	customButtons(h.leaves[0])[0].click();
	await tick();
	const messages = notices();
	check('给出「命令不存在」提示（不再静默失效）', messages.some((m) => m.includes('命令不存在')));
}

/* ── ⑩ 卸载清理 ── */
{
	console.log('⑩ 卸载清理');
	const h = buildHarness();
	await h.add({ commandId: 'hide-folders:toggle', name: '隐藏文件夹', icon: 'folder-minus' });
	await h.manager.setHidden('nav:pen-line:新建笔记', true);
	h.manager.destroy();
	const leaf = h.leaves[0];
	check('自定义按钮已摘除', customButtons(leaf).length === 0);
	check('隐藏类已撤销（原生按钮复原）', nativeButtons(leaf).every((el) => !el.hasClass('mdrazor-hidden')));
	check('原生按钮一个不少', nativeButtons(leaf).length === 2);
}

/* ------------------------------------------------------------------ */
/*  汇总                                                              */
/* ------------------------------------------------------------------ */

console.log('');
if (failures.length === 0) {
	console.log(`✅ verify:explorer-buttons 全部通过（${passed} 项断言）`);
	process.exit(0);
} else {
	console.log(`❌ verify:explorer-buttons 失败 ${failures.length} 项：`);
	for (const f of failures) console.log(`   - ${f}`);
	process.exit(1);
}
