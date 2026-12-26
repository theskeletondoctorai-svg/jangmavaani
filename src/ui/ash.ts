import '../styles/ash.css';
import { synth } from '../audio/synth';
import {
  ASH_TONES,
  listEnglishVoices,
  readAshVoiceConfig,
  saveAshTone,
  saveAshVoiceEnabled,
  saveAshVoiceUri,
  speakWithAshSettings,
  type AshTone,
} from '../audio/ash-voice';
import type { RoomRtcEngine } from '../net/rtc';
import { GERMAN_NOUNS, GERMAN_PHRASES } from '../data/german-deck';
import { validatedActions, type AshAction } from '../ash-protocol';
import { computePanelAnchor, makeDraggablePanelHandle } from './floating-ash';

export interface AshBridge {
  rtc: RoomRtcEngine;
  toast: (msg: string) => void;
  getCallsign: () => string;
  createRoom: () => Promise<void>;
  joinCode: (code: string) => Promise<void>;
  toggleBlueprint: () => void;
  toggleSound: () => void;
  openThermalBooth: () => void;
  openComms?: () => void;
  openDeutsch: (tab?: 'pronounce' | 'prompts' | 'blitz' | 'vault') => Promise<void>;
  openChess: () => void;
  openWatch: () => void;
  openSoundboard: () => void;
  openInvite: () => void;
  openActivities: () => void;
  setTheme: (theme: Extract<AshAction, { type: 'set_theme' }>['theme']) => string;
  playMeme: (id: Extract<AshAction, { type: 'play_meme' }>['soundId']) => Promise<boolean>;
  openGame: (mode: 'impostor' | 'trivia') => void;
  testMic: () => void;
  setFinish: (finish: 'titanium' | 'carbon' | 'gold') => void;
  onTimerTick?: (remainingText: string | null) => void;
}

type OrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export function buildAshGreeting(callsign: string, inRoom: boolean): string {
  const hr = new Date().getHours();
  const part = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  const name = callsign.trim() || 'Operator';
  return inRoom
    ? `${part}, ${name}. ASH here. Pick a game, cue the soundboard or set a timer.`
    : `${part}, ${name}. ASH here. Ready to open a room or play 3D Chess?`;
}

function requestedLanguageLab(prompt: string): boolean {
  return /\b(german|deutsch)\b/i.test(prompt);
}

export class AshController {
  private bridge: AshBridge;
  private dialog: HTMLDivElement;
  private orbCanvas!: HTMLCanvasElement;
  private orbStateEl!: HTMLElement;
  private voiceBtn!: HTMLButtonElement;
  private voiceSelectEl!: HTMLSelectElement;
  private toneBtns = new Map<AshTone, HTMLButtonElement>();
  private telemetryEl!: HTMLElement;
  private timerBadgeEl!: HTMLElement;
  private feedEl!: HTMLElement;
  private inputEl!: HTMLInputElement;
  private micBtn!: HTMLButtonElement;
  private hasManualDrag = false;

  private orbState: OrbState = 'idle';
  private voiceEnabled = true;
  private raf = 0;
  private orbPhase = 0;
  private rec: SpeechRecInstance | null = null;
  private recActive = false;
  private history: ChatTurn[] = [];
  private timerEndAt = 0;
  private timerInterval: number | null = null;
  private busy = false;

  constructor(bridge: AshBridge, initialGreeting?: string) {
    this.bridge = bridge;
    this.voiceEnabled = readAshVoiceConfig().enabled;
    this.dialog = this.createDialog();
    document.body.appendChild(this.dialog);
    const syncOrb = () => {
      if (this.isExpanded() && !document.hidden) this.startOrbLoop();
      else this.stopOrbLoop();
    };
    document.addEventListener('visibilitychange', syncOrb);
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', syncOrb);
    window.addEventListener('janga:peer-count', syncOrb);

    const welcome = initialGreeting ?? buildAshGreeting(this.bridge.getCallsign(), this.bridge.rtc.joined);
    this.appendMessage('ash', welcome);
    this.syncTelemetry();
    try {
      this.populateVoices();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.addEventListener?.('voiceschanged', () => {
          try {
            this.populateVoices();
          } catch {}
        });
      }
    } catch {}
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

  private createDialog(): HTMLDivElement {
    const existing = document.getElementById('ashDialog');
    if (existing) existing.remove();
    const dialog = document.createElement('div');
    dialog.id = 'ashDialog';
    dialog.className = 'ash-floating-panel hidden';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'false');
    dialog.setAttribute('aria-labelledby', 'ashTitle');

    const head = this.el('div', 'ash-head ash-drag-handle');
    const idWrap = this.el('div', 'ash-identity');
    this.orbCanvas = this.el('canvas', 'ash-orb-canvas');
    this.orbCanvas.width = 136;
    this.orbCanvas.height = 136;
    this.orbCanvas.setAttribute('aria-hidden', 'true');

    const titleWrap = this.el('div', 'ash-title-wrap');
    const kicker = this.el('div', 'ash-kicker');
    kicker.append(
      this.el('span', 'ash-pill', 'ASH // CORE v4'),
      (this.orbStateEl = this.el('span', 'ash-pill is-mint', 'STANDBY'))
    );
    const title = this.el('h2', 'ash-title', 'ASH Studio Co-Host');
    title.id = 'ashTitle';
    const sub = this.el('p', 'ash-sub', 'HYBRID EDGE AI · CO-HOST · GAMES · VOICE');
    titleWrap.append(kicker, title, sub);
    idWrap.append(this.orbCanvas, titleWrap);

    const headTools = this.el('div', 'ash-head-tools');
    this.voiceBtn = this.el('button', 'ash-voice-toggle', this.voiceEnabled ? 'Voice ON' : 'Voice OFF');
    this.voiceBtn.type = 'button';
    this.voiceBtn.setAttribute('aria-pressed', String(this.voiceEnabled));
    this.voiceBtn.addEventListener('click', () => {
      synth.tap();
      this.voiceEnabled = !this.voiceEnabled;
      this.voiceBtn.setAttribute('aria-pressed', String(this.voiceEnabled));
      this.voiceBtn.textContent = this.voiceEnabled ? 'Voice ON' : 'Voice OFF';
      saveAshVoiceEnabled(this.voiceEnabled);
      if (!this.voiceEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        this.setOrbState('idle');
      }
    });

    const closeBtn = this.el('button', 'btn-glass icon-btn', '—');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Minimize ASH');
    closeBtn.title = 'Minimize ASH';
    closeBtn.addEventListener('click', () => this.close());
    headTools.append(this.voiceBtn, closeBtn);
    head.append(idWrap, headTools);

    const telemetry = this.el('div', 'ash-telemetry');
    this.telemetryEl = this.el('span', '', 'LOBBY · READY');
    this.timerBadgeEl = this.el('span', 'ash-timer-badge hidden', '');
    telemetry.append(this.telemetryEl, this.timerBadgeEl);

    // Voice & Tone Controls
    const voiceBar = this.el('div', 'ash-voice-bar');
    this.voiceSelectEl = this.el('select', 'dark-input ash-voice-select');
    this.voiceSelectEl.setAttribute('aria-label', 'ASH voice');
    this.voiceSelectEl.addEventListener('change', () => {
      saveAshVoiceUri(this.voiceSelectEl.value);
      this.speak('ASH voice calibrated.', 'en', true);
    });
    const testVoiceBtn = this.el('button', 'ash-tone-btn', 'Test');
    testVoiceBtn.type = 'button';
    testVoiceBtn.addEventListener('click', () => {
      synth.tap();
      this.speak('ASH voice online. Ready when you are.', 'en', true);
    });

    const toneRow = this.el('div', 'ash-tone-row');
    const savedTone = readAshVoiceConfig().tone;
    for (const [toneKey, meta] of Object.entries(ASH_TONES) as Array<[AshTone, { label: string; pitch: number; rate: number }]>) {
      const tBtn = this.el('button', 'ash-tone-btn', meta.label);
      tBtn.type = 'button';
      tBtn.setAttribute('aria-pressed', String(toneKey === savedTone));
      tBtn.addEventListener('click', () => {
        synth.tap();
        saveAshTone(toneKey);
        for (const [k, b] of this.toneBtns.entries()) {
          b.setAttribute('aria-pressed', String(k === toneKey));
        }
        this.speak(`${meta.label} voice preset active.`, 'en', true);
      });
      this.toneBtns.set(toneKey, tBtn);
      toneRow.appendChild(tBtn);
    }
    voiceBar.append(this.voiceSelectEl, testVoiceBtn, toneRow);

    const quickRow = this.el('div', 'ash-quick-row');
    const quickPrompts = ['Start Impostor', 'Custom Trivia', '5-min timer', 'OLED Stealth', 'Open Soundboard', 'Create a room'];
    for (const q of quickPrompts) {
      const chip = this.el('button', 'ash-chip', q);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        synth.tap();
        void this.ask(q);
      });
      quickRow.appendChild(chip);
    }

    this.feedEl = this.el('div', 'ash-feed');
    this.feedEl.setAttribute('role', 'log');
    this.feedEl.setAttribute('aria-live', 'polite');

    const form = this.el('form', 'ash-compose');
    this.micBtn = this.el('button', 'ash-mic-btn');
    this.micBtn.type = 'button';
    this.micBtn.setAttribute('aria-pressed', 'false');
    this.micBtn.setAttribute('aria-label', 'Speak to ASH');
    this.micBtn.title = 'Speak to ASH';
    this.micBtn.textContent = 'MIC';
    this.micBtn.addEventListener('click', () => this.toggleVoiceInput());

    this.inputEl = this.el('input', 'dark-input');
    this.inputEl.placeholder = 'Ask ASH to control the room, start a game, or answer anything…';
    this.inputEl.maxLength = 1500;
    this.inputEl.setAttribute('aria-label', 'Ask ASH');

    const sendBtn = this.el('button', 'btn-accent ash-send-btn', 'Send');
    sendBtn.type = 'submit';
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.inputEl.value.trim();
      if (!text) return;
      this.inputEl.value = '';
      void this.ask(text);
    });
    form.append(this.micBtn, this.inputEl, sendBtn);

    dialog.append(head, telemetry, voiceBar, quickRow, this.feedEl, form);
    makeDraggablePanelHandle(dialog, head);
    head.addEventListener('pointerdown', (e) => {
      if (!(e.target as HTMLElement).closest('button, a, input, select, textarea')) {
        this.hasManualDrag = true;
      }
    });

    return dialog;
  }

  private setOrbState(state: OrbState): void {
    this.orbState = state;
    const labels: Record<OrbState, string> = {
      idle: 'STANDBY',
      listening: 'LISTENING',
      thinking: 'THINKING',
      speaking: 'SPEAKING',
    };
    this.orbStateEl.textContent = labels[state];
  }

  private startOrbLoop(): void {
    window.cancelAnimationFrame(this.raf);
    const ctx = this.orbCanvas.getContext('2d');
    if (!ctx) return;
    if (document.hidden) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      (this.bridge.rtc.joined && this.bridge.rtc.members.size > 0);

    const draw = () => {
      const w = this.orbCanvas.width;
      const h = this.orbCanvas.height;
      const cx = w / 2;
      const cy = h / 2;
      ctx.clearRect(0, 0, w, h);

      const speed =
        this.orbState === 'thinking'
          ? 0.08
          : this.orbState === 'speaking'
            ? 0.06
            : this.orbState === 'listening'
              ? 0.05
              : 0.018;
      if (!reduced) this.orbPhase += speed;

      const css = getComputedStyle(document.documentElement);
      const accent = css.getPropertyValue('--accent').trim() || '#38BDF8';
      const accent2 = css.getPropertyValue('--accent-2').trim() || '#00F0A0';
      const accentSoft = css.getPropertyValue('--accent-soft').trim() || 'rgba(56, 189, 248, 0.14)';
      const color = this.orbState === 'listening' ? accent2 : accent;

      // Outer gyroscope ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.orbPhase);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 50, 0.25, Math.PI * 1.45);
      ctx.stroke();
      ctx.strokeStyle = accent2;
      ctx.globalAlpha = 0.65;
      ctx.beginPath();
      ctx.arc(0, 0, 50, Math.PI * 1.6, Math.PI * 2.02);
      ctx.stroke();
      ctx.restore();

      // Inner counter-rotating ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-this.orbPhase * 1.4);
      ctx.strokeStyle = 'rgba(242, 245, 250, 0.36)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 8]);
      ctx.beginPath();
      ctx.arc(0, 0, 36, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Acoustic waveform core
      const amp =
        this.orbState === 'speaking'
          ? 9
          : this.orbState === 'listening'
            ? 7
            : this.orbState === 'thinking'
              ? 4
              : 2;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const ang = (i / 48) * Math.PI * 2;
        const r =
          21 +
          Math.sin(ang * 4 + this.orbPhase * 4) * (amp * 0.6) +
          Math.cos(ang * 2 - this.orbPhase * 3) * (amp * 0.4);
        const x = cx + Math.cos(ang) * r;
        const y = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = accentSoft;
      ctx.fill();
      ctx.stroke();

      if (!reduced && this.isExpanded()) {
        this.raf = window.requestAnimationFrame(draw);
      }
    };
    draw();
  }

  private stopOrbLoop(): void {
    window.cancelAnimationFrame(this.raf);
  }

  syncTelemetry(): void {
    const name = this.bridge.getCallsign() || 'Operator';
    const rtc = this.bridge.rtc;
    if (rtc.joined) {
      const total = 1 + rtc.members.size;
      this.telemetryEl.textContent = `OPERATOR ${name} · ROOM ${rtc.code} · ${total} ONLINE`;
    } else {
      this.telemetryEl.textContent = `OPERATOR ${name} · LOBBY CONSOLE · READY`;
    }
  }

  private appendMessage(
    who: 'user' | 'ash',
    text: string,
    germanSpeakText?: string,
    pills: string[] = [],
    languageLab = false
  ): void {
    const box = this.el('div', `ash-msg ${who === 'user' ? 'is-user' : 'is-ash'}`);
    const meta = this.el('span', 'ash-msg-meta', who === 'user' ? 'YOU' : 'ASH');
    const body = this.el('div', '', text);
    box.append(meta, body);

    if (who === 'ash' && (languageLab || pills.length)) {
      const actions = this.el('div', 'ash-msg-actions');
      for (const label of pills) actions.append(this.el('span', 'ash-executed mono', '⚡ ' + label));
      const extracted = languageLab && (germanSpeakText || text.match(/DE:\s*"([^"]{1,120})"/i)?.[1]);
      if (extracted) {
        const hearDe = this.el('button', 'ash-mini-btn', `Hear (de-DE): "${extracted}"`);
        hearDe.type = 'button';
        hearDe.addEventListener('click', () => {
          synth.tap();
          this.speak(extracted, 'de-DE', true);
        });
        actions.appendChild(hearDe);
      }
      if (languageLab) {
        const lab = this.el('button', 'ash-mini-btn', 'Open Deutsch Lab');
        lab.type = 'button';
        lab.onclick = () => void this.bridge.openDeutsch('pronounce');
        actions.append(lab);
      }
      if (actions.childElementCount > 0) box.appendChild(actions);
    }

    this.feedEl.appendChild(box);
    this.feedEl.scrollTop = this.feedEl.scrollHeight;
  }

  private toggleVoiceInput(): void {
    if (this.recActive) {
      this.stopListening();
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      this.bridge.toast('Voice recognition unavailable here — type your command below.');
      this.inputEl.focus();
      return;
    }
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.recActive = true;
    this.micBtn.setAttribute('aria-pressed', 'true');
    this.setOrbState('listening');

    rec.onresult = (ev) => {
      const heard = ev.results?.[0]?.[0]?.transcript?.trim() ?? '';
      if (heard) void this.ask(heard);
    };
    rec.onerror = () => {
      this.stopListening();
    };
    rec.onend = () => {
      this.stopListening();
    };
    try {
      rec.start();
    } catch {
      this.stopListening();
    }
  }

  private stopListening(): void {
    this.recActive = false;
    try {
      this.rec?.stop();
    } catch {}
    this.rec = null;
    if (this.micBtn) this.micBtn.setAttribute('aria-pressed', 'false');
    if (this.orbState === 'listening') this.setOrbState('idle');
  }

  private startCountdown(seconds: number, title = ''): void {
    if (this.timerInterval !== null) window.clearInterval(this.timerInterval);
    this.timerEndAt = Date.now() + seconds * 1000;
    const renderTick = () => {
      const left = Math.max(0, Math.ceil((this.timerEndAt - Date.now()) / 1000));
      const mm = String(Math.floor(left / 60)).padStart(2, '0');
      const ss = String(left % 60).padStart(2, '0');
      const label = `TIMER ${mm}:${ss}`;
      if (document.hidden && left>0) return;
      this.timerBadgeEl.textContent = label;
      this.timerBadgeEl.classList.remove('hidden');
      this.bridge.onTimerTick?.(label);

      if (left <= 0) {
        if (this.timerInterval !== null) {
          window.clearInterval(this.timerInterval);
          this.timerInterval = null;
        }
        this.timerBadgeEl.classList.add('hidden');
        this.bridge.onTimerTick?.(null);
        synth.ashPing();
        this.bridge.toast(`${title || 'ASH Timer'} complete!`);
        this.speak('Timer complete.');
      }
    };
    renderTick();
    this.timerInterval = window.setInterval(renderTick, 1000);
  }

  private async executeActions(input: unknown): Promise<string[]> {
    const pills: string[] = [];
    const b = this.bridge;
    for (const action of validatedActions(input)) {
      try {
        switch (action.type) {
          case 'set_theme':
            pills.push('Theme → ' + b.setTheme(action.theme));
            break;
          case 'start_timer': {
            this.startCountdown(action.seconds, action.label);
            const mm = String(Math.floor(action.seconds / 60)).padStart(2, '0');
            const ss = String(action.seconds % 60).padStart(2, '0');
            pills.push(`Timer → ${mm}:${ss}${action.label ? ' · ' + action.label : ''}`);
            break;
          }
          case 'create_room':
            if (b.rtc.joined) { b.toast('Already in a room.'); break; }
            await b.createRoom();
            if (b.rtc.joined) pills.push('Room → ' + b.rtc.code);
            break;
          case 'play_meme':
            if (!b.rtc.joined) { b.toast('Join a room to play a meme.'); break; }
            if (await b.playMeme(action.soundId)) pills.push('Meme → ' + action.soundId);
            break;
          case 'open_module': {
            const target = action.target;
            if (!b.rtc.joined && ['activities', 'watch', 'soundboard', 'invite'].includes(target)) {
              b.toast('Join a room first.');
              break;
            }
            if (target === 'blueprint' && b.rtc.joined) { b.toast('Blueprint is in the lobby.'); break; }
            const modules = {
              chess: ['3D Chess', b.openChess], watch: ['Watch Party', b.openWatch],
              activities: ['Activities', b.openActivities], soundboard: ['Soundboard', b.openSoundboard],
              invite: ['Invite', b.openInvite], thermal: ['Thermal Booth', b.openThermalBooth],
              blueprint: ['Blueprint', b.toggleBlueprint],
            } as const;
            const [name, open] = modules[target];
            await open();
            pills.push('Module → ' + name);
          }
        }
      } catch { b.toast('ASH could not complete that action.'); }
    }
    return pills;
  }

  private tryLocalCommand(raw: string): { reply: string; deSpeak?: string; action?: AshAction; pill?: string } | null {
    const q = raw.toLowerCase().trim();
    const rtc = this.bridge.rtc;

    const isQuestion =
      /\?\s*$/.test(q) ||
      /^(what|why|how|when|where|who|which|explain|tell me|can you|could you|help me understand|best|give me)\b/.test(q);
    const hasOpenVerb = /\b(open|launch|start|show|go to|switch to|enter|toggle)\b/.test(q);

    // Leave compound requests intact for the model's ordered action list.
    if (/\b(?:and|then)\s+(?:open|switch|set|play|start|create)\b/.test(q)) return null;

    if (q === 'start impostor' || q === 'custom trivia') {
      if (!rtc.joined) return { reply: 'Create or join a room to play with friends.' };
      const mode = q === 'start impostor' ? 'impostor' : 'trivia';
      this.bridge.openGame(mode);
      return { reply: 'Choose your settings or generate a custom topic.', pill: mode === 'trivia' ? 'Custom Trivia' : 'Impostor' };
    }
    if (q === 'oled stealth') return { reply: 'Switching to OLED Stealth.', action: { type: 'set_theme', theme: 'oled-stealth' } };

    // 1. Room create / join
    if ((hasOpenVerb || !isQuestion) && /(open|create|start|generate|new)\s+(a\s+)?(room|call|code)/.test(q)) {
      if (rtc.joined) {
        return { reply: `You are already live inside room ${rtc.code}. Want me to open the Invite card?` };
      }
      return { reply: 'Requesting a new 4-digit room.', action: { type: 'create_room' } };
    }
    const joinMatch = q.match(/\bjoin\s+(?:room\s+)?(\d{4})\b/);
    if (joinMatch) {
      const code = joinMatch[1];
      void this.bridge.joinCode(code);
      return { reply: `Tuning into room ${code}. Standby.` };
    }
    if (/(copy invite|share room|invite friends|sync pass)/.test(q)) {
      if (!rtc.joined) return { reply: 'Open or join a 4-digit room first, then I can pull up your invite pass.' };
      return { reply: `Invite panel for room ${rtc.code}.`, action: { type: 'open_module', target: 'invite' } };
    }

    // 2. Timers
    const timerMatch = q.match(/(\d+)\s*(?:-\s*)?(s|sec|second|seconds|m|min|minute|minutes)\b/);
    if (/\btimer\b|\bremind\b/.test(q) && timerMatch) {
      const val = Number(timerMatch[1]);
      const isSec = timerMatch[2].startsWith('s');
      const totalSec = isSec ? val : val * 60;
      if (totalSec < 10 || totalSec > 3600) return { reply: 'Choose a timer between 10 seconds and 60 minutes.' };
      return {
        action: { type: 'start_timer', seconds: totalSec, label: '' },
        reply: `Countdown set for ${val} ${isSec ? 'seconds' : 'minute(s)'}. I will chime when time is up.`,
      };
    }
    if (/(cancel|stop|clear)\s+timer/.test(q)) {
      if (this.timerInterval !== null) {
        window.clearInterval(this.timerInterval);
        this.timerInterval = null;
      }
      this.timerBadgeEl.classList.add('hidden');
      this.bridge.onTimerTick?.(null);
      return { reply: 'Countdown timer cleared.' };
    }

    // 3. Hardware & Audio Controls
    if ((hasOpenVerb || !isQuestion) && /\b(blueprint|wireframe|x-?ray)\b/.test(q)) {
      if (rtc.joined) return { reply: 'Hardware blueprint sits in the lobby console while you are in a live call.' };
      return { reply: 'Blueprint telemetry view toggled.', action: { type: 'open_module', target: 'blueprint' } };
    }
    if (/\b(gold|ice cyan|carbon|titanium)\s+finish\b|\bswitch\s+(?:to\s+)?(gold|ice cyan|carbon|titanium)\b/.test(q)) {
      const fin = (q.includes('gold') || q.includes('ice cyan')) ? 'gold' : q.includes('carbon') ? 'carbon' : 'titanium';
      this.bridge.setFinish(fin);
      return { reply: `Transceiver chassis switched to brushed ${fin === 'gold' ? 'Ice Cyan' : fin}.` };
    }
    if (/\b(unmute|mic on|turn on mic)\b/.test(q)) {
      if (!rtc.joined) {
        this.bridge.testMic();
        return { reply: 'Starting local 8-second microphone check in the lobby.' };
      }
      void rtc.setMicrophone(true);
      return { reply: 'Microphone enabled.' };
    }
    if (/\b(mute|mic off|turn off mic)\b/.test(q) && !q.includes('ash')) {
      if (!rtc.joined) return { reply: 'You are in the lobby—microphone starts off until you join a call.' };
      void rtc.setMicrophone(false);
      return { reply: 'Microphone muted.' };
    }
    if (/\b(camera on|cam on|turn on camera)\b/.test(q)) {
      if (!rtc.joined) return { reply: 'Join a call first before enabling live video.' };
      void rtc.setCamera(true);
      return { reply: 'Camera stream activated.' };
    }
    if (/\b(camera off|cam off|turn off camera)\b/.test(q)) {
      if (!rtc.joined) return { reply: 'Camera is already off.' };
      void rtc.setCamera(false);
      return { reply: 'Camera turned off for audio-first bandwidth.' };
    }
    if (/\btest mic\b|\bmic check\b/.test(q)) {
      this.bridge.testMic();
      return { reply: 'Running microphone level check.' };
    }
    if (/\b(mute audio|sound off|sound on|toggle sound)\b/.test(q)) {
      this.bridge.toggleSound();
      return { reply: `Interface acoustic effects toggled.` };
    }

    // 4. Studio Modules & Deutsch Lab Launchers (explicit commands only)
    if (hasOpenVerb || !isQuestion) {
      if (requestedLanguageLab(q) && /\b(day 1|start german|open deutsch|deutsch lab)\b/.test(q)) {
        void this.bridge.openDeutsch('pronounce');
        return { reply: 'Opening Deutsch Lab on Day 1 Survival German.' };
      }
      if (requestedLanguageLab(q) && /\b(open|start|launch)\s+(roleplay|speaking prompt|prompts)\b/.test(q)) {
        void this.bridge.openDeutsch('prompts');
        return { reply: 'Launching 2-person German Roleplay scripts.' };
      }
      if (requestedLanguageLab(q) && /\b(open|start|launch)\s+(der die das|article quiz|quiz german)\b/.test(q)) {
        void this.bridge.openDeutsch('blitz');
        return { reply: 'Opening Der / Die / Das article drill.' };
      }
      if (/\b(open|show|launch)\s+(messenger|friends|dm|friend list)\b/.test(q) || /^(messenger|friends|add friend)$/.test(q)) {
        this.bridge.openComms?.();
        return { reply: 'Opening Friends & @username Messenger.' };
      }
      if (/\b(open|start|launch)\s+(thermal|snap-?strip|photo booth|camera booth)\b/.test(q) || /^(thermal|photo booth|snap strip)$/.test(q)) {
        return { action: { type: 'open_module', target: 'thermal' }, reply: 'Opening Thermal Snap-Strip lo-fi photo booth.' };
      }
      if (/\b(open|start|play|launch)\s+(3d\s+)?chess\b/.test(q) || /^chess$/.test(q)) {
        return { action: { type: 'open_module', target: 'chess' },
          reply: rtc.joined
            ? 'Opening 3D Precision Hardware Chess board.'
            : 'Opening 3D Chess in solo sparring mode against ASH Core.',
        };
      }
      if (/\b(open|start|launch)\s+(watch together|watch party|youtube)\b/.test(q) || /^watch together$/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to launch Watch Together.' };
        return { action: { type: 'open_module', target: 'watch' }, reply: 'Watch Together theater is open.' };
      }
      if (/\b(open|start|launch)\s+soundboard\b/.test(q) || /^soundboard$/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to use the Meme Soundboard.' };
        return { action: { type: 'open_module', target: 'soundboard' }, reply: 'Viral Meme Soundboard opened.' };
      }
      if (/\b(open|start|create)\s+(poll|activities|riddle)\b/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to start polls or riddles.' };
        return { action: { type: 'open_module', target: 'activities' }, reply: 'Opened room activities and quick poll creator.' };
      }
    }

    // 5. Status queries
    if (!isQuestion && /\b(who is online|peer count|latency|ping)\b/.test(q) || /^(status|who is online)$/.test(q)) {
      if (!rtc.joined) {
        return { reply: 'System ready in lobby console. Zero active calls; edge signaling on standby.' };
      }
      const total = 1 + rtc.members.size;
      const rtts = Array.from(rtc.members.values())
        .map((m) => m.rttMs)
        .filter((x): x is number => typeof x === 'number');
      const avg = rtts.length ? `${Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length)} ms average RTT` : 'waiting for peer telemetry';
      return { reply: `Room ${rtc.code} active: ${total} online (${avg}).` };
    }

    // 6. Instant German Deck Lookup ("how do you say X in German", "translate X")
    const deLookup = q.match(
      /(?:how do you say|what is|translate|german for)\s+['"]?([a-z0-9\s'-]{2,40})['"]?(?:\s+in german)?\??$/i
    );
    if (requestedLanguageLab(q) && deLookup) {
      const term = deLookup[1].replace(/\bin german\b/gi, '').trim().toLowerCase();
      const phrase = GERMAN_PHRASES.find(
        (p) => p.en.toLowerCase().includes(term) || p.de.toLowerCase().includes(term)
      );
      if (phrase) {
        return {
          reply: `In German: DE: "${phrase.de}" [Say it like: ${phrase.phonetic}] — means "${phrase.en}".`,
          deSpeak: phrase.de,
        };
      }
      const noun = GERMAN_NOUNS.find(
        (n) => n.en.toLowerCase().includes(term) || n.noun.toLowerCase() === term
      );
      if (noun) {
        const full = `${noun.article} ${noun.noun}`;
        return {
          reply: `DE: "${full}" (plural: ${noun.plural}) — means "${noun.en}" (${noun.level}).`,
          deSpeak: full,
        };
      }
    }

    return null;
  }

  private populateVoices(): void {
    if (!this.voiceSelectEl) return;
    const saved = readAshVoiceConfig().voiceUri;
    const voices = listEnglishVoices();
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Voice: Auto (Best Studio English)';
    this.voiceSelectEl.replaceChildren(
      autoOpt,
      ...voices.map((v) => {
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        opt.textContent = `${v.name} (${v.lang})`;
        return opt;
      })
    );
    this.voiceSelectEl.value = saved;
  }

  private speak(text: string, lang: 'en' | 'de-DE' = 'en', force = false): void {
    speakWithAshSettings(text, {
      force,
      lang,
      onStart: () => this.setOrbState('speaking'),
      onEnd: () => {
        if (this.orbState === 'speaking') this.setOrbState('idle');
      },
    });
  }

  async ask(prompt: string): Promise<void> {
    if (this.busy) return;
    const clean = prompt.trim().slice(0, 1500);
    if (!clean) return;

    this.appendMessage('user', clean);
    this.syncTelemetry();

    const local = this.tryLocalCommand(clean);
    if (local) {
      synth.ashPing();
      this.busy = true;
      const pills = local.action ? await this.executeActions([local.action]) : local.pill ? [local.pill] : [];
      this.busy = false;
      this.appendMessage('ash', local.reply, local.deSpeak, pills, requestedLanguageLab(clean));
      this.history.push({ role: 'user', content: clean }, { role: 'assistant', content: local.reply });
      if (this.history.length > 16) this.history = this.history.slice(-16);
      this.speak(local.reply);
      return;
    }

    this.busy = true;
    this.setOrbState('thinking');
    const thinkingEl = this.el('div', 'ash-msg is-ash');
    thinkingEl.append(
      this.el('span', 'ash-msg-meta', 'ASH'),
      this.el('span', '', 'Thinking with Studio AI…')
    );
    this.feedEl.appendChild(thinkingEl);
    this.feedEl.scrollTop = this.feedEl.scrollHeight;

    try {
      const body = {
        prompt: clean,
        history: this.history.slice(-8).map(m => ({ ...m, content: m.content.slice(0, 500) })),
        context: {
          callsign: this.bridge.getCallsign() || 'Operator',
          inRoom: this.bridge.rtc.joined,
          peerCount: 1 + this.bridge.rtc.members.size,
        },
      };
      const encoder = new TextEncoder();
      while (body.history.length && encoder.encode(JSON.stringify(body)).length > 4096) body.history.shift();
      const res = await fetch('/api/ash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      thinkingEl.remove();
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        error?: string;
        actions?: unknown;
      };
      const reply =
        (typeof data.reply === 'string' && data.reply) ||
        (typeof data.error === 'string' && data.error) ||
        'Try a studio command or set a timer.';
      synth.ashPing();
      const pills = res.ok && typeof data.reply === 'string' ? await this.executeActions(data.actions) : [];
      this.appendMessage('ash', reply, undefined, pills, requestedLanguageLab(clean));
      this.history.push({ role: 'user', content: clean }, { role: 'assistant', content: reply });
      if (this.history.length > 16) this.history = this.history.slice(-16);
      this.speak(reply);
    } catch {
      thinkingEl.remove();
      const fallback = 'Network unreachable — local ASH studio commands and timers still work.';
      this.appendMessage('ash', fallback);
      this.setOrbState('idle');
    } finally {
      this.busy = false;
    }
  }

  isExpanded(): boolean {
    return !this.dialog.classList.contains('hidden');
  }

  anchorNearOrb(force = false): void {
    if (window.innerWidth < 768) {
      // Mobile (<768px): CSS centers cleanly above the bottom dock
      this.dialog.style.left = '';
      this.dialog.style.top = '';
      this.dialog.style.right = '';
      this.dialog.style.bottom = '';
      return;
    }
    if (this.hasManualDrag && !force) return;
    const orbEl = document.getElementById('ashFab');
    const orbRect = orbEl?.getBoundingClientRect();
    const panelRect = this.dialog.getBoundingClientRect();
    const pW = panelRect.width || Math.min(340, window.innerWidth * 0.92);
    const pH = panelRect.height || Math.min(440, window.innerHeight * 0.62);
    const anchor = computePanelAnchor(
      orbRect ? { x: orbRect.left, y: orbRect.top } : { x: window.innerWidth - 96, y: window.innerHeight - 130 },
      orbRect?.width || 78,
      orbRect?.height || 44,
      pW,
      pH,
      window.innerWidth,
      window.innerHeight
    );
    this.dialog.style.left = `${anchor.x}px`;
    this.dialog.style.top = `${anchor.y}px`;
    this.dialog.style.right = 'auto';
    this.dialog.style.bottom = 'auto';
  }

  toggle(): void {
    if (this.isExpanded()) this.close();
    else this.open();
  }

  open(): void {
    try {
      this.syncTelemetry();
    } catch {}
    this.dialog.classList.remove('hidden');
    document.getElementById('ashFab')?.classList.add('is-open');
    document.body.dataset.ashOpen = 'true';
    try {
      this.anchorNearOrb(false);
    } catch {}
    try {
      this.startOrbLoop();
    } catch {}
    if (window.innerWidth >= 768) {
      window.setTimeout(() => this.inputEl?.focus(), 60);
    }
  }

  close(): void {
    this.stopListening();
    this.stopOrbLoop();
    this.dialog.classList.add('hidden');
    document.getElementById('ashFab')?.classList.remove('is-open');
    delete document.body.dataset.ashOpen;
  }
}
