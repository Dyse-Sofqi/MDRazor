/**
 * MDRazor — 上下键折叠导航「同级回跳条件」离线回归
 *
 * 用法：`node scripts/verify-fold-navigation.mjs`
 * （或 `npm run verify:fold-navigation`）
 *
 * issue #29：未折叠的嵌套列表按 ↑ 时，上一行所属项缩进更深就会直接跳到
 * 上一个同级项，跳过可见子项。同级回跳只应在目标行确实被列表/标题折叠
 * 挡住时生效；未折叠必须交还原生逐行移动。
 */

import esbuild from 'esbuild';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outfile = join(root, 'node_modules/.cache/mdrazor-fold-navigation.cjs');
const require = createRequire(pathToFileURL(join(root, 'package.json')));
const { EditorState } = require('@codemirror/state');
const { foldEffect, foldState, foldedRanges } = require('@codemirror/language');

await esbuild.build({
	stdin: {
		contents: `
			export { createFoldNavigationExtension } from './src/controller/list-enhancer/fold-navigation';
			export { listEnhancerConfig } from './src/model/shared';
		`,
		resolveDir: root,
		sourcefile: 'mdrazor-fold-navigation-test-entry.ts',
		loader: 'ts',
	},
	outfile,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	logLevel: 'warning',
	external: ['@codemirror/*', '@lezer/*'],
});

const { createFoldNavigationExtension, listEnhancerConfig } = await import(pathToFileURL(outfile).href);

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

function pressArrowUp({ doc, anchor, folds = [] }) {
	let state = EditorState.create({ doc, selection: { anchor }, extensions: [foldState] });
	for (const range of folds) {
		state = state.update({ effects: foldEffect.of(range) }).state;
	}
	let keydownHandler;
	const dispatches = [];
	const view = {
		state,
		dom: {
			addEventListener(type, handler) {
				if (type === 'keydown') keydownHandler = handler;
			},
			removeEventListener() {},
		},
		dispatch(spec) {
			dispatches.push({ effectCount: spec.effects?.length ?? 0 });
			state = state.update(spec).state;
			this.state = state;
		},
	};
	const [extension] = createFoldNavigationExtension();
	const pluginValue = extension.create(view);
	let prevented = false;
	keydownHandler({
		key: 'ArrowUp',
		shiftKey: false,
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		preventDefault() { prevented = true; },
		stopImmediatePropagation() {},
	});
	pluginValue.destroy();
	let foldCount = 0;
	foldedRanges(state).between(0, state.doc.length, () => { foldCount += 1; });
	return {
		line: state.doc.lineAt(state.selection.main.head).text,
		head: state.selection.main.head,
		dispatches: dispatches.length,
		unfoldEffects: dispatches.reduce((count, spec) => count + spec.effectCount, 0),
		prevented,
		foldCount,
	};
}

listEnhancerConfig.arrowKeyEnterFolded = true;
const doc = '- 父项1\n  - 子项1\n  - 子项2\n- 父项2';
const parent2Anchor = doc.lastIndexOf('父项2') + 1;

console.log('① 未折叠列表：上键进入上一条可见子项');
const unfolded = pressArrowUp({ doc, anchor: parent2Anchor });
check('不存在折叠范围', unfolded.foldCount, 0);
check('拦截原生上键', unfolded.prevented, true);
check('派发逐行移动事务', unfolded.dispatches, 1);
check('不产生展开效果', unfolded.unfoldEffects, 0);
check('进入上一个子项', unfolded.line, '  - 子项2');

console.log('\n② 非列表目标：交还原生行为');
const paragraphDoc = '段落\n- 列表';
const paragraph = pressArrowUp({
	doc: paragraphDoc,
	anchor: paragraphDoc.indexOf('列表') + 1,
});
check('不拦截原生上键', paragraph.prevented, false);
check('不派发事务', paragraph.dispatches, 0);

console.log('\n③ 父项折叠：保留既有同级回跳行为');
const parent1Fold = {
	from: doc.indexOf('\n'),
	to: doc.indexOf('\n- 父项2'),
};
const folded = pressArrowUp({ doc, anchor: parent2Anchor, folds: [parent1Fold] });
check('折叠范围已展开', folded.foldCount, 0);
check('拦截原生上键', folded.prevented, true);
check('跳到上一个同级项', folded.line, '- 父项1');
check('展开目标折叠', folded.unfoldEffects, 1);

console.log('\n④ 开关关闭：不拦截上键');
listEnhancerConfig.arrowKeyEnterFolded = false;
const disabled = pressArrowUp({ doc, anchor: parent2Anchor, folds: [parent1Fold] });
check('不拦截原生上键', disabled.prevented, false);
check('不派发事务', disabled.dispatches, 0);

if (failures.length > 0) {
	console.log(`\n结果：FAIL（${failures.length} 条）`);
	process.exitCode = 1;
} else {
	console.log('\n结果：PASS');
}
