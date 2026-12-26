import { roomPrompt } from '../ash-protocol';
import { visibleInterval } from './visible-interval';
import { buildRoomShareUrl } from '../net/api';
import type { RoomRtcEngine } from '../net/rtc';
import type {
  ActivityKind,
  ChatMessage,
  ChatQuote,
  ConnectionStatus,
  RoomActivity,
  RoomMember,
} from '../types';
import { transition } from './preferences';
import { synth } from '../audio/synth';
import { animateRoomTransition, setPortalState } from './motion';
import type { ChessController } from './chess';
import type { MemeSoundboardController } from './soundboard';
import type { WatchTogetherController } from './watch';
import { ownsActivity } from '../net/packet-guards';
import type { ActivitiesHubController } from './activities';
import type { ArenaMode, PartyGameArena } from './party-arena';
import { MobileRoomShell } from './mobile-room-shell';
import type { EasterEggsController } from './easter-eggs';

const REACTIONS: Record<string, string> = {
  '🔎': 'Clue found',
  '🕵️': 'On the case',
  '🚨': 'Plot twist',
  '🤫': 'Top secret',
  '🎉': 'Case closed',
  '💡': 'Aha!',
  '😂': 'Cracking up',
  '❤️': 'Love it',
  '🔥': 'On fire',
  '👋': 'Hello',
  '👏': 'Applause',
  '👍': 'Agreed',
  '🤯': 'Mind blown',
  '🥳': 'Party',
  '☕': 'Tea break',
  '⚡': 'Energy',
  '💯': 'Absolutely',
  '🫡': 'Roger that',
  '🤝': 'Deal',
  '🛸': 'Unexplained',
};

const RIDDLES: Array<[string, string]> = [
  ['A detective finds a puddle, broken glass and two dead fish. What happened?', 'A fishbowl broke.'],
  ['What gets wetter the more it dries?', 'A towel.'],
  ['What can you break without touching it?', 'A promise.'],
  ['A room has no windows, yet you can see outside. How?', 'Look through the open door.'],
  ['What has keys but cannot open a lock?', 'A piano.'],
];

const PROMPTS = [
  'Truth: What is the funniest misunderstanding you have ever had?',
  'Dare: Give your best detective introduction in ten seconds.',
  'Truth: Who here would solve a mystery first, and why?',
  'Dare: Describe an ordinary object nearby as a top-secret clue.',
  'Truth: What harmless mystery from childhood is still unsolved?',
  'Dare: Speak like a radio narrator for your next sentence.',
];

export class RoomUI {
  private shareCode='';
  private passFile:File|null=null;
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private onLeaveDone: () => void;
  private onDeutschPacket?: (member: RoomMember, packet: Record<string, unknown>) => void;
  private onChessActiveChange?: (active: boolean) => void;
  private onOpenFriendsInvite?: () => void;
  private onToggleAsh?: () => void;
  private easterEggs: EasterEggsController | null = null;
  private pendingChessPacket: Record<string, unknown> | null = null;
  private pendingChatReplay: Record<string, unknown>[] | null = null;
  private pendingWatchPacket: Record<string, unknown> | null = null;
  private pendingActivityPackets: Record<string, unknown>[] = [];
  private inRoomSession = false;
  private peerTypingMap = new Map<string, { name: string; until: number }>();
  private lastTypingSentAt = 0;
  private typingStopTimer: number | null = null;

  private roomSection = document.getElementById('room')!;
  private grid = document.getElementById('grid')!;
  private roomEmpty = document.getElementById('roomEmpty')!;
  private roomCodeEl = document.getElementById('roomCode')!;
  private countEl = document.getElementById('count')!;
  private statusPill = document.getElementById('statusPill')!;
  private statusDot = document.getElementById('statusDot')!;
  private statusLabel = document.getElementById('statusLabel')!;
  private signalChip = document.getElementById('signalChip')!;
  private durationEl = document.getElementById('duration')!;
  private callNotice = document.getElementById('callNotice')!;

  private chatLog = document.getElementById('chatLog')!;
  private peopleList = document.getElementById('peopleList')!;
  private unreadBadge = document.getElementById('unread')!;
  private phoneUnread = document.getElementById('phoneUnread')!;
  private peopleCount = document.getElementById('peopleCount')!;
  private replyBanner = document.getElementById('replyBanner')!;
  private replyLabel = document.getElementById('replyLabel')!;
  private msgInput = document.getElementById('msg') as HTMLTextAreaElement;
  private reactionPicker = document.getElementById('reactionPicker')!;
  private reactionFloat = document.getElementById('reactionFloat')!;
  private attachmentStatus = document.getElementById('attachmentStatus')!;
  private roomTypingEl = document.getElementById('roomTyping');
  private sidebar = document.getElementById('sidebar')!;

  private pinnedId: string | null = null;
  private pipSwapped = false;
  private activeTab: 'chat' | 'people' = 'chat';
  private unreadCount = 0;
  private startedAt = 0;
  private timerId: (()=>void) | null = null;
  private lastSendAt = 0;
  private lastActivityAt = 0;

  private messages = new Map<string, ChatMessage>();
  private pendingChatOutbox: Array<{ id: string; text: string; reply: ChatQuote | null }> = [];
  private activities = new Map<string, RoomActivity>();
  private replyTarget: ChatQuote | null = null;
  private reactTargetMsgId: string | null = null;
  private urlsToRevoke = new Set<string>();

  // Voice memo recording
  private memoRecorder: MediaRecorder | null = null;
  private memoStream: MediaStream | null = null;
  private memoTimer: number | null = null;
  private memoDiscard = false;

  // Lazy-loaded chess, meme soundboard, activities hub & watch together controllers
  private chessCtrl: ChessController | null = null;
  private chessLoading: Promise<ChessController> | null = null;
  private soundboardCtrl: MemeSoundboardController | null = null;
  private soundboardLoading: Promise<MemeSoundboardController> | null = null;
  private watchCtrl: WatchTogetherController | null = null;
  private watchLoading: Promise<WatchTogetherController> | null = null;
  private activitiesCtrl: ActivitiesHubController | null = null;
  private activitiesLoading: Promise<ActivitiesHubController> | null = null;
  private partyArenaCtrl: PartyGameArena | null = null;
  private partyArenaLoading: Promise<PartyGameArena> | null = null;
  private mobileShell: MobileRoomShell;
  private fallbackMemeVol = 0.85;
  private fallbackMemeMuted = false;

  constructor(
    rtc: RoomRtcEngine,
    onToast: (msg: string) => void,
    onLeaveDone: () => void,
    onDeutschPacket?: (member: RoomMember, packet: Record<string, unknown>) => void,
    onChessActiveChange?: (active: boolean) => void,
    onOpenFriendsInvite?: () => void,
    onToggleAsh?: () => void
  ) {
    this.rtc = rtc;
    this.onToast = onToast;
    this.onLeaveDone = onLeaveDone;
    this.onDeutschPacket = onDeutschPacket;
    this.onChessActiveChange = onChessActiveChange;
    this.onOpenFriendsInvite = onOpenFriendsInvite;
    this.onToggleAsh = onToggleAsh;
    this.wireUi();
    this.mobileShell = new MobileRoomShell(this.rtc, this.roomSection, {
      onLeave: () => this.leave(),
      onCopyCode: () => void this.copyText(this.rtc.code, `Code ${this.rtc.code} copied.`),
      onOpenInvite: () => this.openInviteDialog(),
      onOpenScoreboard: () => document.getElementById('roomScoreboardBtn')?.click(),
      onOpenPalette: () => document.getElementById('roomPaletteBtn')?.click(),
      onOpenSettings: () => document.getElementById('settingsBtn')?.click(),
      onOpenReactions: () => {
        this.reactTargetMsgId = null;
        this.toggleReactionPicker();
      },
      onTogglePtt: () => {
        const ptt = document.getElementById('pttMode') as HTMLInputElement | null;
        if (!ptt) return;
        ptt.checked = !ptt.checked;
        ptt.dispatchEvent(new Event('change'));
        this.onToast(ptt.checked ? 'Push-to-talk enabled.' : 'Push-to-talk disabled.');
      },
      onOpenSquads: () => this.onOpenFriendsInvite?.(),
      onOpenSignals: () => this.easterEggs?.openSignalsDialog(),
      onOpenAsh: () => {
        if (this.onToggleAsh) this.onToggleAsh();
        else document.getElementById('ashFab')?.dispatchEvent(new MouseEvent('click', { detail: 0 }));
      },
      onOpenChess: () => void this.getChess().then((c) => c.open()),
      onOpenActivity: (tab) => {
        if (tab === 'draw' || tab === 'impostor' || tab === 'trivia') {
          void this.getPartyArena().then((arena) => arena.open(tab));
        } else {
          void this.getActivities().then((hub) => hub.open(tab));
        }
      },
      onOpenBlueprint: () =>
        void import('./blueprint-board').then((m) => m.openBoard(this.rtc)),
      onOpenWatch: () => void this.getWatch().then((w) => w.openPanel()),
      onOpenRadio: () =>
        void import('./focus-panel').then((m) => m.showFocus(this.rtc)),
      onOpenThermal: () =>
        document.querySelector<HTMLButtonElement>('[data-open-thermal]')?.click(),
      onOpenDeutsch: () =>
        document.querySelector<HTMLButtonElement>('[data-open-deutsch]')?.click(),
      onOpenSoundboardUpload: () =>
        void this.getSoundboard().then((sb) => sb.openUploader()),
      getMemePads: () => this.soundboardCtrl?.getActiveViewPads() ?? this.soundboardCtrl?.getPads() ?? [],
      getMemeTab: () => this.soundboardCtrl?.getTab() ?? 'builtin',
      setMemeTab: (tab) => void this.getSoundboard().then((sb) => sb.setTab(tab)),
      getMemeRegion: () => this.soundboardCtrl?.getRegion() ?? 'in',
      setMemeRegion: (r) => void this.getSoundboard().then((sb) => sb.setRegion(r)),
      getMemeSearchQuery: () => this.soundboardCtrl?.getSearchQuery() ?? '',
      setMemeSearchQuery: (q) => void this.getSoundboard().then((sb) => sb.setSearchInput(q)),
      getMemeStatus: () => this.soundboardCtrl?.getStatusText() ?? '',
      isMemePinned: (pad) => this.soundboardCtrl?.isPinned(pad) ?? false,
      toggleMemePin: (pad) => void this.getSoundboard().then((sb) => sb.togglePin(pad)),
      triggerMemePadObj: (pad) => void this.getSoundboard().then((sb) => sb.triggerPad(pad)),
      stopAllMemeSfx: () => {
        if (this.soundboardCtrl) this.soundboardCtrl.stopAllSfx(true);
        else {
          this.rtc.stopAllSfx();
          this.rtc.sendWs({ type: 'meme_stop' });
        }
      },
      triggerMemePad: (id) =>
        void this.getSoundboard().then((sb) => sb.triggerPadById(id)),
      getMemeVolume: () => this.soundboardCtrl?.getVolume() ?? this.fallbackMemeVol,
      setMemeVolume: (v) => {
        this.fallbackMemeVol = v;
        if (this.soundboardCtrl) this.soundboardCtrl.setVolume(v);
        else void this.getSoundboard().then((sb) => sb.setVolume(v));
      },
      isMemeMuted: () => this.soundboardCtrl?.isMuted() ?? this.fallbackMemeMuted,
      setMemeMuted: (m) => {
        this.fallbackMemeMuted = m;
        if (this.soundboardCtrl) this.soundboardCtrl.setMuted(m);
        else void this.getSoundboard().then((sb) => sb.setMuted(m));
      },
      getActiveMemeId: () => this.soundboardCtrl?.getActiveMemeId() ?? null,
    });
  }

  handleChessWsPacket(packet: Record<string, unknown>): void {
    this.pendingChessPacket = packet;
    if (this.chessCtrl) {
      this.chessCtrl.handleWsPacket(packet);
    }
  }

  resetChessOnLeave(): void {
    this.pendingChessPacket = null;
    this.chessCtrl?.resetRoomOnLeave();
  }

  handleChatWsPacket(packet: Record<string, unknown>): void {
    if (packet.type === 'ash_room_reply' && typeof packet.reply === 'string') {
      const text = packet.reply.trim().slice(0, 1000);
      const id = typeof packet.id === 'string' ? packet.id : crypto.randomUUID();
      if (text) this.addMessageCard('ash.' + id, 'ASH', text, false, 'ash', null, undefined, { ash: true });
      return;
    }
    if (packet.type === 'room-chat-history' && Array.isArray(packet.messages)) {
      const records = packet.messages.filter(
        (m): m is Record<string, unknown> => Boolean(m && typeof m === 'object')
      );
      if (!this.inRoomSession) {
        this.pendingChatReplay = records;
        return;
      }
      this.replayChatRecords(records);
      return;
    }

    if (packet.type === 'room-chat' && packet.message && typeof packet.message === 'object') {
      const m = packet.message as Record<string, unknown>;
      if (!this.inRoomSession) {
        this.pendingChatReplay = [...(this.pendingChatReplay ?? []), m];
        return;
      }
      this.renderWsChatRecord(m, false);
      this.partyArenaCtrl?.handleWsPacket(packet);
      return;
    }

    if (packet.type === 'room-chat-ack' && typeof packet.id === 'string') {
      const msg = this.messages.get(packet.id);
      if (msg?.mine) {
        msg.wsDelivery = Number(packet.peers ?? 0) > 0 ? 'relayed' : 'saved';
        this.pendingChatOutbox = this.pendingChatOutbox.filter((o) => o.id !== packet.id);
        this.updateMessageUi(msg);
      }
    }
  }

  handleWsReconnect(): void {
    if (!this.inRoomSession || this.pendingChatOutbox.length === 0) return;
    const queued = this.pendingChatOutbox.splice(0);
    for (const item of queued) {
      if (this.rtc.sendWs({ type: 'room-chat', id: item.id, text: item.text, reply: item.reply })) {
        const msg = this.messages.get(item.id);
        if (msg?.mine) {
          msg.wsDelivery = this.rtc.members.size > 0 ? 'relayed' : 'saved';
          this.updateMessageUi(msg);
        }
      } else {
        this.pendingChatOutbox.push(item);
      }
    }
  }

  private replayChatRecords(records: Record<string, unknown>[]): void {
    if (records.length === 0) return;
    let replayedCount = 0;
    for (const rec of records) {
      if (this.renderWsChatRecord(rec, true)) replayedCount++;
    }
    if (replayedCount > 0) {
      this.addSystemMessage(`Restored ${replayedCount} recent room message${replayedCount === 1 ? '' : 's'}.`);
    }
  }

  private renderWsChatRecord(rec: Record<string, unknown>, isReplay: boolean): boolean {
    const id = typeof rec.id === 'string' ? rec.id.slice(0, 64) : '';
    const text = typeof rec.text === 'string' ? rec.text.slice(0, 1200) : '';
    if (!id || !text) return false;
    if (this.messages.has(id)) return false;

    const peerId = typeof rec.senderId === 'string'
      ? rec.senderId
      : typeof rec.peerId === 'string'
        ? rec.peerId
        : 'peer';
    const name = typeof rec.senderName === 'string' && rec.senderName.trim()
      ? rec.senderName.trim().slice(0, 24)
      : typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim().slice(0, 24)
        : 'Peer';
    const rawReply = rec.reply as Record<string, unknown> | null | undefined;
    const safeReply: ChatQuote | null =
      rawReply &&
      typeof rawReply === 'object' &&
      typeof rawReply.name === 'string' &&
      typeof rawReply.text === 'string'
        ? {
            name: rawReply.name.slice(0, 24),
            text: rawReply.text.slice(0, 160),
          }
        : null;
    const ts = typeof rec.ts === 'number' && Number.isFinite(rec.ts) ? rec.ts : undefined;
    const mine = peerId === this.rtc.myPeerId;
    const msg = this.addMessageCard(id, name, text, mine, peerId, safeReply, undefined, {
      timestamp: ts,
      silent: isReplay,
    });
    if (mine) {
      msg.wsDelivery = this.rtc.members.size > 0 ? 'relayed' : 'saved';
      this.updateMessageUi(msg);
    }
    return true;
  }

  handleWatchWsPacket(packet: Record<string, unknown>): void {
    if (!this.inRoomSession) {
      this.pendingWatchPacket = packet;
      return;
    }
    void this.getWatch().then((w) => w.handleWsPacket(packet));
  }

  handleActivityWsPacket(packet: Record<string, unknown>): void {
    if (!this.inRoomSession) {
      this.pendingActivityPackets.push(packet);
      return;
    }
    const t = String(packet.type ?? '');
    const pGame = (packet.payload as Record<string, unknown> | undefined)?.game;
    if (
      t.startsWith('activity:drawguess') ||
      t.startsWith('activity:impostor') ||
      t === 'activity:trivia-used' ||
      pGame === 'trivia-v2'
    ) {
      void this.getPartyArena().then((arena) => arena.handleWsPacket(packet));
    }
    void this.getActivities().then((hub) => hub.handleWsPacket(packet));
  }

  private async getPartyArena(): Promise<PartyGameArena> {
    if (this.partyArenaCtrl) return this.partyArenaCtrl;
    if (!this.partyArenaLoading) {
      this.partyArenaLoading = import('./party-arena').then(({ PartyGameArena }) => {
        this.partyArenaCtrl = new PartyGameArena(this.rtc, this.onToast);
        return this.partyArenaCtrl;
      });
    }
    return this.partyArenaLoading;
  }

  openPartyArena(mode: ArenaMode): void {
    void this.getPartyArena().then((a) => a.open(mode));
  }

  handleMemeWsPacket(packet: Record<string, unknown>): void {
    if (!this.inRoomSession) return;
    void this.getSoundboard().then((sb) => sb.handleWsPacket(packet));
  }

  private async getChess(): Promise<ChessController> {
    if (this.chessCtrl) return this.chessCtrl;
    if (!this.chessLoading) {
      this.chessLoading = import('./chess').then(({ ChessController }) => {
        this.chessCtrl = new ChessController(this.rtc, this.onChessActiveChange);
        if (this.pendingChessPacket) {
          this.chessCtrl.handleWsPacket(this.pendingChessPacket);
        }
        return this.chessCtrl;
      });
    }
    return this.chessLoading;
  }

  async playAshMeme(id: string): Promise<boolean> {
    const sb = await this.getSoundboard();
    return this.rtc.joined && sb.triggerBuiltin(id);
  }

  private async getSoundboard(): Promise<MemeSoundboardController> {
    if (this.soundboardCtrl) return this.soundboardCtrl;
    if (!this.soundboardLoading) {
      this.soundboardLoading = import('./soundboard').then(({ MemeSoundboardController }) => {
        this.soundboardCtrl = new MemeSoundboardController(this.rtc, this.onToast);
        this.soundboardCtrl.onPadsChange(() => this.mobileShell.renderMemePads());
        return this.soundboardCtrl;
      });
    }
    return this.soundboardLoading;
  }

  private async getActivities(): Promise<ActivitiesHubController> {
    if (this.activitiesCtrl) return this.activitiesCtrl;
    if (!this.activitiesLoading) {
      this.activitiesLoading = import('./activities').then(({ ActivitiesHubController }) => {
        this.activitiesCtrl = new ActivitiesHubController(
          this.rtc,
          this.chatLog,
          (banner) => {
            void import('./blueprint-board').then((m) =>
              m.openBoard(this.rtc, banner ? { secretBanner: banner } : undefined)
            );
          },
          this.onToast,
          (mode) => this.openPartyArena(mode)
        );
        return this.activitiesCtrl;
      });
    }
    return this.activitiesLoading;
  }

  private async getWatch(): Promise<WatchTogetherController> {
    if (this.watchCtrl) return this.watchCtrl;
    if (!this.watchLoading) {
      this.watchLoading = import('./watch').then(({ WatchTogetherController }) => {
        this.watchCtrl = new WatchTogetherController(this.rtc, this.onToast);
        return this.watchCtrl;
      });
    }
    return this.watchLoading;
  }

  private wireUi(): void {
    document.getElementById('mic')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setMicrophone(!this.rtc.micOn);
    });
    document.getElementById('cam')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setCamera(!this.rtc.camOn);
    });
    document.getElementById('share')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.toggleScreenShare(() => {
        (document.getElementById('screenHelp') as HTMLDialogElement).showModal();
      });
    });
    document.getElementById('leave')?.addEventListener('click', () => {
      synth.tap();
      transition(()=>this.leave());
    });
    document.getElementById('switchCam')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.flipCamera();
    });
    document.getElementById('switchCamShortcut')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.flipCamera();
    });

    // Thumb-zone mobile bottom dock
    document.getElementById('phoneMic')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setMicrophone(!this.rtc.micOn);
    });
    document.getElementById('phoneCam')?.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setCamera(!this.rtc.camOn);
    });
    document.getElementById('phoneLeave')?.addEventListener('click', () => {
      synth.tap();
      transition(()=>this.leave());
    });
    document.getElementById('phoneReact')?.addEventListener('click', () => {
      synth.tap();
      this.toggleReactionPicker();
    });
    document.getElementById('phonePause')?.addEventListener('click', () => {
      synth.tap();
      const willMute = this.rtc.micOn;
      void this.rtc.setMicrophone(!willMute);
      this.onToast(willMute ? 'Mic paused.' : 'Mic resumed.');
    });
    document.getElementById('phoneChatBtn')?.addEventListener('click', () => {
      synth.tap();
      this.setTab('chat');
      this.sidebar.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // PTT
    const pttCheck = document.getElementById('pttMode') as HTMLInputElement;
    const talkBtn = document.getElementById('talk')!;
    pttCheck?.addEventListener('change', async () => {
      this.rtc.ptt = pttCheck.checked;
      this.rtc.pressed = false;
      if (this.rtc.ptt) {
        await this.rtc.setMicrophone(true);
        this.rtc.gateMic();
      } else {
        await this.rtc.setMicrophone(false);
      }
      this.syncControls();
    });

    const pressPtt = (on: boolean) => {
      if (!this.rtc.joined || !this.rtc.ptt || this.rtc.memoBusy) return;
      this.rtc.pressed = on;
      if (on && !this.rtc.micTrack) void this.rtc.setMicrophone(true);
      this.rtc.gateMic();
    };

    talkBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      talkBtn.setPointerCapture?.(e.pointerId);
      pressPtt(true);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => {
      talkBtn.addEventListener(ev, () => pressPtt(false));
    });
    document.addEventListener('keydown', (e) => {
      if (
        e.code === 'Space' &&
        !e.repeat &&
        this.rtc.joined &&
        this.rtc.ptt &&
        !document.querySelector('dialog[open]') &&
        !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName ?? '')
      ) {
        e.preventDefault();
        pressPtt(true);
      }
    });
    document.addEventListener('keyup', (e) => {
      if (e.code === 'Space') pressPtt(false);
    });

    // Invite & One-Tap Sharing
    document.getElementById('invite')?.addEventListener('click', () => {
      synth.tap();
      this.openInviteDialog();
    });
    document.getElementById('emptyInvite')?.addEventListener('click', () => {
      synth.tap();
      const code = this.rtc.code || this.shareCode;
      if (code) {
        void this.copyText(buildRoomShareUrl(code), `Invite link for ${code} copied.`);
      } else {
        this.openInviteDialog();
      }
    });
    document.getElementById('emptyWatchBtn')?.addEventListener('click', () => {
      synth.tap();
      void this.getWatch().then((w) => w.openPanel());
    });
    document.getElementById('copyCodeQuick')?.addEventListener('click', () => {
      void this.copyText(this.rtc.code, `Code ${this.rtc.code} copied.`);
    });
    document.getElementById('copyCodeInvite')?.addEventListener('click', () => {
      void this.copyText(this.shareCode, `4-digit code ${this.shareCode} copied.`);
    });
    document.getElementById('copyInvite')?.addEventListener('click', () => {
      void this.copyText(buildRoomShareUrl(this.shareCode), 'Direct link copied.');
    });
    document.getElementById('shareInvite')?.addEventListener('click', async () => {
      const url = buildRoomShareUrl(this.shareCode);
      if (navigator.share) {
        try {
          await navigator.share({
            title: 'Join my Jangamavaani room',
            text: `Join me on Jangamavaani — 4-digit room code: ${this.shareCode}`,
            url,
          });
          return;
        } catch (e) {
          if (e instanceof Error && e.name === 'AbortError') return;
        }
      }
      void this.copyText(url, 'Invite link copied.');
    });
    document.getElementById('toggleQrBtn')?.addEventListener('click', () => {
      synth.tap();
      const wrap = document.getElementById('qrWrap')!;
      const hidden = wrap.classList.toggle('hidden');
      const btn = document.getElementById('toggleQrBtn')!;
      btn.textContent = hidden ? 'Show SVG QR code' : 'Hide QR code';
    });

    document.querySelector('#exportPass')?.addEventListener('click',async()=>{
      if(!this.passFile)return;
      try{ const {sharePass}=await import('./qr'); await sharePass(this.passFile); }
      catch{this.onToast('Could not save this pass. Please try again.');}
    });

    // Tabs
    document.getElementById('chatTab')?.addEventListener('click', () => this.setTab('chat'));
    document.getElementById('peopleTab')?.addEventListener('click', () => this.setTab('people'));

    // Chat send
    document.getElementById('chatForm')?.addEventListener('submit', (e) => {
      e.preventDefault();
      this.sendChat();
    });
    this.msgInput?.addEventListener('input', () => this.notifyRoomTyping());
    this.msgInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.sendChat();
      }
    });
    document.getElementById('inviteFriendQuick')?.addEventListener('click', () => {
      synth.tap();
      (document.getElementById('inviteDialog') as HTMLDialogElement | null)?.close();
      this.onOpenFriendsInvite?.();
    });
    document.getElementById('cancelReply')?.addEventListener('click', () => this.clearReply());

    // Photo & Voice memo
    const photoFile = document.getElementById('photoFile') as HTMLInputElement;
    document.getElementById('photo')?.addEventListener('click', () => photoFile.click());
    photoFile?.addEventListener('change', () => void this.handlePhoto(photoFile));
    document.getElementById('voiceNote')?.addEventListener('click', () => void this.toggleVoiceMemo());

    // Reactions
    document.getElementById('reactionsBtn')?.addEventListener('click', () => {
      synth.tap();
      this.reactTargetMsgId = null;
      this.toggleReactionPicker();
    });
    document.getElementById('closeReactions')?.addEventListener('click', () => {
      this.reactTargetMsgId = null;
      this.reactionPicker.classList.add('hidden');
    });
    this.reactionPicker?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-react]');
      if (!btn || !this.rtc.joined) return;
      const keys = Object.keys(REACTIONS);
      const emoji =
        btn.dataset.react === 'random'
          ? keys[Math.floor(Math.random() * keys.length)]
          : btn.dataset.react!;
      this.applyReactionPick(emoji);
      this.reactionPicker.classList.add('hidden');
    });

    const roomPanels = {
      openBoard: async () => (await import('./blueprint-board')).openBoard(this.rtc),
      openFocus: async () => (await import('./focus-panel')).showFocus(this.rtc),
      openMixer: async () => (await import('./studio-mixer')).openMixer(this.rtc),
    };
    for (const [id,open] of Object.entries(roomPanels)) {
      document.getElementById(id)?.addEventListener('click',() => {
        if (this.rtc.joined) void open().catch(() => this.onToast('Could not open room instrument.'));
      });
    }

    // Activities & Chess
    document.getElementById('activitiesBtn')?.addEventListener('click', () => {
      synth.tap();
      void this.getActivities().then((hub) => hub.open());
    });
    document.getElementById('startRiddle')?.addEventListener('click', () => this.createActivity('riddle'));
    document.getElementById('startPrompt')?.addEventListener('click', () => this.createActivity('prompt'));

    document.getElementById('openChess')?.addEventListener('click', () => {
      synth.tap();
      void this.getChess().then((c) => c.open());
    });
    document.getElementById('openWatch')?.addEventListener('click', () => {
      synth.tap();
      void this.getWatch().then((w) => w.openPanel());
    });
    document.getElementById('openSoundboard')?.addEventListener('click', () => {
      synth.tap();
      void this.getSoundboard().then((sb) => sb.open());
    });
  }

  setEasterEggs(ctrl: EasterEggsController): void {
    this.easterEggs = ctrl;
  }

  clearVisibleChat(): void {
    this.messages.clear();
    this.chatLog.replaceChildren();
  }

  enterRoom(code: string): void {
    this.startedAt = Date.now();
    this.roomCodeEl.textContent = code;
    const emptyTitle = document.getElementById('roomEmptyTitle');
    if (emptyTitle) emptyTitle.textContent = `Share ${code} to bring friends in`;
    this.chatLog.replaceChildren();
    this.grid.replaceChildren();
    this.messages.clear();
    this.pendingChatOutbox = [];
    this.activities.clear();
    this.peerTypingMap.clear();
    this.renderRoomTyping();

    document.getElementById('lobby')?.classList.add('hidden');
    document.getElementById('showcaseTrack')?.classList.add('hidden');
    document.getElementById('guide')?.classList.add('hidden');
    document.getElementById('siteFooter')?.classList.add('hidden');
    this.roomSection.classList.remove('hidden');
    document.body.classList.add('in-room');
    setPortalState('live', `LIVE · ROOM ${code}`);
    animateRoomTransition(this.roomSection);

    this.addSystemMessage(`Room ${code} active. Idle rooms expire automatically after 15 minutes.`);
    this.inRoomSession = true;
    if (this.pendingChatReplay) {
      const replay = this.pendingChatReplay;
      this.pendingChatReplay = null;
      this.replayChatRecords(replay);
    }
    if (this.pendingWatchPacket) {
      const watchPkt = this.pendingWatchPacket;
      this.pendingWatchPacket = null;
      void this.getWatch().then((w) => w.handleWsPacket(watchPkt));
    }
    if (this.pendingActivityPackets.length > 0) {
      const pkts = this.pendingActivityPackets.splice(0);
      void this.getActivities().then((hub) => {
        for (const pkt of pkts) hub.handleWsPacket(pkt);
      });
    }
    this.renderLocalTile();
    this.renderPeople();
    this.syncControls();
    this.mobileShell.enter(code);
    this.easterEggs?.onEnterRoom(code, 1 + this.rtc.members.size);
    window.dispatchEvent(new CustomEvent('janga:peer-count', { detail: 1 + this.rtc.members.size }));

    if (this.timerId) this.timerId();
    this.timerId = visibleInterval(() => {
      const sec = Math.floor((Date.now() - this.startedAt) / 1000);
      const formatted = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      this.durationEl.textContent = formatted;
      this.mobileShell.setTimer(formatted);
    }, 1000);
    window.scrollTo({ top: 0 });
  }

  setStatus(status: ConnectionStatus, label: string): void {
    this.statusPill.dataset.status = status;
    this.statusLabel.textContent = label;
    this.statusDot.dataset.status = status;
  }

  setNotice(text: string): void {
    this.callNotice.replaceChildren();
    if (!text) {
      this.callNotice.classList.add('hidden');
      return;
    }
    const msg = document.createElement('span');
    msg.className = 'notice-text';
    msg.textContent = text;
    this.callNotice.appendChild(msg);

    const actions = document.createElement('div');
    actions.className = 'notice-actions';
    if (/camera|microphone|device|system default|permission|blocked/i.test(text)) {
      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'notice-reset-btn';
      resetBtn.textContent = 'Reset to System default';
      resetBtn.addEventListener('click', () => {
        synth.tap();
        this.rtc.resetMediaDevicesToDefault();
        this.onToast('Reset camera & mic to System default.');
      });
      actions.appendChild(resetBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'notice-dismiss-btn';
    dismissBtn.setAttribute('aria-label', 'Dismiss notice');
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', () => {
      this.setNotice('');
    });
    actions.appendChild(dismissBtn);

    this.callNotice.appendChild(actions);
    this.callNotice.classList.remove('hidden');
  }

  syncControls(): void {
    const micOn = Boolean(this.rtc.micTrack?.enabled);
    const setBtn = (id: string, on: boolean, label: string) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.setAttribute('aria-pressed', String(on));
      const span = el.querySelector('span');
      if (span) span.textContent = label;
    };

    setBtn('mic', micOn, this.rtc.ptt ? (this.rtc.micOn ? 'PTT Ready' : 'Mic Off') : micOn ? 'Mute' : 'Mic Off');
    setBtn('cam', this.rtc.camOn, this.rtc.camOn ? 'Stop Cam' : 'Camera');
    setBtn('share', this.rtc.sharing, this.rtc.sharing ? 'Stop Share' : 'Share');
    setBtn('phoneMic', micOn, micOn ? 'Mute' : 'Mic');
    setBtn('phoneCam', this.rtc.camOn, this.rtc.camOn ? 'Cam On' : 'Cam');

    const camEl = document.getElementById('cam') as HTMLButtonElement | null;
    if (camEl) camEl.disabled = this.rtc.sharing || this.rtc.camBusy;

    const talkBtn = document.getElementById('talk')!;
    talkBtn.classList.toggle('hidden', !this.rtc.ptt);
    talkBtn.classList.toggle('active', this.rtc.pressed);
    talkBtn.textContent = this.rtc.pressed ? 'Talking… (release)' : 'Hold to talk (Space)';

    if (this.rtc.joined) {
      this.updateTile('me');
    }
    this.mobileShell.syncControls();
  }

  private makeTile(id: string): HTMLElement {
    const tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.id = id;

    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = id === 'me';

    const avatar = document.createElement('div');
    avatar.className = 'tile-avatar';
    const circle = document.createElement('span');
    const sub = document.createElement('small');
    avatar.append(circle, sub);

    const bottom = document.createElement('div');
    bottom.className = 'tile-bottom';
    const namePill = document.createElement('div');
    namePill.className = 'tile-name-pill';
    const nameEl = document.createElement('b');
    const muteIco = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    muteIco.setAttribute('class', 'tile-muted-ico hidden');
    muteIco.setAttribute('viewBox', '0 0 24 24');
    muteIco.setAttribute('aria-label', 'Muted');
    muteIco.innerHTML =
      '<path d="M12 2a3 3 0 0 0-3 3v4m6-4v4m-6 1v1a3 3 0 0 0 5.1 2.1M5 10v2a7 7 0 0 0 11.5 5.3M19 10v2a7 7 0 0 1-1.3 4.1M12 19v3M8 22h8M3 3l18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
    namePill.append(nameEl, muteIco);
    bottom.append(namePill);

    const cornerActions = document.createElement('div');
    cornerActions.className = 'tile-corner-actions';

    if (id === 'me') {
      const flipBtn = document.createElement('button');
      flipBtn.type = 'button';
      flipBtn.className = 'tile-corner-btn tile-flip-btn hidden';
      flipBtn.title = 'Flip camera (front / rear)';
      flipBtn.setAttribute('aria-label', 'Flip camera');
      const flipSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      flipSvg.setAttribute('class', 'icon');
      const flipUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      flipUse.setAttribute('href', '#i-flip');
      flipSvg.appendChild(flipUse);
      flipBtn.appendChild(flipSvg);
      flipBtn.onclick = (e) => {
        e.stopPropagation();
        this.rtc.resumeAudioContext();
        synth.tap();
        void this.rtc.flipCamera();
      };
      cornerActions.appendChild(flipBtn);
      tile.append(video, avatar, bottom, cornerActions);
    } else {
      const pinBtn = document.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'tile-corner-btn pin';
      pinBtn.title = 'Pin participant';
      pinBtn.setAttribute('aria-label', 'Pin participant');
      const pinSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      pinSvg.setAttribute('class', 'icon');
      const pinUse = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      pinUse.setAttribute('href', '#i-pin');
      pinSvg.appendChild(pinUse);
      pinBtn.appendChild(pinSvg);
      pinBtn.onclick = (e) => {
        e.stopPropagation();
        synth.tap();
        this.pinnedId = this.pinnedId === id ? null : id;
        this.syncVideoLayoutClasses();
      };
      cornerActions.appendChild(pinBtn);

      const screenVideo = document.createElement('video');
      screenVideo.className = 'tile-screen-video hidden';
      screenVideo.autoplay = true;
      screenVideo.playsInline = true;
      screenVideo.muted = true;
      tile.append(video, screenVideo, avatar, bottom, cornerActions);
    }

    // In 2-peer FaceTime PiP mode, tapping the corner PiP tile swaps Hero / PiP cleanly
    tile.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      if (this.grid.dataset.layout !== 'pip') return;
      if (tile.classList.contains('tile-pip')) {
        synth.tap();
        this.pipSwapped = !this.pipSwapped;
        this.syncVideoLayoutClasses();
      }
    });

    this.grid.append(tile);
    this.syncVideoLayoutClasses();
    return tile;
  }

  private tileFor(id: string): HTMLElement | undefined {
    return Array.from(this.grid.children).find((c) => (c as HTMLElement).dataset.id === id) as HTMLElement | undefined;
  }

  renderLocalTile(): void {
    let tile = this.tileFor('me');
    if (!tile) tile = this.makeTile('me');
    const track = this.rtc.sharing ? this.rtc.displayTrack : this.rtc.camTrack;
    const video = tile.querySelector('video')!;
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.srcObject = track ? new MediaStream([track]) : null;
    const mirror = (document.getElementById('mirror') as HTMLInputElement | null)?.checked ?? true;
    video.style.transform = this.rtc.shouldMirrorLocal(mirror) ? 'scaleX(-1)' : 'none';
    const flipBtn = tile.querySelector<HTMLButtonElement>('.tile-flip-btn');
    if (flipBtn) {
      flipBtn.classList.toggle('hidden', !this.rtc.canFlipCamera());
      flipBtn.disabled = this.rtc.camBusy;
    }
    this.updateTile('me');
  }

  attachRemoteStream(member: RoomMember, stream: MediaStream): void {
    let tile = this.tileFor(member.peerId);
    if (!tile) tile = this.makeTile(member.peerId);
    const v = tile.querySelector<HTMLVideoElement>('video:not(.tile-screen-video)')!;
    v.autoplay = true;
    v.playsInline = true;
    if (v.srcObject !== stream) v.srcObject = stream;
    v.muted = this.rtc.isWebAudioRouted(member.peerId) || Boolean(member.localMuted);
    v.volume = Math.min(1, Math.max(0, member.volume));
    v.play().catch(() => this.setNotice('Tap anywhere to enable incoming call audio.'));
    this.updateTile(member.peerId);
  }

  attachRemoteScreenStream(member: RoomMember, stream: MediaStream | null): void {
    let tile = this.tileFor(member.peerId);
    if (!stream) {
      if (!tile) return;
      const sv = tile.querySelector<HTMLVideoElement>('.tile-screen-video');
      if (sv) {
        sv.srcObject = null;
        sv.classList.add('hidden');
      }
      tile.classList.remove('has-screen-stream');
      this.updateTile(member.peerId);
      return;
    }
    if (!tile) tile = this.makeTile(member.peerId);
    const sv = tile.querySelector<HTMLVideoElement>('.tile-screen-video');
    if (sv) {
      sv.autoplay = true;
      sv.playsInline = true;
      sv.muted = true;
      sv.srcObject = stream;
      sv.classList.remove('hidden');
      sv.play().catch(() => {});
    }
    tile.classList.add('has-screen-stream');
    this.updateTile(member.peerId);
  }

  setSpeaking(id: string, speaking: boolean): void {
    this.tileFor(id)?.classList.toggle('speaking', speaking);
    if (speaking) this.easterEggs?.onVoiceActivity();
    if (id === 'me') {
      this.mobileShell.setLocalSpeaking(speaking);
    }
  }

  updateTile(id: string): void {
    const tile = this.tileFor(id);
    if (!tile) return;
    const isMe = id === 'me';
    const data = isMe
      ? {
          name: this.rtc.name,
          mic: Boolean(this.rtc.micTrack?.enabled),
          cam: this.rtc.camOn || this.rtc.sharing,
          screen: this.rtc.sharing,
          ready: true,
          rttMs: null as number | null,
        }
      : this.rtc.members.get(id);
    if (!data) return;

    tile.querySelector('.tile-avatar span')!.textContent = (data.name.trim()[0] || 'J').toUpperCase();
    tile.querySelector('.tile-avatar small')!.textContent = data.ready ? 'Camera off' : 'Connecting…';
    tile.querySelector('.tile-avatar')!.classList.toggle('hidden', Boolean((data.cam || data.screen) && data.ready));
    const displayName = data.name.trim() || (isMe ? 'You' : 'Guest');
    tile.querySelector('.tile-bottom b')!.textContent = isMe ? `${displayName} (You)` : displayName;
    tile.querySelector('.tile-muted-ico')?.classList.toggle('hidden', Boolean(data.mic));
    tile.classList.toggle('screen', Boolean(data.screen));
    tile.classList.toggle('pinned', this.pinnedId === id);

    if (isMe) {
      const flipBtn = tile.querySelector<HTMLButtonElement>('.tile-flip-btn');
      if (flipBtn) {
        flipBtn.classList.toggle('hidden', !this.rtc.canFlipCamera());
        flipBtn.disabled = this.rtc.camBusy;
      }
    }
  }

  private syncVideoLayoutClasses(): void {
    const total = 1 + this.rtc.members.size;
    if (total !== 2) this.pipSwapped = false;
    const layout =
      total === 1
        ? 'solo'
        : total === 2
          ? this.pinnedId
            ? 'stack'
            : 'pip'
          : total <= 4
            ? 'quad'
            : 'dense';
    this.grid.dataset.peers = String(total);
    this.grid.dataset.layout = layout;
    this.grid.classList.toggle('solo', total === 1);
    this.grid.classList.toggle('dense-6', total >= 5 && total <= 6);
    this.grid.classList.toggle('dense-10', total >= 7);

    const children = Array.from(this.grid.children) as HTMLElement[];
    for (const child of children) {
      const id = child.dataset.id;
      child.classList.toggle('pinned', id === this.pinnedId);
      if (layout === 'pip') {
        const isPip = this.pipSwapped ? id !== 'me' : id === 'me';
        child.classList.toggle('tile-pip', isPip);
        child.classList.toggle('tile-hero', !isPip);
      } else {
        child.classList.remove('tile-pip', 'tile-hero');
      }
    }
  }

  renderPeople(): void {
    // Clean up tiles for disconnected members
    for (const child of Array.from(this.grid.children)) {
      const id = (child as HTMLElement).dataset.id;
      if (id && id !== 'me' && !this.rtc.members.has(id)) {
        const v = child.querySelector('video');
        if (v) v.srcObject = null;
        child.remove();
        if (this.pinnedId === id) this.pinnedId = null;
      }
    }

    const total = 1 + this.rtc.members.size;
    this.countEl.textContent = `${total} ONLINE`;
    this.peopleCount.textContent = String(total);
    this.mobileShell.setPeerCount(total);
    this.easterEggs?.onPeerCountChange(total);
    this.mobileShell.renderMixer();
    this.roomEmpty.classList.toggle('hidden', total > 1);
    this.syncVideoLayoutClasses();
    window.dispatchEvent(new CustomEvent('janga:peer-count', { detail: total }));

    // Update RTT / signal indicator (kept in top overflow menu, never cluttering video tiles)
    const rtts = Array.from(this.rtc.members.values())
      .map((m) => m.rttMs)
      .filter((x): x is number => typeof x === 'number');
    if (rtts.length > 0) {
      const avg = Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length);
      this.signalChip.textContent = `${avg} ms`;
      this.signalChip.dataset.level = avg < 180 ? 'good' : avg < 400 ? 'warn' : 'poor';
      this.mobileShell.setNetworkStats(`${avg} ms avg`);
    } else {
      const txt = this.rtc.wsConnected ? 'Standby' : 'Offline';
      this.signalChip.textContent = txt;
      this.signalChip.dataset.level = this.rtc.wsConnected ? 'good' : 'warn';
      this.mobileShell.setNetworkStats(txt);
    }

    // Non-destructive in-place update keyed by data-peer-id so volume sliders never jump mid-drag.
    const entries: Array<[string, { name: string; ready: boolean; rttMs: number | null; member?: RoomMember }]> = [
      ['me', { name: this.rtc.name, ready: true, rttMs: null }],
      ...Array.from(this.rtc.members.entries()).map(([id, m]): [string, { name: string; ready: boolean; rttMs: number | null; member: RoomMember }] => [
        id,
        { name: m.name, ready: m.ready, rttMs: m.rttMs, member: m },
      ]),
    ];

    const liveIds = new Set(entries.map(([id]) => id));
    const existingRows = new Map<string, HTMLElement>();
    for (const child of Array.from(this.peopleList.children) as HTMLElement[]) {
      const pid = child.dataset.peerId;
      if (!pid || !liveIds.has(pid)) {
        child.remove();
      } else {
        existingRows.set(pid, child);
      }
    }

    for (const [id, info] of entries) {
      let row = existingRows.get(id);
      if (!row) {
        row = document.createElement('div');
        row.className = 'person';
        row.dataset.peerId = id;
        const head = document.createElement('div');
        head.className = 'person-head';
        const b = document.createElement('b');
        const small = document.createElement('small');
        head.append(b, small);
        row.appendChild(head);

        if (info.member) {
          const volRow = document.createElement('div');
          volRow.className = 'volume-row';
          const range = document.createElement('input');
          range.type = 'range';
          range.min = '0';
          range.max = '150';
          const val = document.createElement('span');
          range.oninput = () => {
            const current = this.rtc.members.get(id);
            if (!current) return;
            const vol = Number(range.value) / 100;
            val.textContent = current.localMuted ? 'Muted' : `${range.value}%`;
            this.rtc.setPeerMix(current.peerId, vol, Boolean(current.localMuted));
          };
          volRow.append(range, val);
          row.appendChild(volRow);
        }
        this.peopleList.appendChild(row);
      }

      const nameEl = row.querySelector('.person-head b');
      if (nameEl && nameEl.textContent !== info.name) nameEl.textContent = info.name;
      const statusEl = row.querySelector('.person-head small');
      const nextStatus =
        id === 'me'
          ? 'You'
          : info.rttMs !== null
            ? `${info.rttMs} ms`
            : info.ready
              ? 'Connected'
              : 'Linking';
      if (statusEl && statusEl.textContent !== nextStatus) statusEl.textContent = nextStatus;

      if (info.member) {
        const m = info.member;
        const range = row.querySelector<HTMLInputElement>('.volume-row input[type="range"]');
        const val = row.querySelector<HTMLElement>('.volume-row span');
        const pct = String(Math.round(m.volume * 100));
        if (range && document.activeElement !== range && range.value !== pct) {
          range.value = pct;
        }
        const nextLabel = m.localMuted ? 'Muted' : `${range && document.activeElement === range ? range.value : pct}%`;
        if (val && val.textContent !== nextLabel) val.textContent = nextLabel;
        this.updateTile(id);
      }
    }

    this.chessCtrl?.refreshChallengers();
  }

  private setTab(tab: 'chat' | 'people'): void {
    this.activeTab = tab;
    const isChat = tab === 'chat';
    document.getElementById('chatPane')?.classList.toggle('hidden', !isChat);
    document.getElementById('peoplePane')?.classList.toggle('hidden', isChat);
    document.getElementById('chatTab')?.classList.toggle('selected', isChat);
    document.getElementById('peopleTab')?.classList.toggle('selected', !isChat);
    if (isChat) {
      if (window.innerWidth >= 768 || this.mobileShell.getActiveTab() === 'chat') {
        this.unreadCount = 0;
        this.unreadBadge.classList.add('hidden');
        this.phoneUnread.textContent = '';
        this.mobileShell.setUnread(0);
      }
    } else {
      this.renderPeople();
    }
  }

  addSystemMessage(text: string): void {
    const div = document.createElement('div');
    div.className = 'system-message';
    div.textContent = text;
    this.chatLog.appendChild(div);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  private addMessageCard(
    id: string,
    senderName: string,
    text: string,
    mine: boolean,
    ownerPeerId: string,
    quote?: ChatQuote | null,
    attachment?: { image?: string; audioBlob?: Blob },
    opts?: { timestamp?: number; silent?: boolean; ash?: boolean }
  ): ChatMessage {
    const existing = this.messages.get(id);
    if (existing) return existing;

    const row = document.createElement('div');
    row.className = `chat-item${mine ? ' mine' : ''}`;
    row.dataset.messageId = id;

    const head = document.createElement('header');
    const author = document.createElement('b');
    author.textContent = mine ? 'You' : senderName;
    if (opts?.ash) {
      author.className = 'ash-room-badge mono';
      row.classList.add('ash-room-message');
    }
    const time = document.createElement('time');
    time.textContent = new Date(opts?.timestamp ?? Date.now()).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
    head.append(author, time);
    row.appendChild(head);

    if (quote && quote.text) {
      const bq = document.createElement('blockquote');
      bq.className = 'reply-quote';
      bq.textContent = `${quote.name}: ${quote.text}`;
      row.appendChild(bq);
    }

    if (attachment?.image) {
      const img = document.createElement('img');
      img.src = attachment.image;
      img.alt = `Photo from ${senderName}`;
      img.loading = 'lazy';
      row.appendChild(img);
    } else if (attachment?.audioBlob) {
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      const url = URL.createObjectURL(attachment.audioBlob);
      this.urlsToRevoke.add(url);
      audio.src = url;
      row.appendChild(audio);
    } else {
      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      bubble.textContent = text;
      row.appendChild(bubble);
    }

    const msgObj: ChatMessage = {
      id,
      senderName,
      text,
      mine,
      ownerPeerId,
      quote,
      reactions: new Map(),
      expectedPeers: new Set(),
      acks: new Set(),
      timestamp: Date.now(),
    };
    this.messages.set(id, msgObj);

    const actions = document.createElement('div');
    actions.className = 'message-actions';
    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'text-button';
    replyBtn.textContent = 'Reply';
    replyBtn.onclick = () => {
      this.replyTarget = { name: senderName, text: text.slice(0, 120) || 'Attachment' };
      this.replyLabel.textContent = `Reply to ${senderName}: ${this.replyTarget.text}`;
      this.replyBanner.classList.remove('hidden');
      this.setTab('chat');
      this.msgInput.focus();
    };
    const reactBtn = document.createElement('button');
    reactBtn.type = 'button';
    reactBtn.className = 'text-button';
    reactBtn.textContent = 'React';
    reactBtn.onclick = () => {
      this.reactTargetMsgId = id;
      this.reactionPicker.classList.remove('hidden');
    };
    actions.append(replyBtn, reactBtn);
    row.appendChild(actions);

    const chips = document.createElement('div');
    chips.className = 'message-chips';
    row.appendChild(chips);

    if (mine) {
      const delivery = document.createElement('small');
      delivery.className = 'delivery';
      row.appendChild(delivery);
    }

    this.chatLog.appendChild(row);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
    this.easterEggs?.scheduleWhisperAutoDelete(row, () => {
      this.messages.delete(id);
    });

    if (!mine && !opts?.silent) {
      const mobileAwayFromChat =
        window.innerWidth < 768 && this.mobileShell.getActiveTab() !== 'chat';
      if (
        this.activeTab !== 'chat' ||
        mobileAwayFromChat ||
        this.sidebar.getBoundingClientRect().top > window.innerHeight
      ) {
        this.unreadCount++;
        this.unreadBadge.textContent = String(this.unreadCount);
        this.unreadBadge.classList.remove('hidden');
        this.phoneUnread.textContent = String(this.unreadCount);
        this.mobileShell.setUnread(this.unreadCount);
      }
      const soundsOn = (document.getElementById('sounds') as HTMLInputElement | null)?.checked ?? true;
      if (soundsOn) synth.pop();
    }

    return msgObj;
  }

  private updateMessageUi(msg: ChatMessage): void {
    const row = this.chatLog.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(msg.id)}"]`);
    if (!row) return;
    const chips = row.querySelector('.message-chips');
    if (chips) {
      chips.replaceChildren();
      const counts = new Map<string, number>();
      for (const em of msg.reactions.values()) {
        counts.set(em, (counts.get(em) ?? 0) + 1);
      }
      for (const [em, count] of counts) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'reaction-chip';
        b.textContent = `${em} ${count}`;
        b.setAttribute('aria-pressed', String(msg.reactions.get(this.rtc.myPeerId) === em));
        b.onclick = () => this.toggleMessageReaction(msg, em);
        chips.appendChild(b);
      }
    }
    const delivery = row.querySelector('.delivery');
    if (delivery && msg.mine) {
      delivery.textContent =
        msg.wsDelivery === 'relayed'
          ? 'Delivered via room'
          : msg.wsDelivery === 'saved'
            ? 'Saved in room'
            : msg.acks.size > 0
              ? `Delivered to ${msg.acks.size}`
              : 'Queued — reconnecting…';
    }
  }

  private toggleMessageReaction(msg: ChatMessage, emoji: string): void {
    const current = msg.reactions.get(this.rtc.myPeerId);
    const next = current === emoji ? '' : emoji;
    if (next) msg.reactions.set(this.rtc.myPeerId, next);
    else msg.reactions.delete(this.rtc.myPeerId);
    this.updateMessageUi(msg);
    this.rtc.broadcast({ t: 'messageReact', id: msg.id, emoji: next });
  }

  private sendChat(): void {
    if (!this.rtc.joined) return;
    const raw = this.msgInput.value.trim().slice(0, 1200);
    const prompt = roomPrompt(raw);
    if (prompt === '') { this.onToast('Try /ash trivia space or /ash followed by a question.'); return; }
    const text = prompt === null ? raw : '/ash ' + prompt;
    if (!text) return;
    if (Date.now() - this.lastSendAt < 450) {
      this.onToast('Slow down slightly between messages.');
      return;
    }
    if (text.toLowerCase() === '/selfdestruct') {
      this.lastSendAt = Date.now();
      this.msgInput.value = '';
      this.rtc.sendWs({ type: 'self_destruct' });
      synth.tap(8);
      return;
    }
    if (text.toLowerCase() === '/bass') {
      this.lastSendAt = Date.now();
      this.msgInput.value = '';
      this.rtc.sendWs({ type: 'bass_toggle' });
      synth.tap(8);
      return;
    }
    this.lastSendAt = Date.now();
    this.stopRoomTyping();
    const id = `${this.rtc.myPeerId}.${crypto.randomUUID()}`;
    const reply = this.replyTarget;
    const msg = this.addMessageCard(id, this.rtc.name, text, true, this.rtc.myPeerId, reply);
    // Room text chat routes EXCLUSIVELY through the ROOM_SESSION Durable Object WebSocket
    if (this.rtc.sendWs({ type: 'room-chat', id, text, reply })) {
      msg.wsDelivery = this.rtc.members.size > 0 ? 'relayed' : 'saved';
    } else {
      this.pendingChatOutbox.push({ id, text, reply });
      this.onToast('Reconnecting room chat — message queued.');
    }
    this.updateMessageUi(msg);
    this.msgInput.value = '';
    this.clearReply();
    synth.tap(6);
  }

  private clearReply(): void {
    this.replyTarget = null;
    this.replyBanner.classList.add('hidden');
  }

  private toggleReactionPicker(): void {
    this.reactionPicker.classList.toggle('hidden');
  }

  private applyReactionPick(emoji: string): void {
    if (this.reactTargetMsgId) {
      const msg = this.messages.get(this.reactTargetMsgId);
      if (msg) this.toggleMessageReaction(msg, emoji);
      this.reactTargetMsgId = null;
      return;
    }
    this.spawnFloatingReaction(emoji, 'You');
    this.rtc.broadcast({ t: 'react', emoji });
  }

  private spawnFloatingReaction(emoji: string, name: string): void {
    if (this.reactionFloat.children.length >= 10) {
      this.reactionFloat.firstElementChild?.remove();
    }
    const el = document.createElement('div');
    el.className = 'floating-reaction';
    el.textContent = emoji;
    const cap = document.createElement('small');
    cap.textContent = `${name} · ${REACTIONS[emoji] ?? ''}`;
    el.appendChild(cap);
    el.style.left = `${15 + Math.random() * 62}%`;
    this.reactionFloat.appendChild(el);
    window.setTimeout(() => el.remove(), 2500);
  }

  private async handlePhoto(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !this.rtc.joined) return;
    if (file.size > 8 * 1024 * 1024) {
      this.onToast('Choose a photo smaller than 8 MB.');
      return;
    }
    this.attachmentStatus.textContent = 'Compressing photo…';
    let url = '';
    try {
      url = URL.createObjectURL(file);
      const img = new Image();
      img.src = url;
      await img.decode();
      const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      let data = canvas.toDataURL('image/jpeg', 0.78);
      if (data.length > 720_000) data = canvas.toDataURL('image/jpeg', 0.48);
      const id = `${this.rtc.myPeerId}.${crypto.randomUUID()}`;
      this.addMessageCard(id, this.rtc.name, '', true, this.rtc.myPeerId, null, { image: data });
      const sent = this.rtc.broadcast({ t: 'photo', id, data });
      this.attachmentStatus.textContent = sent ? 'Photo shared.' : 'Added locally (no peers yet).';
    } catch {
      this.attachmentStatus.textContent = 'Could not open that photo.';
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  private async toggleVoiceMemo(): Promise<void> {
    if (!this.rtc.joined) return;
    const btn = document.getElementById('voiceNote')!;
    if (this.memoRecorder) {
      this.memoRecorder.stop();
      return;
    }
    if (!window.MediaRecorder) {
      this.onToast('Voice memos are unsupported in this browser.');
      return;
    }
    this.rtc.memoBusy = true;
    await this.rtc.setMicrophone(false);
    this.memoDiscard = false;
    this.attachmentStatus.textContent = 'Recording voice memo (10s max)…';

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime =
        ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) =>
          MediaRecorder.isTypeSupported(t)
        ) ?? '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      this.memoStream = stream;
      this.memoRecorder = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      recorder.onstop = async () => {
        if (this.memoTimer) window.clearTimeout(this.memoTimer);
        stream.getTracks().forEach((t) => t.stop());
        this.memoRecorder = null;
        this.memoStream = null;
        this.rtc.memoBusy = false;
        btn.classList.remove('recording');
        if (this.memoDiscard || !this.rtc.joined) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let raw = '';
        for (const b of bytes) raw += String.fromCharCode(b);
        const id = `${this.rtc.myPeerId}.${crypto.randomUUID()}`;
        this.addMessageCard(id, this.rtc.name, '', true, this.rtc.myPeerId, null, { audioBlob: blob });
        const n = this.rtc.broadcast({ t: 'memo', id, mime: blob.type, data: btoa(raw) });
        this.attachmentStatus.textContent = n ? 'Voice memo sent.' : 'Saved locally.';
      };

      recorder.start();
      btn.classList.add('recording');
      this.memoTimer = window.setTimeout(() => {
        if (recorder.state !== 'inactive') recorder.stop();
      }, 10_000);
    } catch {
      this.rtc.memoBusy = false;
      this.attachmentStatus.textContent = 'Microphone access is required for voice memos.';
    }
  }

  private createActivity(kind: ActivityKind): void {
    if (!this.rtc.joined) return;
    if (Date.now() - this.lastActivityAt < 2500) {
      this.onToast('Wait a moment before starting another activity.');
      return;
    }
    const errEl = document.getElementById('activityError')!;
    errEl.textContent = '';

    let question = '';
    let options: string[] = [];
    let index = 0;

    if (kind === 'poll') {
      question = (document.getElementById('pollQuestion') as HTMLInputElement).value.trim().slice(0, 180);
      options = (document.getElementById('pollOptions') as HTMLTextAreaElement).value
        .split('\n')
        .map((x) => x.trim().slice(0, 70))
        .filter(Boolean);
      if (!question || options.length < 2 || options.length > 4) {
        errEl.textContent = 'Enter a question and 2–4 choices (one per line).';
        return;
      }
    } else if (kind === 'riddle') {
      index = Math.floor(Math.random() * RIDDLES.length);
      question = RIDDLES[index][0];
    } else {
      index = Math.floor(Math.random() * PROMPTS.length);
      question = PROMPTS[index];
    }

    this.lastActivityAt = Date.now();
    const act: RoomActivity = {
      id: `${this.rtc.myPeerId}.${crypto.randomUUID()}`,
      ownerPeerId: this.rtc.myPeerId,
      ownerName: this.rtc.name,
      kind,
      question,
      options,
      index,
      revealed: false,
      revision: 1,
      votes: new Map(),
    };
    this.activities.set(act.id, act);
    this.publishActivity(act);
    (document.getElementById('activitiesDialog') as HTMLDialogElement).close();
    this.setTab('chat');
  }

  private publishActivity(a: RoomActivity): void {
    a.revision++;
    this.rtc.broadcast({
      t: 'activity',
      id: a.id,
      kind: a.kind,
      question: a.question,
      options: a.options,
      index: a.index,
      revealed: a.revealed,
      revision: a.revision,
      votes: a.kind === 'poll' ? [...a.votes.entries()] : [],
    });
    this.renderActivity(a);
  }

  private renderActivity(a: RoomActivity): void {
    let row = this.chatLog.querySelector<HTMLElement>(`[data-activity-id="${CSS.escape(a.id)}"]`);
    if (!row) {
      row = document.createElement('div');
      row.className = 'activity-card';
      row.dataset.activityId = a.id;
      this.chatLog.appendChild(row);
    }
    row.replaceChildren();

    const tag = document.createElement('small');
    tag.className = 'eyebrow';
    tag.textContent = a.kind === 'poll' ? 'ROOM POLL' : a.kind === 'riddle' ? 'DETECTIVE RIDDLE' : 'ROOM CHALLENGE';
    const title = document.createElement('b');
    title.className = 'activity-title';
    title.textContent = a.question;
    const by = document.createElement('small');
    by.textContent = `Started by ${a.ownerName}`;
    row.append(tag, title, by);

    if (a.kind === 'poll') {
      const total = a.votes.size;
      a.options.forEach((opt, idx) => {
        const count = [...a.votes.values()].filter((v) => v === idx).length;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'poll-option';
        b.style.setProperty('--vote', total ? `${Math.round((count / total) * 100)}%` : '0%');
        b.setAttribute('aria-pressed', String(a.myVote === idx));
        b.textContent = `${opt} · ${count}`;
        b.onclick = () => {
          a.myVote = idx;
          if (a.ownerPeerId === this.rtc.myPeerId) {
            a.votes.set(this.rtc.myPeerId, idx);
            this.publishActivity(a);
          } else {
            const owner = this.rtc.members.get(a.ownerPeerId);
            if (owner) {
              this.rtc.sendTo(owner, { t: 'activityVote', id: a.id, choice: idx });
            }
          }
          this.renderActivity(a);
        };
        row!.appendChild(b);
      });
    } else if (a.kind === 'riddle') {
      if (a.revealed) {
        const ans = document.createElement('p');
        ans.className = 'reply-quote';
        ans.textContent = RIDDLES[a.index]?.[1] ?? '';
        row.appendChild(ans);
      } else if (a.ownerPeerId === this.rtc.myPeerId) {
        const rev = document.createElement('button');
        rev.type = 'button';
        rev.className = 'btn-glass';
        rev.textContent = 'Reveal answer';
        rev.onclick = () => {
          a.revealed = true;
          this.publishActivity(a);
        };
        row.appendChild(rev);
      }
    }

    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  handleDataPacket(member: RoomMember, d: Record<string, unknown>): void {
    // Text chat routes exclusively through ROOM_SESSION WebSocket; ignore legacy DC chat/ack
    if (d.t === 'chat' || d.t === 'ack') {
      return;
    }
    if (d.t === 'messageReact' && typeof d.id === 'string') {
      const msg = this.messages.get(d.id);
      if (msg) {
        if (typeof d.emoji === 'string' && d.emoji.length > 0) {
          msg.reactions.set(member.peerId, d.emoji.slice(0, 16));
        } else {
          msg.reactions.delete(member.peerId);
        }
        this.updateMessageUi(msg);
      }
      return;
    }
    if (d.t === 'react' && typeof d.emoji === 'string') {
      const emoji = d.emoji.trim().slice(0, 16);
      if (emoji) this.spawnFloatingReaction(emoji, member.name);
      return;
    }
    if (d.t === 'photo' && typeof d.id === 'string' && typeof d.data === 'string') {
      if (
        d.data.length <= 650_000 &&
        /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(d.data)
      ) {
        this.addMessageCard(d.id.slice(0, 64), member.name, '', false, member.peerId, null, { image: d.data });
      }
      return;
    }
    if (d.t === 'memo' && typeof d.id === 'string' && typeof d.data === 'string') {
      if (d.data.length > 500_000) return;
      const mime = typeof d.mime === 'string' && /^audio\/(webm|mp4|ogg)(;\s*codecs=[a-zA-Z0-9._-]+)?$/.test(d.mime)
        ? d.mime
        : 'audio/webm';
      try {
        const raw = atob(d.data);
        const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
        const blob = new Blob([bytes], { type: mime });
        this.addMessageCard(d.id.slice(0, 64), member.name, '', false, member.peerId, null, { audioBlob: blob });
      } catch {
        // Ignore invalid audio payload
      }
      return;
    }
    if (d.t === 'activityVote' && typeof d.id === 'string' && typeof d.choice === 'number' && Number.isInteger(d.choice)) {
      const act = this.activities.get(d.id);
      if (act && act.ownerPeerId === this.rtc.myPeerId && d.choice >= 0 && d.choice < act.options.length) {
        act.votes.set(member.peerId, d.choice);
        this.publishActivity(act);
      }
      return;
    }
    if (d.t === 'activity' && ownsActivity(d.id, member.peerId)) {
      const kind = d.kind;
      if (kind !== 'poll' && kind !== 'riddle' && kind !== 'prompt') return;
      let act = this.activities.get(d.id);
      const rev = d.revision;
      if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1 ||
          (act && (member.peerId !== act.ownerPeerId || rev <= act.revision))) return;
      if (!act) {
        if (typeof d.question !== 'string' || (kind === 'poll' &&
            (!Array.isArray(d.options) || d.options.length < 2 || d.options.length > 4 ||
              d.options.some(o => typeof o !== 'string')))) return;
        const safeOptions = Array.isArray(d.options)
          ? d.options.slice(0, 4).filter(o => typeof o === 'string').map(o => o.slice(0, 80))
          : [];
        act = {
          id: d.id.slice(0, 64),
          ownerPeerId: member.peerId,
          ownerName: member.name,
          kind,
          question: String(d.question ?? '').slice(0, 200),
          options: safeOptions,
          index: typeof d.index === 'number' && Number.isInteger(d.index) && d.index >= 0 && d.index < RIDDLES.length ? d.index : 0,
          revealed: d.revealed === true,
          revision: rev,
          votes: new Map(),
        };
        this.activities.set(act.id, act);
      } else {
        act.revision = rev;
        act.revealed = d.revealed === true;
      }
      if (Array.isArray(d.votes)) {
        const cleanVotes: Array<[string, number]> = [];
        for (const entry of d.votes.slice(0, 12)) {
          if (
            Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            typeof entry[1] === 'number' &&
            Number.isInteger(entry[1]) &&
            entry[1] >= 0 &&
            entry[1] < act.options.length
          ) {
            cleanVotes.push([entry[0].slice(0, 64), entry[1]]);
          }
        }
        act.votes = new Map(cleanVotes);
      }
      this.renderActivity(act);
      return;
    }

    if (typeof d.t === 'string' && d.t.startsWith('chess')) {
      void this.getChess().then((c) => c.handlePacket(member, d));
      return;
    }
    if (d.t === 'sb' || d.t === 'sb-custom') {
      void this.getSoundboard().then((sb) => sb.handlePacket(member, d));
      return;
    }
    if (d.t === 'watchState') {
      void this.getWatch().then((w) => w.handlePacket(member, d));
      return;
    }
    if (d.t === 'typing') {
      if (d.active === true) {
        this.peerTypingMap.set(member.peerId, {
          name: member.name,
          until: Date.now() + 2800,
        });
        window.setTimeout(() => this.renderRoomTyping(), 2900);
      } else {
        this.peerTypingMap.delete(member.peerId);
      }
      this.renderRoomTyping();
      return;
    }
    if (d.t === 'de-sync') {
      this.onDeutschPacket?.(member, d);
    }
  }

  private notifyRoomTyping(): void {
    if (!this.rtc.joined) return;
    const now = Date.now();
    if (now - this.lastTypingSentAt > 1400) {
      this.lastTypingSentAt = now;
      this.rtc.broadcast({ t: 'typing', active: true });
    }
    if (this.typingStopTimer !== null) window.clearTimeout(this.typingStopTimer);
    this.typingStopTimer = window.setTimeout(() => {
      this.typingStopTimer = null;
      if (this.rtc.joined) this.rtc.broadcast({ t: 'typing', active: false });
    }, 2400);
  }

  private stopRoomTyping(): void {
    if (this.typingStopTimer !== null) {
      window.clearTimeout(this.typingStopTimer);
      this.typingStopTimer = null;
    }
    if (this.rtc.joined) this.rtc.broadcast({ t: 'typing', active: false });
  }

  private renderRoomTyping(): void {
    if (!this.roomTypingEl) return;
    const now = Date.now();
    const names: string[] = [];
    for (const [id, info] of this.peerTypingMap.entries()) {
      if (info.until <= now || !this.rtc.members.has(id)) {
        this.peerTypingMap.delete(id);
      } else {
        names.push(info.name);
      }
    }
    if (names.length === 0) {
      this.roomTypingEl.classList.add('hidden');
      this.roomTypingEl.textContent = '';
    } else {
      this.roomTypingEl.textContent =
        names.length === 1 ? `${names[0]} is typing…` : `${names.join(', ')} are typing…`;
      this.roomTypingEl.classList.remove('hidden');
    }
  }

  openInviteDialog(code=this.rtc.code): void {
    if(!/^\d{4}$/.test(code)||code==='2026'||code==='7373')return;
    this.shareCode=code;this.passFile=null;
    const url=buildRoomShareUrl(code);
    const button=document.querySelector<HTMLButtonElement>('#exportPass')!;
    button.disabled=true;
    document.getElementById('inviteCode')!.textContent=code;
    const wrap=document.getElementById('qrWrap')!;
    wrap.replaceChildren();wrap.classList.remove('hidden');
    document.getElementById('toggleQrBtn')!.textContent='Hide QR code';
    const dialog=document.querySelector<HTMLDialogElement>('#inviteDialog')!;
    transition(()=>{if(!dialog.open)dialog.showModal()});
    void import('./qr').then(async({renderQrSvg,createPass})=>{
      if(this.shareCode!==code)return;
      wrap.replaceChildren(renderQrSvg(url));
      const file=await createPass(code);
      if(this.shareCode===code){this.passFile=file;button.disabled=false;}
    }).catch(()=>this.onToast('Pass export is unavailable in this browser.'));
  }

  private async copyText(text: string, message: string): Promise<void> {
    synth.tap();
    try {
      await navigator.clipboard.writeText(text);
      this.onToast(message);
    } catch {
      window.prompt('Copy:', text);
    }
  }

  leave(): void {
    if (this.timerId) this.timerId();
    this.timerId = null;
    this.memoDiscard = true;
    try {
      this.memoRecorder?.stop();
    } catch {
      // Ignore
    }
    this.memoStream?.getTracks().forEach((t) => t.stop());
    this.memoStream = null;
    this.memoRecorder = null;
    this.inRoomSession = false;
    this.pendingChatReplay = null;
    this.pendingWatchPacket = null;
    this.pendingActivityPackets = [];
    this.activitiesCtrl?.reset();
    this.partyArenaCtrl?.reset();
    this.watchCtrl?.close(false);
    this.rtc.leave();

    for (const url of this.urlsToRevoke) URL.revokeObjectURL(url);
    this.urlsToRevoke.clear();

    this.messages.clear();
    this.pendingChatOutbox = [];
    this.activities.clear();
    this.peerTypingMap.clear();
    this.renderRoomTyping();
    this.pipSwapped = false;
    this.pinnedId = null;
    this.grid.replaceChildren();
    this.chatLog.replaceChildren();
    this.roomSection.classList.add('hidden');
    this.mobileShell.leave();
    this.easterEggs?.onLeaveRoom();
    document.getElementById('lobby')?.classList.remove('hidden');
    document.getElementById('showcaseTrack')?.classList.remove('hidden');
    document.getElementById('guide')?.classList.remove('hidden');
    document.getElementById('siteFooter')?.classList.remove('hidden');
    document.body.classList.remove('in-room');
    window.dispatchEvent(new CustomEvent('janga:peer-count', { detail: 0 }));
    document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
    setPortalState('idle');
    const lobbyEl = document.getElementById('lobby');
    if (lobbyEl) animateRoomTransition(lobbyEl);
    this.onLeaveDone();
  }
}
