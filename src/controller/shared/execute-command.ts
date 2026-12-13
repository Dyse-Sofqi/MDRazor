/**
 * MDRazor — 全局命令表的读取与执行（功能区 / 状态栏 / 右键菜单 / 文件列表共用）
 *
 * Obsidian 的 `app.commands` 未进公开 typings，但社区插件普遍依赖它：
 *   - `commands.commands`：全部已注册命令（原生 + 插件）的 id → 元数据表；
 *   - `executeCommandById(id)`：执行命令；
 *   - `findCommand(id)`：纯 id 查表。
 *
 * 为什么不能只看 `executeCommandById` 的返回值：它对「命令不存在」与
 * 「回调抛错」**都**返回 false（asar 实证：findCommand 是 `this.commands[id]`，
 * 而 executeCommand 内部 catch 掉回调异常后返回 false）。两者混为一谈的话，
 * 「命令被改名 / 插件被卸载」会表现为**永久静默失效**。故先判定存在性，
 * 再区分「命令不存在」与「执行失败」两种提示。
 */

import { Notice, type App } from 'obsidian';
import { tr } from '../../i18n';

/** 全局命令表里的单条命令元数据 */
export interface AppCommandInfo {
	id: string;
	name: string;
	icon?: string;
}

/** `app.commands` 的内部结构（Obsidian 未公开） */
export interface CommandsInternal {
	commands?: Record<string, AppCommandInfo>;
	executeCommandById?: (id: string) => unknown;
	findCommand?: (id: string) => unknown;
}

/** 取全局命令表内部对象（低版本 / 未来改结构时返回 undefined） */
export function getCommandsInternal(app: App): CommandsInternal | undefined {
	return (app as unknown as { commands?: CommandsInternal }).commands;
}

/** 当前 Obsidian 已注册的全部命令（含原生与插件命令），按名称排序 */
export function listAppCommands(app: App): AppCommandInfo[] {
	const commands = getCommandsInternal(app);
	if (!commands?.commands) return [];
	return Object.values(commands.commands)
		.filter((c): c is AppCommandInfo => Boolean(c?.id && c?.name))
		.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/**
 * 执行一条命令，失败时给出可区分的提示。
 *
 * 三种结果：命令不存在（改名 / 插件卸载）、执行返回 false（回调抛错）、
 * 调用本身抛错 —— 后两者统一提示「执行命令失败」。
 */
export async function runCommand(app: App, commandId: string): Promise<void> {
	const commands = getCommandsInternal(app);
	if (!commands?.executeCommandById) {
		new Notice(
			tr('无法执行命令：当前 Obsidian 版本不支持', 'Unable to execute command in this Obsidian version'),
		);
		return;
	}
	if (typeof commands.findCommand === 'function' && !commands.findCommand(commandId)) {
		console.error('MDRazor: command not found', commandId);
		new Notice(
			tr('命令不存在（可能来自已改名或卸载的插件）：', 'Command not found (renamed or removed plugin?): ') +
				commandId,
		);
		return;
	}
	try {
		const executed = await commands.executeCommandById(commandId);
		if (executed === false) {
			console.error('MDRazor: command failed to run', commandId);
			new Notice(tr('执行命令失败', 'Failed to execute command'));
		}
	} catch (e) {
		console.error('MDRazor: failed to execute command', commandId, e);
		new Notice(tr('执行命令失败', 'Failed to execute command'));
	}
}
