import { StateEffect, StateField } from '@codemirror/state';
import type { MarkdownFileInfo } from 'obsidian';

if (typeof Node !== 'undefined') {
  Object.assign(window, {
    createEl<K extends keyof HTMLElementTagNameMap>(this: Window, tag: K): HTMLElementTagNameMap[K] {
      return this.document.createElement(tag);
    },
    createFragment(this: Window): DocumentFragment {
      return this.document.createDocumentFragment();
    },
  });
  Object.assign(Node.prototype, {
    instanceOf(this: Node, type: new () => unknown): boolean {
      if (this instanceof type) return true;
      const view = this.ownerDocument?.defaultView;
      const windowType: unknown = view && Reflect.get(view, type.name);
      return typeof windowType === 'function' && this instanceof windowType;
    },
  });
  Node.prototype.createEl = function (tag, options) {
    if (!this.ownerDocument) throw new Error('DOM helper requires an owner document.');
    const element = this.ownerDocument.createElement(tag);
    if (typeof options === 'string') element.className = options;
    else if (options) {
      if (options.cls) element.className = Array.isArray(options.cls) ? options.cls.join(' ') : options.cls;
      if (typeof options.text === 'string') element.textContent = options.text;
      else if (options.text) element.append(options.text);
      for (const [key, value] of Object.entries(options.attr ?? {})) {
        if (value !== null) element.setAttribute(key, String(value));
      }
    }
    this.appendChild(element);
    return element;
  };
  Node.prototype.createDiv = function (options) { return this.createEl('div', options); };
  Node.prototype.createSpan = function (options) { return this.createEl('span', options); };
  Node.prototype.createSvg = function (tag) {
    if (!this.ownerDocument) throw new Error('DOM helper requires an owner document.');
    const element = this.ownerDocument.createElementNS('http://www.w3.org/2000/svg', tag);
    this.appendChild(element);
    return element;
  };
}

export const setLivePreview = StateEffect.define<boolean>();
export const Platform = { isMobile: false };
export const editorInfoField = StateField.define<Pick<MarkdownFileInfo, 'editor'> | null>({
  create: () => null,
  update: (value) => value,
});
export const editorLivePreviewField = StateField.define<boolean>({
  create: () => true,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setLivePreview)) value = effect.value;
    }
    return value;
  },
});

export class Component {
  private readonly cleanups: (() => void)[] = [];

  load(): void {}

  addChild<T extends Component>(child: T): T {
    child.load();
    this.register(() => child.unload());
    return child;
  }

  register(cleanup: () => void): void {
    this.cleanups.push(cleanup);
  }

  unload(): void {
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup();
  }
}

export class MarkdownRenderChild extends Component {
  readonly containerEl: HTMLElement;

  constructor(containerEl: HTMLElement) {
    super();
    this.containerEl = containerEl;
  }
}

export class MarkdownRenderer {
  static render(): Promise<void> {
    return Promise.resolve();
  }
}

export function setIcon(element: HTMLElement, icon: string): void {
  const svg = element.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('svg-icon');
  svg.setAttribute('data-icon', icon);
  element.replaceChildren(svg);
}

export function setTooltip(element: HTMLElement, tooltip: string): void {
  element.setAttribute('aria-label', tooltip);
}

class MenuItem {
  title = '';
  label: DocumentFragment | undefined;
  disabled = false;
  isLabel = false;
  checked = false;
  click?: () => void;

  setTitle(title: string | DocumentFragment): this {
    this.title = typeof title === 'string' ? title : title.textContent ?? '';
    this.label = typeof title === 'string' ? undefined : title;
    return this;
  }
  setDisabled(disabled: boolean): this { this.disabled = disabled; return this; }
  setIsLabel(isLabel: boolean): this { this.isLabel = isLabel; return this; }
  setChecked(checked: boolean): this { this.checked = checked; return this; }
  setIcon(): this { return this; }
  onClick(click: () => void): this { this.click = click; return this; }
}

export class Menu {
  static active: Menu | undefined;
  readonly items: MenuItem[] = [];
  readonly separatorPositions: number[] = [];
  position: { x: number; y: number; width?: number; left?: boolean; overlap?: boolean } | undefined;
  private didHide?: () => void;

  setUseNativeMenu(): this { return this; }
  addItem(build: (item: MenuItem) => void): this {
    const item = new MenuItem();
    build(item);
    this.items.push(item);
    return this;
  }
  addSeparator(): this { this.separatorPositions.push(this.items.length); return this; }
  onHide(callback: () => void): void { this.didHide = callback; }
  showAtPosition(position: Menu['position']): this {
    this.position = position;
    Menu.active = this;
    return this;
  }
  hide(): this {
    if (Menu.active === this) Menu.active = undefined;
    this.didHide?.();
    return this;
  }
  choose(title: string): void {
    const item = this.items.find((candidate) => candidate.title === title);
    if (!item || item.disabled || !item.click) throw new Error(`Unavailable menu item: ${title}`);
    this.hide();
    item.click();
  }
}

export async function loadPrism(): Promise<{ highlightElement(element: HTMLElement): void }> {
  return {
    highlightElement(element) {
      if (/\blanguage-(text|txt|plaintext)\b/.test(element.className)) return;
      const token = element.ownerDocument.createElement('span');
      token.className = 'token string';
      token.textContent = element.textContent;
      element.replaceChildren(token);
    },
  };
}

export class App {}
export class MarkdownView {}
export class Plugin {}
export class TFile {}

export class Modal {
  static active: Modal | undefined;
  readonly modalEl = document.createElement('div');
  readonly titleEl = this.modalEl.createDiv();
  readonly contentEl = this.modalEl.createDiv();

  setTitle(title: string): this { this.titleEl.textContent = title; return this; }

  open(): void {
    Modal.active = this;
    document.body.append(this.modalEl);
    this.onOpen();
  }

  close(): void {
    if (Modal.active === this) Modal.active = undefined;
    this.modalEl.remove();
    this.onClose();
  }

  onOpen(): void {}
  onClose(): void {}
}

export function requireApiVersion(): boolean {
  return true;
}

export class Notice {
  static messages: string[] = [];

  constructor(message: string) {
    Notice.messages.push(message);
  }
}

export class PluginSettingTab {
  readonly containerEl: HTMLElement;
  // Obsidian's undocumented reference to its settings modal can shadow subclass methods.
  readonly setting = {};

  constructor() {
    this.containerEl = document.createElement('div');
    this.containerEl.empty = () => { this.containerEl.replaceChildren(); };
  }

  update(): void {}
  hide(): void {}
}

export class SettingGroup {
  readonly listEl: HTMLElement;

  constructor(parent: HTMLElement) {
    this.listEl = parent;
  }
}

class TextControl {
  readonly inputEl: HTMLInputElement;

  constructor(parent: HTMLElement, type = 'text') {
    this.inputEl = document.createElement('input');
    this.inputEl.type = type;
    parent.append(this.inputEl);
  }

  setValue(value: string): this { this.inputEl.value = value; return this; }
  getValue(): string { return this.inputEl.value; }
  onChange(callback: (value: string) => unknown): this {
    this.inputEl.addEventListener('input', () => { void callback(this.inputEl.value); });
    return this;
  }
}

class TextAreaControl {
  readonly inputEl: HTMLTextAreaElement;

  constructor(parent: HTMLElement) {
    this.inputEl = document.createElement('textarea');
    parent.append(this.inputEl);
  }

  setValue(value: string): this { this.inputEl.value = value; return this; }
  getValue(): string { return this.inputEl.value; }
}

class ToggleControl {
  readonly toggleEl: HTMLInputElement;

  constructor(parent: HTMLElement) {
    this.toggleEl = document.createElement('input');
    this.toggleEl.type = 'checkbox';
    parent.append(this.toggleEl);
  }

  setValue(value: boolean): this { this.toggleEl.checked = value; return this; }
  onChange(callback: (value: boolean) => unknown): this {
    this.toggleEl.addEventListener('change', () => { void callback(this.toggleEl.checked); });
    return this;
  }
}

export class ToggleComponent extends ToggleControl {
  getValue(): boolean { return this.toggleEl.checked; }
  onClick(): void { this.toggleEl.click(); }
}

class DropdownControl {
  private readonly selectEl: HTMLSelectElement;

  constructor(parent: HTMLElement) {
    this.selectEl = document.createElement('select');
    parent.append(this.selectEl);
  }

  addOptions(options: Record<string, string>): this {
    for (const [value, name] of Object.entries(options)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = name;
      this.selectEl.append(option);
    }
    return this;
  }

  setValue(value: string): this { this.selectEl.value = value; return this; }
  onChange(callback: (value: string) => unknown): this {
    this.selectEl.addEventListener('change', () => { void callback(this.selectEl.value); });
    return this;
  }
}

class SliderControl {
  readonly sliderEl: HTMLInputElement;

  constructor(parent: HTMLElement) {
    this.sliderEl = document.createElement('input');
    this.sliderEl.type = 'range';
    parent.append(this.sliderEl);
  }

  setLimits(min: number, max: number, step: number): this {
    this.sliderEl.min = String(min);
    this.sliderEl.max = String(max);
    this.sliderEl.step = String(step);
    return this;
  }

  setValue(value: number): this { this.sliderEl.value = String(value); return this; }
  setDisplayFormat(): this { return this; }
  setDynamicTooltip(): this { return this; }
  onChange(callback: (value: number) => unknown): this {
    this.sliderEl.addEventListener('change', () => { void callback(Number(this.sliderEl.value)); });
    return this;
  }
}

class ExtraButtonControl {
  readonly extraSettingsEl: HTMLButtonElement;

  constructor(parent: HTMLElement) {
    this.extraSettingsEl = document.createElement('button');
    this.extraSettingsEl.type = 'button';
    this.extraSettingsEl.className = 'clickable-icon extra-setting-button';
    parent.append(this.extraSettingsEl);
  }

  setIcon(icon: string): this { setIcon(this.extraSettingsEl, icon); return this; }
  setTooltip(tooltip: string): this {
    this.extraSettingsEl.title = tooltip;
    this.extraSettingsEl.setAttribute('aria-label', tooltip);
    return this;
  }
  onClick(callback: () => unknown): this {
    this.extraSettingsEl.addEventListener('click', () => { void callback(); });
    return this;
  }
}

class ButtonControl {
  readonly buttonEl: HTMLButtonElement;

  constructor(parent: HTMLElement) {
    this.buttonEl = document.createElement('button');
    this.buttonEl.type = 'button';
    parent.append(this.buttonEl);
  }

  setButtonText(text: string): this { this.buttonEl.textContent = text; return this; }
  onClick(callback: () => unknown): this {
    this.buttonEl.addEventListener('click', () => { void callback(); });
    return this;
  }
}

export class Setting {
  readonly settingEl: HTMLElement;
  readonly nameEl: HTMLElement;
  readonly descEl: HTMLElement;
  readonly controlEl: HTMLElement;

  constructor(parent: HTMLElement) {
    this.settingEl = document.createElement('div');
    this.settingEl.className = 'setting-item';
    const info = document.createElement('div');
    info.className = 'setting-item-info';
    this.nameEl = document.createElement('div');
    this.nameEl.className = 'setting-item-name';
    this.descEl = document.createElement('div');
    this.descEl.className = 'setting-item-description';
    info.append(this.nameEl, this.descEl);
    this.controlEl = document.createElement('div');
    this.controlEl.className = 'setting-item-control';
    this.settingEl.append(info, this.controlEl);
    parent.append(this.settingEl);
  }

  setName(name: string): this { this.nameEl.textContent = name; return this; }
  setDesc(description: string | DocumentFragment): this { this.descEl.replaceChildren(description); return this; }
  setHeading(): this { this.settingEl.classList.add('setting-item-heading'); return this; }
  setDisabled(disabled: boolean): this {
    this.settingEl.classList.toggle('is-disabled', disabled);
    for (const control of this.controlEl.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement
    >('input, select, textarea, button')) control.disabled = disabled;
    return this;
  }
  addButton(callback: (control: ButtonControl) => void): this {
    callback(new ButtonControl(this.controlEl));
    return this;
  }
  addToggle(callback: (control: ToggleControl) => void): this {
    callback(new ToggleControl(this.controlEl));
    return this;
  }
  addDropdown(callback: (control: DropdownControl) => void): this {
    callback(new DropdownControl(this.controlEl));
    return this;
  }
  addText(callback: (control: TextControl) => void): this {
    callback(new TextControl(this.controlEl));
    return this;
  }
  addTextArea(callback: (control: TextAreaControl) => void): this {
    callback(new TextAreaControl(this.controlEl));
    return this;
  }
  addColorPicker(callback: (control: TextControl) => void): this {
    callback(new TextControl(this.controlEl, 'color'));
    return this;
  }
  addSlider(callback: (control: SliderControl) => void): this {
    callback(new SliderControl(this.controlEl));
    return this;
  }
  addExtraButton(callback: (control: ExtraButtonControl) => void): this {
    callback(new ExtraButtonControl(this.controlEl));
    return this;
  }
}
