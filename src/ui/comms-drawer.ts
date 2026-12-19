import '../styles/comms.css';
import { synth } from '../audio/synth';
import {
  addGroupMember,
  buildHubWsUrl,
  createGroup,
  fetchFriends,
  fetchGroupMessages,
  fetchGroups,
  fetchMe,
  fetchMessages,
  fetchThreads,
  loginAccount,
  logoutAccount,
  pinGroupMessage,
  reactToDmMessage,
  reactToGroupMessage,
  registerAccount,
  removeFriend,
  removeGroupMember,
  respondFriendRequest,
  saveUserMemory,
  searchUsers,
  sendDmMessage,
  sendFriendRequest,
  sendGroupMessage,
  sendGroupTyping,
  updateMyProfile,
  uploadMediaFile,
  type AuthUserProfile,
  type DmMessage,
  type DmReaction,
  type DmThreadSummary,
  type FriendsListResponse,
  type GroupMemberProfile,
  type GroupMessage,
  type GroupSummary,
  type UserMemoryData,
} from '../net/comms-api';
import {
  buildAvatarNode,
  buildVoicePlayer,
  startVoiceRecording,
  type ActiveVoiceRecording,
} from './comms-media';
import { getStudioModules, sanitizeModules, setStudioModules, subscribeStudioModules } from './modules';
import { disableWebPush, enableWebPush, getPushStatus } from './push-client';
import { loadChessStats } from '../net/chess-memory';

export interface CommsBridge {
  ensureRoom: () => Promise<string>;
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

export type DrawerTab = 'threads' | 'friends' | 'chat' | 'account';
const QUICK_REACTIONS = ['👍', '❤️', '🔥', '😂', '⚡', '👏'] as const;
const SQUAD_EMOJIS = ['⚡', '🔥', '🎮', '♟️', '🎧', '🚀', '☕', '🌙'] as const;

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
  private replyBannerEl!: HTMLElement;
  private replyBannerTextEl!: HTMLElement;
  private chatInputEl!: HTMLInputElement;
  private photoInputEl!: HTMLInputElement;
  private voiceBtnEl!: HTMLButtonElement;
  private sendBtnEl!: HTMLButtonElement;
  private composerInviteBtn!: HTMLButtonElement;

  private user: AuthUserProfile | null = null;
  private memory: UserMemoryData = { german: {}, chess: {}, preferences: {} };
  private threads: DmThreadSummary[] = [];
  private groups: GroupSummary[] = [];
  private friendsData: FriendsListResponse = { friends: [], incoming: [], outgoing: [] };
  private searchHits: AuthUserProfile[] = [];
  private searchQuery = '';
  private activePeer: AuthUserProfile | null = null;
  private activeMessages: DmMessage[] = [];
  private activeGroup: GroupSummary | null = null;
  private activeGroupMembers: GroupMemberProfile[] = [];
  private activeGroupMessages: GroupMessage[] = [];
  private replyTarget: { id: string; senderUsername: string; kind: string; body: string | null; roomCode: string | null } | null = null;
  private reactingMsgId: string | null = null;
  private heartbeat = 0;
  private typingFromUsers = new Map<string, number>();
  private groupTypingMap = new Map<string, Map<string, number>>();
  private activeRecording: ActiveVoiceRecording | null = null;

  private showCreateGroup = false;
  private showManageGroup = false;
  private newGroupName = '';
  private newGroupEmoji = '⚡';
  private newGroupSelected = new Set<string>();
  private newGroupExtraUser = '';

  private tab: DrawerTab = 'account';
  private authMode: 'login' | 'register' = 'login';
  private authError = '';
  private busy = false;

  private hubWs: WebSocket | null = null;
  private hubReconnectTimer: number | null = null;
  private hubAttempt = 0;

  private searchDebounceTimer: number | null = null;
  private lastTypingSentAt = 0;
  private typingStopTimer: number | null = null;
  private toastTimer: number | null = null;

  constructor(bridge: CommsBridge) {
    this.bridge = bridge;
    this.dialog = this.buildDialog();
    this.inviteToastEl = this.buildInviteToast();
    document.body.append(this.dialog, this.inviteToastEl);
    const activity = new MutationObserver(() => this.syncRoomPresence());
    activity.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
    const theater=document.getElementById('watchTheater');
    if (theater) activity.observe(theater,{attributes:true,attributeFilter:['class']});
    subscribeStudioModules(() => {
      if (this.dialog.open && this.tab === 'account') this.render();
    });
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
    const eyebrow = this.el('span', 'comms-eyebrow', 'FRIENDS & @USERNAME MESSENGER');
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
      ['friends', 'Friends'],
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
    this.replyBannerEl = this.el('div', 'comms-reply-banner hidden');
    this.replyBannerTextEl = this.el('span');
    const cancelReplyBtn = this.el('button', 'comms-mini-chip', 'Cancel');
    cancelReplyBtn.type = 'button';
    cancelReplyBtn.addEventListener('click', () => {
      this.replyTarget = null;
      this.renderReplyBanner();
    });
    this.replyBannerEl.append(this.replyBannerTextEl, cancelReplyBtn);

    this.photoInputEl = this.el('input');
    this.photoInputEl.type = 'file';
    this.photoInputEl.accept = 'image/png,image/jpeg,image/webp,image/*';
    this.photoInputEl.hidden = true;
    this.photoInputEl.addEventListener('change', () => {
      const file = this.photoInputEl.files?.[0];
      this.photoInputEl.value = '';
      if (file) void this.handlePhotoUploadAndSend(file);
    });

    const rowTop = this.el('div', 'comms-composer-row');
    const rowTools = this.el('div', 'comms-composer-tools');
    const photoBtn = this.el('button', 'comms-btn comms-tool-btn', '📷 Photo');
    photoBtn.type = 'button';
    photoBtn.setAttribute('aria-label', 'Send photo');
    photoBtn.addEventListener('click', () => {
      synth.tap();
      this.photoInputEl.click();
    });

    this.voiceBtnEl = this.el('button', 'comms-btn comms-rec-btn comms-tool-btn', '🎤 Voice');
    this.voiceBtnEl.type = 'button';
    this.voiceBtnEl.setAttribute('aria-label', 'Record voice note');
    this.voiceBtnEl.addEventListener('click', () => void this.toggleVoiceNoteRecord());

    this.composerInviteBtn = this.el('button', 'comms-btn comms-btn-mint comms-tool-btn', 'Invite');
    this.composerInviteBtn.type = 'button';
    this.composerInviteBtn.addEventListener('click', () => {
      if (this.activeGroup) void this.sendSquadCallInvite(this.activeGroup.id);
      else if (this.activePeer) void this.sendRoomInvite(this.activePeer.username);
    });

    this.chatInputEl = this.el('input', 'comms-input');
    this.chatInputEl.type = 'text';
    this.chatInputEl.maxLength = 1000;
    this.chatInputEl.placeholder = 'Message @user…';
    this.chatInputEl.addEventListener('input', () => this.notifyTypingActive());
    this.chatInputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void this.handleSendText();
      }
    });

    this.sendBtnEl = this.el('button', 'comms-btn comms-btn-primary', 'Send');
    this.sendBtnEl.type = 'button';
    this.sendBtnEl.addEventListener('click', () => void this.handleSendText());

    rowTop.append(this.chatInputEl, this.sendBtnEl);
    rowTools.append(photoBtn, this.voiceBtnEl, this.composerInviteBtn);
    this.composerEl.append(this.replyBannerEl, this.photoInputEl, rowTop, rowTools);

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
    const title = this.el('strong','',msg.body?.startsWith('Chess challenge') ? `Chess challenge from @${msg.senderUsername}` : `@${msg.senderUsername} invited you to Room ${code}`);
    const sub = this.el('p', 'comms-muted', '1-tap join switches directly into the 4-digit session.');
    const actions = this.el('div', 'comms-composer-row');
    const joinBtn = this.el('button', 'comms-btn comms-btn-primary', `Join ${code}`);
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      this.dialog.close();
      void this.bridge.joinRoomCode(code).then(()=>{if (msg.body?.startsWith('Chess challenge')) document.getElementById('openChess')?.click();});
    });
    const dismissBtn = this.el('button', 'comms-btn', 'Dismiss');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
    });
    actions.append(joinBtn, dismissBtn);
    this.inviteToastEl.replaceChildren(title, sub, actions);
    this.inviteToastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.inviteToastEl.classList.add('hidden'), 12_000);
  }

  private showGroupInviteNotification(msg: GroupMessage): void {
    const code = msg.roomCode;
    if (!code) return;
    const title = this.el(
      'strong',
      '',
      `${msg.groupEmoji || '⚡'} ${msg.groupName || 'Squad'} · Call ${code}`
    );
    const sub = this.el('p', 'comms-muted', `@${msg.senderUsername} started a Squad Call.`);
    const actions = this.el('div', 'comms-composer-row');
    const joinBtn = this.el('button', 'comms-btn comms-btn-primary', `Join ${code}`);
    joinBtn.type = 'button';
    joinBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      this.dialog.close();
      void this.bridge.joinRoomCode(code);
    });
    const openBtn = this.el('button', 'comms-btn', 'Open');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      void this.openGroupChat(msg.groupId).then(() => {
        if (!this.dialog.open) this.dialog.showModal();
      });
    });
    const dismissBtn = this.el('button', 'comms-btn', '✕');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => this.inviteToastEl.classList.add('hidden'));
    actions.append(joinBtn, openBtn, dismissBtn);
    this.inviteToastEl.replaceChildren(title, sub, actions);
    this.inviteToastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.inviteToastEl.classList.add('hidden'), 12_000);
  }

  private showActionToast(
    heading: string,
    preview: string,
    onOpen: () => void
  ): void {
    const title = this.el('strong', '', heading);
    const sub = this.el('p', 'comms-muted', preview);
    const actions = this.el('div', 'comms-composer-row');
    const openBtn = this.el('button', 'comms-btn comms-btn-primary', 'Open');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      onOpen();
    });
    const dismissBtn = this.el('button', 'comms-btn', '✕');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => this.inviteToastEl.classList.add('hidden'));
    actions.append(openBtn, dismissBtn);
    this.inviteToastEl.replaceChildren(title, sub, actions);
    this.inviteToastEl.classList.remove('hidden');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.inviteToastEl.classList.add('hidden'), 7000);
  }

  private showFriendRequestToast(username: string, displayName: string): void {
    const title = this.el('strong', '', `Friend request from @${username}`);
    const sub = this.el('p', 'comms-muted', `${displayName} wants to join your Friends Circle.`);
    const actions = this.el('div', 'comms-composer-row');
    const acceptBtn = this.el('button', 'comms-btn comms-btn-primary', 'Accept');
    acceptBtn.type = 'button';
    acceptBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      void respondFriendRequest(username, true).then(() => {
        synth.lockIn();
        this.bridge.toast(`@${username} added to Friends!`);
        void this.refreshFriends();
      });
    });
    const viewBtn = this.el('button', 'comms-btn', 'View');
    viewBtn.type = 'button';
    viewBtn.addEventListener('click', () => {
      this.inviteToastEl.classList.add('hidden');
      void this.open('friends');
    });
    const dismissBtn = this.el('button', 'comms-btn', '✕');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', () => this.inviteToastEl.classList.add('hidden'));
    actions.append(acceptBtn, viewBtn, dismissBtn);
    this.inviteToastEl.replaceChildren(title, sub, actions);
    this.inviteToastEl.classList.remove('hidden');
  }

  private notifyTypingActive(): void {
    const now = Date.now();
    if (this.activeGroup) {
      if (now - this.lastTypingSentAt > 1400) {
        this.lastTypingSentAt = now;
        void sendGroupTyping(this.activeGroup.id, true);
      }
      if (this.typingStopTimer !== null) window.clearTimeout(this.typingStopTimer);
      const gid = this.activeGroup.id;
      this.typingStopTimer = window.setTimeout(() => {
        this.typingStopTimer = null;
        void sendGroupTyping(gid, false);
      }, 2400);
      return;
    }
    if (!this.activePeer || !this.hubWs || this.hubWs.readyState !== WebSocket.OPEN) return;
    if (now - this.lastTypingSentAt > 1400) {
      this.lastTypingSentAt = now;
      try {
        this.hubWs.send(
          JSON.stringify({ type: 'dm:typing', toUserId: this.activePeer.id, active: true })
        );
      } catch {}
    }
    if (this.typingStopTimer !== null) window.clearTimeout(this.typingStopTimer);
    const targetId = this.activePeer.id;
    this.typingStopTimer = window.setTimeout(() => {
      this.typingStopTimer = null;
      if (this.hubWs?.readyState === WebSocket.OPEN) {
        try {
          this.hubWs.send(JSON.stringify({ type: 'dm:typing', toUserId: targetId, active: false }));
        } catch {}
      }
    }, 2400);
  }

  private clearTypingStop(): void {
    if (this.typingStopTimer !== null) {
      window.clearTimeout(this.typingStopTimer);
      this.typingStopTimer = null;
    }
    if (this.activeGroup) {
      void sendGroupTyping(this.activeGroup.id, false);
      return;
    }
    if (this.activePeer && this.hubWs?.readyState === WebSocket.OPEN) {
      try {
        this.hubWs.send(
          JSON.stringify({ type: 'dm:typing', toUserId: this.activePeer.id, active: false })
        );
      } catch {}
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
      void Promise.all([this.refreshThreads(), this.refreshGroups(), this.refreshFriends()]);
    } else {
      this.activeRecording?.cancel();
      this.activeRecording = null;
      this.threads = [];
      this.groups = [];
      this.friendsData = { friends: [], incoming: [], outgoing: [] };
      this.activePeer = null;
      this.activeMessages = [];
      this.activeGroup = null;
      this.activeGroupMembers = [];
      this.activeGroupMessages = [];
      this.replyTarget = null;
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
        recentGames: Array.isArray(this.memory.chess.recentGames) ? this.memory.chess.recentGames : local.recentGames,
        wins: Math.max(local.wins, Number(srv.wins ?? 0) || 0),
        losses: Math.max(local.losses, Number(srv.losses ?? 0) || 0),
        draws: Math.max(local.draws, Number(srv.draws ?? 0) || 0),
        gamesPlayed: Math.max(local.gamesPlayed, Number(srv.gamesPlayed ?? 0) || 0),
        lastPlayedAt: Math.max(local.lastPlayedAt, Number(srv.lastPlayedAt ?? 0) || 0),
      };
      try {
        localStorage.setItem('jv.chess.stats.v1', JSON.stringify(merged));
      } catch {}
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
        if (typeof prefs.finish === 'string' && ['gold','titanium','carbon','blueprint'].includes(prefs.finish)) {
          document.querySelector<HTMLButtonElement>(`[data-finish="${prefs.finish}"]`)?.click();
        }
        if (prefs.modules && typeof prefs.modules === 'object') {
          setStudioModules(sanitizeModules(prefs.modules), true);
        }
      } catch {}
    }
  }

  private totalUnread(): number {
    const dmUnread = this.threads.reduce((acc, t) => acc + (t.unreadCount || 0), 0);
    const grpUnread = this.groups.reduce((acc, g) => acc + (g.unreadCount || 0), 0);
    return dmUnread + grpUnread + this.friendsData.incoming.length;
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
          status: document.querySelector('#chessDialog[open]') ? 'chess_match'
            : document.querySelector('#deutschDialog[open]') ? 'german_drill'
            : code && !document.getElementById('watchTheater')?.classList.contains('hidden') ? 'watch_party'
            : code ? 'in_room' : 'online',
        })
      );
    } catch {}
    if (this.dialog.open) this.render();
  }

  private connectHubWs(): void {
    if (!this.user) return;
    if (
      this.hubWs &&
      (this.hubWs.readyState === WebSocket.OPEN || this.hubWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    const ws = new WebSocket(buildHubWsUrl());
    this.hubWs = ws;

    ws.onopen = () => {
      if (this.hubWs !== ws) return;
      clearInterval(this.heartbeat);
      this.heartbeat=window.setInterval(()=>{if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify({type:"ping"}));},45000);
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
          (['online','in_room','chess_match','watch_party','german_drill'].includes(String(packet.status)) ? packet.status : 'offline') as AuthUserProfile['status'];
        const online = packet.online === true;
        const roomCode = typeof packet.roomCode === 'string' ? packet.roomCode : null;
        const apply = (u: AuthUserProfile, allowRoom: boolean) => {
          if (u.id === packet.userId) {
            u.online = online;
            u.status = status;
            if (allowRoom) u.roomCode = roomCode;
          }
        };
        for (const t of this.threads) apply(t.peer, false);
        for (const u of this.searchHits) apply(u, u.friendStatus === 'accepted');
        for (const u of this.friendsData.friends) apply(u, true);
        if (this.activePeer) apply(this.activePeer, false);
        if (this.dialog.open) this.render();
        return;
      }

      if (packet.type === 'dm:typing' && typeof packet.fromUsername === 'string') {
        const from = packet.fromUsername;
        if (packet.active === true) {
          this.typingFromUsers.set(from, Date.now() + 3000);
          window.setTimeout(() => {
            const exp = this.typingFromUsers.get(from) ?? 0;
            if (exp <= Date.now()) {
              this.typingFromUsers.delete(from);
              if (this.dialog.open) this.render();
            }
          }, 3100);
        } else {
          this.typingFromUsers.delete(from);
        }
        if (this.dialog.open && (this.tab === 'chat' || this.tab === 'threads')) {
          this.render();
        }
        return;
      }

      if (packet.type === 'dm:react' && typeof packet.messageId === 'string') {
        const target = this.activeMessages.find((m) => m.id === packet.messageId);
        if (target && Array.isArray(packet.reactions)) {
          target.reactions = packet.reactions as DmReaction[];
          if (this.dialog.open && this.tab === 'chat') this.render();
        }
        return;
      }

      if (packet.type === 'friend:request' && packet.user && typeof packet.user === 'object') {
        const u = packet.user as { username?: string; displayName?: string };
        if (u.username) {
          synth.lockIn();
          this.showFriendRequestToast(u.username, u.displayName || u.username);
          void this.refreshFriends();
        }
        return;
      }

      if (packet.type === 'friend:accepted' && packet.user && typeof packet.user === 'object') {
        const u = packet.user as { username?: string };
        if (u.username) {
          synth.lockIn();
          this.bridge.toast(`@${u.username} accepted your friend request!`);
          void this.refreshFriends();
        }
        return;
      }

      if (packet.type === 'typing' && packet.scope === 'group' && typeof packet.groupId === 'string' && typeof packet.fromUsername === 'string') {
        const gid = packet.groupId;
        const from = packet.fromUsername;
        let map = this.groupTypingMap.get(gid);
        if (!map) {
          map = new Map();
          this.groupTypingMap.set(gid, map);
        }
        if (packet.active === true) {
          map.set(from, Date.now() + 3000);
          window.setTimeout(() => {
            const exp = this.groupTypingMap.get(gid)?.get(from) ?? 0;
            if (exp <= Date.now()) {
              this.groupTypingMap.get(gid)?.delete(from);
              if (this.dialog.open) this.render();
            }
          }, 3100);
        } else {
          map.delete(from);
        }
        if (this.dialog.open && (this.tab === 'chat' || this.tab === 'threads')) this.render();
        return;
      }

      if (packet.type === 'group:created') {
        void this.refreshGroups();
        if (typeof packet.byUsername === 'string') {
          this.bridge.toast(`@${packet.byUsername} added you to a squad!`);
        }
        return;
      }

      if (packet.type === 'group:pin' && typeof packet.groupId === 'string') {
        if (this.activeGroup?.id === packet.groupId) {
          this.activeGroup.pinnedMessageId = (packet.pinnedMessageId as string | null) ?? null;
          this.activeGroup.pinnedMessage = (packet.pinnedMessage as GroupSummary['pinnedMessage']) ?? null;
          if (this.dialog.open && this.tab === 'chat') this.render();
        }
        return;
      }

      if (packet.type === 'group:reaction' && typeof packet.groupId === 'string' && typeof packet.messageId === 'string') {
        if (this.activeGroup?.id === packet.groupId) {
          const target = this.activeGroupMessages.find((m) => m.id === packet.messageId);
          if (target && Array.isArray(packet.reactions)) {
            const prevMine = new Set((target.reactions ?? []).filter((r) => r.mine).map((r) => r.emoji));
            target.reactions = (packet.reactions as Array<{ emoji: string; count: number }>).map((r) => ({
              emoji: r.emoji,
              count: r.count,
              mine: prevMine.has(r.emoji),
            }));
            if (this.dialog.open && this.tab === 'chat') this.render();
          }
        }
        return;
      }

      if ((packet.type === 'group:message' || packet.type === 'group:invite') && packet.message) {
        const msg = packet.message as GroupMessage;
        this.groupTypingMap.get(msg.groupId)?.delete(msg.senderUsername);
        const incoming: GroupMessage = { ...msg, mine: msg.senderId === this.user?.id };
        const viewingThisGroup = this.dialog.open && this.tab === 'chat' && this.activeGroup?.id === incoming.groupId;
        if (
          this.activeGroup?.id === incoming.groupId &&
          !this.activeGroupMessages.some((m) => m.id === incoming.id)
        ) {
          this.activeGroupMessages.push(incoming);
          if (viewingThisGroup) this.render();
        }
        if (packet.type === 'group:invite' && incoming.roomCode) {
          synth.lockIn();
          this.showGroupInviteNotification(incoming);
        } else {
          synth.tap();
          if (!viewingThisGroup && !incoming.mine) {
            const preview =
              incoming.kind === 'image'
                ? 'Sent a photo'
                : incoming.kind === 'voice'
                  ? 'Sent a voice note'
                  : (incoming.body ?? '').slice(0, 72);
            this.showActionToast(
              `${incoming.groupEmoji || '⚡'} ${incoming.groupName || 'Squad'} · @${incoming.senderUsername}`,
              preview,
              () => void this.openGroupChat(incoming.groupId).then(() => { if (!this.dialog.open) this.dialog.showModal(); })
            );
          }
        }
        void this.refreshGroups();
        return;
      }

      if ((packet.type === 'dm:message' || packet.type === 'dm:invite') && packet.message) {
        const msg = packet.message as DmMessage;
        this.typingFromUsers.delete(msg.senderUsername);
        const incoming: DmMessage = { ...msg, mine: msg.senderId === this.user?.id };
        const viewingThisDm =
          this.dialog.open && this.tab === 'chat' && !this.activeGroup && this.activePeer?.username === incoming.senderUsername;
        if (
          this.activePeer &&
          this.activePeer.username === incoming.senderUsername &&
          !this.activeMessages.some((m) => m.id === incoming.id)
        ) {
          this.activeMessages.push(incoming);
          if (viewingThisDm) {
            this.render();
          }
        }
        if (packet.type === 'dm:invite' && incoming.roomCode) {
          synth.lockIn();
          this.showInviteNotification(incoming);
        } else {
          synth.tap();
          if (!viewingThisDm && !incoming.mine) {
            const preview =
              incoming.kind === 'image'
                ? 'Sent a photo'
                : incoming.kind === 'voice'
                  ? 'Sent a voice note'
                  : (incoming.body ?? '').slice(0, 72);
            this.showActionToast(`@${incoming.senderUsername}`, preview, () => {
              void this.openConversation(incoming.senderUsername).then(() => {
                if (!this.dialog.open) this.dialog.showModal();
              });
            });
          }
        }
        void this.refreshThreads();
      }
    };

    ws.onclose = () => {
      if (this.hubWs !== ws) return;
      clearInterval(this.heartbeat);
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
    clearInterval(this.heartbeat);
    if (this.hubReconnectTimer !== null) {
      window.clearTimeout(this.hubReconnectTimer);
      this.hubReconnectTimer = null;
    }
    try {
      this.hubWs?.close();
    } catch {}
    this.hubWs = null;
  }

  async open(tab?: DrawerTab): Promise<void> {
    if (tab) {
      this.tab = this.user ? tab : 'account';
    } else {
      this.tab = this.user ? (this.activePeer || this.activeGroup ? 'chat' : 'threads') : 'account';
    }
    if (this.user) {
      void Promise.all([this.refreshThreads(), this.refreshGroups(), this.refreshFriends()]);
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
    if (tab === 'chat' && !this.activePeer && !this.activeGroup) {
      this.tab = 'threads';
      this.render();
      return;
    }
    this.tab = tab;
    if (this.user) {
      if (tab === 'threads') void Promise.all([this.refreshThreads(), this.refreshGroups()]);
      if (tab === 'friends') void this.refreshFriends();
    }
    this.render();
  }

  private async refreshThreads(): Promise<void> {
    if (!this.user) return;
    try {
      this.threads = await fetchThreads();
      this.notifyAuth();
      if (this.dialog.open && this.tab === 'threads') this.render();
    } catch {}
  }

  private async refreshGroups(): Promise<void> {
    if (!this.user) return;
    try {
      this.groups = await fetchGroups();
      this.notifyAuth();
      if (this.dialog.open && this.tab === 'threads') this.render();
    } catch {}
  }

  private async refreshFriends(): Promise<void> {
    if (!this.user) return;
    try {
      this.friendsData = await fetchFriends();
      this.notifyAuth();
      if (this.dialog.open && this.tab === 'friends') this.render();
    } catch {}
  }

  private async openConversation(username: string): Promise<void> {
    if (!this.user) return;
    this.busy = true;
    try {
      const data = await fetchMessages(username);
      this.activeGroup = null;
      this.activeGroupMembers = [];
      this.activeGroupMessages = [];
      this.showManageGroup = false;
      this.activePeer = data.peer;
      this.activeMessages = data.messages;
      this.replyTarget = null;
      this.reactingMsgId = null;
      this.tab = 'chat';
      await this.refreshThreads();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Unable to open chat.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async openGroupChat(groupId: string): Promise<void> {
    if (!this.user) return;
    this.busy = true;
    try {
      const data = await fetchGroupMessages(groupId);
      this.activePeer = null;
      this.activeMessages = [];
      this.activeGroup = data.group;
      this.activeGroupMembers = data.members;
      this.activeGroupMessages = data.messages;
      this.replyTarget = null;
      this.reactingMsgId = null;
      this.tab = 'chat';
      await this.refreshGroups();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Unable to open squad.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private renderReplyBanner(): void {
    if (!this.replyTarget) {
      this.replyBannerEl.classList.add('hidden');
      return;
    }
    const snippet =
      this.replyTarget.body ||
      (this.replyTarget.kind === 'image'
        ? 'Photo'
        : this.replyTarget.kind === 'voice'
          ? 'Voice note'
          : `Room ${this.replyTarget.roomCode ?? ''}`);
    this.replyBannerTextEl.textContent = `Replying to @${this.replyTarget.senderUsername}: ${snippet.slice(0, 60)}`;
    this.replyBannerEl.classList.remove('hidden');
  }

  private async handleSendText(): Promise<void> {
    if ((!this.activePeer && !this.activeGroup) || this.busy) return;
    const text = this.chatInputEl.value.trim();
    if (!text) return;
    this.clearTypingStop();
    this.busy = true;
    this.sendBtnEl.disabled = true;
    try {
      if (this.activeGroup) {
        const res = await sendGroupMessage(this.activeGroup.id, {
          kind: 'text',
          body: text,
          replyToId: this.replyTarget?.id,
        });
        this.chatInputEl.value = '';
        this.replyTarget = null;
        if (!this.activeGroupMessages.some((m) => m.id === res.message.id)) {
          this.activeGroupMessages.push(res.message);
        }
        void this.refreshGroups();
      } else if (this.activePeer) {
        const res = await sendDmMessage(this.activePeer.username, {
          kind: 'text',
          body: text,
          replyToId: this.replyTarget?.id,
        });
        this.chatInputEl.value = '';
        this.replyTarget = null;
        if (!this.activeMessages.some((m) => m.id === res.message.id)) {
          this.activeMessages.push(res.message);
        }
        void this.refreshThreads();
      }
      synth.tap();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(8);
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Failed to send message.');
    } finally {
      this.busy = false;
      this.sendBtnEl.disabled = false;
      this.render();
    }
  }

  private async handlePhotoUploadAndSend(file: File): Promise<void> {
    if ((!this.activePeer && !this.activeGroup) || this.busy) return;
    this.busy = true;
    this.bridge.toast('Compressing photo under 300 KB…');
    try {
      const mediaKey = await uploadMediaFile(file, 'image');
      if (this.activeGroup) {
        const res = await sendGroupMessage(this.activeGroup.id, {
          kind: 'image',
          mediaKey,
          replyToId: this.replyTarget?.id,
        });
        this.activeGroupMessages.push(res.message);
        void this.refreshGroups();
      } else if (this.activePeer) {
        const res = await sendDmMessage(this.activePeer.username, {
          kind: 'image',
          mediaKey,
          replyToId: this.replyTarget?.id,
        });
        this.activeMessages.push(res.message);
        void this.refreshThreads();
      }
      this.replyTarget = null;
      synth.tap();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(10);
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Photo upload failed.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async toggleVoiceNoteRecord(): Promise<void> {
    if (!this.activePeer && !this.activeGroup) return;
    if (this.activeRecording) {
      const rec = this.activeRecording;
      this.activeRecording = null;
      this.voiceBtnEl.classList.remove('is-recording');
      this.voiceBtnEl.textContent = '🎤 Voice';
      const file = await rec.stop();
      if (!file) {
        this.bridge.toast('Voice note was empty or exceeded 250 KB.');
        return;
      }
      await this.uploadAndSendVoiceFile(file);
      return;
    }
    try {
      this.voiceBtnEl.classList.add('is-recording');
      this.voiceBtnEl.textContent = '■ 0s';
      const rec = await startVoiceRecording(
        (sec) => {
          if (this.activeRecording) this.voiceBtnEl.textContent = `■ ${sec}s`;
        },
        (file) => {
          this.activeRecording = null;
          this.voiceBtnEl.classList.remove('is-recording');
          this.voiceBtnEl.textContent = '🎤';
          if (file) void this.uploadAndSendVoiceFile(file);
        }
      );
      this.activeRecording = rec;
    } catch (err) {
      this.voiceBtnEl.classList.remove('is-recording');
      this.voiceBtnEl.textContent = '🎤 Voice';
      this.bridge.toast(err instanceof Error ? err.message : 'Microphone access denied.');
    }
  }

  private async uploadAndSendVoiceFile(file: File): Promise<void> {
    this.busy = true;
    try {
      const mediaKey = await uploadMediaFile(file, 'voice');
      if (this.activeGroup) {
        const res = await sendGroupMessage(this.activeGroup.id, {
          kind: 'voice',
          mediaKey,
          replyToId: this.replyTarget?.id,
        });
        this.activeGroupMessages.push(res.message);
        void this.refreshGroups();
      } else if (this.activePeer) {
        const res = await sendDmMessage(this.activePeer.username, {
          kind: 'voice',
          mediaKey,
          replyToId: this.replyTarget?.id,
        });
        this.activeMessages.push(res.message);
        void this.refreshThreads();
      }
      this.replyTarget = null;
      synth.tap();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(10);
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Voice note upload failed.');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private async sendSquadCallInvite(groupId: string): Promise<void> {
    try {
      const roomCode = await this.bridge.ensureRoom();
      const res = await sendGroupMessage(groupId, { kind: 'room_invite', roomCode });
      if (this.activeGroup?.id === groupId) {
        this.activeGroupMessages.push(res.message);
        if (this.dialog.open) this.render();
      }
      synth.lockIn();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(12);
      this.bridge.toast(`Squad Call posted · Room ${roomCode}`);
      void this.refreshGroups();
    } catch (err) {
      this.bridge.toast(err instanceof Error ? err.message : 'Could not start Squad Call.');
    }
  }

  private inviteActions(username: string) {
    const group = this.el('div','comms-row-actions');
    for (const chess of [false,true]) {
      const b = this.el('button','comms-btn',chess ? 'Chess challenge' : 'Invite');
      b.onclick = () => { b.disabled=true; void this.sendRoomInvite(username,chess).finally(()=>{b.disabled=false;}); };
      group.append(b);
    }
    return group;
  }

  private async sendRoomInvite(username: string, chess = false): Promise<void> {
    try {
      const roomCode = await this.bridge.ensureRoom();
      const res = await sendDmMessage(username, { kind: 'room_invite', roomCode, chess });
      if (chess) {this.dialog.close();document.getElementById('openChess')?.click();}
      if (this.activePeer?.username === username) {
        this.activeMessages.push(res.message);
        if (this.dialog.open) this.render();
      }
      synth.lockIn();
      if (typeof navigator.vibrate === 'function') navigator.vibrate(12);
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

    const reqCount = this.friendsData.incoming.length;
    for (const [id, btn] of this.tabBtns.entries()) {
      btn.setAttribute('aria-selected', String(this.tab === id));
      btn.disabled = !this.user && id !== 'account';
      if (id === 'friends') {
        btn.textContent = reqCount > 0 ? `Friends (${reqCount})` : 'Friends';
      }
    }

    const showComposer = Boolean(this.user && this.tab === 'chat' && (this.activePeer || this.activeGroup));
    this.composerEl.classList.toggle('hidden', !showComposer);
    if (showComposer) {
      const code = this.bridge.getRoomCode();
      this.composerInviteBtn.classList.remove('hidden');
      this.composerInviteBtn.textContent = this.activeGroup
        ? (code ? `Call ${code}` : 'Squad Call')
        : (code ? `Invite ${code}` : 'Invite');
      this.chatInputEl.placeholder = this.activeGroup
        ? `Message ${this.activeGroup.name}…`
        : `Message @${this.activePeer?.username ?? 'user'}…`;
      this.renderReplyBanner();
    }

    if (!this.user || this.tab === 'account') {
      this.renderAccountView();
      return;
    }
    if (this.tab === 'threads') {
      this.renderThreadsView();
      return;
    }
    if (this.tab === 'friends') {
      this.renderFriendsView();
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
        'Guest rooms stay open with zero sign-in required. Accounts add persistent German/Chess memory, Friends, and @username chat.'
      );

      card.append(modeRow, userInput, displayInput, passInput, errEl, submitBtn, guestNote);
      this.bodyEl.replaceChildren(card);
      return;
    }

    const german = (this.memory.german ?? {}) as {
      masteredIds?: string[];
      streakDays?: number;
    };
    const chess = loadChessStats();

    const profileCard = this.el('div', 'comms-card');
    const topRow = this.el('div', 'comms-profile-top');
    topRow.appendChild(buildAvatarNode(this.user.displayName, this.user.avatarKey, 'is-lg'));
    const topMeta = this.el('div');
    topMeta.style.minWidth = '0';
    topMeta.style.flex = '1';
    const handleLine = this.el('strong', '', `@${this.user.username}`);
    const nameLine = this.el('p', 'comms-muted', `${this.user.displayName} · Cross-device D1 memory active`);
    topMeta.append(handleLine, nameLine);
    if (this.user.statusText) {
      topMeta.appendChild(this.el('p', 'comms-status-line', this.user.statusText));
    }

    const avatarInput = this.el('input');
    avatarInput.type = 'file';
    avatarInput.accept = 'image/png,image/jpeg,image/webp,image/*';
    avatarInput.hidden = true;
    avatarInput.addEventListener('change', () => {
      const f = avatarInput.files?.[0];
      avatarInput.value = '';
      if (!f || !this.user) return;
      void uploadMediaFile(f, 'avatar')
        .then(async (mediaKey) => {
          const updated = await updateMyProfile({ avatarKey: mediaKey });
          this.user = updated.user;
          this.notifyAuth();
          this.bridge.toast('Profile avatar updated.');
          this.render();
        })
        .catch((err) => {
          this.bridge.toast(err instanceof Error ? err.message : 'Avatar upload failed.');
        });
    });

    const avatarBtn = this.el('button', 'comms-btn', 'Avatar');
    avatarBtn.type = 'button';
    avatarBtn.addEventListener('click', () => avatarInput.click());
    topRow.append(topMeta, avatarBtn, avatarInput);

    const statusForm = this.el('form', 'comms-composer-row');
    const statusInput = this.el('input', 'comms-input');
    statusInput.type = 'text';
    statusInput.maxLength = 48;
    statusInput.placeholder = 'Set status (e.g. Down for chess)…';
    statusInput.value = this.user.statusText ?? '';
    const saveStatusBtn = this.el('button', 'comms-btn comms-btn-primary', 'Save');
    saveStatusBtn.type = 'submit';
    statusForm.addEventListener('submit', (e) => {
      e.preventDefault();
      saveStatusBtn.disabled = true;
      void updateMyProfile({ statusText: statusInput.value.trim() || null })
        .then((res) => {
          this.user = res.user;
          this.notifyAuth();
          this.bridge.toast(res.user.statusText ? 'Status updated.' : 'Status cleared.');
          this.render();
        })
        .catch((err) => this.bridge.toast(err instanceof Error ? err.message : 'Could not save status.'))
        .finally(() => { saveStatusBtn.disabled = false; });
    });
    statusForm.append(statusInput, saveStatusBtn);
    profileCard.append(topRow, statusForm);

    const modsCard = this.el('div', 'comms-card comms-modules-card');
    modsCard.appendChild(this.el('strong', '', 'Studio Modules'));
    const curMods = getStudioModules();
    const modDefs: Array<[keyof typeof curMods, string]> = [
      ['german', 'Deutsch Lab & Goethe AI — German trainer, voice drills & exam tools'],
      ['chess', '3D Hardware Chess — solo sparring & room matches'],
      ['thermal', 'Thermal Snap-Strip — B&W camera booth & ephemeral room wall'],
    ];
    for (const [key, label] of modDefs) {
      const lbl = this.el('label', 'comms-mod-row');
      lbl.appendChild(this.el('span', '', label));
      const box = this.el('input');
      box.type = 'checkbox';
      box.checked = curMods[key];
      box.addEventListener('change', () => {
        const nextMods = setStudioModules({ [key]: box.checked });
        this.memory.preferences = { ...(this.memory.preferences ?? {}), modules: nextMods };
        void saveUserMemory({ preferences: { modules: nextMods } }, this.user?.id).catch(() => {});
      });
      lbl.appendChild(box);
      modsCard.appendChild(lbl);
    }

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
          return JSON.parse(localStorage.getItem('jv.deutsch.progress.v1') ?? '{}') as Record<string, unknown>;
        } catch {
          return {};
        }
      })();
      const localPrefs: Record<string, unknown> = {};
      try {
        localPrefs.callsign = localStorage.getItem('jv.name') ?? '';
        localPrefs.ashTone = localStorage.getItem('jv.ash.tone') ?? 'balanced';
      } catch {}
      void saveUserMemory({
        german: localGerman,
        chess: loadChessStats() as unknown as Record<string, unknown>,
        preferences: { ...localPrefs, modules: getStudioModules() },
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

    const pushCard = this.el('div', 'comms-card');
    const pushHead = this.el('div', 'comms-section-head');
    pushHead.appendChild(this.el('strong', '', 'Lock-Screen Push Pings'));
    const pushNote = this.el('p', 'comms-muted', 'Checking Web Push status…');
    const pushBtn = this.el('button', 'comms-btn comms-btn-mint', 'Enable Push');
    pushBtn.type = 'button';
    pushBtn.disabled = true;
    pushHead.appendChild(pushBtn);
    pushCard.append(pushHead, pushNote);

    let pushSubscribed = false;
    void getPushStatus().then((st) => {
      pushSubscribed = st.subscribed;
      if (st.iosNeedsPwa) {
        pushNote.textContent = 'iOS tip: tap Share → Add to Home Screen first to receive Lock-Screen Push Pings.';
        pushBtn.disabled = true;
        pushBtn.textContent = 'Add to Home Screen';
        return;
      }
      if (!st.supported) {
        pushNote.textContent = 'Browser does not support Web Push notifications.';
        pushBtn.disabled = true;
        pushBtn.textContent = 'Unavailable';
        return;
      }
      if (!st.serverEnabled) {
        pushNote.textContent = 'Push ready on device — configure VAPID Worker secrets to activate delivery.';
        pushBtn.disabled = true;
        pushBtn.textContent = 'Needs VAPID';
        return;
      }
      pushBtn.disabled = false;
      pushBtn.textContent = st.subscribed ? 'Turn Off' : 'Enable Push';
      pushNote.textContent = st.subscribed
        ? 'Active — receive instant Squad Call & offline DM alerts.'
        : 'Get notified for Squad Calls and offline messages (100% free Web Push, zero Firebase).';
    });

    pushBtn.addEventListener('click', () => {
      pushBtn.disabled = true;
      void (pushSubscribed ? disableWebPush() : enableWebPush())
        .then((res) => {
          if (res.ok) {
            pushSubscribed = !pushSubscribed;
            synth.lockIn();
          }
          this.bridge.toast(res.message);
          this.render();
        })
        .finally(() => {
          pushBtn.disabled = false;
        });
    });

    this.bodyEl.replaceChildren(profileCard, pushCard, modsCard, grid, syncBtn, logoutBtn);
  }

  private renderSearchInput(onResults: () => void): HTMLInputElement {
    const searchInput = this.el('input', 'comms-input');
    searchInput.type = 'search';
    searchInput.placeholder = 'Search @username to message or add friend…';
    searchInput.value = this.searchQuery;
    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value.trim().replace(/^@+/, '').toLowerCase();
      if (this.searchDebounceTimer !== null) window.clearTimeout(this.searchDebounceTimer);
      if (!this.searchQuery) {
        this.searchHits = [];
        onResults();
        return;
      }
      this.searchDebounceTimer = window.setTimeout(() => {
        void searchUsers(this.searchQuery)
          .then((hits) => {
            this.searchHits = hits;
            onResults();
          })
          .catch(() => {});
      }, 180);
    });
    return searchInput;
  }

  private renderThreadsView(): void {
    const listWrap = this.el('div', 'comms-list');
    const searchInput = this.renderSearchInput(() => this.renderThreadsListInto(listWrap));
    this.renderThreadsListInto(listWrap);
    this.bodyEl.replaceChildren(searchInput, listWrap);
  }

  private buildCreateGroupCard(): HTMLElement {
    const card = this.el('form', 'comms-card');
    card.appendChild(this.el('strong', '', 'Create New Squad'));

    const emojiRow = this.el('div', 'comms-emoji-picker');
    for (const em of SQUAD_EMOJIS) {
      const eb = this.el('button', 'comms-emoji-opt', em);
      eb.type = 'button';
      eb.setAttribute('aria-pressed', String(this.newGroupEmoji === em));
      eb.addEventListener('click', () => {
        this.newGroupEmoji = em;
        this.render();
      });
      emojiRow.appendChild(eb);
    }

    const nameInput = this.el('input', 'comms-input');
    nameInput.type = 'text';
    nameInput.maxLength = 40;
    nameInput.placeholder = 'Squad name (e.g. Late Night Chess)…';
    nameInput.value = this.newGroupName;
    nameInput.required = true;
    nameInput.addEventListener('input', () => {
      this.newGroupName = nameInput.value;
    });

    const extraInput = this.el('input', 'comms-input');
    extraInput.type = 'text';
    extraInput.placeholder = 'Add @username(s), comma-separated';
    extraInput.value = this.newGroupExtraUser;
    extraInput.addEventListener('input', () => {
      this.newGroupExtraUser = extraInput.value;
    });

    const chips = this.el('div', 'comms-member-chips');
    for (const f of this.friendsData.friends) {
      const active = this.newGroupSelected.has(f.username);
      const chip = this.el('button', `comms-mini-chip ${active ? 'is-mine' : ''}`, `@${f.username}`);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        if (this.newGroupSelected.has(f.username)) this.newGroupSelected.delete(f.username);
        else this.newGroupSelected.add(f.username);
        this.render();
      });
      chips.appendChild(chip);
    }

    const actions = this.el('div', 'comms-composer-row');
    const submitBtn = this.el('button', 'comms-btn comms-btn-primary', 'Create Squad');
    submitBtn.type = 'submit';
    submitBtn.style.flex = '1';
    const cancelBtn = this.el('button', 'comms-btn', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => {
      this.showCreateGroup = false;
      this.render();
    });
    actions.append(submitBtn, cancelBtn);

    card.addEventListener('submit', (e) => {
      e.preventDefault();
      const extra = this.newGroupExtraUser
        .split(/[,\s]+/)
        .map((s) => s.trim().replace(/^@+/, '').toLowerCase())
        .filter(Boolean);
      const usernames = Array.from(new Set([...this.newGroupSelected, ...extra]));
      if (!this.newGroupName.trim() || usernames.length === 0) {
        this.bridge.toast('Enter a squad name and pick at least one @username.');
        return;
      }
      submitBtn.disabled = true;
      void createGroup(this.newGroupName.trim(), this.newGroupEmoji, usernames)
        .then(async (res) => {
          synth.lockIn();
          this.showCreateGroup = false;
          this.newGroupName = '';
          this.newGroupExtraUser = '';
          this.newGroupSelected.clear();
          await this.refreshGroups();
          await this.openGroupChat(res.group.id);
        })
        .catch((err) => {
          this.bridge.toast(err instanceof Error ? err.message : 'Could not create squad.');
        })
        .finally(() => {
          submitBtn.disabled = false;
        });
    });

    card.append(emojiRow, nameInput);
    if (this.friendsData.friends.length > 0) {
      card.append(this.el('span', 'comms-muted', 'Tap friends to add:'), chips);
    }
    card.append(extraInput, actions);
    return card;
  }

  private renderThreadsListInto(container: HTMLElement): void {
    const nodes: HTMLElement[] = [];
    const activeRoom = this.bridge.getRoomCode();

    if (this.searchQuery) {
      nodes.push(this.el('p', 'comms-muted', `Directory matches for "@${this.searchQuery}"`));
      if (this.searchHits.length === 0) {
        nodes.push(this.el('p', 'comms-muted', 'No matching @usernames found.'));
      } else {
        for (const u of this.searchHits) {
          nodes.push(this.buildUserRow(u, '', 0, activeRoom, true));
        }
      }
    } else {
      const grpHead = this.el('div', 'comms-section-head');
      grpHead.appendChild(this.el('p', 'comms-muted', 'Groups / Squads'));
      const newGrpBtn = this.el('button', 'comms-btn comms-btn-mint', '+ New Group');
      newGrpBtn.type = 'button';
      newGrpBtn.addEventListener('click', () => {
        synth.tap();
        this.showCreateGroup = !this.showCreateGroup;
        this.render();
      });
      grpHead.appendChild(newGrpBtn);
      nodes.push(grpHead);

      if (this.showCreateGroup) {
        nodes.push(this.buildCreateGroupCard());
      }

      if (this.groups.length === 0) {
        nodes.push(this.el('p', 'comms-muted', 'No squads yet — tap + New Group to chat and start 1-tap calls together.'));
      } else {
        for (const g of this.groups) {
          const row = this.el('div', 'comms-row');
          const mainBtn = this.el('button', 'comms-row-main');
          mainBtn.type = 'button';
          mainBtn.addEventListener('click', () => void this.openGroupChat(g.id));

          const top = this.el('div', 'comms-peer-line');
          top.append(
            this.el('span', 'comms-group-emoji', g.emoji || '⚡'),
            this.el('strong', '', g.name),
            this.el('span', 'comms-handle', `${g.memberCount} in squad`)
          );
          const typingMap = this.groupTypingMap.get(g.id);
          const typingNow = typingMap
            ? Array.from(typingMap.entries()).filter(([, exp]) => exp > Date.now()).map(([u]) => u)
            : [];
          const subText = typingNow.length > 0
            ? `@${typingNow[0]} is typing…`
            : (g.lastPreview || 'Squad ready');
          mainBtn.append(top, this.el('span', 'comms-muted', subText));
          row.appendChild(mainBtn);
          if ((g.unreadCount ?? 0) > 0) {
            row.appendChild(this.el('span', 'comms-badge', String(g.unreadCount)));
          }
          const callBtn = this.el('button', 'comms-btn', 'Call');
          callBtn.type = 'button';
          callBtn.addEventListener('click', () => void this.sendSquadCallInvite(g.id));
          row.appendChild(callBtn);
          nodes.push(row);
        }
      }

      nodes.push(this.el('p', 'comms-muted', 'Recent Conversations'));
      if (this.threads.length === 0) {
        nodes.push(
          this.el('p', 'comms-muted', 'Search any @username above or open Friends to start chatting.')
        );
      } else {
        for (const t of this.threads) {
          const isTyping = (this.typingFromUsers.get(t.peer.username) ?? 0) > Date.now();
          const sub = isTyping ? 'Typing…' : t.lastPreview;
          nodes.push(this.buildUserRow(t.peer, sub, t.unreadCount, activeRoom, false));
        }
      }
    }
    container.replaceChildren(...nodes);
  }

  private renderFriendsView(): void {
    const listWrap = this.el('div', 'comms-list');
    const searchInput = this.renderSearchInput(() => this.renderFriendsListInto(listWrap));
    this.renderFriendsListInto(listWrap);
    this.bodyEl.replaceChildren(searchInput, listWrap);
  }

  private renderFriendsListInto(container: HTMLElement): void {
    const nodes: HTMLElement[] = [];
    const activeRoom = this.bridge.getRoomCode();

    if (this.searchQuery) {
      nodes.push(this.el('p', 'comms-muted', `Add or message "@${this.searchQuery}"`));
      if (this.searchHits.length === 0) {
        nodes.push(this.el('p', 'comms-muted', 'No matching users found.'));
      } else {
        for (const u of this.searchHits) {
          nodes.push(this.buildUserRow(u, '', 0, activeRoom, true));
        }
      }
      container.replaceChildren(...nodes);
      return;
    }

    if (this.friendsData.incoming.length > 0) {
      nodes.push(this.el('p', 'comms-muted', 'Incoming Friend Requests'));
      for (const u of this.friendsData.incoming) {
        const row = this.el('div', 'comms-row');
        const info = this.el('div', 'comms-row-main');
        const line = this.el('div', 'comms-peer-line');
        line.append(this.el('strong', '', u.displayName), this.el('span', 'comms-handle', `@${u.username}`));
        info.append(line, this.el('span', 'comms-muted', 'Wants to connect'));

        const actions = this.el('div', 'comms-row-actions');
        const accBtn = this.el('button', 'comms-btn comms-btn-primary', 'Accept');
        accBtn.type = 'button';
        accBtn.addEventListener('click', () => {
          void respondFriendRequest(u.username, true).then(() => {
            synth.lockIn();
            this.bridge.toast(`@${u.username} added to Friends!`);
            void this.refreshFriends();
          });
        });
        const decBtn = this.el('button', 'comms-btn', '✕');
        decBtn.type = 'button';
        decBtn.setAttribute('aria-label', `Decline @${u.username}`);
        decBtn.addEventListener('click', () => {
          void respondFriendRequest(u.username, false).then(() => void this.refreshFriends());
        });
        actions.append(accBtn, decBtn, this.inviteActions(u.username));
        row.append(info, actions);
        nodes.push(row);
      }
    }

    nodes.push(this.el('p', 'comms-muted', `Friends Circle (${this.friendsData.friends.length})`));
    if (this.friendsData.friends.length === 0) {
      nodes.push(
        this.el('p', 'comms-muted', 'Search any @username above to add friends and see live room presence.')
      );
    } else {
      for (const f of this.friendsData.friends) {
        const row = this.el('div', 'comms-row');
        const mainBtn = this.el('button', 'comms-row-main');
        mainBtn.type = 'button';
        mainBtn.addEventListener('click', () => void this.openConversation(f.username));

        const peerLine = this.el('div', 'comms-peer-line');
        const dotClass = f.status === 'in_room' ? 'in_room' : f.online ? 'online' : '';
        peerLine.append(
          buildAvatarNode(f.displayName, f.avatarKey, 'is-sm'),
          this.el('span', `comms-dot ${dotClass}`),
          this.el('strong', '', f.displayName),
          this.el('span', 'comms-handle', `@${f.username}`)
        );
        const statusLabel = f.statusText || (f.status ?? 'offline').replace('_',' ');
        mainBtn.append(peerLine, this.el('span', 'comms-muted', statusLabel));
        row.appendChild(mainBtn);

        const actions = this.el('div', 'comms-row-actions');
        actions.append(this.inviteActions(f.username));
        const rmBtn = this.el('button', 'comms-btn', '✕');
        rmBtn.type = 'button';
        rmBtn.setAttribute('aria-label', `Remove @${f.username}`);
        rmBtn.addEventListener('click', () => {
          void removeFriend(f.username).then(() => {
            this.bridge.toast(`Removed @${f.username} from Friends.`);
            void this.refreshFriends();
          });
        });
        actions.appendChild(rmBtn);
        row.appendChild(actions);
        nodes.push(row);
      }
    }

    if (this.friendsData.outgoing.length > 0) {
      nodes.push(this.el('p', 'comms-muted', 'Sent Requests'));
      for (const u of this.friendsData.outgoing) {
        const row = this.el('div', 'comms-row');
        const info = this.el('div', 'comms-row-main');
        info.append(
          this.el('span', 'comms-handle', `@${u.username}`),
          this.el('span', 'comms-muted', `${u.displayName} · Pending`)
        );
        const cancelBtn = this.el('button', 'comms-btn', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => {
          void removeFriend(u.username).then(() => void this.refreshFriends());
        });
        row.append(info, cancelBtn, this.inviteActions(u.username));
        nodes.push(row);
      }
    }

    container.replaceChildren(...nodes);
  }

  private buildUserRow(
    peer: AuthUserProfile,
    preview: string,
    unread: number,
    _activeRoom: string | null,
    showFriendActions: boolean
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
    peerLine.append(buildAvatarNode(peer.displayName, peer.avatarKey, 'is-sm'), dot, name, handle);

    const subText = [peer.statusText || peer.status?.replace('_',' '), preview].filter(Boolean).join(' · ');
    const sub = this.el('span', 'comms-muted', subText);
    mainBtn.append(peerLine, sub);
    row.appendChild(mainBtn);

    if (unread > 0) {
      row.appendChild(this.el('span', 'comms-badge', String(unread)));
    }

    const actions = this.el('div', 'comms-row-actions');
    if (showFriendActions) {
      if (peer.friendStatus === 'none') {
        const addBtn = this.el('button', 'comms-btn comms-btn-primary', '+ Friend');
        addBtn.type = 'button';
        addBtn.addEventListener('click', () => {
          void sendFriendRequest(peer.username).then((res) => {
            peer.friendStatus = res.status;
            synth.lockIn();
            this.bridge.toast(
              res.status === 'accepted'
                ? `@${peer.username} added to Friends!`
                : `Friend request sent to @${peer.username}`
            );
            void this.refreshFriends();
            this.render();
          });
        });
        actions.appendChild(addBtn);
      } else if (peer.friendStatus === 'pending_in') {
        const accBtn = this.el('button', 'comms-btn comms-btn-primary', 'Accept');
        accBtn.type = 'button';
        accBtn.addEventListener('click', () => {
          void respondFriendRequest(peer.username, true).then(() => {
            peer.friendStatus = 'accepted';
            synth.lockIn();
            void this.refreshFriends();
            this.render();
          });
        });
        actions.appendChild(accBtn);
      } else if (peer.friendStatus === 'pending_out') {
        actions.appendChild(this.el('span', 'comms-muted', 'Pending'));
      } else if (peer.friendStatus === 'accepted') {
        actions.appendChild(this.el('span', 'comms-muted', 'Friend'));
      }
    }

    actions.append(this.inviteActions(peer.username));
    if (actions.childElementCount > 0) row.appendChild(actions);
    return row;
  }

  private renderChatView(): void {
    if (this.activeGroup) {
      this.renderGroupChatView();
      return;
    }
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
      this.clearTypingStop();
      this.tab = 'threads';
      void Promise.all([this.refreshThreads(), this.refreshGroups()]);
      this.render();
    });

    const info = this.el('div', 'comms-peer-line');
    info.style.flex = '1';
    const dotClass = peer.status === 'in_room' ? 'in_room' : peer.online ? 'online' : '';
    info.append(
      buildAvatarNode(peer.displayName, peer.avatarKey, 'is-sm'),
      this.el('span', `comms-dot ${dotClass}`),
      this.el('strong', '', peer.displayName),
      this.el('span', 'comms-handle', `@${peer.username}`)
    );
    bar.append(backBtn, info, this.inviteActions(peer.username));

    const log = this.el('div', 'comms-chat-log');
    if (this.activeMessages.length === 0) {
      log.appendChild(
        this.el('p', 'comms-muted', `Start your conversation with @${peer.username}.`)
      );
    } else {
      for (const m of this.activeMessages) {
        const bubble = this.el('div', `comms-bubble ${m.mine ? 'mine' : ''}`);
        if (m.replyTo && (m.replyTo.body || m.replyTo.kind)) {
          const quote = this.el(
            'blockquote',
            'comms-reply-quote',
            `@${m.replyTo.senderUsername}: ${m.replyTo.body || m.replyTo.kind}`
          );
          bubble.appendChild(quote);
        }
        if (m.kind === 'image' && m.mediaKey) {
          const img = this.el('img', 'comms-bubble-img');
          img.src = `/api/media/${encodeURIComponent(m.mediaKey)}`;
          img.alt = `Photo from @${m.senderUsername}`;
          img.loading = 'lazy';
          bubble.appendChild(img);
        }
        if (m.kind === 'voice' && m.mediaKey) {
          bubble.appendChild(buildVoicePlayer(m.mediaKey));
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
            void this.bridge.joinRoomCode(joinCode).then(()=>{if (m.body?.startsWith('Chess challenge')) document.getElementById('openChess')?.click();});
          });
          bubble.appendChild(joinBtn);
        }

        const tools = this.el('div', 'comms-msg-tools');
        for (const r of m.reactions ?? []) {
          const chip = this.el(
            'button',
            `comms-mini-chip ${r.mine ? 'is-mine' : ''}`,
            `${r.emoji} ${r.count}`
          );
          chip.type = 'button';
          chip.addEventListener('click', () => {
            void reactToDmMessage(peer.username, m.id, r.emoji).then((res) => {
              m.reactions = res.reactions;
              this.render();
            });
          });
          tools.appendChild(chip);
        }

        const replyChip = this.el('button', 'comms-mini-chip', '↩');
        replyChip.type = 'button';
        replyChip.setAttribute('aria-label', 'Reply to message');
        replyChip.addEventListener('click', () => {
          this.replyTarget = m;
          this.renderReplyBanner();
          this.chatInputEl.focus();
        });

        const reactToggle = this.el('button', 'comms-mini-chip', '☺');
        reactToggle.type = 'button';
        reactToggle.setAttribute('aria-label', 'React to message');
        reactToggle.addEventListener('click', () => {
          this.reactingMsgId = this.reactingMsgId === m.id ? null : m.id;
          this.render();
        });
        tools.append(replyChip, reactToggle);
        bubble.appendChild(tools);

        if (this.reactingMsgId === m.id) {
          const picker = this.el('div', 'comms-react-bar');
          for (const emoji of QUICK_REACTIONS) {
            const eBtn = this.el('button', 'comms-mini-chip', emoji);
            eBtn.type = 'button';
            eBtn.addEventListener('click', () => {
              this.reactingMsgId = null;
              synth.tap();
              void reactToDmMessage(peer.username, m.id, emoji).then((res) => {
                m.reactions = res.reactions;
                this.render();
              });
            });
            picker.appendChild(eBtn);
          }
          bubble.appendChild(picker);
        }

        const meta = this.el(
          'div',
          'comms-bubble-meta',
          `${formatClockTime(m.createdAt)}${m.mine ? (m.readAt ? ' · Read' : ' · Sent') : ''}`
        );
        bubble.appendChild(meta);
        log.appendChild(bubble);
      }
    }

    const peerTyping = (this.typingFromUsers.get(peer.username) ?? 0) > Date.now();
    if (peerTyping) {
      log.appendChild(this.el('div', 'comms-typing-pill', `@${peer.username} is typing…`));
    }

    this.bodyEl.replaceChildren(bar, log);
    requestAnimationFrame(() => {
      log.scrollTop = log.scrollHeight;
    });
  }

  private renderGroupChatView(): void {
    const group = this.activeGroup;
    if (!group) return;

    const bar = this.el('div', 'comms-group-head');
    const topLine = this.el('div', 'comms-group-head-top');
    const backBtn = this.el('button', 'comms-btn', '←');
    backBtn.type = 'button';
    backBtn.setAttribute('aria-label', 'Back to inbox');
    backBtn.addEventListener('click', () => {
      this.clearTypingStop();
      this.showManageGroup = false;
      this.tab = 'threads';
      void Promise.all([this.refreshGroups(), this.refreshThreads()]);
      this.render();
    });

    const info = this.el('div', 'comms-peer-line');
    info.style.flex = '1';
    const nameStack = this.el('div', 'comms-name-stack');
    nameStack.append(
      this.el('strong', '', group.name),
      this.el('span', 'comms-handle', `${this.activeGroupMembers.length} in squad`)
    );
    info.append(
      this.el('span', 'comms-group-emoji', group.emoji || '⚡'),
      nameStack
    );
    topLine.append(backBtn, info);

    const actions = this.el('div', 'comms-group-head-actions');
    const callBtn = this.el('button', 'comms-btn comms-btn-mint', 'Start Squad Call');
    callBtn.type = 'button';
    callBtn.addEventListener('click', () => void this.sendSquadCallInvite(group.id));
    const manageBtn = this.el('button', 'comms-btn', this.showManageGroup ? 'Done' : 'Squad');
    manageBtn.type = 'button';
    manageBtn.addEventListener('click', () => {
      this.showManageGroup = !this.showManageGroup;
      this.render();
    });
    actions.append(callBtn, manageBtn);
    bar.append(topLine, actions);

    const topNodes: HTMLElement[] = [bar];

    if (group.pinnedMessage) {
      const pinBar = this.el('div', 'comms-pin-bar');
      pinBar.appendChild(
        this.el('span', '', `📌 @${group.pinnedMessage.senderUsername}: ${group.pinnedMessage.body}`)
      );
      const unpinBtn = this.el('button', 'comms-mini-chip', 'Unpin');
      unpinBtn.type = 'button';
      unpinBtn.addEventListener('click', () => {
        void pinGroupMessage(group.id, null).then((res) => {
          group.pinnedMessageId = res.pinnedMessageId;
          group.pinnedMessage = res.pinnedMessage;
          this.render();
        });
      });
      pinBar.appendChild(unpinBtn);
      topNodes.push(pinBar);
    }

    if (this.showManageGroup) {
      const mCard = this.el('div', 'comms-card');
      mCard.appendChild(this.el('strong', '', 'Squad Members'));
      const addForm = this.el('form', 'comms-composer-row');
      const addInp = this.el('input', 'comms-input');
      addInp.type = 'text';
      addInp.placeholder = 'Add @username…';
      const addBtn = this.el('button', 'comms-btn comms-btn-primary', 'Add');
      addBtn.type = 'submit';
      addForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const u = addInp.value.trim().replace(/^@+/, '');
        if (!u) return;
        addBtn.disabled = true;
        void addGroupMember(group.id, u)
          .then(async () => {
            this.bridge.toast(`Added @${u} to ${group.name}`);
            await this.openGroupChat(group.id);
          })
          .catch((err) => this.bridge.toast(err instanceof Error ? err.message : 'Could not add member.'))
          .finally(() => { addBtn.disabled = false; });
      });
      addForm.append(addInp, addBtn);
      mCard.appendChild(addForm);

      for (const mem of this.activeGroupMembers) {
        const mRow = this.el('div', 'comms-row');
        const mInfo = this.el('div', 'comms-peer-line');
        mInfo.style.flex = '1';
        mInfo.append(
          buildAvatarNode(mem.displayName, mem.avatarKey, 'is-sm'),
          this.el('strong', '', mem.displayName),
          this.el('span', 'comms-handle', `@${mem.username}`),
          this.el('span', 'comms-muted', mem.role)
        );
        mRow.appendChild(mInfo);
        if (mem.id === this.user?.id || group.role === 'owner') {
          const rm = this.el('button', 'comms-mini-chip', mem.id === this.user?.id ? 'Leave' : 'Remove');
          rm.type = 'button';
          rm.addEventListener('click', () => {
            void removeGroupMember(group.id, mem.username)
              .then(async () => {
                if (mem.id === this.user?.id) {
                  this.activeGroup = null;
                  this.showManageGroup = false;
                  this.tab = 'threads';
                  await this.refreshGroups();
                  this.render();
                } else {
                  await this.openGroupChat(group.id);
                }
              })
              .catch((err) => this.bridge.toast(err instanceof Error ? err.message : 'Action failed.'));
          });
          mRow.appendChild(rm);
        }
        mCard.appendChild(mRow);
      }
      topNodes.push(mCard);
    }

    const log = this.el('div', 'comms-chat-log');
    if (this.activeGroupMessages.length === 0) {
      log.appendChild(this.el('p', 'comms-muted', `Welcome to ${group.name}. Drop a message, voice note, or start a Squad Call!`));
    } else {
      for (const m of this.activeGroupMessages) {
        const bubble = this.el('div', `comms-bubble ${m.mine ? 'mine' : ''}`);
        if (!m.mine) {
          const senderHead = this.el('div', 'comms-peer-line');
          senderHead.append(
            buildAvatarNode(m.senderDisplayName || m.senderUsername, m.senderAvatarKey, 'is-sm'),
            this.el('span', 'comms-handle', `@${m.senderUsername}`)
          );
          bubble.appendChild(senderHead);
        }
        if (m.replyTo && (m.replyTo.body || m.replyTo.kind)) {
          bubble.appendChild(
            this.el('blockquote', 'comms-reply-quote', `@${m.replyTo.senderUsername}: ${m.replyTo.body || m.replyTo.kind}`)
          );
        }
        if (m.kind === 'image' && m.mediaKey) {
          const img = this.el('img', 'comms-bubble-img');
          img.src = `/api/media/${encodeURIComponent(m.mediaKey)}`;
          img.alt = `Photo from @${m.senderUsername}`;
          img.loading = 'lazy';
          bubble.appendChild(img);
        }
        if (m.kind === 'voice' && m.mediaKey) {
          bubble.appendChild(buildVoicePlayer(m.mediaKey));
        }
        if (m.body) {
          const p = this.el('p', '', m.body);
          p.style.margin = '0';
          bubble.appendChild(p);
        }
        if (m.kind === 'room_invite' && m.roomCode) {
          const joinCode = m.roomCode;
          const joinBtn = this.el('button', 'comms-btn comms-btn-primary', `Join Room ${joinCode}`);
          joinBtn.type = 'button';
          joinBtn.addEventListener('click', () => {
            this.dialog.close();
            void this.bridge.joinRoomCode(joinCode);
          });
          bubble.appendChild(joinBtn);
        }

        const tools = this.el('div', 'comms-msg-tools');
        for (const r of m.reactions ?? []) {
          const chip = this.el('button', `comms-mini-chip ${r.mine ? 'is-mine' : ''}`, `${r.emoji} ${r.count}`);
          chip.type = 'button';
          chip.addEventListener('click', () => {
            void reactToGroupMessage(group.id, m.id, r.emoji).then((res) => {
              m.reactions = res.reactions;
              this.render();
            });
          });
          tools.appendChild(chip);
        }
        const replyChip = this.el('button', 'comms-mini-chip', '↩');
        replyChip.type = 'button';
        replyChip.setAttribute('aria-label', 'Reply');
        replyChip.addEventListener('click', () => {
          this.replyTarget = m;
          this.renderReplyBanner();
          this.chatInputEl.focus();
        });
        const reactToggle = this.el('button', 'comms-mini-chip', '☺');
        reactToggle.type = 'button';
        reactToggle.setAttribute('aria-label', 'React');
        reactToggle.addEventListener('click', () => {
          this.reactingMsgId = this.reactingMsgId === m.id ? null : m.id;
          this.render();
        });
        const pinChip = this.el('button', 'comms-mini-chip', '📌');
        pinChip.type = 'button';
        pinChip.setAttribute('aria-label', 'Pin message');
        pinChip.addEventListener('click', () => {
          void pinGroupMessage(group.id, m.id).then((res) => {
            group.pinnedMessageId = res.pinnedMessageId;
            group.pinnedMessage = res.pinnedMessage;
            this.render();
          });
        });
        tools.append(replyChip, reactToggle, pinChip);
        bubble.appendChild(tools);

        if (this.reactingMsgId === m.id) {
          const picker = this.el('div', 'comms-react-bar');
          for (const emoji of QUICK_REACTIONS) {
            const eBtn = this.el('button', 'comms-mini-chip', emoji);
            eBtn.type = 'button';
            eBtn.addEventListener('click', () => {
              this.reactingMsgId = null;
              synth.tap();
              void reactToGroupMessage(group.id, m.id, emoji).then((res) => {
                m.reactions = res.reactions;
                this.render();
              });
            });
            picker.appendChild(eBtn);
          }
          bubble.appendChild(picker);
        }

        bubble.appendChild(this.el('div', 'comms-bubble-meta', formatClockTime(m.createdAt)));
        log.appendChild(bubble);
      }
    }

    const typingMap = this.groupTypingMap.get(group.id);
    const typers = typingMap
      ? Array.from(typingMap.entries()).filter(([, exp]) => exp > Date.now()).map(([u]) => `@${u}`)
      : [];
    if (typers.length > 0) {
      log.appendChild(this.el('div', 'comms-typing-pill', `${typers.join(', ')} typing…`));
    }

    this.bodyEl.replaceChildren(...topNodes, log);
    requestAnimationFrame(() => {
      log.scrollTop = log.scrollHeight;
    });
  }
}
