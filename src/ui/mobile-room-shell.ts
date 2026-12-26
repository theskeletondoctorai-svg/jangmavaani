import type { RoomRtcEngine, VoiceFxId } from '../net/rtc';
import { FUNNY_VOICE_PRESETS } from '../audio/funnyVoicePresets';
import type { ActivityHubTab } from './activities';
import { synth } from '../audio/synth';
import { getStudioModules } from './modules';
import type { MemePadSpec, SoundboardTab, TrendingRegion } from './soundboard';
import { buildThemeSwatches, getThemeSpec, readSavedTheme } from './themes';
import { readHolidaySnowPref, writeHolidaySnowPref } from './holiday-snow';

const FALLBACK_MEME_PADS: ReadonlyArray<MemePadSpec> = [
  { id: 'faaah', label: 'Faaah', emoji: '😤', key: '1', file: '/audio/memes/faaah.mp3' },
  { id: 'vine-boom', label: 'Vine Boom', emoji: '💣', key: '2', file: '/audio/memes/vine-boom.mp3' },
  { id: 'what', label: 'What?!', emoji: '🤨', key: '3', file: '/audio/memes/what.mp3' },
  { id: 'anime-wow', label: 'Anime Wow', emoji: '✨', key: '4', file: '/audio/memes/anime-wow.mp3' },
  { id: 'dun-dun-dun', label: 'Dun Dun Dun', emoji: '⚡', key: '5', file: '/audio/memes/dun-dun-dun.mp3' },
  { id: 'sad-violin', label: 'Sad Violin', emoji: '🎻', key: '6', file: '/audio/memes/sad-violin.mp3' },
  { id: 'nuagghhhh-scream', label: 'Nuagghhhh!', emoji: '😱', key: '7', file: '/audio/memes/nuagghhhh-scream.mp3' },
  { id: 'are-baap-re-yaad-aya', label: 'Are Baap Re', emoji: '🫣', key: '8', file: '/audio/memes/are-baap-re-yaad-aya.mp3' },
  { id: 'bulla', label: 'Bulla', emoji: '🔥', key: '9', file: '/audio/memes/bulla.mp3' },
  { id: 'eh-eh-eh', label: 'Eh Eh Eh', emoji: '🚨', key: '0', file: '/audio/memes/eh-eh-eh.mp3' },
  { id: 'depression-indian', label: 'Sad Desi', emoji: '🫠', key: '-', file: '/audio/memes/depression-indian.mp3' },
  { id: 'for-i-am-doom', label: 'For I Am Doom', emoji: '💀', key: '=', file: '/audio/memes/for-i-am-doom.mp3' },
  { id: 'hamma-hamma', label: 'Hamma Hamma', emoji: '🥁', key: '[', file: '/audio/memes/hamma-hamma.mp3' },
  { id: '67', label: '67', emoji: '🎱', key: ']', file: '/audio/memes/67.mp3' },
  { id: 'winter-chime', label: 'Winter Chime', emoji: '❄️', key: '' },
];

export type MobileTab = 'call' | 'audio' | 'play' | 'chat';
export type MobileAudioSub = 'memes' | 'fx' | 'mixer';

export interface MobileShellActions {
  onLeave: () => void;
  onCopyCode: () => void;
  onOpenInvite: () => void;
  onOpenScoreboard: () => void;
  onOpenPalette: () => void;
  onOpenSettings: () => void;
  onOpenReactions: () => void;
  onTogglePtt: () => void;
  onOpenSquads: () => void;
  onOpenSignals?: () => void;
  onOpenAsh: () => void;
  onOpenChess: () => void;
  onOpenActivity: (tab: ActivityHubTab) => void;
  onOpenBlueprint: () => void;
  onOpenWatch: () => void;
  onOpenRadio: () => void;
  onOpenThermal: () => void;
  onOpenDeutsch: () => void;
  onOpenSoundboardUpload: () => void;
  getMemePads: () => MemePadSpec[];
  getMemeTab: () => SoundboardTab;
  setMemeTab: (tab: SoundboardTab) => void;
  getMemeRegion: () => TrendingRegion;
  setMemeRegion: (r: TrendingRegion) => void;
  getMemeSearchQuery: () => string;
  setMemeSearchQuery: (q: string) => void;
  getMemeStatus: () => string;
  isMemePinned: (pad: MemePadSpec) => boolean;
  toggleMemePin: (pad: MemePadSpec) => void;
  triggerMemePadObj: (pad: MemePadSpec) => void;
  stopAllMemeSfx: () => void;
  triggerMemePad: (id: string) => void;
  getMemeVolume: () => number;
  setMemeVolume: (v01: number) => void;
  isMemeMuted: () => boolean;
  setMemeMuted: (m: boolean) => void;
  getActiveMemeId: () => string | null;
}

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeIcon(symbolId: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

/**
 * Unified Ultra-Dark Active Call Shell (Desktop + Mobile):
 * 1. Minimal Top Header (3 quiet clusters): Room code pill · Live dot + timer · ⋯ overflow (with Theme swatches)
 * 2. Floating Frosted-Glass Main Dock (single centered row):
 *    Mic · Camera · Watch Party · Screen Share · Soundboard · Chat · Apps (+) | Leave (Matte Crimson)
 * 3. Floating Soundbar Tray anchored right above dock (Built-In/Trending/Search/Pinned + STOP + quick Voice FX)
 * 4. Floating Apps Sheet (Top 4 Games + Camera Filters + collapsible More tools)
 */
export class MobileRoomShell {
  private rtc: RoomRtcEngine;
  private actions: MobileShellActions;
  private roomSection: HTMLElement;

  // Top Header
  private codeTextEl!: HTMLElement;
  private timerEl!: HTMLElement;
  private overflowBtn!: HTMLButtonElement;
  private overflowSheet!: HTMLElement;
  private netStatsEl!: HTMLElement;

  // Floating Dock
  private dockMic!: HTMLButtonElement;
  private dockCam!: HTMLButtonElement;
  private dockWatch!: HTMLButtonElement;
  private dockShare!: HTMLButtonElement;
  private dockSoundboard!: HTMLButtonElement;
  private dockChat!: HTMLButtonElement;
  private dockApps!: HTMLButtonElement;
  private dockUnreadDot!: HTMLElement;
  private hasScreenShare = false;
  private watchObserver: MutationObserver | null = null;

  // Floating Audio Sheet (Soundboard | Voice FX switcher)
  private soundTray!: HTMLElement;
  private trayStopBtn!: HTMLButtonElement;
  private audioModeBtns = new Map<'soundboard' | 'voicefx', HTMLButtonElement>();
  private fxActiveDot!: HTMLElement;
  private soundPane!: HTMLElement;
  private fxPane!: HTMLElement;
  private trayTabBtns = new Map<SoundboardTab, HTMLButtonElement>();
  private traySearchWrap!: HTMLElement;
  private traySearchInput!: HTMLInputElement;
  private trayStatusEl!: HTMLElement;
  private trayPadGrid!: HTMLElement;
  private fxOffBtn!: HTMLButtonElement;
  private fxStatusEl!: HTMLElement;
  private fxCardBtns = new Map<VoiceFxId, HTMLButtonElement>();
  private fxIntensityLabel!: HTMLElement;
  private fxIntensitySlider!: HTMLInputElement;
  private fxMonitorBtn!: HTMLButtonElement;
  private fxSoloBtn!: HTMLButtonElement;
  private fxClearSoloBtn!: HTMLButtonElement;
  private unsubVoiceFx: (() => void) | null = null;
  private audioSheetMode: 'soundboard' | 'voicefx' = 'soundboard';

  // Floating Apps Sheet
  private appsSheet!: HTMLElement;
  private appsMoreGrid!: HTMLElement;

  private activeTab: MobileTab = 'call';
  private chatOpen = false;
  private soundTrayOpen = false;
  private appsOpen = false;
  private currentCode = '0000';
  private mounted = false;

  constructor(
    rtc: RoomRtcEngine,
    roomSection: HTMLElement,
    actions: MobileShellActions
  ) {
    this.rtc = rtc;
    this.roomSection = roomSection;
    this.actions = actions;
    this.mount();
  }

  private mount(): void {
    if (this.mounted) return;
    this.mounted = true;

    // ── 1. MINIMAL TOP HEADER (3 Quiet Clusters) ────────────────────────────
    const header = h('header', 'room-top-bar');
    header.id = 'roomTopBar';
    header.setAttribute('aria-label', 'Active room bar');

    const left = h('div', 'rt-left');
    const codePill = h('button', 'rt-code-pill mono');
    codePill.id = 'roomTopCodePill';
    codePill.type = 'button';
    codePill.setAttribute('aria-label', 'Copy room code');
    this.codeTextEl = h('span', '', '0000');
    codePill.append(this.codeTextEl, makeIcon('i-copy'));
    codePill.addEventListener('click', () => {
      synth.tap();
      this.actions.onCopyCode();
    });
    left.appendChild(codePill);

    const center = h('div', 'rt-center');
    center.appendChild(h('span', 'room-top-live-dot'));
    this.timerEl = h('span', 'mono', '00:00');
    this.timerEl.id = 'roomTopTimer';
    center.appendChild(this.timerEl);

    const right = h('div', 'rt-right');
    this.overflowBtn = h('button', 'rt-more-btn', '⋯');
    this.overflowBtn.type = 'button';
    this.overflowBtn.setAttribute('aria-label', 'More call options');
    this.overflowBtn.setAttribute('aria-expanded', 'false');
    this.overflowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      synth.tap();
      this.setSoundTrayOpen(false);
      this.setAppsOpen(false);
      const open = this.overflowSheet.classList.toggle('hidden') === false;
      if (open && this.chatOpen) {
        this.setChatOpen(false);
      }
      this.overflowBtn.setAttribute('aria-expanded', String(open));
      this.syncSheetOpenFlag();
    });

    this.overflowSheet = h('div', 'rt-overflow-sheet hidden');
    this.overflowSheet.id = 'rtOverflowSheet';
    this.overflowSheet.setAttribute('role', 'menu');
    const overflowItems: Array<[string, () => void]> = [
      ['Invite / QR', () => this.actions.onOpenInvite()],
      ['Hardware finish', () => this.actions.onOpenPalette()],
      ['Audio/Video & Relay settings', () => this.actions.onOpenSettings()],
      ['Push-to-talk', () => this.actions.onTogglePtt()],
      ['Reactions', () => this.actions.onOpenReactions()],
      ['Scores', () => document.getElementById('roomScoreboardBtn')?.click()],
      ['Squads & @username DMs', () => this.actions.onOpenSquads()],
      ['ASH assistant', () => this.actions.onOpenAsh()],
    ];
    for (const [label, fn] of overflowItems) {
      const item = h('button', 'rt-overflow-item', label);
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.addEventListener('click', () => {
        synth.tap();
        this.closeOverlays();
        fn();
      });
      this.overflowSheet.appendChild(item);
    }
    const snowBtn = h('button', 'rt-overflow-item rt-toggle-row');
    snowBtn.type = 'button';
    snowBtn.id = 'roomHolidaySnowBtn';
    snowBtn.setAttribute('role', 'menuitemcheckbox');
    const snowState = h('small', 'mono', readHolidaySnowPref() ? 'ON' : 'OFF');
    snowBtn.setAttribute('aria-checked', String(readHolidaySnowPref()));
    snowBtn.append(h('span', '', 'Holiday snow'), snowState);
    snowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      synth.tap();
      const next = !readHolidaySnowPref();
      writeHolidaySnowPref(next);
    });
    window.addEventListener('janga:holiday-snow', (ev) => {
      const on = Boolean((ev as CustomEvent<boolean>).detail);
      snowBtn.setAttribute('aria-checked', String(on));
      snowState.textContent = on ? 'ON' : 'OFF';
    });
    this.overflowSheet.appendChild(snowBtn);
    const sigBtn = h('button', 'rt-overflow-item signals-badge-btn hidden', 'Signals found · 0 / 8');
    sigBtn.type = 'button';
    sigBtn.dataset.signalsBadge = 'room';
    sigBtn.setAttribute('role', 'menuitem');
    sigBtn.addEventListener('click', () => {
      synth.tap();
      this.closeOverlays();
      this.actions.onOpenSignals?.();
    });
    this.overflowSheet.appendChild(sigBtn);
    const themeWrap = h('div', 'theme-menu-section');
    const themeLabel = h('div', 'theme-menu-label');
    const activeName = h('span', 'mono', getThemeSpec(readSavedTheme()).label);
    themeLabel.append(h('span', '', 'Theme'), activeName);
    const swatches = buildThemeSwatches((spec) => {
      activeName.textContent = spec.label;
    });
    window.addEventListener('janga:theme', (ev) => {
      const id = (ev as CustomEvent<string>).detail;
      activeName.textContent = getThemeSpec(id).label;
    });
    themeWrap.append(themeLabel, swatches);
    const netRow = h('div', 'rt-net-stats-row');
    this.netStatsEl = h('span', 'mono', 'Standby');
    this.netStatsEl.id = 'rtNetStats';
    netRow.append(h('span', '', 'Network'), this.netStatsEl);
    this.overflowSheet.append(themeWrap, netRow);
    right.append(this.overflowBtn, this.overflowSheet);
    header.append(left, center, right);

    // ── 2. FLOATING AUDIO SHEET (Soundboard | Voice FX Split) ──────────────
    this.soundTray = h('section', 'hidden');
    this.soundTray.id = 'dockSoundbarTray';
    this.soundTray.setAttribute('aria-label', 'Audio sheet: Soundboard and Voice FX');

    const trayHead = h('div', 'dst-head');
    const segSwitch = h('div', 'dst-seg-switch');
    segSwitch.setAttribute('role', 'tablist');
    segSwitch.setAttribute('aria-label', 'Audio mode');

    const sbModeBtn = h('button', 'dst-seg-btn is-active', 'Soundboard');
    sbModeBtn.id = 'audioSegSoundboard';
    sbModeBtn.type = 'button';
    sbModeBtn.setAttribute('role', 'tab');
    sbModeBtn.setAttribute('aria-selected', 'true');
    sbModeBtn.addEventListener('click', () => {
      synth.tap();
      this.setAudioSheetMode('soundboard');
    });

    const fxModeBtn = h('button', 'dst-seg-btn');
    fxModeBtn.id = 'audioSegVoiceFx';
    fxModeBtn.type = 'button';
    fxModeBtn.setAttribute('role', 'tab');
    fxModeBtn.setAttribute('aria-selected', 'false');
    fxModeBtn.appendChild(document.createTextNode('Voice FX'));
    this.fxActiveDot = h('span', 'dst-fx-dot hidden');
    this.fxActiveDot.setAttribute('aria-label', 'Voice FX active');
    fxModeBtn.appendChild(this.fxActiveDot);
    fxModeBtn.addEventListener('click', () => {
      synth.tap();
      this.setAudioSheetMode('voicefx');
    });

    this.audioModeBtns.set('soundboard', sbModeBtn);
    this.audioModeBtns.set('voicefx', fxModeBtn);
    segSwitch.append(sbModeBtn, fxModeBtn);

    this.trayStopBtn = h('button', 'dst-stop-btn hidden', 'STOP SFX');
    this.trayStopBtn.id = 'trayStopSfx';
    this.trayStopBtn.type = 'button';
    this.trayStopBtn.addEventListener('click', () => {
      synth.tap();
      this.actions.stopAllMemeSfx();
      this.renderMemePads();
    });

    const trayClose = h('button', 'dst-close', '×');
    trayClose.type = 'button';
    trayClose.setAttribute('aria-label', 'Close audio sheet');
    trayClose.addEventListener('click', () => this.setSoundTrayOpen(false));
    trayHead.append(segSwitch, this.trayStopBtn, trayClose);

    // Soundboard pane (fixed tabs + scrollable 2-col pad grid)
    this.soundPane = h('div', 'dst-pane');
    this.soundPane.id = 'audioPaneSoundboard';

    const trayTabs = h('div', 'dst-tabs');
    trayTabs.setAttribute('role', 'tablist');
    const sbTabs: Array<[SoundboardTab, string]> = [
      ['builtin', 'Built-In'],
      ['trending', 'Trending'],
      ['search', 'Search'],
      ['pinned', 'Pinned'],
    ];
    for (const [id, label] of sbTabs) {
      const b = h('button', 'dst-tab', label);
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => {
        synth.tap();
        this.actions.setMemeTab(id);
      });
      this.trayTabBtns.set(id, b);
      trayTabs.appendChild(b);
    }

    this.traySearchWrap = h('div', 'dst-search-wrap hidden');
    this.traySearchInput = h('input', 'dark-input');
    this.traySearchInput.type = 'search';
    this.traySearchInput.placeholder = 'Search MyInstants…';
    this.traySearchInput.style.fontSize = '16px';
    this.traySearchInput.style.minHeight = '44px';
    this.traySearchInput.addEventListener('input', () => {
      this.actions.setMemeSearchQuery(this.traySearchInput.value);
    });
    this.traySearchWrap.appendChild(this.traySearchInput);

    this.trayStatusEl = h('p', 'dst-status hidden', '');

    const padScroll = h('div', 'dst-pad-scroll');
    this.trayPadGrid = h('div', 'dst-pad-grid');
    padScroll.appendChild(this.trayPadGrid);
    this.soundPane.append(trayTabs, this.traySearchWrap, this.trayStatusEl, padScroll);

    // Dedicated Voice FX pane (OFF + 10 Funny Voices + Intensity + Monitor + 10s Solo Loop)
    this.fxPane = h('div', 'dst-fx-pane hidden');
    this.fxPane.id = 'audioPaneVoiceFx';

    const fxTop = h('div', 'dst-fx-top');
    this.fxOffBtn = h('button', 'dst-fx-off-btn', 'OFF (Raw Mic)');
    this.fxOffBtn.type = 'button';
    this.fxOffBtn.setAttribute('aria-pressed', 'true');
    this.fxOffBtn.addEventListener('click', () => {
      synth.tap();
      void this.rtc.setVoiceFx('off').finally(() => this.syncVoiceFxPane());
    });
    this.fxStatusEl = h('p', 'dst-status', 'Bypassed (OFF) — raw dry microphone audio.');
    fxTop.append(this.fxOffBtn, this.fxStatusEl);

    const fxGrid = h('div', 'dst-fx-grid');
    for (const preset of FUNNY_VOICE_PRESETS) {
      const btn = h('button', 'dst-fx-card');
      btn.type = 'button';
      btn.dataset.voiceFx = preset.id;
      btn.setAttribute('aria-pressed', 'false');
      const icon = h('span', 'dst-fx-ico', preset.icon);
      const txtWrap = h('span', 'dst-fx-copy');
      txtWrap.append(h('strong', '', preset.shortLabel), h('small', '', preset.hint));
      btn.append(icon, txtWrap);
      btn.addEventListener('click', () => {
        synth.tap();
        void this.rtc
          .setVoiceFx(preset.id)
          .finally(() => this.syncVoiceFxPane())
          .catch(() => {
            this.fxStatusEl.textContent = 'Allow mic access to activate live Voice FX.';
          });
      });
      this.fxCardBtns.set(preset.id, btn);
      fxGrid.appendChild(btn);
    }

    const fxTools = h('div', 'dst-fx-tools');
    const intWrap = h('label', 'dst-fx-slider-row');
    this.fxIntensityLabel = h('span', 'mono', `Intensity ${Math.round(this.rtc.getVoiceIntensity() * 100)}%`);
    this.fxIntensitySlider = h('input', 'dst-fx-slider');
    this.fxIntensitySlider.type = 'range';
    this.fxIntensitySlider.min = '0';
    this.fxIntensitySlider.max = '100';
    this.fxIntensitySlider.value = String(Math.round(this.rtc.getVoiceIntensity() * 100));
    this.fxIntensitySlider.setAttribute('aria-label', 'Voice FX intensity');
    this.fxIntensitySlider.addEventListener('input', () => {
      const pct = Number(this.fxIntensitySlider.value);
      this.fxIntensityLabel.textContent = `Intensity ${pct}%`;
      this.rtc.setVoiceIntensity(pct / 100);
    });
    intWrap.append(this.fxIntensityLabel, this.fxIntensitySlider);

    const toolRow = h('div', 'dst-fx-tool-row');
    this.fxMonitorBtn = h('button', 'dst-fx-tool-btn', 'Headphones Monitor: OFF');
    this.fxMonitorBtn.type = 'button';
    this.fxMonitorBtn.setAttribute('aria-pressed', 'false');
    this.fxMonitorBtn.addEventListener('click', () => {
      synth.tap();
      this.rtc.setVoiceMonitor(!this.rtc.isVoiceMonitorOn());
      this.syncVoiceFxPane();
    });

    this.fxSoloBtn = h('button', 'dst-fx-tool-btn is-accent', 'Record 10s Test');
    this.fxSoloBtn.type = 'button';
    this.fxSoloBtn.setAttribute('aria-pressed', 'false');
    this.fxSoloBtn.addEventListener('click', () => {
      synth.tap();
      void this.rtc
        .toggleVoiceSoloTest()
        .then(() => this.syncVoiceFxPane())
        .catch(() => {
          this.fxStatusEl.textContent = 'Allow mic access to record a 10-second solo loop preview.';
        });
    });

    this.fxClearSoloBtn = h('button', 'dst-fx-tool-btn hidden', 'Clear Clip');
    this.fxClearSoloBtn.type = 'button';
    this.fxClearSoloBtn.addEventListener('click', () => {
      synth.tap();
      this.rtc.getVoiceFxEngine().clearSoloClip();
      this.syncVoiceFxPane();
    });

    toolRow.append(this.fxMonitorBtn, this.fxSoloBtn, this.fxClearSoloBtn);
    fxTools.append(intWrap, toolRow);
    this.fxPane.append(fxTop, fxGrid, fxTools);

    this.soundTray.append(trayHead, this.soundPane, this.fxPane);
    this.unsubVoiceFx = this.rtc.getVoiceFxEngine().onStateChange(() => this.syncVoiceFxPane());

    // ── 3. FLOATING APPS / MORE (+) SHEET ──────────────────────────────────
    this.appsSheet = h('section', 'hidden');
    this.appsSheet.id = 'dockAppsSheet';
    this.appsSheet.setAttribute('aria-label', 'Games and studio apps');

    const gamesTitle = h('p', 'das-title', 'Top games');
    const gamesGrid = h('div', 'das-grid');
    const topGames: Array<[string, string, () => void]> = [
      ['Impostor', 'Word spy & voting', () => this.actions.onOpenActivity('impostor')],
      ['Draw & Guess', 'Live sketch arena', () => this.actions.onOpenActivity('draw')],
      ['Trivia', 'Blitz rounds & AI pack', () => this.actions.onOpenActivity('trivia')],
      ['3D Chess', 'Solo vs ASH or 1v1', () => this.actions.onOpenChess()],
    ];
    for (const [title, desc, run] of topGames) {
      const card = h('button', 'das-card');
      card.type = 'button';
      card.append(h('strong', '', title), h('small', '', desc));
      card.addEventListener('click', () => {
        synth.tap();
        this.setAppsOpen(false);
        run();
      });
      gamesGrid.appendChild(card);
    }

    const filterCard = h('button', 'das-card');
    filterCard.type = 'button';
    filterCard.style.width = '100%';
    filterCard.append(h('strong', '', 'Camera Filters'), h('small', '', '10 live GPU FX & photo strips'));
    filterCard.addEventListener('click', () => {
      synth.tap();
      this.setAppsOpen(false);
      this.actions.onOpenThermal();
    });

    const moreDetails = h('details', 'das-more-details');
    const moreSum = h('summary');
    moreSum.append(h('span', '', 'More tools'), h('span', '', '+'));
    this.appsMoreGrid = h('div', 'das-more-grid');
    moreDetails.append(moreSum, this.appsMoreGrid);

    this.appsSheet.append(gamesTitle, gamesGrid, filterCard, moreDetails);

    // ── 4. FLOATING FROSTED-GLASS MAIN DOCK (Single Centered Pill) ─────────
    const dock = h('nav');
    dock.id = 'floatingCallDock';
    dock.setAttribute('aria-label', 'Call controls');

    this.dockMic = this.makeDockBtn('dockMic', 'i-mic', 'Mic', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setMicrophone(!this.rtc.micOn);
    }, true);

    this.dockCam = this.makeDockBtn('dockCam', 'i-cam', 'Camera', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setCamera(!this.rtc.camOn);
    }, true);

    this.dockWatch = this.makeDockBtn('dockWatch', 'i-film', 'Watch', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      this.setSoundTrayOpen(false);
      this.setAppsOpen(false);
      this.actions.onOpenWatch();
    });

    this.hasScreenShare =
      typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getDisplayMedia);
    if (this.hasScreenShare) {
      dock.classList.add('has-mobile-share');
    }

    this.dockShare = this.makeDockBtn('dockShare', 'i-screen', 'Share', () => {
      synth.tap();
      void this.rtc.toggleScreenShare(() => {
        const helpDlg = document.getElementById('screenHelp') as HTMLDialogElement | null;
        helpDlg?.showModal();
      });
    });
    if (!this.hasScreenShare) {
      this.dockShare.classList.add('fd-hide-mobile-noshare');
    }

    this.dockSoundboard = this.makeDockBtn('dockSoundboard', 'i-speaker', 'Sounds', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      this.setSoundTrayOpen(!this.soundTrayOpen);
    });

    this.dockChat = this.makeDockBtn('dockChat', 'i-chat', 'Chat', () => {
      synth.tap();
      this.setChatOpen(!this.chatOpen);
    });
    this.dockUnreadDot = h('span', 'fd-unread-dot hidden', '0');
    this.dockChat.appendChild(this.dockUnreadDot);

    this.dockApps = this.makeDockBtn('dockApps', 'i-plus', 'Apps', () => {
      synth.tap();
      this.setAppsOpen(!this.appsOpen);
    });

    const divider = h('span', 'fd-divider');
    divider.setAttribute('aria-hidden', 'true');

    const leaveBtn = h('button', 'fd-btn fd-leave');
    leaveBtn.id = 'dockLeave';
    leaveBtn.type = 'button';
    leaveBtn.setAttribute('aria-label', 'Leave room');
    leaveBtn.append(makeIcon('i-phone-off'), h('span', 'fd-label', 'Leave'));
    leaveBtn.addEventListener('click', () => {
      synth.tap();
      this.closeOverlays();
      this.actions.onLeave();
    });

    dock.append(
      this.dockMic,
      this.dockCam,
      this.dockWatch,
      this.dockShare,
      this.dockSoundboard,
      this.dockChat,
      this.dockApps,
      divider,
      leaveBtn
    );

    // Add Squads shortcut button in room sidebar header if missing
    const sideTabs = this.roomSection.querySelector('.side-tabs');
    if (sideTabs && !document.getElementById('mSquadsTabBtn')) {
      const sqBtn = h('button', 'm-squads-tab-btn', 'Squads');
      sqBtn.id = 'mSquadsTabBtn';
      sqBtn.type = 'button';
      sqBtn.addEventListener('click', () => {
        synth.tap();
        this.actions.onOpenSquads();
      });
      sideTabs.appendChild(sqBtn);
    }

    // Add sticky mobile Back bar inside Watch Theater
    const watchTheater = document.getElementById('watchTheater');
    if (watchTheater && !document.getElementById('mWatchBackBar')) {
      const backBar = h('div', 'm-watch-back-bar');
      backBar.id = 'mWatchBackBar';
      const backBtn = h('button', 'm-back-btn', '← Back to call');
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => {
        synth.tap();
        watchTheater.classList.remove('m-watch-fullscreen');
      });
      backBar.append(backBtn, h('span', 'mono m-watch-back-title', 'Watch party'));
      watchTheater.prepend(backBar);
    }

    if (watchTheater && !this.watchObserver) {
      this.watchObserver = new MutationObserver(() => this.syncWatchActive());
      this.watchObserver.observe(watchTheater, { attributes: true, attributeFilter: ['class'] });
      this.syncWatchActive();
    }

    this.roomSection.prepend(header);
    this.roomSection.append(this.soundTray, this.appsSheet, dock);

    // Close overlays on outside click
    document.addEventListener('click', (e) => {
      const t = e.target as Node;
      if (!this.roomSection.contains(t)) return;
      if (this.overflowSheet && !this.overflowSheet.contains(t) && t !== this.overflowBtn && !this.overflowBtn.contains(t)) {
        this.overflowSheet.classList.add('hidden');
        this.overflowBtn.setAttribute('aria-expanded', 'false');
        this.syncSheetOpenFlag();
      }
      if (
        this.soundTrayOpen &&
        !this.soundTray.contains(t) &&
        t !== this.dockSoundboard &&
        !this.dockSoundboard.contains(t)
      ) {
        this.setSoundTrayOpen(false);
      }
      if (
        this.appsOpen &&
        !this.appsSheet.contains(t) &&
        t !== this.dockApps &&
        !this.dockApps.contains(t)
      ) {
        this.setAppsOpen(false);
      }
    });

    this.renderAppsMoreTools();
    this.setAudioSheetMode('soundboard');
    this.syncVoiceFxPane();
    this.renderMemePads();
  }

  private setAudioSheetMode(mode: 'soundboard' | 'voicefx'): void {
    this.audioSheetMode = mode;
    for (const [key, btn] of this.audioModeBtns.entries()) {
      const on = key === mode;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    this.soundPane.classList.toggle('hidden', mode !== 'soundboard');
    this.fxPane.classList.toggle('hidden', mode !== 'voicefx');
    if (mode === 'voicefx') {
      this.syncVoiceFxPane();
    } else {
      this.renderMemePads();
    }
  }

  private syncSheetOpenFlag(): void {
    const overflowOpen = !this.overflowSheet.classList.contains('hidden');
    const anyOpen = this.soundTrayOpen || this.appsOpen || this.chatOpen || overflowOpen;
    if (anyOpen) {
      document.body.dataset.sheetOpen = 'true';
    } else {
      delete document.body.dataset.sheetOpen;
    }
  }

  setNetworkStats(label: string): void {
    if (this.netStatsEl) this.netStatsEl.textContent = label;
  }

  dispose(): void {
    this.unsubVoiceFx?.();
    this.unsubVoiceFx = null;
    this.watchObserver?.disconnect();
    this.watchObserver = null;
  }

  private makeDockBtn(
    id: string,
    iconId: string,
    label: string,
    onClick: () => void,
    withSlash = false
  ): HTMLButtonElement {
    const b = h('button', 'fd-btn');
    b.id = id;
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.setAttribute('aria-pressed', 'false');
    if (withSlash) {
      const iconWrap = h('span', 'fd-icon-wrap');
      iconWrap.append(makeIcon(iconId), h('span', 'fd-muted-slash'));
      b.appendChild(iconWrap);
    } else {
      b.append(makeIcon(iconId));
    }
    b.appendChild(h('span', 'fd-label', label));
    b.addEventListener('click', onClick);
    return b;
  }

  private closeOverlays(): void {
    this.overflowSheet.classList.add('hidden');
    this.overflowBtn.setAttribute('aria-expanded', 'false');
    this.setSoundTrayOpen(false);
    this.setAppsOpen(false);
    this.syncSheetOpenFlag();
  }

  private setChatOpen(open: boolean): void {
    this.chatOpen = open;
    this.activeTab = open ? 'chat' : 'call';
    this.roomSection.dataset.chatOpen = String(open);
    this.dockChat.setAttribute('aria-pressed', String(open));
    this.dockChat.dataset.active = String(open);
    if (open) {
      this.setSoundTrayOpen(false);
      this.setAppsOpen(false);
      this.setUnread(0);
    }
    this.syncSheetOpenFlag();
  }

  private setSoundTrayOpen(open: boolean): void {
    this.soundTrayOpen = open;
    this.soundTray.classList.toggle('hidden', !open);
    this.dockSoundboard.setAttribute('aria-pressed', String(open));
    this.dockSoundboard.dataset.active = String(open);
    if (open) {
      this.setAppsOpen(false);
      this.overflowSheet.classList.add('hidden');
      this.overflowBtn.setAttribute('aria-expanded', 'false');
      this.renderMemePads();
      this.syncVoiceFxPane();
      this.setAudioSheetMode(this.audioSheetMode);
    }
    this.syncSheetOpenFlag();
  }

  private setAppsOpen(open: boolean): void {
    this.appsOpen = open;
    this.appsSheet.classList.toggle('hidden', !open);
    this.dockApps.setAttribute('aria-pressed', String(open));
    this.dockApps.dataset.active = String(open);
    if (open) {
      this.setSoundTrayOpen(false);
      this.overflowSheet.classList.add('hidden');
      this.overflowBtn.setAttribute('aria-expanded', 'false');
      this.renderAppsMoreTools();
    }
    this.syncSheetOpenFlag();
  }

  enter(code: string): void {
    this.currentCode = code;
    this.codeTextEl.textContent = code;
    this.timerEl.textContent = '00:00';
    this.setChatOpen(false);
    this.closeOverlays();
    this.renderAppsMoreTools();
    this.renderMemePads();
    this.syncVoiceFxPane();
    this.syncControls();
  }

  leave(): void {
    this.closeOverlays();
    this.setChatOpen(false);
    this.setUnread(0);
    this.timerEl.textContent = '00:00';
    document.getElementById('watchTheater')?.classList.remove('m-watch-fullscreen');
  }

  setTab(tab: MobileTab): void {
    if (tab === 'chat') {
      this.setChatOpen(true);
    } else {
      this.activeTab = tab;
      if (tab === 'call') this.setChatOpen(false);
      if (tab === 'audio') this.setSoundTrayOpen(true);
      if (tab === 'play') this.setAppsOpen(true);
    }
  }

  getActiveTab(): MobileTab {
    return this.activeTab;
  }

  setTimer(formatted: string): void {
    this.timerEl.textContent = formatted;
  }

  setLocalSpeaking(speaking: boolean): void {
    this.dockMic.classList.toggle('is-speaking', speaking && Boolean(this.rtc.micTrack?.enabled));
  }

  setPeerCount(_count: number): void {
    // Minimal header intentionally omits noisy peer count text
  }

  setUnread(count: number): void {
    const show = count > 0 && !this.chatOpen;
    this.dockUnreadDot.textContent = count > 99 ? '99+' : String(count);
    this.dockUnreadDot.classList.toggle('hidden', !show);
  }

  private syncWatchActive(): void {
    const open = !document.getElementById('watchTheater')?.classList.contains('hidden');
    this.dockWatch.classList.toggle('is-active-accent', open);
    this.dockWatch.dataset.active = String(open);
    this.dockWatch.setAttribute('aria-pressed', String(open));
    document.getElementById('stage')?.classList.toggle('has-watch-open', open);
  }

  syncControls(): void {
    const micOn = Boolean(this.rtc.micTrack?.enabled);
    const camOn = this.rtc.camOn;
    const sharing = this.rtc.sharing;

    this.dockMic.setAttribute('aria-pressed', String(micOn));
    this.dockMic.classList.toggle('is-muted-warn', !micOn);
    this.dockMic.setAttribute('aria-label', micOn ? 'Mute microphone' : 'Unmute microphone');
    this.dockMic.querySelector('.fd-label')!.textContent = micOn ? 'Mic' : 'Muted';

    this.dockCam.setAttribute('aria-pressed', String(camOn));
    this.dockCam.classList.toggle('is-muted-warn', !camOn);
    this.dockCam.disabled = sharing || this.rtc.camBusy;
    this.dockCam.querySelector('.fd-label')!.textContent = camOn ? 'Camera' : 'Cam off';

    this.dockShare.setAttribute('aria-pressed', String(sharing));
    this.dockShare.classList.toggle('is-active-accent', sharing);
    this.dockShare.dataset.active = String(sharing);
    this.dockShare.querySelector('.fd-label')!.textContent = sharing ? 'Sharing' : 'Share';

    this.syncWatchActive();

    if (this.rtc.code) this.codeTextEl.textContent = this.rtc.code;
    else this.codeTextEl.textContent = this.currentCode;

    this.syncAudioUi();
  }

  syncAudioUi(): void {
    this.syncVoiceFxPane();
    this.renderMemePads();
  }

  private syncVoiceFxPane(): void {
    const active = this.rtc.voiceFx;
    const snap = this.rtc.getVoiceFxEngine().getSnapshot();
    const fxOn = active !== 'off';
    this.fxActiveDot.classList.toggle('hidden', !fxOn);
    this.fxOffBtn.setAttribute('aria-pressed', String(!fxOn));
    this.fxOffBtn.classList.toggle('is-active', !fxOn);

    for (const [id, btn] of this.fxCardBtns.entries()) {
      btn.setAttribute('aria-pressed', String(active === id));
      btn.classList.toggle('is-active', active === id);
    }

    const activeSpec = FUNNY_VOICE_PRESETS.find((p) => p.id === active);
    if (activeSpec) {
      this.fxStatusEl.textContent = this.rtc.micOn
        ? `Live on mic: ${activeSpec.icon} ${activeSpec.label} (${activeSpec.hint})`
        : `Armed: ${activeSpec.icon} ${activeSpec.label} — unmute mic or run 10s test`;
    } else {
      this.fxStatusEl.textContent = 'Bypassed (OFF) — raw dry microphone audio.';
    }

    const intPct = Math.round(this.rtc.getVoiceIntensity() * 100);
    if (document.activeElement !== this.fxIntensitySlider) {
      this.fxIntensitySlider.value = String(intPct);
    }
    this.fxIntensityLabel.textContent = `Intensity ${intPct}%`;

    const mon = this.rtc.isVoiceMonitorOn();
    this.fxMonitorBtn.setAttribute('aria-pressed', String(mon));
    this.fxMonitorBtn.classList.toggle('is-active', mon);
    this.fxMonitorBtn.textContent = mon ? 'Headphones Monitor: ON' : 'Headphones Monitor: OFF';

    if (snap.soloState === 'recording') {
      this.fxSoloBtn.textContent = `Stop Rec (${snap.soloSecLeft}s)`;
      this.fxSoloBtn.setAttribute('aria-pressed', 'true');
    } else if (snap.soloState === 'playing') {
      this.fxSoloBtn.textContent = 'Stop Loop Preview';
      this.fxSoloBtn.setAttribute('aria-pressed', 'true');
    } else {
      this.fxSoloBtn.textContent = snap.hasSoloClip ? 'Loop 10s Preview' : 'Record 10s Test';
      this.fxSoloBtn.setAttribute('aria-pressed', 'false');
    }
    this.fxClearSoloBtn.classList.toggle('hidden', !snap.hasSoloClip || snap.soloState === 'recording');
  }

  renderMemePads(): void {
    const activeTab = this.actions.getMemeTab();
    const activeMemeId = this.actions.getActiveMemeId();

    this.trayStopBtn.classList.toggle('hidden', !activeMemeId);

    for (const [id, btn] of this.trayTabBtns.entries()) {
      const on = id === activeTab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    }

    const isSearch = activeTab === 'search';
    this.traySearchWrap.classList.toggle('hidden', !isSearch);
    const q = this.actions.getMemeSearchQuery();
    if (document.activeElement !== this.traySearchInput && this.traySearchInput.value !== q) {
      this.traySearchInput.value = q;
    }

    const rawPads = this.actions.getMemePads();
    const list = activeTab === 'builtin' && rawPads.length === 0 ? FALLBACK_MEME_PADS : rawPads;
    const status = this.actions.getMemeStatus();
    if (status || (activeTab !== 'builtin' && list.length === 0)) {
      this.trayStatusEl.textContent =
        status ||
        (activeTab === 'pinned'
          ? 'No pinned sounds yet.'
          : activeTab === 'search'
            ? 'Type above to search MyInstants.'
            : 'No sounds loaded.');
      this.trayStatusEl.classList.remove('hidden');
    } else {
      this.trayStatusEl.classList.add('hidden');
    }

    this.trayPadGrid.replaceChildren(
      ...list.map((pad) => {
        const wrap = h('div', 'dst-pad-wrap');
        const playing = Boolean(activeMemeId && activeMemeId === pad.id);
        const btn = h('button', `dst-pad${playing ? ' is-playing' : ''}`);
        btn.type = 'button';
        btn.dataset.soundId = pad.id;
        btn.setAttribute('aria-pressed', String(playing));
        btn.append(h('span', '', pad.emoji), h('span', '', pad.label));
        btn.addEventListener('click', () => {
          this.actions.triggerMemePadObj(pad);
        });
        wrap.appendChild(btn);

        if (pad.source !== 'custom') {
          const pinned = this.actions.isMemePinned(pad);
          const pinBtn = h('button', `dst-pad-pin${pinned ? ' is-pinned' : ''}`, pinned ? '★' : '☆');
          pinBtn.type = 'button';
          pinBtn.setAttribute('aria-label', `${pinned ? 'Unpin' : 'Pin'} ${pad.label}`);
          pinBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            synth.tap();
            this.actions.toggleMemePin(pad);
          });
          wrap.appendChild(pinBtn);
        }
        return wrap;
      })
    );
  }

  renderMixer(): void {
    // Full mixer opens cleanly on demand from Voice FX strip or More tools
  }

  private renderAppsMoreTools(): void {
    const items: Array<[string, () => void]> = [
      ['Watch Party', () => this.actions.onOpenWatch()],
      ['Polls', () => this.actions.onOpenActivity('polls')],
      ['Spin Wheel', () => this.actions.onOpenActivity('wheel')],
      ['Blueprint', () => this.actions.onOpenBlueprint()],
      ['Lo-Fi Radio', () => this.actions.onOpenRadio()],
      ['Studio Mixer', () => document.getElementById('openMixer')?.click()],
    ];
    if (!this.hasScreenShare) {
      items.unshift([
        'Screen Share',
        () =>
          void this.rtc.toggleScreenShare(() => {
            const helpDlg = document.getElementById('screenHelp') as HTMLDialogElement | null;
            helpDlg?.showModal();
          }),
      ]);
    }
    if (getStudioModules().german) {
      items.splice(1, 0, ['Deutsch Lab', () => this.actions.onOpenDeutsch()]);
    }
    this.appsMoreGrid.replaceChildren(
      ...items.map(([label, fn]) => {
        const b = h('button', 'das-card');
        b.type = 'button';
        b.style.minHeight = '44px';
        b.appendChild(h('strong', '', label));
        b.addEventListener('click', () => {
          synth.tap();
          this.setAppsOpen(false);
          fn();
        });
        return b;
      })
    );
  }
}
