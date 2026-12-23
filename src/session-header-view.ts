import { Component, setIcon, setTooltip, type Menu } from 'obsidian';
import { formatCommandPrompt } from './commands';
import { createEl, createFragment } from './dom';
import { adjustSessionTextColor, type SessionHeader } from './session-header';
import { sessionHeaderBackgroundCss, type ColorMode, type SessionHeaderSettings, type SessionHeaderStyleSettings } from './settings';

export type RenderSessionMarkdown = (markdown: string, element: HTMLElement, path: string, component: Component) => Promise<void>;

const connectionFields = [
  ['user', 'User', 'user', 'user'], ['host', 'Host', 'server', 'host'], ['directory', 'Directory', 'folder', 'cwd'],
] as const;
const annotationStyles: Record<SessionHeader['annotations'][number]['type'], [string, string]> = {
  note: ['pencil', 'blue'], abstract: ['clipboard-list', 'cyan'], info: ['info', 'blue'],
  todo: ['check-circle-2', 'blue'], tip: ['flame', 'cyan'], success: ['check', 'green'],
  question: ['help-circle', 'orange'], warning: ['alert-triangle', 'orange'], failure: ['x', 'red'],
  danger: ['zap', 'red'], bug: ['bug', 'red'], example: ['list', 'purple'], quote: ['quote', 'gray'],
};
const annotationTones = new Set(Object.values(annotationStyles).map(([, tone]) => tone));

export interface SessionHeaderPresentation {
  content: SessionHeader;
  settings: SessionHeaderSettings;
  mode: ColorMode;
  folded: boolean;
  descriptionRenderer?: { render: RenderSessionMarkdown; path: string };
}

export class SessionHeaderView {
  private readonly root: HTMLDivElement;
  private readonly contentEl: HTMLDivElement;
  private readonly title: HTMLSpanElement;
  private readonly count: HTMLButtonElement;
  private readonly details: HTMLSpanElement;
  private readonly extras: HTMLSpanElement;
  private readonly description: HTMLDivElement;
  private readonly annotations: HTMLUListElement;
  private component?: Component;
  private content?: SessionHeader;
  private settings?: SessionHeaderSettings;
  private textColorMode?: SessionHeaderStyleSettings['textColorMode'];
  private descriptionPath?: string;
  private inMenu = false;
  private canvas?: CanvasRenderingContext2D | null;

  constructor(root: HTMLDivElement, terminalIcon: HTMLSpanElement, toggleFold: () => void) {
    this.root = root;
    this.contentEl = root.createDiv({ cls: 'motto-session-note-content' });
    const summary = this.contentEl.createDiv({ cls: 'motto-session-note-summary' });
    summary.append(terminalIcon);
    this.count = summary.createEl('button', { attr: { type: 'button' }, cls: 'motto-session-count' });
    this.count.addEventListener('click', toggleFold);
    this.details = summary.createSpan({ cls: 'motto-session-note-details' });
    this.title = this.contentEl.createSpan({ cls: 'motto-session-note-title' });
    this.description = this.contentEl.createDiv({ cls: 'motto-session-note-description' });
    this.annotations = this.contentEl.createEl('ul', { cls: 'motto-session-note-annotations' });
    this.extras = this.contentEl.createSpan({ cls: 'motto-session-note-extras' });
  }

  update({ content, settings, mode, folded, descriptionRenderer }: SessionHeaderPresentation, count: string): void {
    const style = settings[mode];
    this.root.classList.add('motto-session-note-header');
    this.root.classList.toggle('motto-session-note-highlight', style.highlight);
    this.root.dataset.textColorMode = style.textColorMode;
    this.root.style.setProperty('--motto-session-note-bg', sessionHeaderBackgroundCss(style));
    this.root.style.setProperty('--motto-session-icon-color', style.iconColor || 'var(--interactive-accent)');
    this.root.style.setProperty('--motto-session-title-size', `${style.titleFontSize}px`);
    if (style.textColorMode === 'monotone') this.root.style.setProperty('--motto-session-monotone-color', style.textColor);
    else this.root.style.removeProperty('--motto-session-monotone-color');
    if (this.textColorMode === 'automatic' && style.textColorMode !== 'automatic') this.clearContrast();
    this.textColorMode = style.textColorMode;
    this.title.style.fontWeight = style.titleBold ? 'var(--font-semibold, 600)' : 'normal';
    this.title.style.fontStyle = style.titleItalic ? 'italic' : 'normal';
    this.title.hidden = !content.title;
    this.title.textContent = content.title;
    this.count.textContent = count;
    this.count.setAttribute('aria-expanded', String(!folded));
    setTooltip(this.count, folded ? 'Expand session' : 'Fold session');
    // Keep the command count in the accessible name as well as the visible label.
    this.count.setAttribute('aria-label', `${count}: ${folded ? 'expand session' : 'fold session'}`);

    if (this.content !== content || this.settings?.context !== settings.context) {
      this.details.replaceChildren();
      this.extras.replaceChildren();
      if (content.timestamp) this.details.append(this.field('clock', 'Timestamp', content.timestamp));
      if (settings.context === 'icons') {
        for (const [field, label, icon, tone] of connectionFields) {
          const value = content[field];
          if (!value) continue;
          const item = this.field(icon, label, value);
          item.classList.add(`motto-session-context-${tone}`);
          this.details.append(item);
        }
      } else {
        const prompt = this.prompt(content);
        if (prompt) this.details.append(prompt);
      }
      for (const tag of content.tags) this.extras.append(this.tag(tag));
      for (const { key, value } of content.parameters) this.extras.createSpan({ text: `${key}: ${value}` });
    }
    if (this.content?.description !== content.description || this.descriptionPath !== descriptionRenderer?.path) {
      this.setDescription(content.description, descriptionRenderer);
    }
    if (this.content !== content) {
      this.annotations.replaceChildren();
      this.annotations.hidden = !content.annotations.length;
      for (const { label, type, text } of content.annotations) {
        const [icon, color] = annotationStyles[type];
        const item = this.annotations.createEl('li');
        item.dataset.tone = color;
        const glyph = item.createSpan({ attr: { role: 'img', 'aria-label': label } });
        setIcon(glyph, icon);
        item.createSpan({ text });
      }
    }
    this.content = content;
    this.settings = settings;
  }

  updateWidth(): boolean {
    const width = this.root.clientWidth;
    const inMenu = this.settings?.moveMetadata === true && width > 0 && width <= 480;
    const changed = inMenu !== this.inMenu;
    this.inMenu = inMenu;
    this.details.hidden = inMenu || !this.details.childElementCount;
    this.extras.hidden = inMenu || !this.extras.childElementCount;
    return changed;
  }

  addMenuMetadata(menu: Menu): void {
    if (!this.inMenu || !this.content) return;
    const content = this.content;
    const document = this.root.ownerDocument;
    const rows: [icon: string, value: string | Node, tone?: string][] = [];
    if (content.timestamp) rows.push(['clock', content.timestamp]);
    if (this.settings?.context === 'prompt') {
      const prompt = this.prompt(content);
      if (prompt) rows.push(['terminal', prompt]);
    } else {
      for (const [field, , icon, tone] of connectionFields) {
        const value = content[field];
        if (value) rows.push([icon, value, tone]);
      }
    }
    if (content.tags.length) {
      const tags = createEl(document, 'span');
      for (const tag of content.tags) {
        if (tags.hasChildNodes()) tags.append(' ');
        tags.append(this.tag(tag));
      }
      rows.push(['tags', tags]);
    }
    for (const { key, value } of content.parameters) {
      const parameter = createEl(document, 'span');
      parameter.append(`${key}: `);
      parameter.createSpan({ cls: 'motto-session-menu-parameter-value', text: value });
      rows.push(['list', parameter]);
    }
    for (const [icon, value, tone] of rows) {
      const title = createFragment(document);
      const label = title.createSpan({ cls: 'motto-session-menu-metadata' });
      if (tone) label.classList.add(`motto-session-context-${tone}`);
      label.append(value);
      menu.addItem((item) => item.setTitle(title).setIcon(icon).setIsLabel(true));
    }
    if (rows.length) menu.addSeparator();
  }

  refreshContrast(): void {
    const { root } = this;
    const win = root.ownerDocument.defaultView;
    if (this.textColorMode !== 'automatic' || !win || !root.isConnected) return;
    const tones = new Set(this.content?.annotations.map(({ type }) => annotationStyles[type][1]));
    const styles = [['normal', '--text-normal'], ['muted', '--text-muted'],
      ...connectionFields.map(([, , , tone]) => [tone, `--motto-session-context-${tone}`]),
      ...[...tones].map((tone) => [tone, tone === 'gray' ? '--text-muted' : `--color-${tone}`])];
    if (this.canvas === undefined) {
      const pixel = createEl(root.ownerDocument, 'canvas');
      pixel.width = pixel.height = 1;
      this.canvas = pixel.getContext('2d', { willReadFrequently: true });
    }
    const rgb = (color: string) => {
      const canvas = this.canvas;
      if (!canvas) return;
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = 'transparent';
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
      if (a === 255) return [r!, g!, b!] as const;
    };
    const bg = rgb(win.getComputedStyle(root).backgroundColor);
    const probe = root.createSpan({ attr: { hidden: '' } });
    for (const [tone, variable] of styles) {
      const property = `--motto-session-ink-${tone}`;
      if (!bg) root.style.removeProperty(property);
      else {
        probe.style.color = `var(${variable})`;
        const adjusted = adjustSessionTextColor(bg, rgb(win.getComputedStyle(probe).color));
        if (adjusted) root.style.setProperty(property, `rgb(${adjusted.join(', ')})`);
        else root.style.removeProperty(property);
      }
    }
    probe.remove();
  }

  private clearContrast(): void {
    for (const tone of ['normal', 'muted', ...connectionFields.map(([, , , tone]) => tone), ...annotationTones]) {
      this.root.style.removeProperty(`--motto-session-ink-${tone}`);
    }
  }

  private prompt({ user, host, directory }: SessionHeader): HTMLElement | undefined {
    const { inlineParts } = formatCommandPrompt('shell', {
      ...(user ? { user } : {}), ...(host ? { host } : {}), ...(directory ? { cwd: directory } : {}),
      promptDisplay: 'inline',
    });
    if (!inlineParts?.length) return;
    const code = createEl(this.root.ownerDocument, 'code');
    for (const { field, text } of inlineParts) {
      if (field) code.createSpan({ cls: `motto-session-context-${field}`, text });
      else code.append(text);
    }
    return code;
  }

  private tag(text: string): HTMLSpanElement {
    const tag = createEl(this.root.ownerDocument, 'span');
    tag.className = 'motto-session-note-tag';
    tag.textContent = text;
    return tag;
  }

  private field(icon: string, label: string, value: string): HTMLSpanElement {
    const field = createEl(this.root.ownerDocument, 'span');
    field.className = 'motto-session-note-field';
    const glyph = field.createSpan({ attr: { role: 'img', 'aria-label': label } });
    setIcon(glyph, icon);
    field.createSpan({ text: value });
    return field;
  }

  private setDescription(markdown: string, renderer?: SessionHeaderPresentation['descriptionRenderer']): void {
    this.component?.unload();
    delete this.component;
    if (renderer) this.descriptionPath = renderer.path;
    else delete this.descriptionPath;
    this.description.hidden = !markdown;
    this.description.replaceChildren();
    if (!markdown) return;
    if (!renderer) {
      this.description.textContent = markdown;
      return;
    }
    const component = this.component = new Component();
    component.load();
    const target = this.description.createDiv();
    void renderer.render(markdown, target, renderer.path, component).catch((error: unknown) => {
      console.error('[Motto Code Block] Failed to render session description.', error);
      target.textContent = markdown;
    });
  }

  destroy(): void {
    this.component?.unload();
    this.contentEl.remove();
    this.root.classList.remove('motto-session-note-header', 'motto-session-note-highlight');
    this.clearContrast();
    this.root.style.removeProperty('--motto-session-monotone-color');
    delete this.root.dataset.textColorMode;
  }
}
