/**
 * MDRazor — 垂直标签页布局离线回归
 *
 * 用法：`node scripts/verify-vertical-tabs.mjs`（或 `npm run verify:vertical-tabs`）
 *
 * 为什么需要它：标签组与拖拽排序全压在一个纯数据层上（vertical-tabs-data.ts），
 * 出错时都不会报错，只会「看起来怪」：
 *   1. **归一（normalizeLayout）** —— 组内只留仍打开、且未被前面组占用的路径；
 *      顶层只保留合法条目（打开的未分组标签页 / 存在的组），并补齐缺失的组与
 *      未分组标签页。若这里算错，已关闭的文件会像幽灵一样留在组里，或拖拽下标错位。
 *   2. **移动（moveTab / moveGroup）** —— 落点下标是「移动前」容器里的下标，同容器
 *      往后拖必须减一（移动前的列表含被拖项自身）。这是唯一一处 off-by-one，
 *      往前拖恰好正确、往后拖才暴露。
 *   3. **同级语义** —— 标签组与未分组标签页共用一条顶层顺序，标签页要能排到
 *      组的前后（组不是「容器」），组之间也要能互相排序。
 *
 * 模块只依赖 obsidian 的 TFile（instanceof 判定），打桩后即可在 Node 里跑。
 */

import esbuild from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const outfile = join(tmpdir(), 'mdrazor-vertical-tabs.cjs');

const stubPlugin = {
	name: 'stub-obsidian',
	setup(build) {
		build.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub-obs' }));
		build.onLoad({ filter: /.*/, namespace: 'stub-obs' }, () => ({
			contents: `
				export class TFile {}
				export class TFolder {}
			`,
			loader: 'js',
		}));
	},
};

await esbuild.build({
	entryPoints: [join(root, 'src/controller/tab-enhancer/vertical-tabs-data.ts')],
	outfile,
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node18',
	logLevel: 'warning',
	plugins: [stubPlugin],
});

const {
	normalizeLayout,
	moveTab,
	moveGroup,
	createGroup,
	suggestGroupColor,
	suggestGroupName,
	groupIdOfPath,
	VERTICAL_TAB_GROUP_COLORS,
} = await import(pathToFileURL(outfile).href);

const failures = [];
const check = (label, actual, expected) => {
	const a = JSON.stringify(actual);
	const e = JSON.stringify(expected);
	if (a === e) return;
	failures.push(`${label}\n    实际: ${a}\n    期望: ${e}`);
};

const groupOf = (group) => ({
	id: group.id,
	name: group.name,
	paths: [...group.paths],
	collapsed: group.collapsed === true,
	color: group.color ?? 'blue',
});

const layoutOf = (groups, entries) => ({
	groups: groups.map(groupOf),
	layout: entries.map((entry) => ({ ...entry })),
});

const tab = (path) => ({ type: 'tab', path });
const grp = (id) => ({ type: 'group', id });
const top = (index) => ({ kind: 'top', index });
const into = (groupId, index) => ({ kind: 'group', groupId, index });

/* ---- 1. 归一 ---- */

{
	const layout = layoutOf(
		[
			{ id: 'g1', name: 'G1', paths: ['d', 'x'] }, // x 已关闭
			{ id: 'g2', name: 'G2', paths: ['d', 'e'] }, // d 已在 g1
		],
		[tab('a'), tab('zz'), grp('g1'), grp('missing')], // zz 已关闭、missing 不存在
	);
	const changed = normalizeLayout(layout, new Set(['a', 'b', 'c', 'd', 'e']), [
		'a',
		'b',
		'c',
		'd',
		'e',
	]);
	check('归一：剔除关闭路径与跨组重复', [changed, layout.groups[0].paths, layout.groups[1].paths], [
		true,
		['d'],
		['e'],
	]);
	// 顶层：保留 a、g1；补 g2（定义表顺序）；再补未分组 b、c（标签栏顺序）
	check('归一：顶层补齐组与未分组标签页', layout.layout, [
		tab('a'),
		grp('g1'),
		grp('g2'),
		tab('b'),
		tab('c'),
	]);
	check(
		'归一：第二次调用不再改动',
		normalizeLayout(layout, new Set(['a', 'b', 'c', 'd', 'e']), ['a', 'b', 'c', 'd', 'e']),
		false,
	);
}

{
	// 顶层顺序是权威：组夹在标签页之间时不能被「重排到组后面」
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c'] }], [tab('a'), grp('g1'), tab('b')]);
	normalizeLayout(layout, new Set(['a', 'b', 'c']), ['a', 'b', 'c']);
	check('归一：保留「标签页-组-标签页」的交错顺序', layout.layout, [tab('a'), grp('g1'), tab('b')]);
}

/* ---- 2. 标签页拖拽 ---- */

{
	const layout = layoutOf([], [tab('a'), tab('b'), tab('c')]);
	moveTab(layout, 'a', top(2));
	check('顶层：往后拖减一', layout.layout, [tab('b'), tab('a'), tab('c')]);
}

{
	const layout = layoutOf([], [tab('a'), tab('b'), tab('c')]);
	moveTab(layout, 'c', top(0));
	check('顶层：往前拖不加不减', layout.layout, [tab('c'), tab('a'), tab('b')]);
}

{
	const layout = layoutOf([], [tab('a'), tab('b'), tab('c')]);
	moveTab(layout, 'a', top(3));
	check('顶层：拖到末尾', layout.layout, [tab('b'), tab('c'), tab('a')]);
}

{
	const layout = layoutOf([], [tab('a'), tab('b')]);
	moveTab(layout, 'a', top(0));
	check('顶层：拖到自己原位不动', layout.layout, [tab('a'), tab('b')]);
}

/* ---- 3. 组内外互拖 ---- */

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c', 'd'] }], [tab('a'), grp('g1'), tab('b')]);
	moveTab(layout, 'a', into('g1', 1));
	check('拖进组：顶层移除 + 组内插入', [layout.layout, layout.groups[0].paths], [
		[grp('g1'), tab('b')],
		['c', 'a', 'd'],
	]);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c', 'd'] }], [tab('a'), grp('g1'), tab('b')]);
	moveTab(layout, 'd', top(2));
	check('拖出组到组后（顶层下标 2）', [layout.layout, layout.groups[0].paths], [
		[tab('a'), grp('g1'), tab('d'), tab('b')],
		['c'],
	]);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c'] }], [tab('a'), grp('g1')]);
	moveTab(layout, 'a', top(2));
	check('未分组标签页排到组后面', layout.layout, [grp('g1'), tab('a')]);
}

{
	const layout = layoutOf(
		[
			{ id: 'g1', name: 'G1', paths: ['c', 'd'] },
			{ id: 'g2', name: 'G2', paths: ['e'] },
		],
		[grp('g1'), grp('g2')],
	);
	moveTab(layout, 'c', into('g2', 1));
	check('跨组移动', [layout.groups[0].paths, layout.groups[1].paths], [['d'], ['e', 'c']]);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c', 'd', 'e'] }], [grp('g1')]);
	moveTab(layout, 'd', into('g1', 3));
	check('组内：拖到末尾', layout.groups[0].paths, ['c', 'e', 'd']);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c', 'd', 'e'] }], [grp('g1')]);
	moveTab(layout, 'd', into('g1', 2));
	check('组内：拖到下一个兄弟之前等于不动', layout.groups[0].paths, ['c', 'd', 'e']);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c'] }], [tab('a')]);
	moveTab(layout, 'c', into('missing', 0));
	check('目标组不存在时退回顶层末尾', layout.layout, [tab('a'), tab('c')]);
}

/* ---- 4. 组与标签页同级：组排序 ---- */

{
	const layout = layoutOf(
		[
			{ id: 'g1', name: 'G1', paths: [] },
			{ id: 'g2', name: 'G2', paths: [] },
		],
		[tab('a'), grp('g1'), tab('b'), grp('g2')],
	);
	moveGroup(layout, 'g2', 0);
	check('组：拖到最前', layout.layout, [grp('g2'), tab('a'), grp('g1'), tab('b')]);
}

{
	const layout = layoutOf(
		[
			{ id: 'g1', name: 'G1', paths: [] },
			{ id: 'g2', name: 'G2', paths: [] },
		],
		[tab('a'), grp('g1'), tab('b'), grp('g2')],
	);
	moveGroup(layout, 'g1', 3);
	check('组：拖到标签页之间（往后拖减一）', layout.layout, [tab('a'), tab('b'), grp('g1'), grp('g2')]);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: [] }], [tab('a'), grp('g1')]);
	moveGroup(layout, 'g1', 1);
	check('组：拖到原位不动', layout.layout, [tab('a'), grp('g1')]);
}

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: [] }], [grp('g1'), tab('a'), tab('b')]);
	moveGroup(layout, 'g1', 3);
	check('组：从最前拖到末尾', layout.layout, [tab('a'), tab('b'), grp('g1')]);
}

/* ---- 5. 组与路径互查 ---- */

{
	const layout = layoutOf([{ id: 'g1', name: 'G1', paths: ['c'] }], [tab('a')]);
	check('groupIdOfPath：组内/未分组', [groupIdOfPath(layout, 'c'), groupIdOfPath(layout, 'a')], [
		'g1',
		null,
	]);
}

/* ---- 6. 组名与配色 ---- */

check('组名：空列表取 1', suggestGroupName([]), '标签组 1');
check(
	'组名：取最小未占用序号',
	suggestGroupName([
		{ id: 'a', name: '标签组 1', paths: [], collapsed: false, color: 'blue' },
		{ id: 'b', name: '标签组 3', paths: [], collapsed: false, color: 'blue' },
	]),
	'标签组 2',
);
check(
	'组名：英文前缀',
	suggestGroupName([{ id: 'a', name: 'Tab group 1', paths: [], collapsed: false, color: 'blue' }], 'Tab group'),
	'Tab group 2',
);

{
	const palette = [...VERTICAL_TAB_GROUP_COLORS];
	check('配色：调色板至少 8 色且唯一', [palette.length >= 8, new Set(palette).size === palette.length], [true, true]);
	check('配色：新建组默认取蓝', createGroup('x', []).color, 'blue');
	check('配色：可指定颜色', createGroup('x', [], 'teal').color, 'teal');
	check(
		'配色：新组取用得最少的颜色',
		suggestGroupColor([
			{ id: 'a', name: 'A', paths: [], collapsed: false, color: 'blue' },
			{ id: 'b', name: 'B', paths: [], collapsed: false, color: 'blue' },
			{ id: 'c', name: 'C', paths: [], collapsed: false, color: 'teal' },
		]),
		'green',
	);
	check('配色：空列表回落到第一种颜色', suggestGroupColor([]), palette[0]);
}

/* ---- 7. 组 ID 唯一 ---- */

{
	const ids = new Set();
	let duplicated = null;
	for (let i = 0; i < 300; i += 1) {
		const group = createGroup('x', []);
		if (ids.has(group.id)) duplicated = group.id;
		ids.add(group.id);
	}
	check('组 ID 不重复（300 次）', duplicated, null);
}

/* ---- 结果 ---- */

if (failures.length > 0) {
	console.error(`\n✗ ${failures.length} 项未通过：\n`);
	for (const failure of failures) console.error('  - ' + failure);
	process.exit(1);
}
console.log('✓ 垂直标签页布局回归全部通过（29 项断言）');
