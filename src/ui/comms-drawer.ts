import '../styles/comms.css';
import { synth } from '../audio/synth';
import {
  buildHubWsUrl,
  buildMediaUrl,
  fetchMe,
  fetchMessages,
  fetchThreads,
  loginAccount,
  logoutAccount,
  registerAccount,
  saveUserMemory,
  searchUsers,
  sendDmMessage,
  uploadDmImage,
  type AuthUserProfile,
  type DmMessage,
  type DmThreadSummary,
  type UserMemoryData,
} from '../net/comms-api';
import { loadChessStats } from './chess';

export interface CommsBridge {
  getRoomCode: () => string | null;
  joinRoomCode: (code: string) => Promise<void>;
  onAuthChange: (
    user: AuthUserProfile | null,
    memory: UserMemoryData | null,
    unreadTotal: number
  ) => void;
  onSyncDeutschMemory: (german: Record<string, unknown>) => void;
  toast: (msg: string) => void;
}

type DrawerTab = 'threads' | 'chat' | 'account';

function formatClockTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export class CommsDrawerController {
  private bridge: CommsBridge;
  private dialog: HTMLDialogElement;
  private inviteToastEl: HTMLElement;

  private titleEl!: HTMLElement;
  private tabBtns = new Map<DrawerTab, HTMLButtonElement>();
  private bodyEl!: HTMLElement;
  private composerEl!: HTMLElement;
  private chatInputEl!: HTMLInputElement;
  private photoInputEl!: HTMLInputElement;
  private sendBtnEl!: HTMLButtonElement;
  private composerInviteBtn!: HTMLButtonElement;

  private user: AuthUserProfile | null = null;
  private memory: UserMemoryData = { german: {}, chess: {}, preferences: {} };
  private threads: DmThreadSummary[] = [];
  private searchHits: AuthUserProfile[] = [];
  private searchQuery = '';
  private activePeer: AuthUserProfile | null = null;
  private activeMessages: DmMessage[] = [];
  private tab: DrawerTab = 'account';
  private authMode: 'login' | 'register' = 'login';
  private authError = '';
  private busy = false;

  private hubWs: WebSocket | null = null;
  private hubReconnectTimer: number | null = null;
  private hubAttempt = 0;
  private memoryDebounceTimer: number | null = null;
  private pendingMemoryPatch: Partial<UserMemoryData> = {};
  private searchDebounceTimer: number | null = null;

  constructor(bridge: CommsBridge) {
    this.bridge = bridge;
    this.dialog = this.buildDialog();
    this.inviteToastEl = this.buildInviteToast();
    document.body.append(this.dialog, this.inviteToastEl);
    this.wireGlobalMemoryListener();
  }

  private el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string
  ): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  private buildDialog(): HTMLDialogElement {
    const dialog = this.el('dialog', 'comms-dialog');
    dialog.id = 'commsDialog';

    const head = this.el('div', 'comms-head');
    const titleBox = this.el('div');
    const eyebrow = this.el('span', 'comms-eyebrow', 'ACCOUNTS & @USERNAME MESSENGER');
    this.titleEl = this.el('h2', 'comms-title', 'Sign In or Register');
    titleBox.append(eyebrow, this.titleEl);

    const closeBtn = this.el('button', 'comms-btn', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Messenger');
    closeBtn.addEventListener('click', () => {
      synth.tap();
      dialog.close();
    });
    head.append(titleBox, closeBtn);

    const tabs = this.el('div', 'comms-tabs');
    tabs.setAttribute('role', 'tablist');
    const defs: Array<[DrawerTab, string]> = [
      ['threads', 'Messages'],
      ['chat', 'Chat'],
      ['account', 'Account'],
    ];
    for (const [id, label] of defs) {
      const btn = this.el('button', 'comms-tab-btn', label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.addEventListener('click', () => {
        synth.tap();
        this.switchTab(id);
      });
      this.tabBtns.set(id, btn);
      tabs.appendChild(btn);
    }

    this.bodyEl = this.el('div', 'comms-body');

    this.composerEl = this.el('div', 'comms-composer');
    this.photoInputEl = this.el('input');
    this.photoInputEl.type = 'file';
    this.photoInputEl.accept = 'image/png,image/jpeg,image/webp,image/*';
    this.photoInputEl.hidden = true;
    this.photoInputEl.addEventListener('change', () => {
      const file = this.photoInputEl.files?.[0];
      this.photoInputEl.value = '';
      if (file) void this.handlePhotoUploadAndSend(file);
    });

    const row = this.el('div', 'comms-composer-row');
    const photoBtn = this.el('button', 'comms-btn', '📷');
    photoBtn.type = 'button';
    photoBtn.setAttribute('aria-label', 'Send photo');
    photoBtn.addEventListener('click', () => {
      synth.tap();
      this.photoInputEl.click();
    });

    this.composerInviteBtn = this.el('button', 'comms-btn comms-btn-mint', 'Invite');
    this.composerInviteBtn.type = 'button';
    this.composerInviteBtn.addEventListener('click', () => {
      const code = this.bridge.getRoomCode();
      if (code && this.activePeer) {
        void this.sendRoomInvite(this.activePeer.username, code);
      }
    });

    this.chatInputEl = this.el('input', 'comms-input');
    this.chatInputEl.type = 'text';
    this.chatInputEl.maxLength = 1000;
    this.chatInputEl.placeholder = 'Message @user…';
    this.chatInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSendText();
      }
    });

    this.sendBtnEl = this.el('button', 'comms-btn comms-btn-primary', 'Send');
    this.sendBtnEl.type = 'button';
    this.sendBtnEl.addEventListener('click', () => void this.handleSendText());

    row.append(photoBtn, this.composerInviteBtn, this.chatInputEl, this.sendBtnEl);
    this.composerEl.append(this.photoInputEl, row);

    dialog.append(head, tabs, this.bodyEl, this.composerEl);
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
    return dialog;
  }

  private buildInviteToast(): HTMLElement {
    const box = this.el('aside', 'comms-invite-toast hidden');
    box.id = 'commsInviteToast';
    return box;
  }

  private showInviteNotification(msg: DmMessage): void {
    const code = msg.roomCode;
    if (!code) return;
    const title = this.el(
      'strong',
      '',
      `@${msg.senderUsername} invited you to Room ${code}`
    );
    const sub = this.el(
      'p',
      'comms-muted',
      '1-tap join switches directly into the 4-digit session.'
    );
    const actions = this.el('div', 'comms-composer-row');
    const joinBtn = this.el('button', 'comms-btn comms-btn-primary', `Join ${code}`);
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      this.dialog.close();
      void this.bridge.joinRoomCode(code);
    });
    const dismissBtn = this.el('button', 'comms-btn', 'Dismiss');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
    });
    actions.append(joinBtn, dismissBtn);
    this.inviteToastEl.replaceChildren(title, sub, actions);
    this.inviteToastEl.classList.remove('hidden');
  }

  private wireGlobalMemoryListener(): void {
    document.addEventListener('jv:memory-dirty', (ev) => {
      if (!this.user) return;
      const custom = ev as CustomEvent<{ section?: keyof UserMemoryData; data?: Record<string, unknown> }>;
      const section = custom.detail?.section;
      const data = custom.detail?.data;
      if (!section || !data || typeof data !== 'object') return;
      this.memory[section] = { ...this.memory[section], ...data };
      this.pendingMemoryPatch[section] = this.memory[section];
      if (this.memoryDebounceTimer !== null) window.clearTimeout(this.memoryDebounceTimer);
      this.memoryDebounceTimer = window.setTimeout(() => {
        this.memoryDebounceTimer = null;
        void this.flushPendingMemory();
      }, 700);
    });
  }

  private async flushPendingMemory(): Promise<void> {
    if (!this.user || Object.keys(this.pendingMemoryPatch).length === 0) return;
    const patch = { ...this.pendingMemoryPatch };
    this.pendingMemoryPatch = {};
    try {
      const res = await saveUserMemory(patch);
      this.memory = res.memory;
      if (this.dialog.open && this.tab === 'account') this.render();
    } catch {
      // Non-fatal background sync retry on next update
    }
  }

  async bootstrap(preloaded?: { user: AuthUserProfile | null; memory: UserMemoryData | null }): Promise<void> {
    try {
      const me = preloaded ?? (await fetchMe());
      this.applyAuthState(me.user, me.memory);
    } catch {
      this.applyAuthState(null, null);
    }
  }

  private applyAuthState(user: AuthUserProfile | null, memory: UserMemoryData | null): void {
    this.user = user;
    if (user) {
      this.memory = memory ?? { german: {}, chess: {}, preferences: {} };
      this.hydrateLocalStoresFromMemory();
      if (this.tab === 'account' && !this.dialog.open) {
        this.tab = 'threads';
      }
      this.connectHubWs();
      void this.refreshThreads();
    } else {
      this.threads = [];
      this.activePeer = null;
      this.activeMessages = [];
      this.tab = 'account';
      this.disconnectHubWs();
    }
    this.notifyAuth();
    this.render();
  }

  private hydrateLocalStoresFromMemory(): void {
    if (this.memory.german && Object.keys(this.memory.german).length > 0) {
      this.bridge.onSyncDeutschMemory(this.memory.german);
    }
    if (this.memory.chess && Object.keys(this.memory.chess).length > 0) {
      const local = loadChessStats();
      const srv = this.memory.chess as Record<string, number>;
      const merged = {
        wins: Math.max(local.wins, Number(srv.wins ?? 0) || 0),
        losses: Math.max(local.losses, Number(srv.losses ?? 0) || 0),
        draws: Math.max(local.draws, Number(srv.draws ?? 0) || 0),
        gamesPlayed: Math.max(local.gamesPlayed, Number(srv.gamesPlayed ?? 0) || 0),
        lastPlayedAt: Math.max(local.lastPlayedAt, Number(srv.lastPlayedAt ?? 0) || 0),
      };
      try {
        localStorage.setItem('jv.chess.stats.v1', JSON.stringify(merged));
      } catch {
        // Ignore
      }
    }
    if (this.memory.preferences && typeof this.memory.preferences === 'object') {
      const prefs = this.memory.preferences;
      try {
        if (typeof prefs.callsign === 'string' && prefs.callsign.trim()) {
          localStorage.setItem('jv.name', prefs.callsign.trim().slice(0, 24));
        }
        if (typeof prefs.ashTone === 'string') {
          localStorage.setItem('jv.ash.tone', prefs.ashTone);
        }
        if (typeof prefs.finish === 'string') {
          document
            .querySelector<HTMLButtonElement>(`[data-finish="${prefs.finish}"]`)
            ?.click();
        }
      } catch {
        // Ignore
      }
    }
  }

  private totalUnread(): number {
    return this.threads.reduce((acc, t) => acc + (t.unreadCount || 0), 0);
  }

  private notifyAuth(): void {
    this.bridge.onAuthChange(this.user, this.user ? this.memory : null, this.totalUnread());
  }

  syncRoomPresence(): void {
    if (!this.user || !this.hubWs || this.hubWs.readyState !== WebSocket.OPEN) return;
    const code = this.bridge.getRoomCode();
    try {
      this.hubWs.send(
        JSON.stringify({
          type: 'presence',
          status: code ? 'in_room' : 'online',
          roomCode: code,
        })
      );
    } catch {
      // Ignore
    }
    if (this.dialog.open) this.render();
  }

  private connectHubWs(): void {
    if (!this.user) return;
    if (this.hubWs && (this.hubWs.readyState === WebSocket.OPEN || this.hubWs.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const ws = new WebSocket(buildHubWsUrl());
    this.hubWs = ws;

    ws.onopen = () => {
      if (this.hubWs !== ws) return;
      this.hubAttempt = 0;
      this.syncRoomPresence();
    };

    ws.onmessage = (ev) => {
      if (this.hubWs !== ws || typeof ev.data !== 'string') return;
      let packet: Record<string, unknown>;
      try {
        packet = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        return;
      }

      if (packet.type === 'presence:update' && typeof packet.userId === 'string') {
        const status =
          packet.status === 'in_room' ? 'in_room' : packet.status === 'online' ? 'online' : 'offline';
        const online = packet.online === true;
        for (const t of this.threads) {
          if (t.peer.id === packet.userId) {
            t.peer.online = online;
            t.peer.status = status;
          }
        }
        for (const u of this.searchHits) {
          if (u.id === packet.userId) {
            u.online = online;
            u.status = status;
          }
        }
        if (this.activePeer?.id === packet.userId) {
          this.activePeer.online = online;
          this.activePeer.status = status;
        }
        if (this.dialog.open) this.render();
        return;
      }

      if ((packet.type === 'dm:message' || packet.type === 'dm:invite') && packet.message) {
        const msg = packet.message as DmMessage;
        const incoming: DmMessage = { ...msg, mine: msg.senderId === this.user?.id };
        if (
          this.activePeer &&
          this.activePeer.username === incoming.senderUsername &&
          !this.activeMessages.some((m) => m.id === incoming.id)
        ) {
          this.activeMessages.push(incoming);
          if (this.dialog.open && this.tab === 'chat') {
            this.render();
          }
        }
        if (packet.type === 'dm:invite' && incoming.roomCode) {
          synth.lockIn();
          this.showInviteNotification(incoming);
        } else {
          synth.tap();
        }
        void this.refreshThreads();
      }
    };

    ws.onclose = () => {
      if (this.hubWs !== ws) return;
      this.hubWs = null;
      if (!this.user) return;
      const delay = Math.min(15_000, 1200 * Math.pow(2, Math.min(this.hubAttempt++, 4)));
      if (this.hubReconnectTimer !== null) window.clearTimeout(this.hubReconnectTimer);
      this.hubReconnectTimer = window.setTimeout(() => {
        this.hubReconnectTimer = null;
        this.connectHubWs();
      }, delay);
    };
  }

  private disconnectHubWs(): void {
    if (this.hubReconnectTimer !== null) {
      window.clearTimeout(this.hubReconnectTimer);
      this.hubReconnectTimer = null;
    }
    try {
      this.hubWs?.close();
    } catch {
      // Ignore
    }
    this.hubWs = null;
  }

  async open(tab?: DrawerTab): Promise<void> {
    if (tab) {
      this.tab = this.user ? tab : 'account';
    } else {
      this.tab = this.user ? (this.activePeer ? 'chat' : 'threads') : 'account';
    }
    if (this.user) {
      void this.refreshThreads();
    }
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  private switchTab(tab: DrawerTab): void {
    if (!this.user && tab !== 'account') {
      this.tab = 'account';
      this.render();
      return;
    }
    if (tab === 'chat' && !this.activePeer) {
      this.tab = 'threads';
      this.render();
      return;
    }
    this.tab = tab;
    if (tab === 'threads' && this.user) {
      void this.refreshThreads();
    }
    this.render();
  }

  private async refreshThreads(): Promise<void> {
    if (!this.user) return;
    try {
      this.threads = await fetchThreads();
      this.notifyAuth();
      if (this.dialog.open && this.tab === 'threads') this.render();
    } catch {
      // Ignore background fetch error
    }
  }

  private async openConversation(username: string): Promise<void> {
    if (!this.user) return;
    this.busy = true;
    try {
      const data = await fetchMessages(username);
      this.activePeer = data.peer;
      this.activeMessages = data.messages;
      this.tab = 'chat';
      await this.refreshThreads();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Unable to open chat.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async handleSendText(): Promise<void> {
    if (!this.activePeer || this.busy) return;
    const text = this.chatInputEl.value.trim();
    if (!text) return;
    this.busy = true;
    this.sendBtnEl.disabled = true;
    try {
      const res = await sendDmMessage(this.activePeer.username, { kind: 'text', body: text });
      this.chatInputEl.value = '';
      if (!this.activeMessages.some((m) => m.id === res.message.id)) {
        this.activeMessages.push(res.message);
      }
      synth.tap();
      void this.refreshThreads();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      this.busy = false;
      this.sendBtnEl.disabled = false;
      this.render();
    }
  }

  private async handlePhotoUploadAndSend(file: File): Promise<void> {
    if (!this.activePeer || this.busy) return;
    this.busy = true;
    this.bridge.toast('Compressing & uploading photo…');
    try {
      const mediaKey = await uploadDmImage(file);
      const res = await sendDmMessage(this.activePeer.username, {
        kind: 'image',
        mediaKey,
      });
      this.activeMessages.push(res.message);
      synth.tap();
      void this.refreshThreads();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Photo upload failed.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async sendRoomInvite(username: string, roomCode: string): Promise<void> {
    try {
      const res = await sendDmMessage(username, { kind: 'room_invite', roomCode });
      if (this.activePeer?.username === username) {
        this.activeMessages.push(res.message);
        if (this.dialog.open) this.render();
      }
      synth.lockIn();
      this.bridge.toast(`Invited @${username} to Room ${roomCode}`);
      void this.refreshThreads();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Could not send invite.');
    }
  }

  private render(): void {
    if (this.user) {
      this.titleEl.textContent = `@${this.user.username} · ${this.user.displayName}`;
    } else {
      this.titleEl.textContent = this.authMode === 'login' ? 'Sign In' : 'Create @username';
    }

    for (const [id, btn] of this.tabBtns.entries()) {
      btn.setAttribute('aria-selected', String(this.tab === id));
      btn.disabled = !this.user && id !== 'account';
    }

    const showComposer = Boolean(this.user && this.tab === 'chat' && this.activePeer);
    this.composerEl.classList.toggle('hidden', !showComposer);
    if (showComposer) {
      const code = this.bridge.getRoomCode();
      this.composerInviteBtn.classList.toggle('hidden', !code);
      if (code) this.composerInviteBtn.textContent = `Invite ${code}`;
    }

    if (!this.user || this.tab === 'account') {
      this.renderAccountView();
      return;
    }
    if (this.tab === 'threads') {
      this.renderThreadsView();
      return;
    }
    this.renderChatView();
  }

  private renderAccountView(): void {
    if (!this.user) {
      const card = this.el('form', 'comms-card');
      const modeRow = this.el('div', 'comms-composer-row');
      const loginTab = this.el(
        'button',
        `comms-btn ${this.authMode === 'login' ? 'comms-btn-primary' : ''}`,
        'Sign In'
      );
      loginTab.type = 'button';
      loginTab.style.flex = '1';
      loginTab.addEventListener('click', () => {
        this.authMode = 'login';
        this.authError = '';
        this.render();
      });
      const regTab = this.el(
        'button',
        `comms-btn ${this.authMode === 'register' ? 'comms-btn-primary' : ''}`,
        'Register'
      );
      regTab.type = 'button';
      regTab.style.flex = '1';
      regTab.addEventListener('click', () => {
        this.authMode = 'register';
        this.authError = '';
        this.render();
      });
      modeRow.append(loginTab, regTab);

      const userInput = this.el('input', 'comms-input');
      userInput.name = 'username';
      userInput.autocomplete = 'username';
      userInput.placeholder = '@username (3-20 a-z, 0-9, _)';
      userInput.required = true;

      const displayInput = this.el('input', 'comms-input');
      displayInput.name = 'displayName';
      displayInput.placeholder = 'Display name (e.g. Aryan)';
      displayInput.maxLength = 32;
      if (this.authMode === 'login') displayInput.classList.add('hidden');
      else displayInput.required = true;

      const passInput = this.el('input', 'comms-input');
      passInput.type = 'password';
      passInput.name = 'password';
      passInput.autocomplete = this.authMode === 'login' ? 'current-password' : 'new-password';
      passInput.placeholder = 'Password (min 8 chars)';
      passInput.minLength = 8;
      passInput.required = true;

      const errEl = this.el('p', 'comms-error', this.authError);
      errEl.classList.toggle('hidden', !this.authError);

      const submitBtn = this.el(
        'button',
        'comms-btn comms-btn-primary',
        this.authMode === 'login' ? 'Sign In to Signal Studio' : 'Create Account'
      );
      submitBtn.type = 'submit';
      submitBtn.disabled = this.busy;

      card.addEventListener('submit', (e) => {
        e.preventDefault();
        if (this.busy) return;
        this.busy = true;
        this.authError = '';
        submitBtn.disabled = true;
        const username = userInput.value.trim();
        const password = passInput.value;
        const displayName = displayInput.value.trim() || username;
        void (this.authMode === 'login'
          ? loginAccount(username, password)
          : registerAccount(username, displayName, password)
        )
          .then((res) => {
            synth.lockIn();
            this.tab = 'threads';
            this.applyAuthState(res.user, res.memory);
            this.bridge.toast(`Signed in as @${res.user?.username ?? username}`);
          })
          .catch((err) => {
            this.authError = err instanceof Error ? err.message : 'Authentication failed.';
            this.render();
          })
          .finally(() => {
            this.busy = false;
            submitBtn.disabled = false;
          });
      });

      const guestNote = this.el(
        'p',
        'comms-muted',
        'Guest rooms stay open with zero sign-in required. Accounts add persistent German/Chess memory and @username messaging.'
      );

      card.append(modeRow, userInput, displayInput, passInput, errEl, submitBtn, guestNote);
      this.bodyEl.replaceChildren(card);
      return;
    }

    const german = (this.memory.german ?? {}) as {
      masteredIds?: string[];
      streakDays?: number;
      totalCorrect?: number;
    };
    const chess = loadChessStats();

    const profileCard = this.el('div', 'comms-card');
    const handleLine = this.el('strong', '', `@${this.user.username}`);
    const nameLine = this.el('p', 'comms-muted', `${this.user.displayName} · Cross-device memory active`);
    profileCard.append(handleLine, nameLine);

    const grid = this.el('div', 'comms-memory-grid');
    const stats: Array<[string, string]> = [
      ['Deutsch Mastered', String(Array.isArray(german.masteredIds) ? german.masteredIds.length : 0)],
      ['Study Streak', `${Number(german.streakDays ?? 0)} d`],
      ['Chess W / L / D', `${chess.wins} / ${chess.losses} / ${chess.draws}`],
      ['Games Played', String(chess.gamesPlayed)],
    ];
    for (const [label, val] of stats) {
      const box = this.el('div', 'comms-stat');
      box.append(this.el('span', '', label), this.el('b', '', val));
      grid.appendChild(box);
    }

    const syncBtn = this.el('button', 'comms-btn comms-btn-mint', 'Sync Memory Now');
    syncBtn.type = 'button';
    syncBtn.addEventListener('click', () => {
      syncBtn.disabled = true;
      const localGerman = (() => {
        try {
          return JSON.parse(localStorage.getItem('jv.deutsch.progress.v1') ?? '{}') as Record<
            string,
            unknown
          >;
        } catch {
          return {};
        }
      })();
      const localPrefs: Record<string, unknown> = {};
      try {
        localPrefs.callsign = localStorage.getItem('jv.name') ?? '';
        localPrefs.ashTone = localStorage.getItem('jv.ash.tone') ?? 'balanced';
      } catch {
        // Ignore
      }
      void saveUserMemory({
        german: localGerman,
        chess: loadChessStats() as unknown as Record<string, unknown>,
        preferences: localPrefs,
      })
        .then((res) => {
          this.memory = res.memory;
          this.bridge.toast('Account memory synced to Cloudflare D1.');
          this.render();
        })
        .catch((err) => {
          this.bridge.toast(err instanceof Error ? err.message : 'Sync failed.');
        })
        .finally(() => {
          syncBtn.disabled = false;
        });
    });

    const logoutBtn = this.el('button', 'comms-btn', 'Sign Out');
    logoutBtn.type = 'button';
    logoutBtn.addEventListener('click', () => {
      void logoutAccount().finally(() => {
        this.applyAuthState(null, null);
        this.bridge.toast('Signed out.');
      });
    });

    this.bodyEl.replaceChildren(profileCard, grid, syncBtn, logoutBtn);
  }

  private renderThreadsView(): void {
    const searchInput = this.el('input', 'comms-input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search @username to message or invite…';
    searchInput.value = this.searchQuery;
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value.trim().replace(/^@+/, '').toLowerCase();
      if (this.searchDebounceTimer !== null) window.clearTimeout(this.searchDebounceTimer);
      if (!this.searchQuery) {
        this.searchHits = [];
        this.renderListInto(listWrap);
        return;
      }
      this.searchDebounceTimer = window.setTimeout(() => {
        void searchUsers(this.searchQuery)
          .then((hits) => {
            this.searchHits = hits;
            this.renderListInto(listWrap);
          })
          .catch(() => {});
      }, 180);
    });

    const listWrap = this.el('div', 'comms-list');
    this.renderListInto(listWrap);
    this.bodyEl.replaceChildren(searchInput, listWrap);
  }

  private renderListInto(container: HTMLElement): void {
    const nodes: HTMLElement[] = [];
    const activeRoom = this.bridge.getRoomCode();

    if (this.searchQuery) {
      nodes.push(this.el('p', 'comms-muted', `Directory matches for "@${this.searchQuery}"`));
      if (this.searchHits.length === 0) {
        nodes.push(this.el('p', 'comms-muted', 'No matching @usernames found.'));
      } else {
        for (const u of this.searchHits) {
          nodes.push(this.buildUserRow(u, '', 0, activeRoom));
        }
      }
    } else {
      nodes.push(this.el('p', 'comms-muted', 'Recent Conversations'));
      if (this.threads.length === 0) {
        nodes.push(
          this.el('p', 'comms-muted', 'Search any @username above to start a DM or send a room invite.')
        );
      } else {
        for (const t of this.threads) {
          nodes.push(this.buildUserRow(t.peer, t.lastPreview, t.unreadCount, activeRoom));
        }
      }
    }
    container.replaceChildren(...nodes);
  }

  private buildUserRow(
    peer: AuthUserProfile,
    preview: string,
    unread: number,
    activeRoom: string | null
  ): HTMLElement {
    const row = this.el('div', 'comms-row');
    const mainBtn = this.el('button', 'comms-row-main');
    mainBtn.type = 'button';
    mainBtn.addEventListener('click', () => void this.openConversation(peer.username));

    const peerLine = this.el('div', 'comms-peer-line');
    const dotClass = peer.status === 'in_room' ? 'in_room' : peer.online ? 'online' : '';
    const dot = this.el('span', `comms-dot ${dotClass}`);
    const name = this.el('strong', '', peer.displayName);
    const handle = this.el('span', 'comms-handle', `@${peer.username}`);
    peerLine.append(dot, name, handle);

    const subText =
      preview ||
      (peer.status === 'in_room'
        ? 'Active in room'
        : peer.online
          ? 'Online now'
          : 'Tap to message');
    const sub = this.el('span', 'comms-muted', subText);
    mainBtn.append(peerLine, sub);
    row.appendChild(mainBtn);

    if (unread > 0) {
      row.appendChild(this.el('span', 'comms-badge', String(unread)));
    }
    if (activeRoom) {
      const invBtn = this.el('button', 'comms-btn comms-btn-mint', `Invite`);
      invBtn.type = 'button';
      invBtn.setAttribute('aria-label', `Invite @${peer.username} to Room ${activeRoom}`);
      invBtn.addEventListener('click', () => void this.sendRoomInvite(peer.username, activeRoom));
      row.appendChild(invBtn);
    }
    return row;
  }

  private renderChatView(): void {
    const peer = this.activePeer;
    if (!peer) {
      this.renderThreadsView();
      return;
    }

    const bar = this.el('div', 'comms-row');
    const backBtn = this.el('button', 'comms-btn', '←');
    backBtn.type = 'button';
    backBtn.setAttribute('aria-label', 'Back to threads');
    backBtn.addEventListener('click', () => {
      this.tab = 'threads';
      void this.refreshThreads();
      this.render();
    });

    const info = this.el('div', 'comms-peer-line');
    info.style.flex = '1';
    const dotClass = peer.status === 'in_room' ? 'in_room' : peer.online ? 'online' : '';
    info.append(
      this.el('span', `comms-dot ${dotClass}`),
      this.el('strong', '', peer.displayName),
      this.el('span', 'comms-handle', `@${peer.username}`)
    );
    bar.append(backBtn, info);

    const log = this.el('div', 'comms-chat-log');
    if (this.activeMessages.length === 0) {
      log.appendChild(
        this.el('p', 'comms-muted', `Start your conversation with @${peer.username}.`)
      );
    } else {
      for (const m of this.activeMessages) {
        const bubble = this.el('div', `comms-bubble ${m.mine ? 'mine' : ''}`);
        if (m.kind === 'image' && m.mediaKey) {
          const img = this.el('img', 'comms-bubble-img');
          img.src = buildMediaUrl(m.mediaKey);
          img.alt = `Photo from @${m.senderUsername}`;
          img.loading = 'lazy';
          bubble.appendChild(img);
        }
        if (m.body) {
          const p = this.el('p', '', m.body);
          p.style.margin = '0';
          bubble.appendChild(p);
        }
        if (m.kind === 'room_invite' && m.roomCode) {
          const joinCode = m.roomCode;
          const joinBtn = this.el(
            'button',
            'comms-btn comms-btn-primary',
            `Join Room ${joinCode}`
          );
          joinBtn.type = 'button';
          joinBtn.addEventListener('click', () => {
            this.dialog.close();
            void this.bridge.joinRoomCode(joinCode);
          });
          bubble.appendChild(joinBtn);
        }
        const meta = this.el(
          'div',
          'comms-bubble-meta',
          `${formatClockTime(m.createdAt)}${m.mine && m.readAt ? ' · Read' : ''}`
        );
        bubble.appendChild(meta);
        log.appendChild(bubble);
      }
    }

    this.bodyEl.replaceChildren(bar, log);
    requestAnimationFrame(() => {
      log.scrollTop = log.scrollHeight;
    });
  }
}
