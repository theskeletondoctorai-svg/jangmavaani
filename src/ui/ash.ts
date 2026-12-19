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
import { getStudioModules, subscribeStudioModules } from './modules';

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
  const germanOn = getStudioModules().german;
  if (inRoom) {
    return germanOn
      ? `${part}, ${name}. ASH online inside room telemetry. Ask me for controls, timers, or German coaching.`
      : `${part}, ${name}. ASH online inside room telemetry. Ask me for room controls, games, or timers.`;
  }
  return germanOn
    ? `${part}, ${name}. ASH online. Signal Studio channels nominal — ready to launch a room or start Day 1 German.`
    : `${part}, ${name}. ASH online. Signal Studio ready — launch a room, squad chat, or hangout game.`;
}

export class AshController {
  private bridge: AshBridge;
  private dialog: HTMLDialogElement;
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

    const welcome = initialGreeting ?? buildAshGreeting(this.bridge.getCallsign(), this.bridge.rtc.joined);
    this.appendMessage('ash', welcome);
    this.syncTelemetry();
    this.populateVoices();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.addEventListener?.('voiceschanged', () => this.populateVoices());
    }
    subscribeStudioModules(() => this.syncModuleUi());
  }

  private syncModuleUi(): void {
    const germanOn = getStudioModules().german;
    const sub = this.dialog.querySelector('.ash-sub');
    if (sub) {
      sub.textContent = germanOn
        ? 'HYBRID EDGE AI · VOICE · ROOMS · DEUTSCH'
        : 'HYBRID EDGE AI · VOICE · ROOMS · SQUADS';
    }
    if (this.inputEl) {
      this.inputEl.placeholder = germanOn
        ? 'Ask ASH to open a room, set a timer, or teach German…'
        : 'Ask ASH to open a room, start a game, or set a timer…';
    }
    const quickRow = this.dialog.querySelector('.ash-quick-row');
    if (quickRow) {
      const chips = germanOn
        ? ['Open a room', 'Day 1 German', 'How do you say excuse me in German?', '2-min timer', 'Toggle blueprint', 'What is our status?']
        : ['Open a room', 'Open messenger', 'Start 3D chess', '2-min timer', 'Toggle blueprint', 'What is our status?'];
      quickRow.replaceChildren(
        ...chips.map((q) => {
          const chip = this.el('button', 'ash-chip', q);
          chip.type = 'button';
          chip.addEventListener('click', () => {
            synth.tap();
            void this.ask(q);
          });
          return chip;
        })
      );
    }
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

  private createDialog(): HTMLDialogElement {
    const existing = document.getElementById('ashDialog');
    if (existing instanceof HTMLDialogElement) existing.replaceChildren();
    const dialog =
      existing instanceof HTMLDialogElement ? existing : document.createElement('dialog');
    dialog.id = 'ashDialog';
    dialog.setAttribute('aria-labelledby', 'ashTitle');

    const head = this.el('div', 'ash-head');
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
    const title = this.el('h2', 'ash-title', 'ASH Studio Assistant');
    title.id = 'ashTitle';
    const germanOn = getStudioModules().german;
    const sub = this.el(
      'p',
      'ash-sub',
      germanOn ? 'HYBRID EDGE AI · VOICE · ROOMS · DEUTSCH' : 'HYBRID EDGE AI · VOICE · ROOMS · SQUADS'
    );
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

    const closeBtn = this.el('button', 'btn-glass icon-btn', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close ASH');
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
    const quickPrompts = germanOn
      ? [
          'Open a room',
          'Day 1 German',
          'How do you say excuse me in German?',
          '2-min timer',
          'Toggle blueprint',
          'What is our status?',
        ]
      : [
          'Open a room',
          'Open messenger',
          'Start 3D chess',
          '2-min timer',
          'Toggle blueprint',
          'What is our status?',
        ];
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
    this.inputEl.placeholder = germanOn
      ? 'Ask ASH to open a room, set a timer, or teach German…'
      : 'Ask ASH to open a room, start a game, or set a timer…';
    this.inputEl.maxLength = 320;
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
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close();
    });
    dialog.addEventListener('close', () => {
      this.stopListening();
      this.stopOrbLoop();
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
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

      const color =
        this.orbState === 'listening'
          ? '#00F0A0'
          : this.orbState === 'thinking'
            ? '#D4A359'
            : '#38BDF8';

      // Outer gyroscope ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.orbPhase);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, 50, 0.25, Math.PI * 1.45);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(0, 240, 160, 0.55)';
      ctx.beginPath();
      ctx.arc(0, 0, 50, Math.PI * 1.6, Math.PI * 2.02);
      ctx.stroke();
      ctx.restore();

      // Inner counter-rotating ring
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-this.orbPhase * 1.4);
      ctx.strokeStyle = 'rgba(242, 241, 237, 0.36)';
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
      ctx.fillStyle =
        this.orbState === 'listening'
          ? 'rgba(0, 240, 160, 0.14)'
          : 'rgba(56, 189, 248, 0.14)';
      ctx.fill();
      ctx.stroke();

      if (!reduced && this.dialog.open) {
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
    suggestedActions?: string[]
  ): void {
    const box = this.el('div', `ash-msg ${who === 'user' ? 'is-user' : 'is-ash'}`);
    const meta = this.el('span', 'ash-msg-meta', who === 'user' ? 'YOU' : 'ASH');
    const body = this.el('div', '', text);
    box.append(meta, body);

    const extracted =
      germanSpeakText || text.match(/DE:\s*"([^"]{1,120})"/i)?.[1] || '';
    const hasActions = Boolean(who === 'ash' && (extracted || (suggestedActions && suggestedActions.length > 0)));
    if (hasActions) {
      const actions = this.el('div', 'ash-msg-actions');
      if (extracted) {
        const hearDe = this.el('button', 'ash-mini-btn', `Hear (de-DE): "${extracted}"`);
        hearDe.type = 'button';
        hearDe.addEventListener('click', () => {
          synth.tap();
          this.speak(extracted, 'de-DE', true);
        });
        actions.appendChild(hearDe);
      }
      const actionDefs: Record<string, { label: string; run: () => void }> = {
        comms: { label: 'Open Friends & Chat', run: () => this.bridge.openComms?.() },
        deutsch: { label: 'Open Deutsch Lab', run: () => void this.bridge.openDeutsch('pronounce') },
        chess: { label: 'Open 3D Chess', run: () => this.bridge.openChess() },
        thermal: { label: 'Thermal Booth', run: () => this.bridge.openThermalBooth() },
        create_room: { label: 'Start 4-Digit Room', run: () => void this.bridge.createRoom() },
      };
      for (const actKey of suggestedActions ?? []) {
        const def = actionDefs[actKey];
        if (!def) continue;
        const btn = this.el('button', 'ash-mini-btn', def.label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          synth.tap();
          def.run();
        });
        actions.appendChild(btn);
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

  private startCountdown(seconds: number): void {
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
        this.bridge.toast('ASH Timer complete!');
        this.speak('Timer complete.');
      }
    };
    renderTick();
    this.timerInterval = window.setInterval(renderTick, 1000);
  }

  private tryLocalCommand(raw: string): { reply: string; deSpeak?: string } | null {
    const q = raw.toLowerCase().trim();
    const rtc = this.bridge.rtc;

    const isQuestion =
      /\?\s*$/.test(q) ||
      /^(what|why|how|when|where|who|which|explain|tell me|can you|could you|help me understand|best|give me)\b/.test(q);
    const hasOpenVerb = /\b(open|launch|start|show|go to|switch to|enter|toggle)\b/.test(q);

    // 1. Room create / join
    if ((hasOpenVerb || !isQuestion) && /(open|create|start|generate|new)\s+(a\s+)?(room|call|code)/.test(q)) {
      if (rtc.joined) {
        return { reply: `You are already live inside room ${rtc.code}. Want me to open the Invite card?` };
      }
      void this.bridge.createRoom();
      return { reply: 'Allocating a collision-safe 4-digit frequency now.' };
    }
    const joinMatch = q.match(/\bjoin\s+(?:room\s+)?(\d{4})\b/);
    if (joinMatch) {
      const code = joinMatch[1];
      void this.bridge.joinCode(code);
      return { reply: `Tuning into room ${code}. Standby.` };
    }
    if (/(copy invite|share room|invite friends|sync pass)/.test(q)) {
      if (!rtc.joined) return { reply: 'Open or join a 4-digit room first, then I can pull up your invite pass.' };
      this.bridge.openInvite();
      return { reply: `Invite panel opened for room ${rtc.code}.` };
    }

    // 2. Timers
    const timerMatch = q.match(/(\d+)\s*(?:-\s*)?(s|sec|second|seconds|m|min|minute|minutes)\b/);
    if (/\btimer\b|\bremind\b/.test(q) && timerMatch) {
      const val = Math.min(180, Math.max(1, Number(timerMatch[1])));
      const isSec = timerMatch[2].startsWith('s');
      const totalSec = isSec ? val : val * 60;
      this.startCountdown(totalSec);
      return {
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
      this.bridge.toggleBlueprint();
      return { reply: 'Blueprint telemetry view toggled.' };
    }
    if (/\b(gold|carbon|titanium)\s+finish\b|\bswitch\s+(?:to\s+)?(gold|carbon|titanium)\b/.test(q)) {
      const fin = q.includes('gold') ? 'gold' : q.includes('carbon') ? 'carbon' : 'titanium';
      this.bridge.setFinish(fin);
      return { reply: `Transceiver chassis switched to brushed ${fin}.` };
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
      if (/\b(day 1|start german|open deutsch|deutsch lab)\b/.test(q)) {
        void this.bridge.openDeutsch('pronounce');
        return { reply: 'Opening Deutsch Lab on Day 1 Survival German.' };
      }
      if (/\b(open|start|launch)\s+(roleplay|speaking prompt|prompts)\b/.test(q)) {
        void this.bridge.openDeutsch('prompts');
        return { reply: 'Launching 2-person German Roleplay scripts.' };
      }
      if (/\b(open|start|launch)\s+(der die das|article quiz|quiz german)\b/.test(q)) {
        void this.bridge.openDeutsch('blitz');
        return { reply: 'Opening Der / Die / Das article drill.' };
      }
      if (/\b(open|show|launch)\s+(messenger|friends|dm|friend list)\b/.test(q) || /^(messenger|friends|add friend)$/.test(q)) {
        this.bridge.openComms?.();
        return { reply: 'Opening Friends & @username Messenger.' };
      }
      if (/\b(open|start|launch)\s+(thermal|snap-?strip|photo booth|camera booth)\b/.test(q) || /^(thermal|photo booth|snap strip)$/.test(q)) {
        this.bridge.openThermalBooth();
        return { reply: 'Opening Thermal Snap-Strip lo-fi photo booth.' };
      }
      if (/\b(open|start|play|launch)\s+(3d\s+)?chess\b/.test(q) || /^chess$/.test(q)) {
        this.bridge.openChess();
        return {
          reply: rtc.joined
            ? 'Opening 3D Precision Hardware Chess board.'
            : 'Opening 3D Chess in solo sparring mode against ASH Core.',
        };
      }
      if (/\b(open|start|launch)\s+(watch together|youtube)\b/.test(q) || /^watch together$/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to launch Watch Together.' };
        this.bridge.openWatch();
        return { reply: 'Watch Together theater is open.' };
      }
      if (/\b(open|start|launch)\s+soundboard\b/.test(q) || /^soundboard$/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to use the Meme Soundboard.' };
        this.bridge.openSoundboard();
        return { reply: 'Viral Meme Soundboard opened.' };
      }
      if (/\b(open|start|create)\s+(poll|activities|riddle)\b/.test(q)) {
        if (!rtc.joined) return { reply: 'Join a 4-digit room first to start polls or riddles.' };
        this.bridge.openActivities();
        return { reply: 'Opened room activities and quick poll creator.' };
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
    if (deLookup) {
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
    const clean = prompt.trim().slice(0, 800);
    if (!clean) return;

    this.appendMessage('user', clean);
    this.syncTelemetry();

    const local = this.tryLocalCommand(clean);
    if (local) {
      synth.ashPing();
      this.appendMessage('ash', local.reply, local.deSpeak);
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
      const res = await fetch('/api/ash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: clean,
          history: this.history.slice(-8),
          context: {
            callsign: this.bridge.getCallsign() || 'Operator',
            inRoom: this.bridge.rtc.joined,
            peerCount: 1 + this.bridge.rtc.members.size,
          },
        }),
      });
      thinkingEl.remove();
      const data = (await res.json().catch(() => ({}))) as {
        reply?: string;
        error?: string;
        suggestedActions?: string[];
      };
      const reply =
        data.reply ||
        data.error ||
        'Signal clear, though my neural link paused. Try a studio command or Day 1 German lookup.';
      synth.ashPing();
      this.appendMessage('ash', reply, undefined, data.suggestedActions);
      this.history.push({ role: 'user', content: clean }, { role: 'assistant', content: reply });
      if (this.history.length > 16) this.history = this.history.slice(-16);
      this.speak(reply);
    } catch {
      thinkingEl.remove();
      const fallback = 'Network unreachable — local ASH studio commands and Day 1 German lookups still work.';
      this.appendMessage('ash', fallback);
      this.setOrbState('idle');
    } finally {
      this.busy = false;
    }
  }

  open(): void {
    this.syncTelemetry();
    if (!this.dialog.open) this.dialog.showModal();
    this.startOrbLoop();
    window.setTimeout(() => this.inputEl.focus(), 60);
  }

  close(): void {
    this.stopListening();
    this.stopOrbLoop();
    if (this.dialog.open) this.dialog.close();
  }
}
