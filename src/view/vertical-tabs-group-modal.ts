/**
 * MDRazor — 标签组编辑弹窗（名称 + 配色）
 *
 * 仿 Edge 标签组：标题胶囊可改名、可换色。这里只收集结果，落盘与重建由视图负责。
 */

import { Modal, Setting, type App } from 'obsidian';
import { tr } from '../i18n';
import {
	VERTICAL_TAB_GROUP_COLORS,
	type VerticalTabGroupColor,
} from '../controller/tab-enhancer/vertical-tabs-data';

/** 各配色键的本地化名称（色块 aria-label 用） */
const COLOR_LABELS: Record<VerticalTabGroupColor, [string, string]> = {
	blue: ['蓝', 'Blue'],
	teal: ['青', 'Teal'],
	green: ['绿', 'Green'],
	yellow: ['黄', 'Yellow'],
	orange: ['橙', 'Orange'],
	red: ['红', 'Red'],
	pink: ['粉', 'Pink'],
	purple: ['紫', 'Purple'],
	grey: ['灰', 'Grey'],
};

export interface VerticalTabGroupEditResult {
	name: string;
	color: VerticalTabGroupColor;
}

export class VerticalTabGroupEditModal extends Modal {
	private value: string;
	private color: VerticalTabGroupColor;

	constructor(
		app: App,
		group: { name: string; color: VerticalTabGroupColor },
		private readonly onSubmit: (result: VerticalTabGroupEditResult) => void,
	) {
		super(app);
		this.value = group.name;
		this.color = group.color;
	}

	onOpen(): void {
		this.titleEl.setText(tr('标签组', 'Tab group'));

		new Setting(this.contentEl)
			.setName(tr('名称', 'Name'))
			.addText((text) => {
				text.setValue(this.value).onChange((value) => {
					this.value = value;
				});
				text.inputEl.addEventListener('keydown', (event: KeyboardEvent) => {
					if (event.key !== 'Enter') return;
					event.preventDefault();
					this.submit();
				});
				text.inputEl.select();
			});

		const colorSetting = new Setting(this.contentEl).setName(tr('颜色', 'Color'));
		const picker = colorSetting.controlEl.createDiv({ cls: 'mdr-vt-color-picker' });
		const swatches = new Map<VerticalTabGroupColor, HTMLElement>();
		for (const color of VERTICAL_TAB_GROUP_COLORS) {
			const label = COLOR_LABELS[color];
			const swatch = picker.createDiv({
				cls: 'mdr-vt-color-swatch',
				attr: { 'data-color': color, 'aria-label': tr(label[0], label[1]) },
			});
			swatch.toggleClass('is-selected', color === this.color);
			swatch.addEventListener('click', () => {
				this.color = color;
				for (const [key, el] of swatches) el.toggleClass('is-selected', key === color);
			});
			swatches.set(color, swatch);
		}

		new Setting(this.contentEl)
			.addButton((button) =>
				button
					.setButtonText(tr('确定', 'OK'))
					.setCta()
					.onClick(() => this.submit()),
			)
			.addButton((button) =>
				button.setButtonText(tr('取消', 'Cancel')).onClick(() => this.close()),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private submit(): void {
		const name = this.value.trim();
		this.close();
		if (name) this.onSubmit({ name, color: this.color });
	}
}
