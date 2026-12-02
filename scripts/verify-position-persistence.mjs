/**
 * MDRazor — 位置持久化「整档加载判定」离线回归
 *
 * 用法：`node scripts/verify-position-persistence.mjs`
 * （或 `npm run verify:position-persistence`）
 *
 * 锁死两条边界：
 *   1. 空文档中的普通用户输入不能被误判为整档加载，否则缓存位置会把
 *      刚输入的光标拉回原处（issue #29，空文件输入 `/` 时光标前跳）；
 *   2. 真正的非用户整档替换仍必须被识别，保证首次打开 / 切换文件时
 *      能恢复缓存位置。
 */

import esbuild from 'esbuild';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outfile = join(root, 'node_modules/.cache/mdrazor-position-persistence.cjs');
const require = createRequire(pathToFileURL(join(root, 'package.json')));
const { EditorState, Transaction } = require('@codemirror/state');

// position-persistence.ts 只在注册生命周期使用 Obsidian API；离线测试用桩替代，
// 其余 CM6 ViewPlugin 与恢复逻辑均运行真实源码。
const obsidianMock = {
	name: 'mock-obsidian',
	setup(build) {
		build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'mock-obsidian' }));
		build.onLoad({ filter: /.*/, namespace: 'mock-obsidian' }, () => ({
			contents: `
				export class MarkdownView {}
				export class TFile {}
				export class TFolder {}
				globalThis.__mdrazorPositionTest = { MarkdownView, TFile, TFolder };
			`,
		}));
	},
};

await esbuild.build({
	entryPoints: [join(root, 'src/controller/tab-enhancer/position-persistence.ts')],
	outfile,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	logLevel: 'warning',
	external: ['@codemirror/*', '@lezer/*'],
	plugins: [obsidianMock],
});

const { isFullDocReplace, registerPositionPersistence } = await import(pathToFileURL(outfile).href);

const failures = [];
const check = (label, actual, expected) => {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	if (a === e) {
		console.log(`  PASS  ${label}`);
	} else {
		console.log(`  FAIL  ${label}\n        期望 ${e}\n        实得 ${a}`);
		failures.push(label);
	}
};

function makeUpdate({ doc, changes, userEvent }) {
	const startState = EditorState.create({ doc });
	const transaction = startState.update({
		changes,
		...(userEvent ? { annotations: Transaction.userEvent.of(userEvent) } : {}),
	});
	return {
		startState,
		changes: transaction.changes,
		transactions: [transaction],
	};
}

console.log('① 整档加载判定：用户编辑不恢复位置');
check('空文档输入 /（input.type）→ 非整档加载', isFullDocReplace(makeUpdate({
	doc: '',
	changes: { from: 0, insert: '/' },
	userEvent: 'input.type',
})), false);
check('空文档粘贴（input.paste）→ 非整档加载', isFullDocReplace(makeUpdate({
	doc: '',
	changes: { from: 0, insert: '粘贴内容' },
	userEvent: 'input.paste',
})), false);
check('非空文档替换全文（input.type）→ 非整档加载', isFullDocReplace(makeUpdate({
	doc: 'abc',
	changes: { from: 0, to: 3, insert: 'x' },
	userEvent: 'input.type',
})), false);
check('非空文档删除全文（delete）→ 非整档加载', isFullDocReplace(makeUpdate({
	doc: 'abc',
	changes: { from: 0, to: 3, insert: '' },
	userEvent: 'delete',
})), false);
check('撤销 / 重做 → 非整档加载', isFullDocReplace(makeUpdate({
	doc: 'abc',
	changes: { from: 0, to: 3, insert: 'x' },
	userEvent: 'undo',
})), false);

console.log('\n② 整档加载判定：真实文档加载仍恢复位置');
check('空文档非用户加载 → 整档加载', isFullDocReplace(makeUpdate({
	doc: '',
	changes: { from: 0, insert: '文件内容' },
})), true);
check('非空文档非用户全文替换 → 整档加载', isFullDocReplace(makeUpdate({
	doc: 'abc',
	changes: { from: 0, to: 3, insert: '新文件内容' },
})), true);
check('普通局部编辑 → 非整档加载', isFullDocReplace(makeUpdate({
	doc: 'abc',
	changes: { from: 1, to: 2, insert: 'X' },
})), false);

console.log('\n③ 实际 ViewPlugin：空文件首个用户输入不派发光标恢复');
const rafQueue = [];
const win = {
	setTimeout,
	clearTimeout,
	requestAnimationFrame(callback) {
		rafQueue.push(callback);
		return rafQueue.length;
	},
};
globalThis.window = win;

const dom = { ownerDocument: { defaultView: win } };
const scrollDOM = {
	scrollTop: 0,
	scrollLeft: 0,
	addEventListener() {},
	removeEventListener() {},
};
const mdView = new globalThis.__mdrazorPositionTest.MarkdownView();
mdView.file = { path: '未命名.md' };
mdView.contentEl = { contains: (node) => node === dom };
mdView.containerEl = { contains: (node) => node === dom };
const cachedFile = new globalThis.__mdrazorPositionTest.TFile();
cachedFile.path = '未命名.md';

const adapter = {
	async exists(path) {
		return path === '.obsidian/md-razor-position-cache.json';
	},
	async read() {
		return JSON.stringify({
			'未命名.md': {
				cursor: { line: 0, ch: 0 },
				scrollTop: 0,
				scrollLeft: 0,
				updated: Date.now(),
			},
		});
	},
	async write() {},
};

let positionExtension;
let unregister;
const plugin = {
	app: {
		vault: {
			adapter,
			configDir: '.obsidian',
			getFiles: () => [cachedFile],
			getAbstractFileByPath: () => cachedFile,
			on() {},
		},
		workspace: { getLeavesOfType: () => [{ view: mdView }] },
	},
	manifest: { id: 'md-razor', dir: '.obsidian/plugins/MDRazor' },
	registerEditorExtension(extension) {
		positionExtension = extension;
	},
	registerEvent() {},
	register(callback) {
		unregister = callback;
	},
};
await registerPositionPersistence(plugin, () => true);

// 首次打开且用户尚未交互时，构造时排程的首帧仍应恢复缓存位置。
let loadState = EditorState.create({ doc: '已加载', selection: { anchor: 3 } });
const loadDispatches = [];
const loadView = {
	state: loadState,
	dom,
	scrollDOM,
	dispatch(spec) {
		loadDispatches.push(spec);
		loadState = loadState.update(spec).state;
		this.state = loadState;
	},
};
const loadPlugin = positionExtension.create(loadView);
for (const callback of rafQueue.splice(0)) callback();
await Promise.resolve();
await Promise.resolve();
check('无用户交互时首帧仍恢复', loadDispatches.length, 1);
check('首帧恢复到缓存光标', loadState.selection.main.head, 0);
loadPlugin.destroy();
rafQueue.length = 0;

let state = EditorState.create({ doc: '', selection: { anchor: 0 } });
const dispatches = [];
const view = {
	state,
	dom,
	scrollDOM,
	dispatch(spec) {
		dispatches.push(spec);
		state = state.update(spec).state;
		this.state = state;
	},
};
const positionPlugin = positionExtension.create(view);
const transaction = state.update({
	changes: { from: 0, insert: '/' },
	selection: { anchor: 1 },
	annotations: Transaction.userEvent.of('input.type'),
});
state = transaction.state;
view.state = state;
positionPlugin.update({
	state,
	startState: EditorState.create({ doc: '', selection: { anchor: 0 } }),
	view,
	docChanged: true,
	selectionSet: true,
	transactions: [transaction],
	changes: transaction.changes,
});
await Promise.resolve();
await Promise.resolve();
// 模拟构造时排程的首帧恢复：用户已经输入过，首帧不能再把光标拉回缓存位置。
for (const callback of rafQueue.splice(0)) callback();
await Promise.resolve();
await Promise.resolve();
check('输入后光标仍在 / 后', state.selection.main.head, 1);
check('未派发缓存位置恢复事务', dispatches.length, 0);
positionPlugin.destroy();
unregister?.();

if (failures.length > 0) {
	console.log(`\n结果：FAIL（${failures.length} 条）`);
	process.exitCode = 1;
} else {
	console.log('\n结果：PASS');
}
