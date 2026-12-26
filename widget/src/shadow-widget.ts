import { renderAttachments } from './attachments';
import { OmniWidgetClient } from './client';
import { raisedOn, readableInk, readableOn, softOn } from './colour';
import { growingDelay } from './delay';
import { dirForLocale, getLocaleDisplayName, getWidgetCopy } from './i18n';
import { renderSurvey } from './survey';
import { renderText } from './text';
import type { CsatChoice, PublicWidgetConfig, WidgetInitOptions, WidgetMessage } from './types';
import { keepView, type ViewChange } from './view';

export function hexColor(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

const EMOJI_LIST = ['😊', '👍', '🙏', '👋', '❤️', '🎉', '✅', '📦', '🔥', '💬'];

/** The public help centre's address, when the workspace has it On. */
export function helpCenterUrl(baseUrl: string, path: string | null | undefined, locale: string): string | null {
  if (!path) return null;
  return new URL(`${path}?lang=${locale === 'ar' ? 'ar' : 'en'}`, new URL(baseUrl, window.location.href)).toString();
}

interface Unsent {
  echoId: string;
  text: string;
  file: File | null;
}

const READ_RETRIES = 4;

const isVisitor = (m: WidgetMessage) => m.message_type === 'incoming' || m.message_type === 0;

// crypto.randomUUID is missing on a site without https.
function newEchoId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameFile(a: File | null, b: File | null): boolean {
  return a?.name === b?.name && a?.size === b?.size && a?.lastModified === b?.lastModified;
}

/** The welcome line has no number and stays first; a message on its way is the newest. */
function inOrder(messages: Iterable<WidgetMessage>): WidgetMessage[] {
  const place = (m: WidgetMessage) => (m.sending ? Number.MAX_SAFE_INTEGER : Number(m.id) || 0);
  return Array.from(messages).sort((a, b) => place(a) - place(b));
}

function shownPart(m: WidgetMessage | undefined): string {
  return m ? JSON.stringify([m.content, m.csat, m.attachments?.length ?? 0]) : '';
}

declare global {
  interface Window {
    FonexOmniMobile?: {
      postMessage: (payload: string) => void;
    };
  }
}

export class FonexOmniShadowWidget {
  private readonly options: WidgetInitOptions;
  private readonly client: OmniWidgetClient;
  private host: HTMLElement | null = null;
  private shadow: ShadowRoot | null = null;
  private config: PublicWidgetConfig | null = null;
  private isOpen = false;
  private locale = 'en';
  private languageSelected = false;
  private preChatCompleted = false;
  private emojiOpen = false;
  private sessionToken = '';
  private storedSessionToken = '';
  private pubsubToken = '';
  private messages: WidgetMessage[] = [];
  private draftText = '';
  private feedbackText = '';
  private errorBanner = '';
  private disconnectCable: (() => void) | null = null;
  private view: HTMLElement | null = null;
  private live: HTMLElement | null = null;
  private removed = false;
  private profile: { name?: string; email?: string; phone_number?: string } = {};
  private starting: Promise<void> | null = null;
  private refused: Unsent | null = null;
  private readAgain: ReturnType<typeof setTimeout> | undefined;

  constructor(options: WidgetInitOptions) {
    this.options = options;
    this.client = new OmniWidgetClient(options.baseUrl, options.websiteToken);
    this.isOpen = Boolean(options.initialOpen);
    this.locale = options.locale ?? 'en';
  }

  async mount(): Promise<void> {
    this.config = this.options.staticConfig ?? (await this.client.fetchConfig());
    if (this.removed) return;
    if (!this.options.locale && this.config.languages?.default_locale) {
      this.locale = this.config.languages.default_locale;
    }
    this.languageSelected = !(
      this.config.advanced.enable_language_selector &&
      this.config.languages.allow_user_language_choice &&
      this.config.languages.supported_locales.length > 1
    );
    this.preChatCompleted = !this.config.advanced.enable_pre_chat_form;

    const container = this.options.inlineContainer ?? document.body;
    this.host = document.createElement('div');
    this.host.setAttribute('data-fonex-omni-widget', this.options.websiteToken);
    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.view = document.createElement('div');
    this.view.style.display = 'contents';
    // Outside the part that is drawn anew: a screen reader reads only changes of an element that stays.
    this.live = document.createElement('div');
    this.live.setAttribute('aria-live', 'polite');
    this.live.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)';
    this.shadow.append(this.view, this.live);
    container.appendChild(this.host);

    this.restoreSessionToken();
    this.seedWelcomeIfEmpty();
    this.render();
    this.emitBridge('widget:ready', { websiteToken: this.options.websiteToken });

    if (this.isOpen && !this.options.previewMode && this.languageSelected && this.preChatCompleted) {
      await this.startChat();
    }
  }

  updateConfig(nextConfig: PublicWidgetConfig): void {
    this.config = nextConfig;
    this.languageSelected = !(
      nextConfig.advanced.enable_language_selector &&
      nextConfig.languages.allow_user_language_choice &&
      nextConfig.languages.supported_locales.length > 1
    );
    this.preChatCompleted = !nextConfig.advanced.enable_pre_chat_form;
    this.render();
  }

  open(): void {
    this.isOpen = true;
    this.render();
    this.emitBridge('widget:open', {});
    if (!this.options.previewMode && this.languageSelected && this.preChatCompleted && !this.sessionToken) {
      void this.startChat();
    }
  }

  close(): void {
    this.isOpen = false;
    this.emojiOpen = false;
    this.render();
    this.emitBridge('widget:close', {});
  }

  destroy(): void {
    this.removed = true;
    clearTimeout(this.readAgain);
    this.disconnectCable?.();
    this.host?.remove();
    this.host = null;
    this.shadow = null;
  }

  getShadowRoot(): ShadowRoot | null {
    return this.shadow;
  }

  private renderHelpLink(label: string): string {
    const url = helpCenterUrl(this.options.baseUrl, this.config?.help_center_path, this.locale);
    return url
      ? `<a class="subtitle" data-testid="omni-widget-help" href="${this.escapeAttr(url)}" target="_blank" rel="noopener noreferrer">${this.escapeHtml(label)}</a>`
      : '';
  }

  private restoreSessionToken(): void {
    if (this.options.previewMode) return;
    try {
      const key = `fonex_omni_widget_jwt_${this.options.websiteToken}`;
      this.storedSessionToken = window.localStorage.getItem(key) ?? '';
    } catch {
      this.storedSessionToken = '';
    }
  }

  private saveSessionToken(token: string): void {
    this.storedSessionToken = token;
    if (this.options.previewMode) return;
    try {
      window.localStorage.setItem(`fonex_omni_widget_jwt_${this.options.websiteToken}`, token);
    } catch {
      // Ignore storage errors in sandboxed iframes
    }
  }

  private seedWelcomeIfEmpty(): void {
    if (!this.config || this.messages.length > 0) return;
    const autoWelcome = this.config.languages.auto_reply_texts?.[this.locale]?.['welcome'];
    const welcome = autoWelcome || this.config.appearance.welcome_message;
    if (!welcome) return;
    this.messages = [
      {
        id: 'welcome-0',
        content: welcome,
        message_type: 'outgoing',
        sender_name: this.config.appearance.header_title || this.config.channel_name,
        created_at: new Date().toISOString(),
      },
    ];
  }

  private async startChat(profile?: { name?: string; email?: string; phone_number?: string }): Promise<void> {
    if (profile) this.profile = profile;
    try {
      await this.ensureSession();
    } catch {
      this.errorBanner = getWidgetCopy(this.locale).sendError;
      this.render();
    }
  }

  /** One session for everybody who asks at the same time: two would be two visitors. */
  private ensureSession(): Promise<void> {
    if (this.options.previewMode || this.sessionToken) return Promise.resolve();
    this.starting ??= this.createSession().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async createSession(): Promise<void> {
    const session = await this.client.createSession(
      {
        identifier: this.options.identifier,
        identifier_hash: this.options.identifierHash,
        name: this.profile.name ?? this.options.name,
        email: this.profile.email ?? this.options.email,
        phone_number: this.profile.phone_number ?? this.options.phoneNumber,
        locale: this.locale,
      },
      this.storedSessionToken || undefined,
    );
    if (this.removed) throw new Error('The web chat was removed from the page');
    this.sessionToken = session.session_token;
    this.pubsubToken = session.pubsub_token;
    this.saveSessionToken(session.session_token);
    this.errorBanner = '';
    if (session.messages.length > 0) {
      this.messages = inOrder([...session.messages, ...this.messages.filter((m) => m.sending)]);
    }
    this.disconnectCable?.();
    this.disconnectCable = this.client.connectCable(
      this.pubsubToken,
      (incoming) => {
        if (!this.messages.some((m) => m.id === incoming.id)) this.mergeMessages([incoming]);
      },
      () => void this.readMessages(),
    );
    this.render();
  }

  private async readMessages(failures = 0): Promise<void> {
    clearTimeout(this.readAgain);
    try {
      this.mergeMessages(await this.client.fetchMessages(this.sessionToken));
    } catch {
      if (failures === READ_RETRIES || this.removed) return;
      clearTimeout(this.readAgain);
      this.readAgain = setTimeout(() => void this.readMessages(failures + 1), growingDelay(failures, 2_000, 30_000));
    }
  }

  private mergeMessages(list: WidgetMessage[]): void {
    const byId = new Map(this.messages.map((m) => [String(m.id), m]));
    // The address of a file is signed anew in every answer: only a real change is drawn again.
    const changed = list.filter((m) => shownPart(byId.get(String(m.id))) !== shownPart(m));
    if (changed.length === 0) return;
    const answer = changed.filter((m) => !byId.has(String(m.id)) && !isVisitor(m)).pop();
    changed.forEach((m) => {
      byId.set(String(m.id), m);
      if (m.echo_id) this.arrived(m.echo_id, byId);
    });
    this.messages = inOrder(byId.values());
    this.render();
    if (answer && this.live && this.isOpen) this.live.textContent = answer.content || (answer.attachments?.[0]?.file_name ?? '');
  }

  /** The server has this message of the visitor: it is no longer on its way, nor in the box to be sent again. */
  private arrived(echoId: string, byId: Map<string, WidgetMessage>): void {
    byId.delete(`sending-${echoId}`);
    if (this.refused?.echoId !== echoId) return;
    const { text } = this.refused;
    if (this.draftText === text) this.draftText = '';
    else if (text && this.draftText.startsWith(`${text}\n`)) this.draftText = this.draftText.slice(text.length + 1);
    this.refused = null;
    this.errorBanner = '';
  }

  private async handleSend(file: File | null = null): Promise<void> {
    const text = this.draftText.trim();
    if (!text && !file) return;
    this.errorBanner = '';
    this.draftText = '';
    this.emojiOpen = false;

    if (this.options.previewMode) {
      this.messages = [
        ...this.messages,
        {
          id: `preview-${Date.now()}`,
          content: text || file?.name || '',
          message_type: 'incoming',
          sender_name: 'You',
          created_at: new Date().toISOString(),
        },
      ];
      this.render({ toEnd: true });
      return;
    }

    const again = this.refused?.text === text && sameFile(this.refused.file, file);
    const echoId = again && this.refused ? this.refused.echoId : newEchoId();
    this.refused = null;
    const id = `sending-${echoId}`;
    this.messages = [
      ...this.messages,
      {
        id,
        echo_id: echoId,
        sending: true,
        content: text,
        message_type: 'incoming',
        sender_name: '',
        created_at: new Date().toISOString(),
        attachments: file ? [{ id: 0, file_type: 'file', file_name: file.name }] : [],
      },
    ];
    this.render({ toEnd: true });

    try {
      await this.ensureSession();
      const saved = await this.client.sendMessage(this.sessionToken, { content: text, locale: this.locale, attachment: file, echoId });
      this.mergeMessages([{ ...saved, echo_id: echoId }]);
      this.emitBridge('widget:message_sent', { id: saved.id });
    } catch {
      this.takeBack({ echoId, text, file }, id);
    }
  }

  /** Nothing the visitor wrote is lost: the refused text goes before what was typed meanwhile. */
  private takeBack(unsent: Unsent, id: string): void {
    // The cable may have brought the message although its answer was lost.
    if (!this.messages.some((m) => m.id === id)) return;
    this.messages = this.messages.filter((m) => m.id !== id);
    this.refused = unsent;
    const before = unsent.text && this.draftText ? `${unsent.text}\n` : unsent.text;
    this.draftText = before + this.draftText;
    this.errorBanner = getWidgetCopy(this.locale).sendError;
    this.render({ shift: before.length });
  }

  private async answerSurvey(messageId: string, rating: CsatChoice, comment?: string): Promise<void> {
    this.errorBanner = '';
    try {
      const saved = await this.client.answerCsat(this.sessionToken, messageId, rating, comment);
      this.messages = this.messages.map((m) => (String(m.id) === messageId ? saved : m));
      if (comment !== undefined) this.feedbackText = '';
    } catch {
      this.errorBanner = getWidgetCopy(this.locale).sendError;
    }
    this.render();
  }

  private async askForAgent(messageId: string): Promise<void> {
    this.errorBanner = '';
    try {
      this.mergeMessages(await this.client.askForAgent(this.sessionToken, messageId));
    } catch {
      this.errorBanner = getWidgetCopy(this.locale).sendError;
      this.render();
    }
  }

  private emitBridge(event: string, payload: Record<string, unknown>): void {
    const serialized = JSON.stringify({ source: 'fonex-omni-widget', event, payload });
    try {
      window.FonexOmniMobile?.postMessage(serialized);
    } catch {
      // Ignore native bridge absence
    }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ source: 'fonex-omni-widget', event, payload }, '*');
      }
    } catch {
      // Ignore cross-origin postMessage restrictions
    }
  }

  private render(change?: ViewChange): void {
    if (!this.shadow || !this.view || !this.config) return;
    const cfg = this.config;
    const copy = getWidgetCopy(this.locale);
    const dir = dirForLocale(this.locale);
    const isInline = Boolean(this.options.inlineContainer);
    // The colours go into the style sheet as text, so anything but #RRGGBB is dropped.
    const primary = hexColor(cfg.appearance.primary_color, '#1B2559');
    const bubble = hexColor(cfg.appearance.bubble_color, primary);
    const onPrimary = readableOn(primary);
    const ink = readableInk(primary);
    const side = cfg.position.side === 'right' ? 'right' : 'left';
    // The button stays under the pointer when the panel opens: on the chosen side, whatever way the text runs.
    const sideStart = (side === 'left') === (dir === 'ltr');
    const title = cfg.appearance.header_title || cfg.channel_name || 'Online Support';

    const style = `
      <style>
        :host { all: initial; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        * { box-sizing: border-box; }
        .wrap {
          ${isInline ? 'position: relative; width: 100%; height: 100%; min-height: 480px; display: flex; flex-direction: column; justify-content: flex-end;' : `display: flex; flex-direction: column; align-items: ${sideStart ? 'flex-start' : 'flex-end'}; position: fixed; bottom: ${cfg.position.bottom_spacing}px; ${side}: ${cfg.position.side_spacing}px; z-index: ${cfg.position.z_index};`}
          direction: ${dir};
        }
        .launcher {
          width: 58px; height: 58px;
          border-radius: ${cfg.appearance.launcher_style === 'rounded' ? '16px' : '9999px'};
          background: ${bubble}; color: ${readableOn(bubble)}; border: none; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.22);
          transition: transform 0.16s ease;
        }
        .launcher:hover { transform: scale(1.05); }
        .panel {
          width: ${isInline ? '100%' : '372px'};
          max-width: calc(100vw - 24px);
          height: ${isInline ? '520px' : '560px'};
          max-height: calc(100vh - 96px);
          background: #fff;
          border-radius: 14px;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          box-shadow: 0 16px 40px rgba(15, 23, 42, 0.18);
          border: 1px solid #E2E8F0;
          margin-bottom: ${isInline ? '0' : '14px'};
        }
        .header {
          background: ${primary};
          color: ${onPrimary};
          padding: 16px 18px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
        }
        .header-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
        .banner-avatar {
          width: 36px; height: 36px; border-radius: 9999px; background: ${raisedOn(primary, 0.18)};
          object-fit: cover; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 14px; flex-shrink: 0;
        }
        .title { font-size: 15px; font-weight: 600; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .subtitle { font-size: 12px; color: ${softOn(primary, 0.9)}; margin: 2px 0 0; }
        .header-actions { display: flex; align-items: center; gap: 6px; }
        .icon-btn {
          background: ${raisedOn(primary, 0.14)}; border: none; color: inherit;
          border-radius: 8px; padding: 6px 8px; cursor: pointer; font-size: 12px; font-weight: 600;
        }
        .icon-btn:hover { background: ${raisedOn(primary, 0.26)}; }
        .body { flex: 1; overflow-y: auto; padding: 16px; background: #F8FAFC; display: flex; flex-direction: column; gap: 10px; }
        .msg { max-width: 82%; padding: 10px 13px; border-radius: 12px; font-size: 13.5px; line-height: 1.45; word-break: break-word; }
        .msg-out { align-self: flex-start; background: #FFFFFF; color: #1E293B; border: 1px solid #E2E8F0; border-bottom-left-radius: 4px; }
        .msg-in { align-self: flex-end; background: ${primary}; color: ${onPrimary}; border-bottom-right-radius: 4px; }
        .sending { opacity: 0.55; }
        .text { display: block; white-space: pre-wrap; unicode-bidi: plaintext; }
        .text a { color: inherit; }
        .file { display: block; color: inherit; }
        .file img { display: block; height: 160px; max-width: 100%; object-fit: contain; }
        .survey { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
        .survey button { padding: 7px 10px; border-radius: 8px; border: 1px solid #CBD5E1; background: #fff; color: #0F172A; font-size: 13px; cursor: pointer; }
        .survey button[aria-pressed="true"] { background: ${primary}; border-color: ${ink}; color: ${onPrimary}; }
        .survey label, .survey p { flex: 1 0 100%; margin: 0; font-size: 12.5px; }
        .survey textarea { flex: 1 0 100%; border: 1px solid #E2E8F0; border-radius: 8px; padding: 7px 9px; font-family: inherit; font-size: 13px; }
        .gate { flex: 1; padding: 24px 20px; display: flex; flex-direction: column; justify-content: center; gap: 14px; background: #fff; }
        .gate h3 { margin: 0; font-size: 16px; color: #0F172A; }
        .gate p { margin: 0; font-size: 13px; color: #64748B; }
        .lang-grid { display: flex; flex-wrap: wrap; gap: 8px; }
        .lang-btn {
          flex: 1 1 45%; padding: 10px 12px; border-radius: 8px; border: 1px solid #CBD5E1;
          background: #fff; color: #0F172A; font-size: 14px; font-weight: 500; cursor: pointer;
        }
        .lang-btn:hover { border-color: ${ink}; color: ${ink}; background: #F0FDFA; }
        .field { display: flex; flex-direction: column; gap: 4px; }
        .field label { font-size: 12px; font-weight: 600; color: #334155; }
        .field input { padding: 9px 11px; border: 1px solid #CBD5E1; border-radius: 8px; font-size: 13.5px; }
        .primary-btn {
          background: ${primary}; color: ${onPrimary}; border: none; border-radius: 8px;
          padding: 10px 14px; font-size: 14px; font-weight: 600; cursor: pointer;
        }
        .error { background: #FEF2F2; color: #B91C1C; font-size: 12px; padding: 6px 12px; border-top: 1px solid #FECACA; }
        .composer { border-top: 1px solid #E2E8F0; background: #fff; padding: 10px 12px; }
        .composer-row { display: flex; align-items: flex-end; gap: 8px; }
        .composer textarea {
          flex: 1; border: 1px solid #E2E8F0; border-radius: 8px; padding: 9px 11px;
          font-family: inherit; font-size: 13.5px; resize: none; min-height: 40px; max-height: 96px; outline: none;
        }
        .composer textarea:focus { border-color: ${ink}; }
        .send-btn {
          width: 38px; height: 38px; border-radius: 8px; border: none; background: ${primary};
          color: ${onPrimary}; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
        }
        .footer {
          display: flex; align-items: center; justify-content: space-between; padding: 7px 14px;
          border-top: 1px solid #F1F5F9; background: #fff; font-size: 11.5px; color: #64748B;
        }
        .tools { display: flex; align-items: center; gap: 8px; position: relative; }
        .tool-btn { background: transparent; border: none; color: #64748B; cursor: pointer; padding: 4px; font-size: 15px; line-height: 1; }
        .tool-btn:hover { color: ${ink}; }
        .emoji-pop {
          position: absolute; bottom: 32px; inset-inline-end: 0; background: #fff; border: 1px solid #E2E8F0;
          border-radius: 10px; padding: 6px; display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px;
          box-shadow: 0 8px 20px rgba(15,23,42,0.14);
        }
        .emoji-item { background: transparent; border: none; cursor: pointer; font-size: 18px; padding: 4px; border-radius: 6px; }
        .emoji-item:hover { background: #F1F5F9; }
      </style>
    `;

    const headerBanner =
      cfg.appearance.show_banner && cfg.banner_url
        ? `<img class="banner-avatar" src="${this.escapeAttr(cfg.banner_url)}" alt="${this.escapeAttr(title)}" />`
        : `<div class="banner-avatar">${this.escapeHtml(title.slice(0, 2).toUpperCase())}</div>`;

    const panelBody = !this.languageSelected
      ? this.renderLanguageGate(cfg, copy)
      : !this.preChatCompleted
        ? this.renderPreChatGate(cfg, copy)
        : this.renderChatTimeline(copy);

    const panelHtml = this.isOpen
      ? `
        <div class="panel" data-testid="omni-widget-panel" role="dialog" aria-label="${this.escapeAttr(title)}">
          <div class="header">
            <div class="header-left">
              ${headerBanner}
              <div>
                <h2 class="title">${this.escapeHtml(title)}</h2>
                <p class="subtitle">${this.escapeHtml(cfg.appearance.welcome_tagline || copy.online)}</p>
                ${this.renderHelpLink(copy.helpCenter)}
              </div>
            </div>
            <div class="header-actions">
              ${
                cfg.languages.supported_locales.length > 1
                  ? `<button type="button" class="icon-btn" data-action="cycle-lang" aria-label="${this.escapeAttr(`${copy.chooseLanguageTitle} (${this.locale.toUpperCase()})`)}">${this.escapeHtml(this.locale.toUpperCase())}</button>`
                  : ''
              }
              ${
                !isInline
                  ? `<button type="button" class="icon-btn" data-action="close" aria-label="${this.escapeAttr(copy.closeChat)}">✕</button>`
                  : ''
              }
            </div>
          </div>
          ${panelBody}
          ${this.errorBanner ? `<div class="error" data-testid="omni-widget-error">${this.escapeHtml(this.errorBanner)}</div>` : ''}
          ${this.languageSelected && this.preChatCompleted ? this.renderComposer(cfg, copy) : ''}
          <div class="footer">
            <span>${cfg.appearance.show_powered_by ? this.escapeHtml(copy.poweredBy) : ''}</span>
            ${
              this.languageSelected && this.preChatCompleted
                ? `<div class="tools">
                    ${cfg.advanced.enable_attachments ? `<button type="button" class="tool-btn" data-action="attach" title="${this.escapeAttr(copy.attachFile)}">📎</button><input type="file" data-el="file-input" style="display:none" />` : ''}
                    ${cfg.advanced.enable_emoji_picker ? `<button type="button" class="tool-btn" data-action="toggle-emoji" title="${this.escapeAttr(copy.pickEmoji)}">😊</button>` : ''}
                    ${this.emojiOpen ? `<div class="emoji-pop" data-testid="omni-widget-emoji-pop">${EMOJI_LIST.map((e) => `<button type="button" class="emoji-item" data-emoji="${e}">${e}</button>`).join('')}</div>` : ''}
                  </div>`
                : ''
            }
          </div>
        </div>
      `
      : '';

    const launcherHtml = !isInline
      ? `<button type="button" class="launcher" data-action="toggle" data-testid="omni-widget-launcher" aria-label="${this.escapeAttr(this.isOpen ? copy.closeChat : copy.openChat)}">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          </svg>
        </button>`
      : '';

    const view = this.view;
    keepView(
      this.shadow,
      () => {
        view.innerHTML = `${style}<div class="wrap">${panelHtml}${launcherHtml}</div>`;
      },
      change,
    );
    this.bindEvents();
  }

  private renderLanguageGate(cfg: PublicWidgetConfig, copy: ReturnType<typeof getWidgetCopy>): string {
    const buttons = cfg.languages.supported_locales
      .map(
        (loc) =>
          `<button type="button" class="lang-btn" data-select-lang="${this.escapeAttr(loc)}">${this.escapeHtml(getLocaleDisplayName(loc))}</button>`,
      )
      .join('');
    return `
      <div class="gate" data-testid="omni-widget-lang-gate">
        <h3>${this.escapeHtml(copy.chooseLanguageTitle)}</h3>
        <p>${this.escapeHtml(copy.chooseLanguageSubtitle)}</p>
        <div class="lang-grid">${buttons}</div>
      </div>
    `;
  }

  private renderPreChatGate(cfg: PublicWidgetConfig, copy: ReturnType<typeof getWidgetCopy>): string {
    const fields = cfg.advanced.pre_chat_fields ?? ['name', 'email'];
    return `
      <form class="gate" data-el="prechat-form" data-testid="omni-widget-prechat-form">
        <h3>${this.escapeHtml(copy.preChatTitle)}</h3>
        ${fields.includes('name') ? `<div class="field"><label for="prechat-name">${this.escapeHtml(copy.nameLabel)}</label><input id="prechat-name" name="name" type="text" required /></div>` : ''}
        ${fields.includes('email') ? `<div class="field"><label for="prechat-email">${this.escapeHtml(copy.emailLabel)}</label><input id="prechat-email" name="email" type="email" required /></div>` : ''}
        ${fields.includes('phone') ? `<div class="field"><label for="prechat-phone_number">${this.escapeHtml(copy.phoneLabel)}</label><input id="prechat-phone_number" name="phone_number" type="tel" /></div>` : ''}
        <button type="submit" class="primary-btn">${this.escapeHtml(copy.startConversation)}</button>
      </form>
    `;
  }

  private renderChatTimeline(copy: ReturnType<typeof getWidgetCopy>): string {
    const rows = this.messages
      .map((m) => {
        const look = `${isVisitor(m) ? 'msg-in' : 'msg-out'}${m.sending ? ' sending' : ''}`;
        return `<div class="msg ${look}" data-testid="omni-widget-msg"><span class="text" dir="auto">${renderText(m.content ?? '', (s) => this.escapeAttr(s))}</span>${renderAttachments(m, this.options.baseUrl, (s) => this.escapeAttr(s))}${renderSurvey(m, copy, this.feedbackText, (s) => this.escapeAttr(s))}</div>`;
      })
      .join('');
    return `<div class="body" data-testid="omni-widget-messages" aria-label="${this.escapeAttr(copy.online)}">${rows}</div>`;
  }

  private renderComposer(_cfg: PublicWidgetConfig, copy: ReturnType<typeof getWidgetCopy>): string {
    return `
      <div class="composer">
        <div class="composer-row">
          <textarea rows="1" data-el="input" data-testid="omni-widget-input" placeholder="${this.escapeAttr(copy.typeMessage)}">${this.escapeHtml(this.draftText)}</textarea>
          <button type="button" class="send-btn" data-action="send" data-testid="omni-widget-send" aria-label="${this.escapeAttr(copy.send)}">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <line x1="22" y1="2" x2="11" y2="13"></line>
              <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    if (!this.shadow) return;

    this.shadow.querySelector('[data-action="toggle"]')?.addEventListener('click', () => {
      if (this.isOpen) this.close();
      else this.open();
    });

    this.shadow.querySelector('[data-action="close"]')?.addEventListener('click', () => this.close());

    this.shadow.querySelector('[data-action="cycle-lang"]')?.addEventListener('click', () => {
      const list = this.config?.languages.supported_locales ?? ['en', 'ar'];
      const nextIdx = (list.indexOf(this.locale) + 1) % list.length;
      this.locale = list[nextIdx] ?? 'en';
      this.messages = this.messages.filter((m) => m.id !== 'welcome-0');
      this.seedWelcomeIfEmpty();
      this.render();
    });

    this.shadow.querySelectorAll('[data-select-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = (btn as HTMLElement).getAttribute('data-select-lang') ?? 'en';
        this.locale = chosen;
        this.languageSelected = true;
        this.messages = [];
        this.seedWelcomeIfEmpty();
        this.render();
        if (this.preChatCompleted && !this.options.previewMode) {
          void this.startChat();
        }
      });
    });

    this.shadow.querySelector('[data-el="prechat-form"]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const fd = new FormData(form);
      this.preChatCompleted = true;
      this.render();
      void this.startChat({
        name: String(fd.get('name') ?? ''),
        email: String(fd.get('email') ?? ''),
        phone_number: String(fd.get('phone_number') ?? ''),
      });
    });

    const input = this.shadow.querySelector('[data-el="input"]') as HTMLTextAreaElement | null;
    input?.addEventListener('input', () => {
      this.draftText = input.value;
    });
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSend();
      }
    });

    this.shadow.querySelector('[data-action="send"]')?.addEventListener('click', () => {
      void this.handleSend();
    });

    this.shadow.querySelector('[data-action="toggle-emoji"]')?.addEventListener('click', () => {
      this.emojiOpen = !this.emojiOpen;
      this.render();
    });

    this.shadow.querySelectorAll('[data-emoji]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const emoji = (btn as HTMLElement).getAttribute('data-emoji') ?? '';
        this.draftText += emoji;
        this.emojiOpen = false;
        this.render();
      });
    });

    this.shadow.querySelectorAll('[data-csat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const el = btn as HTMLElement;
        const choice = el.getAttribute('data-csat') as CsatChoice;
        void this.answerSurvey(el.getAttribute('data-message') ?? '', choice);
      });
    });
    this.shadow.querySelector('[data-action="csat-agent"]')?.addEventListener('click', (e) => {
      const el = e.currentTarget as HTMLButtonElement;
      el.disabled = true;
      void this.askForAgent(el.getAttribute('data-message') ?? '');
    });
    const feedback = this.shadow.querySelector('[data-el="csat-comment"]') as HTMLTextAreaElement | null;
    feedback?.addEventListener('input', () => {
      this.feedbackText = feedback.value;
    });
    this.shadow.querySelector('[data-action="csat-submit"]')?.addEventListener('click', (e) => {
      const messageId = (e.currentTarget as HTMLElement).getAttribute('data-message') ?? '';
      if (this.feedbackText.trim()) void this.answerSurvey(messageId, 'not_satisfied', this.feedbackText);
    });

    const fileInput = this.shadow.querySelector('[data-el="file-input"]') as HTMLInputElement | null;
    this.shadow.querySelector('[data-action="attach"]')?.addEventListener('click', () => {
      fileInput?.click();
    });
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        void this.handleSend(file);
      }
    });
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private escapeAttr(str: string): string {
    return this.escapeHtml(str).replace(/'/g, '&#39;');
  }
}
