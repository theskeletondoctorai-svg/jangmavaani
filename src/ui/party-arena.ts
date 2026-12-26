import { getActiveRoomTicket } from '../net/api';
import { asTriviaItems, cleanField, validatePack, type AshQuestion } from '../ash-protocol';
import '../styles/party-games.css';
import type { DrawGuessClientView, ImpostorClientView, ImpostorHelpMode } from '../../worker/room-protocol';
import { synth } from '../audio/synth';
import {
  DRAW_COLORS,
  clampNorm,
  type DrawOp,
  type NormalizedFill,
  type NormalizedStroke,
} from '../games/drawWords';
import { IMPOSTOR_PACKS } from '../games/impostorBank';
import { pickFromShuffleBag } from '../games/shuffleBag';
import {
  TRIVIA_BANK,
  TRIVIA_CATEGORIES,
  type TriviaDifficulty,
  type TriviaItem,
} from '../games/triviaBank';
import type { RoomRtcEngine } from '../net/rtc';

export type ArenaMode = 'trivia' | 'impostor' | 'draw';

interface TriviaMatchState {
  matchId: string;
  hostPeerId: string;
  title: string;
  questions: TriviaItem[];
  qIndex: number;
  timerSec: 10 | 15 | 20;
  phase: 'question' | 'reveal' | 'podium';
  startedAt: number;
  answered: Record<string, { choice: number; pts: number; name: string }>;
  scores: Record<string, { name: string; pts: number; streak: number }>;
  credit?: string;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function hexToRgba(hex: string): [number, number, number, number] {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) || 0;
  const g = Number.parseInt(clean.slice(2, 4), 16) || 0;
  const b = Number.parseInt(clean.slice(4, 6), 16) || 0;
  return [r, g, b, 255];
}

function floodFillCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  startX: number,
  startY: number,
  fillHex: string
): void {
  const sx = Math.max(0, Math.min(w - 1, Math.floor(startX)));
  const sy = Math.max(0, Math.min(h - 1, Math.floor(startY)));
  const img = ctx.getImageData(0, 0, w, h);
  const data = img.data;
  const targetIdx = (sy * w + sx) * 4;
  const tr = data[targetIdx];
  const tg = data[targetIdx + 1];
  const tb = data[targetIdx + 2];
  const [fr, fg, fb, fa] = hexToRgba(fillHex);
  if (Math.abs(tr - fr) < 8 && Math.abs(tg - fg) < 8 && Math.abs(tb - fb) < 8) return;

  const matches = (idx: number) =>
    Math.abs(data[idx] - tr) <= 28 &&
    Math.abs(data[idx + 1] - tg) <= 28 &&
    Math.abs(data[idx + 2] - tb) <= 28;

  const visited = new Uint8Array(w * h);
  const stack: Array<[number, number]> = [[sx, sy]];
  let ops = 0;
  const maxOps = w * h;

  while (stack.length > 0 && ops < maxOps) {
    const [x, y] = stack.pop()!;
    const p = y * w + x;
    if (visited[p]) continue;
    const idx = p * 4;
    if (!matches(idx)) continue;
    visited[p] = 1;
    data[idx] = fr;
    data[idx + 1] = fg;
    data[idx + 2] = fb;
    data[idx + 3] = fa;
    ops++;
    if (x > 0) stack.push([x - 1, y]);
    if (x < w - 1) stack.push([x + 1, y]);
    if (y > 0) stack.push([x, y - 1]);
    if (y < h - 1) stack.push([x, y + 1]);
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Full-Screen (`100dvh`) Party Game Arenas for Trivia, Impostor, and Draw & Guess.
 * Keeps call audio + mic mute pill accessible inside the slim top bar while playing.
 */
export class PartyGameArena {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private root: HTMLElement;
  private miniPill: HTMLButtonElement;
  private topTitle!: HTMLElement;
  private topSub!: HTMLElement;
  private scorePill!: HTMLElement;
  private micBtn!: HTMLButtonElement;
  private body!: HTMLElement;

  private openMode: ArenaMode | null = null;
  private minimized = false;
  private tickTimer: number | null = null;

  // Trivia state
  private usedTriviaIds: string[] = [];
  private triviaCats = new Set<string>(['All']);
  private triviaRounds: 5 | 10 | 15 | 20 = 10;
  private triviaTimerSec: 10 | 15 | 20 = 15;
  private triviaDifficulty: TriviaDifficulty | 'mixed' = 'mixed';
  private triviaUseOpenTdb = false;
  private topics = { trivia: '', impostor: '', draw: '' };
  private generating: AbortController | null = null;
  private triviaBusy = false;
  private triviaMatch: TriviaMatchState | null = null;
  private triviaAdvanceTimer: number | null = null;

  // Impostor state
  private impSelectedPacks = new Set<string>();
  private impCount: 1 | 2 = 1;
  private impHelpMode: ImpostorHelpMode = 'category';
  private impDiscussionSec: 60 | 90 | 120 = 90;
  private impTotalRounds: 1 | 3 | 5 = 3;
  private impostorView: ImpostorClientView | null = null;
  private isPeekingRole = false;

  // Draw & Guess state
  private drawRounds: 2 | 3 | 5 = 3;
  private drawTurnSec: 60 | 80 | 100 = 80;
  private drawView: DrawGuessClientView | null = null;
  private drawOps: DrawOp[] = [];
  private drawGuesses: Array<{ text: string; kind: 'hit' | 'close' | 'chat' }> = [];
  private drawColor = DRAW_COLORS[1];
  private drawBrushSize: 'S' | 'M' | 'L' = 'M';
  private drawTool: 'brush' | 'eraser' | 'fill' = 'brush';
  private dgCanvas: HTMLCanvasElement | null = null;
  private dgActiveStroke: NormalizedStroke | null = null;
  private dgPointerId: number | null = null;
  private dgLastGuessAt = 0;
  private dgHintStageSent = 0;

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;

    this.root = el('section', 'pg-arena hidden');
    this.root.id = 'partyArena';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', 'Party Game Arena');

    const topbar = el('header', 'pg-topbar');
    const titleWrap = el('div', 'pg-top-title');
    this.topTitle = el('strong', '', 'Party Arena');
    this.topSub = el('small', 'mono', 'Ready');
    titleWrap.append(this.topTitle, this.topSub);

    this.scorePill = el('span', 'pg-score-pill mono', '0 pts');

    this.micBtn = el('button', 'pg-top-btn', 'Mic');
    this.micBtn.type = 'button';
    this.micBtn.addEventListener('click', () => {
      this.rtc.resumeAudioContext();
      synth.tap();
      void this.rtc.setMicrophone(!this.rtc.micOn).finally(() => this.syncMicBtn());
    });

    const minBtn = el('button', 'pg-top-btn', 'Call');
    minBtn.type = 'button';
    minBtn.setAttribute('aria-label', 'Minimize game and return to call');
    minBtn.addEventListener('click', () => {
      synth.tap();
      this.minimize();
    });

    topbar.append(titleWrap, this.scorePill, this.micBtn, minBtn);
    this.body = el('main', 'pg-body');
    this.root.append(topbar, this.body);
    document.body.appendChild(this.root);

    this.miniPill = el('button', 'pg-mini-pill hidden mono', 'Return to Game');
    this.miniPill.type = 'button';
    this.miniPill.addEventListener('click', () => {
      synth.tap();
      if (this.openMode) this.open(this.openMode);
    });
    document.body.appendChild(this.miniPill);

    this.startLoop();
  }

  private syncMicBtn(): void {
    const on = Boolean(this.rtc.micTrack?.enabled);
    this.micBtn.textContent = on ? 'Mic On' : 'Muted';
    this.micBtn.setAttribute('aria-pressed', String(on));
  }

  open(mode: ArenaMode): void {
    this.generating?.abort();
    this.generating = null;
    this.openMode = mode;
    this.minimized = false;
    this.root.classList.remove('hidden');
    this.miniPill.classList.add('hidden');
    this.syncMicBtn();
    this.render();
  }

  minimize(): void {
    this.minimized = true;
    this.root.classList.add('hidden');
    const hasActive =
      (this.openMode === 'trivia' && Boolean(this.triviaMatch)) ||
      (this.openMode === 'impostor' && Boolean(this.impostorView)) ||
      (this.openMode === 'draw' && Boolean(this.drawView));
    if (hasActive && this.openMode) {
      const label =
        this.openMode === 'trivia'
          ? 'Trivia'
          : this.openMode === 'impostor'
            ? 'Impostor'
            : 'Draw & Guess';
      this.miniPill.textContent = `Return to ${label}`;
      this.miniPill.classList.remove('hidden');
    }
  }

  reset(): void {
    this.generating?.abort();
    this.generating = null;
    this.topics = { trivia: '', impostor: '', draw: '' };
    if (this.triviaAdvanceTimer !== null) {
      window.clearTimeout(this.triviaAdvanceTimer);
      this.triviaAdvanceTimer = null;
    }
    this.openMode = null;
    this.minimized = false;
    this.triviaMatch = null;
    this.impostorView = null;
    this.drawView = null;
    this.drawOps = [];
    this.drawGuesses = [];
    this.root.classList.add('hidden');
    this.miniPill.classList.add('hidden');
  }

  private startLoop(): void {
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    this.tickTimer = window.setInterval(() => {
      if (!this.openMode || this.minimized || !this.rtc.joined) return;
      this.syncMicBtn();
      this.updateLiveTimers();
    }, 250);
  }

  private updateLiveTimers(): void {
    const now = Date.now();
    if (this.openMode === 'trivia' && this.triviaMatch && this.triviaMatch.phase === 'question') {
      const totalMs = this.triviaMatch.timerSec * 1000;
      const remMs = Math.max(0, totalMs - (now - this.triviaMatch.startedAt));
      const fill = this.body.querySelector<HTMLElement>('.pg-timer-fill');
      if (fill) fill.style.transform = `scaleX(${Math.max(0, remMs / totalMs)})`;
      const secEl = this.body.querySelector<HTMLElement>('[data-live-sec]');
      if (secEl) secEl.textContent = `${Math.ceil(remMs / 1000)}s`;
    } else if (this.openMode === 'impostor' && this.impostorView) {
      const v = this.impostorView;
      if (v.status === 'clue' && v.discussionEndsAt > 0) {
        const rem = Math.max(0, Math.ceil((v.discussionEndsAt - now) / 1000));
        const secEl = this.body.querySelector<HTMLElement>('[data-live-sec]');
        if (secEl) secEl.textContent = `${rem}s`;
        const fill = this.body.querySelector<HTMLElement>('.pg-timer-fill');
        if (fill) fill.style.transform = `scaleX(${Math.max(0, rem / Math.max(1, v.discussionSec))})`;
      } else if (v.status === 'last-chance' && v.lastChanceEndsAt > 0) {
        const rem = Math.max(0, Math.ceil((v.lastChanceEndsAt - now) / 1000));
        const secEl = this.body.querySelector<HTMLElement>('[data-live-sec]');
        if (secEl) secEl.textContent = `${rem}s`;
        if (rem === 0 && v.hostPeerId === this.rtc.myPeerId) {
          this.rtc.sendWs({ type: 'activity:impostor', action: 'reveal' });
        }
      }
    } else if (this.openMode === 'draw' && this.drawView) {
      const dv = this.drawView;
      if (dv.status === 'picking') {
        const rem = Math.max(0, Math.ceil((dv.pickEndsAt - now) / 1000));
        const secEl = this.body.querySelector<HTMLElement>('[data-pick-sec]');
        if (secEl) secEl.textContent = `${rem}s`;
        if (rem === 0 && dv.drawerPeerId === this.rtc.myPeerId && dv.choices[0]) {
          this.rtc.sendWs({ type: 'activity:drawguess', action: 'pick-word', wordId: dv.choices[0].id });
        }
      } else if (dv.status === 'active') {
        const totalMs = Math.max(1000, dv.turnSec * 1000);
        const remMs = Math.max(0, dv.endsAt - now);
        const ratio = Math.max(0, Math.min(1, (now - dv.startedAt) / totalMs));
        const secEl = this.body.querySelector<HTMLElement>('[data-live-sec]');
        if (secEl) secEl.textContent = `${Math.ceil(remMs / 1000)}s`;
        if (dv.drawerPeerId !== this.rtc.myPeerId) {
          const hintStage = ratio >= 0.75 ? 2 : ratio >= 0.45 ? 1 : 0;
          if (hintStage > this.dgHintStageSent) {
            this.dgHintStageSent = hintStage;
            this.rtc.sendWs({ type: 'activity:drawguess', action: 'hint-sync' });
          }
          const maskEl = this.body.querySelector<HTMLElement>('[data-dg-mask]');
          if (maskEl) maskEl.textContent = dv.secretWord ?? dv.maskedWord;
        }
        if (remMs === 0 && dv.drawerPeerId === this.rtc.myPeerId) {
          this.rtc.sendWs({ type: 'activity:drawguess', action: 'end' });
        }
      }
    }
  }

  handleWsPacket(packet: Record<string, unknown>): boolean {
    if (packet.type === 'activity:trivia-used' && Array.isArray(packet.ids)) {
      this.usedTriviaIds = packet.ids.filter((x): x is string => typeof x === 'string');
      return true;
    }

    if (packet.type === 'activity:impostor-state' && packet.state && typeof packet.state === 'object') {
      const prevRound = this.impostorView?.roundId;
      this.impostorView = packet.state as ImpostorClientView;
      if (this.impostorView.roundId !== prevRound) {
        this.isPeekingRole = false;
        this.open('impostor');
      } else if (this.openMode === 'impostor' && !this.minimized) {
        this.render();
      }
      return true;
    }

    if (packet.type === 'activity:drawguess-state' && packet.state && typeof packet.state === 'object') {
      const next = packet.state as DrawGuessClientView;
      const isNewRound = this.drawView?.roundId !== next.roundId;
      const prevStatus = this.drawView?.status;
      this.drawView = next;
      this.drawOps = Array.isArray(next.ops) ? next.ops : [];
      if (isNewRound) {
        this.drawGuesses = [];
        this.dgHintStageSent = 0;
        this.open('draw');
      } else if (this.openMode === 'draw' && !this.minimized) {
        if (prevStatus !== next.status) {
          this.render();
        } else {
          const maskEl = this.body.querySelector<HTMLElement>('[data-dg-mask]');
          if (maskEl && next.drawerPeerId !== this.rtc.myPeerId) {
            maskEl.textContent = next.secretWord ?? next.maskedWord;
          }
          this.redrawDrawCanvas();
        }
      }
      return true;
    }

    if (packet.type === 'activity:drawguess-op' && packet.op && typeof packet.op === 'object') {
      const op = packet.op as DrawOp;
      this.drawOps.push(op);
      this.renderSingleDrawOp(op);
      return true;
    }

    if (packet.type === 'activity:drawguess-ops' && Array.isArray(packet.ops)) {
      this.drawOps = packet.ops as DrawOp[];
      this.redrawDrawCanvas();
      return true;
    }

    if (packet.type === 'activity:drawguess-hit') {
      const who = String(packet.name ?? 'Peer');
      const pts = Number(packet.points ?? 100);
      this.drawGuesses.push({ text: `${who} guessed it! (+${pts} pts)`, kind: 'hit' });
      this.renderGuessLog();
      return true;
    }

    if (packet.type === 'activity:drawguess-close') {
      const g = String(packet.guess ?? '');
      this.drawGuesses.push({ text: `You're close! "${g}" is nearly right.`, kind: 'close' });
      this.renderGuessLog();
      return true;
    }

    if (packet.type === 'room-chat' && this.drawView?.status === 'active' && packet.message && typeof packet.message === 'object') {
      const m = packet.message as Record<string, unknown>;
      const sender = typeof m.senderName === 'string' ? m.senderName : String(m.name ?? 'Peer');
      const text = typeof m.text === 'string' ? m.text : '';
      if (text && !text.startsWith('Guessed the word!')) {
        this.drawGuesses.push({ text: `${sender}: ${text}`, kind: 'chat' });
        if (this.drawGuesses.length > 40) this.drawGuesses.shift();
        this.renderGuessLog();
      }
      return false;
    }

    if (packet.type === 'activity:room' && packet.payload && typeof packet.payload === 'object') {
      const p = packet.payload as Record<string, unknown>;
      if (p.game === 'trivia-v2') {
        this.handleTriviaV2Packet(
          String(packet.from ?? ''),
          String(packet.fromName ?? 'Peer'),
          p
        );
        return true;
      }
    }
    return false;
  }

  private topicCard(mode: ArenaMode, start?: (id?: string) => void): HTMLElement {
    const card = el('form', 'pg-card');
    const label = el('label', 'pg-label mono', 'Custom Topic (AI)');
    const row = el('div', 'pg-row');
    const input = el('input', 'pg-input');
    input.id = label.htmlFor = 'ash-topic-' + mode;
    input.placeholder = 'Space travel, cricket, street food…';
    input.maxLength = 60;
    input.required = true;
    input.value = this.topics[mode];
    input.oninput = () => { this.topics[mode] = input.value; };
    const btn = el('button', 'pg-secondary', this.generating ? 'Generating…' : 'Generate & play');
    btn.type = 'submit';
    btn.disabled = input.disabled = !!this.generating || this.triviaBusy;
    row.append(input, btn);
    card.append(label, row);
    card.onsubmit = e => {
      e.preventDefault();
      void this.generateTopic(mode, start);
    };
    return card;
  }

  private async generateTopic(mode: ArenaMode, start?: (id?: string) => void): Promise<void> {
    if (this.generating || this.triviaBusy || !this.rtc.joined) return;
    const topic = cleanField(this.topics[mode], 60);
    if (!topic) { this.onToast('Enter a topic first.'); return; }
    const controller = this.generating = new AbortController();
    const { signal } = controller;
    this.render();
    const request = (ticket: string) => fetch('/api/ash/game-pack', {
      method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
      headers: { 'Content-Type': 'application/json', 'X-Room-Ticket': ticket, 'X-Ash-Private': '1' },
      body: JSON.stringify({ mode, topic }),
    });
    let packId: string | undefined;
    let questions: AshQuestion[] | undefined;
    try {
      let response = await request(getActiveRoomTicket());
      if (response.status === 401 && !signal.aborted) {
        const fresh = await this.rtc.renewRoomTicket();
        if (fresh) response = await request(fresh);
      }
      if (response.ok) {
        const data = await response.json();
        if (data.fallback === false) {
          if (mode === 'trivia') {
            const result = validatePack(mode, data.pack);
            if (result?.mode === 'trivia') questions = result.pack;
          } else if (typeof data.packId === 'string' && data.packId) packId = data.packId;
        }
      }
    } catch { /* Network, quota or ticket failure falls back to the local banks. */ }
    if (signal.aborted || this.generating !== controller) return;
    this.generating = null;
    if (!this.rtc.joined || this.openMode !== mode) return;
    this.render();
    if (!packId && !questions) this.onToast('AI unavailable. Using the built-in bank.');
    if (mode === 'trivia') await this.startTriviaMatch({ topic, questions });
    else start?.(packId);
  }

  private render(): void {
    this.body.classList.toggle('pg-body-draw', this.openMode === 'draw' && Boolean(this.drawView));
    if (this.openMode === 'trivia') this.renderTrivia();
    else if (this.openMode === 'impostor') this.renderImpostor();
    else if (this.openMode === 'draw') this.renderDraw();
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 1. FULL-SCREEN TRIVIA ARENA (256+ Built-In + OpenTDB + Workers AI)
  // ══════════════════════════════════════════════════════════════════════════
  private renderTrivia(): void {
    const m = this.triviaMatch;
    this.topTitle.textContent = m ? m.title : 'Trivia Quiz Arena';
    const myPts = m?.scores[this.rtc.myPeerId]?.pts ?? 0;
    this.scorePill.textContent = `${myPts} pts`;
    this.body.replaceChildren();

    if (!m) {
      this.topSub.textContent = `${TRIVIA_BANK.length} Built-In · Live Packs · AI Topic`;
      const card = el('div', 'pg-card');
      card.append(el('span', 'pg-label mono', 'Pick Categories'));

      const catGrid = el('div', 'pg-chip-grid');
      const allBtn = el('button', 'pg-chip', 'Mix All (8)');
      allBtn.type = 'button';
      allBtn.setAttribute('aria-pressed', String(this.triviaCats.has('All')));
      allBtn.onclick = () => {
        synth.tap();
        this.triviaCats.clear();
        this.triviaCats.add('All');
        this.renderTrivia();
      };
      catGrid.appendChild(allBtn);

      for (const cat of TRIVIA_CATEGORIES) {
        const b = el('button', 'pg-chip', cat);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.triviaCats.has(cat)));
        b.onclick = () => {
          synth.tap();
          this.triviaCats.delete('All');
          if (this.triviaCats.has(cat)) this.triviaCats.delete(cat);
          else this.triviaCats.add(cat);
          if (this.triviaCats.size === 0) this.triviaCats.add('All');
          this.renderTrivia();
        };
        catGrid.appendChild(b);
      }
      card.appendChild(catGrid);

      // Rounds
      card.append(el('span', 'pg-label mono', 'Rounds'));
      const roundRow = el('div', 'pg-chip-grid');
      for (const r of [5, 10, 15, 20] as const) {
        const b = el('button', 'pg-chip', `${r} Qs`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.triviaRounds === r));
        b.onclick = () => {
          synth.tap();
          this.triviaRounds = r;
          this.renderTrivia();
        };
        roundRow.appendChild(b);
      }
      card.appendChild(roundRow);

      // Timer & Difficulty
      card.append(el('span', 'pg-label mono', 'Timer & Difficulty'));
      const optsRow = el('div', 'pg-chip-grid');
      for (const t of [10, 15, 20] as const) {
        const b = el('button', 'pg-chip', `${t}s`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.triviaTimerSec === t));
        b.onclick = () => {
          synth.tap();
          this.triviaTimerSec = t;
          this.renderTrivia();
        };
        optsRow.appendChild(b);
      }
      for (const d of ['mixed', 'easy', 'medium', 'hard'] as const) {
        const b = el('button', 'pg-chip', d.toUpperCase());
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.triviaDifficulty === d));
        b.onclick = () => {
          synth.tap();
          this.triviaDifficulty = d;
          this.renderTrivia();
        };
        optsRow.appendChild(b);
      }
      card.appendChild(optsRow);

      // OpenTDB Toggle
      const otdbBtn = el(
        'button',
        'pg-chip',
        this.triviaUseOpenTdb ? 'Open Trivia DB Live: ON' : 'Open Trivia DB Live: OFF (Built-In 256)'
      );
      otdbBtn.type = 'button';
      otdbBtn.setAttribute('aria-pressed', String(this.triviaUseOpenTdb));
      otdbBtn.onclick = () => {
        synth.tap();
        this.triviaUseOpenTdb = !this.triviaUseOpenTdb;
        this.renderTrivia();
      };
      card.appendChild(otdbBtn);

      const startBtn = el(
        'button',
        'pg-primary',
        this.triviaBusy ? 'Preparing Round…' : `Start Trivia Match (${this.triviaRounds} Qs)`
      );
      startBtn.type = 'button';
      startBtn.disabled = this.triviaBusy || !!this.generating;
      startBtn.onclick = () => void this.startTriviaMatch();
      card.appendChild(startBtn);

      this.body.append(this.topicCard('trivia'), card,
        el('p', 'pg-credit', 'External packs powered by Open Trivia DB (CC BY-SA 4.0)'));
      return;
    }

    if (m.phase === 'podium') {
      this.topSub.textContent = 'Final Leaderboard · Top 3 Podium';
      const sorted = Object.values(m.scores).sort((a, b) => b.pts - a.pts);
      const podCard = el('div', 'pg-card');
      podCard.append(el('span', 'pg-label mono', 'Match Complete'));
      podCard.appendChild(this.buildPodiumElement(sorted.map((s) => ({ name: s.name, pts: s.pts }))));
      for (const s of sorted) {
        const line = el('div', 'pg-row-between mono');
        line.append(el('span', '', s.name), el('strong', '', `${s.pts} pts`));
        podCard.appendChild(line);
      }
      const again = el('button', 'pg-primary', 'Play Again (New Questions)');
      again.type = 'button';
      again.onclick = () => {
        synth.tap();
        this.triviaMatch = null;
        this.renderTrivia();
      };
      podCard.appendChild(again);
      this.body.append(podCard, el('p', 'pg-credit', 'External packs powered by Open Trivia DB (CC BY-SA 4.0)'));
      return;
    }

    const q = m.questions[m.qIndex];
    if (!q) return;
    const myAns = m.answered[this.rtc.myPeerId];
    const myStreak = m.scores[this.rtc.myPeerId]?.streak ?? 0;
    this.topSub.textContent = `Q${m.qIndex + 1}/${m.questions.length} · ${q.category}${myStreak >= 2 ? ` · ${Math.min(3, myStreak)}× STREAK` : ''}`;

    const timerBar = el('div', 'pg-timer-bar');
    timerBar.appendChild(el('div', 'pg-timer-fill'));
    const timerRow = el('div', 'pg-row-between mono');
    const secEl = el('strong', '', `${m.timerSec}s`);
    secEl.dataset.liveSec = '1';
    timerRow.append(el('span', 'pg-label', `${q.category} · ${q.difficulty.toUpperCase()}`), secEl);

    const qCard = el('div', 'pg-q-card', q.question);
    const choicesWrap = el('div', 'pg-choices');

    q.choices.forEach((choiceText, idx) => {
      const b = el('button', 'pg-choice-btn');
      b.type = 'button';
      b.append(el('span', '', choiceText));
      if (m.phase === 'reveal') {
        if (idx === q.correct) b.classList.add('is-correct');
        else if (myAns && myAns.choice === idx) b.classList.add('is-wrong');
        const pickers = Object.values(m.answered)
          .filter((a) => a.choice === idx)
          .map((a) => a.name);
        if (pickers.length > 0) {
          b.append(el('small', 'pg-choice-picks', `Picked by: ${pickers.join(', ')}`));
        }
      } else if (myAns) {
        b.setAttribute('aria-pressed', String(myAns.choice === idx));
      }
      b.disabled = m.phase === 'reveal' || Boolean(myAns);
      b.onclick = () => {
        const elapsedMs = Date.now() - m.startedAt;
        const payload = {
          game: 'trivia-v2',
          action: 'answer',
          matchId: m.matchId,
          qIndex: m.qIndex,
          choice: idx,
          elapsedMs,
        };
        this.rtc.sendWs({ type: 'activity:room', payload });
        this.handleTriviaV2Packet(this.rtc.myPeerId, this.rtc.name, payload);
        if (idx === q.correct) {
          synth.lockIn();
          this.rtc.sendWs({
            type: 'scoreboard:score-trivia',
            matchId: m.matchId,
            qIndex: m.qIndex,
            correct: true,
          });
        } else {
          synth.tap();
        }
      };
      choicesWrap.appendChild(b);
    });

    this.body.append(timerRow, timerBar, qCard, choicesWrap);

    if (m.phase === 'reveal') {
      const boardCard = el('div', 'pg-card');
      boardCard.append(el('span', 'pg-label mono', 'Live Standings'));
      const sorted = Object.values(m.scores).sort((a, b) => b.pts - a.pts);
      for (const s of sorted.slice(0, 6)) {
        const line = el('div', 'pg-row-between mono');
        line.append(
          el('span', '', `${s.name}${s.streak >= 2 ? ` (${Math.min(3, s.streak)}×)` : ''}`),
          el('strong', '', `${s.pts} pts`)
        );
        boardCard.appendChild(line);
      }
      if (m.hostPeerId === this.rtc.myPeerId) {
        const nextBtn = el(
          'button',
          'pg-primary',
          m.qIndex + 1 >= m.questions.length ? 'Show Winner Podium' : 'Next Question'
        );
        nextBtn.type = 'button';
        nextBtn.onclick = () => {
          const nextIdx = m.qIndex + 1;
          const payload = {
            game: 'trivia-v2',
            action: nextIdx >= m.questions.length ? 'podium' : 'next',
            matchId: m.matchId,
            qIndex: nextIdx,
          };
          this.rtc.sendWs({ type: 'activity:room', payload });
          this.handleTriviaV2Packet(this.rtc.myPeerId, this.rtc.name, payload);
        };
        boardCard.appendChild(nextBtn);
      }
      this.body.appendChild(boardCard);
    }

    this.body.appendChild(el('p', 'pg-credit', m.credit ?? 'External packs powered by Open Trivia DB (CC BY-SA 4.0)'));
  }

  private async startTriviaMatch(custom?: { topic: string; questions?: AshQuestion[] }): Promise<void> {
    if (this.triviaBusy) return;
    this.triviaBusy = true;
    this.renderTrivia();

    try {
      let picked: TriviaItem[] = [];
      let title = 'Trivia Quiz';
      let credit = 'External packs powered by Open Trivia DB (CC BY-SA 4.0)';

      if (custom?.questions) {
        picked = asTriviaItems(custom.questions);
        title = 'AI Topic · ' + custom.topic;
        credit = 'ASH · Custom Topic';
      } else if (!custom && this.triviaUseOpenTdb) {
        const params = new URLSearchParams({ amount: String(this.triviaRounds) });
        if (this.triviaDifficulty !== 'mixed') params.set('difficulty', this.triviaDifficulty);
        const res = await fetch(`/api/trivia/fetch?${params.toString()}`);
        const data = (await res.json().catch(() => null)) as { questions?: TriviaItem[]; source?: string } | null;
        if (data && Array.isArray(data.questions) && data.questions.length > 0) {
          picked = data.questions;
          title = data.source === 'opentdb' ? 'Live Trivia (OpenTDB)' : 'Mixed Live Trivia';
        }
      }

      if (picked.length === 0) {
        let pool = [...TRIVIA_BANK];
        if (!this.triviaCats.has('All')) {
          pool = pool.filter((q) => this.triviaCats.has(q.category));
        }
        if (this.triviaDifficulty !== 'mixed') {
          const byDiff = pool.filter((q) => q.difficulty === this.triviaDifficulty);
          if (byDiff.length >= this.triviaRounds) pool = byDiff;
        }
        const bag = pickFromShuffleBag(pool, this.usedTriviaIds, custom ? 5 : this.triviaRounds);
        picked = bag.picked;
        this.usedTriviaIds = bag.nextUsed;
        this.rtc.sendWs({ type: 'activity:trivia-used', ids: picked.map((q) => q.id) });
      }

      const matchId = crypto.randomUUID().slice(0, 8);
      const payload = {
        game: 'trivia-v2',
        action: 'start',
        matchId,
        title,
        credit,
        timerSec: this.triviaTimerSec,
        questions: picked,
      };
      this.rtc.sendWs({ type: 'activity:room', payload });
      this.handleTriviaV2Packet(this.rtc.myPeerId, this.rtc.name, payload);
    } finally {
      this.triviaBusy = false;
      if (this.openMode === 'trivia' && !this.minimized) this.renderTrivia();
    }
  }

  private handleTriviaV2Packet(fromPeer: string, fromName: string, p: Record<string, unknown>): void {
    const action = String(p.action ?? '');
    if (action === 'start' && Array.isArray(p.questions) && p.questions.length > 0) {
      if (this.triviaAdvanceTimer !== null) window.clearTimeout(this.triviaAdvanceTimer);
      const tSec = p.timerSec === 10 || p.timerSec === 20 ? p.timerSec : 15;
      this.triviaMatch = {
        matchId: String(p.matchId ?? ''),
        hostPeerId: fromPeer,
        title: String(p.title ?? 'Trivia Quiz'),
        questions: p.questions as TriviaItem[],
        qIndex: 0,
        timerSec: tSec,
        phase: 'question',
        startedAt: Date.now(),
        answered: {},
        scores: { [fromPeer]: { name: fromName, pts: 0, streak: 0 } },
        credit: typeof p.credit === 'string' ? p.credit : undefined,
      };
      this.open('trivia');
      if (fromPeer === this.rtc.myPeerId) this.scheduleTriviaReveal(this.triviaMatch.matchId, 0, tSec);
      return;
    }

    const m = this.triviaMatch;
    if (!m || m.matchId !== String(p.matchId ?? '')) return;

    if (action === 'answer' && m.phase === 'question' && typeof p.choice === 'number') {
      if (p.qIndex !== m.qIndex || m.answered[fromPeer]) return;
      const q = m.questions[m.qIndex];
      if (!q) return;
      const prev = m.scores[fromPeer] ?? { name: fromName, pts: 0, streak: 0 };
      const correct = p.choice === q.correct;
      const nextStreak = correct ? prev.streak + 1 : 0;
      const mult = nextStreak >= 3 ? 3 : nextStreak === 2 ? 2 : 1;
      const totalMs = m.timerSec * 1000;
      const elapsed = Math.max(0, Math.min(totalMs, Number(p.elapsedMs ?? totalMs / 2)));
      const speedBonus = Math.round(((totalMs - elapsed) / totalMs) * 60);
      const pts = correct ? (100 + speedBonus) * mult : 0;
      m.answered[fromPeer] = { choice: p.choice, pts, name: fromName };
      m.scores[fromPeer] = { name: fromName, pts: prev.pts + pts, streak: nextStreak };

      const totalPeers = 1 + this.rtc.members.size;
      if (m.hostPeerId === this.rtc.myPeerId && Object.keys(m.answered).length >= totalPeers) {
        const rev = { game: 'trivia-v2', action: 'reveal', matchId: m.matchId };
        this.rtc.sendWs({ type: 'activity:room', payload: rev });
        this.handleTriviaV2Packet(this.rtc.myPeerId, this.rtc.name, rev);
      } else if (this.openMode === 'trivia' && !this.minimized) {
        this.renderTrivia();
      }
      return;
    }

    if (fromPeer !== m.hostPeerId) return;
    if (action === 'reveal') {
      if (this.triviaAdvanceTimer !== null) window.clearTimeout(this.triviaAdvanceTimer);
      m.phase = 'reveal';
      if (this.openMode === 'trivia' && !this.minimized) this.renderTrivia();
      return;
    }

    if (action === 'next' && p.qIndex === m.qIndex + 1 && p.qIndex < m.questions.length) {
      if (this.triviaAdvanceTimer !== null) window.clearTimeout(this.triviaAdvanceTimer);
      m.qIndex = p.qIndex;
      m.phase = 'question';
      m.startedAt = Date.now();
      m.answered = {};
      if (m.hostPeerId === this.rtc.myPeerId) this.scheduleTriviaReveal(m.matchId, m.qIndex, m.timerSec);
      if (this.openMode === 'trivia' && !this.minimized) this.renderTrivia();
      return;
    }

    if (action === 'podium') {
      if (this.triviaAdvanceTimer !== null) window.clearTimeout(this.triviaAdvanceTimer);
      m.phase = 'podium';
      if (this.openMode === 'trivia' && !this.minimized) this.renderTrivia();
    }
  }

  private scheduleTriviaReveal(matchId: string, qIndex: number, sec: number): void {
    this.triviaAdvanceTimer = window.setTimeout(() => {
      const m = this.triviaMatch;
      if (!m || m.matchId !== matchId || m.qIndex !== qIndex || m.phase !== 'question') return;
      const rev = { game: 'trivia-v2', action: 'reveal', matchId };
      this.rtc.sendWs({ type: 'activity:room', payload: rev });
      this.handleTriviaV2Packet(this.rtc.myPeerId, this.rtc.name, rev);
    }, sec * 1000);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 2. FULL-SCREEN IMPOSTOR ARENA (260 Pairs, 10 Packs, Hold-to-Peek, Last-Chance)
  // ══════════════════════════════════════════════════════════════════════════
  private renderImpostor(): void {
    const v = this.impostorView;
    this.topTitle.textContent = v ? `Impostor · ${v.category}` : 'Impostor (Word Spy)';
    this.scorePill.textContent = v ? `${v.scores[this.rtc.myPeerId] ?? 0} pts` : '260 pairs';
    this.body.replaceChildren();

    if (!v) {
      this.topSub.textContent = '10 Packs · Private Roles · Press-and-Hold Reveal';
      const card = el('div', 'pg-card');
      card.append(el('span', 'pg-label mono', 'Word Packs (Select 1 or Mix All)'));
      const packGrid = el('div', 'pg-chip-grid');
      const mixBtn = el('button', 'pg-chip', 'All Mixed (10)');
      mixBtn.type = 'button';
      mixBtn.setAttribute('aria-pressed', String(this.impSelectedPacks.size === 0));
      mixBtn.onclick = () => {
        synth.tap();
        this.impSelectedPacks.clear();
        this.renderImpostor();
      };
      packGrid.appendChild(mixBtn);
      for (const pack of IMPOSTOR_PACKS) {
        const b = el('button', 'pg-chip', pack);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.impSelectedPacks.has(pack)));
        b.onclick = () => {
          synth.tap();
          if (this.impSelectedPacks.has(pack)) this.impSelectedPacks.delete(pack);
          else this.impSelectedPacks.add(pack);
          this.renderImpostor();
        };
        packGrid.appendChild(b);
      }
      card.appendChild(packGrid);

      card.append(el('span', 'pg-label mono', 'Impostor Help Mode'));
      const helpRow = el('div', 'pg-chip-grid');
      for (const [id, lbl] of [
        ['decoy', 'Related Decoy Word'],
        ['category', 'Category Hint Only'],
        ['blank', 'Hardcore Blank'],
      ] as Array<[ImpostorHelpMode, string]>) {
        const b = el('button', 'pg-chip', lbl);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.impHelpMode === id));
        b.onclick = () => {
          synth.tap();
          this.impHelpMode = id;
          this.renderImpostor();
        };
        helpRow.appendChild(b);
      }
      card.appendChild(helpRow);

      card.append(el('span', 'pg-label mono', 'Count · Timer · Rounds'));
      const opts = el('div', 'pg-chip-grid');
      for (const c of [1, 2] as const) {
        const b = el('button', 'pg-chip', c === 2 ? '2 Impostors (5+)' : '1 Impostor');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.impCount === c));
        b.onclick = () => {
          synth.tap();
          this.impCount = c;
          this.renderImpostor();
        };
        opts.appendChild(b);
      }
      for (const s of [60, 90, 120] as const) {
        const b = el('button', 'pg-chip', `${s}s`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.impDiscussionSec === s));
        b.onclick = () => {
          synth.tap();
          this.impDiscussionSec = s;
          this.renderImpostor();
        };
        opts.appendChild(b);
      }
      for (const r of [1, 3, 5] as const) {
        const b = el('button', 'pg-chip', `${r} Rd${r > 1 ? 's' : ''}`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.impTotalRounds === r));
        b.onclick = () => {
          synth.tap();
          this.impTotalRounds = r;
          this.renderImpostor();
        };
        opts.appendChild(b);
      }
      card.appendChild(opts);

      const startBtn = el('button', 'pg-primary', 'Deal Secret Roles');
      startBtn.type = 'button';
      startBtn.disabled = !!this.generating;
      const start = (packId?: string) => {
        synth.tap();
        this.rtc.sendWs({
          packId,
          type: 'activity:impostor',
          action: 'start',
          categories: [...this.impSelectedPacks],
          helpMode: this.impHelpMode,
          impostorCount: this.impCount,
          discussionSec: this.impDiscussionSec,
          totalRounds: this.impTotalRounds,
          startPhase: 'reveal-role',
        });
      };
      startBtn.onclick = () => start();
      card.appendChild(startBtn);
      this.body.append(this.topicCard('impostor', start), card);
      return;
    }

    this.topSub.textContent = `Round ${v.roundNumber}/${v.totalRounds} · ${v.status.toUpperCase()}`;

    // Press-and-Hold Secret Role Card (available during reveal-role / clue / voting)
    if (v.status !== 'revealed') {
      const holdCard = el('div', `pg-hold-card${v.yourRole === 'impostor' ? ' is-impostor' : ''}${this.isPeekingRole ? ' is-peeking' : ''}`);
      holdCard.setAttribute('role', 'button');
      holdCard.setAttribute('aria-label', 'Press and hold to peek at your secret role');

      const showSecret = () => {
        this.isPeekingRole = true;
        holdCard.classList.add('is-peeking');
        holdCard.replaceChildren();
        if (v.yourRole === 'impostor') {
          holdCard.append(el('span', 'pg-label', 'YOUR SECRET ROLE'));
          holdCard.append(el('strong', '', 'YOU ARE THE IMPOSTOR'));
          if (v.decoyWord) {
            holdCard.append(el('div', 'mono', `Your decoy word: ${v.decoyWord}`));
          } else if (v.subtleHint) {
            holdCard.append(el('div', 'mono', `Hint: ${v.subtleHint}`));
          } else {
            holdCard.append(el('div', 'mono', 'Hardcore Blank — listen carefully!'));
          }
        } else {
          holdCard.append(el('span', 'pg-label', `CREW · ${v.category.toUpperCase()}`));
          holdCard.append(el('strong', '', v.secretWord ?? ''));
          holdCard.append(el('small', '', 'Keep this hidden from the Impostor!'));
        }
      };
      const hideSecret = () => {
        this.isPeekingRole = false;
        holdCard.classList.remove('is-peeking');
        holdCard.replaceChildren(
          el('span', 'pg-label mono', 'PRIVACY SHIELD'),
          el('strong', '', 'Press & Hold to Peek Role'),
          el('small', '', 'Release to hide so nobody nearby can see.')
        );
      };

      hideSecret();
      holdCard.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        holdCard.setPointerCapture?.(e.pointerId);
        showSecret();
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
        holdCard.addEventListener(ev, hideSecret);
      });
      this.body.appendChild(holdCard);
    }

    if (v.status === 'reveal-role') {
      const startClues = el('button', 'pg-primary', 'Everyone Peeked → Start Clue Turns');
      startClues.type = 'button';
      startClues.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'begin-clues' });
      this.body.appendChild(startClues);
      return;
    }

    if (v.status === 'clue') {
      const tRow = el('div', 'pg-row-between mono');
      const secEl = el('strong', '', `${v.discussionSec}s`);
      secEl.dataset.liveSec = '1';
      tRow.append(el('span', 'pg-label', 'Discussion Timer'), secEl);
      const tBar = el('div', 'pg-timer-bar');
      tBar.appendChild(el('div', 'pg-timer-fill'));
      this.body.append(tRow, tBar);

      const turnStrip = el('div', 'pg-turn-strip');
      v.turnOrder.forEach((pid, idx) => {
        const pl = v.players.find((p) => p.peerId === pid);
        const pill = el('span', `pg-turn-pill${idx === v.turnIndex ? ' is-now' : ''}`, idx === v.turnIndex ? `▶ ${pl?.name ?? 'Peer'}` : (pl?.name ?? 'Peer'));
        turnStrip.appendChild(pill);
      });
      this.body.appendChild(turnStrip);

      const form = el('div', 'pg-row');
      const inp = el('input', 'pg-input');
      inp.placeholder = 'Optional 1-word text clue…';
      inp.maxLength = 32;
      const sendBtn = el('button', 'pg-secondary', 'Send Clue');
      sendBtn.type = 'button';
      sendBtn.onclick = () => {
        if (!inp.value.trim()) return;
        this.rtc.sendWs({ type: 'activity:impostor', action: 'clue', text: inp.value.trim() });
        inp.value = '';
      };
      const nextBtn = el('button', 'pg-secondary', 'Next Turn');
      nextBtn.type = 'button';
      nextBtn.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'advance-turn' });
      form.append(inp, sendBtn, nextBtn);
      this.body.appendChild(form);

      const voteBtn = el('button', 'pg-primary', 'Start Anonymous Vote');
      voteBtn.type = 'button';
      voteBtn.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'start-vote' });
      this.body.appendChild(voteBtn);
    }

    if (v.status === 'last-chance') {
      const lcCard = el('div', 'pg-card');
      const secEl = el('strong', 'mono', '15s');
      secEl.dataset.liveSec = '1';
      const head = el('div', 'pg-row-between');
      head.append(el('span', 'pg-label', 'Impostor Caught! Last-Chance Guess'), secEl);
      lcCard.appendChild(head);
      if (v.yourRole === 'impostor') {
        lcCard.append(el('p', '', 'Guess the Crew’s secret word within 15s to steal +80 bonus pts!'));
        const row = el('div', 'pg-row');
        const inp = el('input', 'pg-input');
        inp.placeholder = 'Type the secret word…';
        inp.maxLength = 48;
        const submit = el('button', 'pg-primary', 'Steal Points');
        submit.type = 'button';
        submit.onclick = () => {
          this.rtc.sendWs({ type: 'activity:impostor', action: 'last-chance-guess', guess: inp.value.trim() });
        };
        row.append(inp, submit);
        lcCard.appendChild(row);
      } else {
        lcCard.append(el('p', '', 'Waiting for the caught Impostor to make one final word guess…'));
      }
      this.body.appendChild(lcCard);
    }

    if (v.status === 'revealed') {
      const revCard = el('div', 'pg-card');
      const culprits = v.players
        .filter((p) => v.impostorPeerIds.includes(p.peerId) || p.peerId === v.impostorPeerId)
        .map((p) => p.name)
        .join(', ');
      revCard.append(
        el('span', 'pg-label mono', 'Dramatic Reveal'),
        el('strong', '', `Impostor: ${culprits || 'Unknown'} · Secret Word: ${v.secretWord ?? ''}`),
        el(
          'small',
          'mono',
          v.lastChanceHit === true
            ? `Impostor stole bonus points by guessing "${v.lastChanceGuess ?? ''}"!`
            : v.caughtCorrectly === true
              ? 'Crew caught the Impostor!'
              : 'Impostor survived the vote!'
        )
      );
      const ranked = v.players
        .map((p) => ({ name: p.name, pts: v.scores[p.peerId] ?? 0 }))
        .sort((a, b) => b.pts - a.pts);
      for (const r of ranked) {
        const line = el('div', 'pg-row-between mono');
        line.append(el('span', '', r.name), el('strong', '', `${r.pts} pts`));
        revCard.appendChild(line);
      }
      const btnRow = el('div', 'pg-row');
      if (v.roundNumber < v.totalRounds) {
        const nextRd = el('button', 'pg-primary', `Next Round (${v.roundNumber + 1}/${v.totalRounds})`);
        nextRd.type = 'button';
        nextRd.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'next-round' });
        btnRow.appendChild(nextRd);
      }
      const newMatch = el('button', 'pg-secondary', 'New Lobby');
      newMatch.type = 'button';
      newMatch.onclick = () => {
        this.impostorView = null;
        this.renderImpostor();
      };
      btnRow.appendChild(newMatch);
      revCard.appendChild(btnRow);
      this.body.appendChild(revCard);
    }

    // Player Clues & Voting Grid
    const pGrid = el('div', 'pg-player-grid');
    for (const pl of v.players) {
      const pc = el('div', `pg-player-card${v.status === 'clue' && v.turnOrder[v.turnIndex] === pl.peerId ? ' is-active' : ''}`);
      pc.append(
        el('strong', '', pl.name),
        el('small', '', v.clues[pl.peerId] ? `Clue: "${v.clues[pl.peerId]}"` : 'No clue yet')
      );
      const votesFor = Object.values(v.votes).filter((t) => t === pl.peerId).length;
      if (votesFor > 0) pc.append(el('small', 'mono', `${votesFor} vote${votesFor === 1 ? '' : 's'}`));
      if (v.status === 'voting' && pl.peerId !== this.rtc.myPeerId) {
        const vb = el('button', 'pg-secondary', v.votes[this.rtc.myPeerId] === pl.peerId ? 'Voted ✓' : 'Vote Suspect');
        vb.type = 'button';
        vb.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'vote', targetPeerId: pl.peerId });
        pc.appendChild(vb);
      }
      pGrid.appendChild(pc);
    }
    this.body.appendChild(pGrid);
  }

  // ══════════════════════════════════════════════════════════════════════════
  // 3. FULL-SCREEN DRAW & GUESS ARENA (314 Words, Normalized [0..1] Canvas)
  // ══════════════════════════════════════════════════════════════════════════
  private renderDraw(): void {
    const dv = this.drawView;
    this.topTitle.textContent = dv ? `Draw & Guess · Rd ${dv.roundNumber}/${dv.totalRounds}` : 'Draw & Guess';
    this.scorePill.textContent = dv ? `${dv.scores[this.rtc.myPeerId] ?? 0} pts` : '314 words';
    this.body.replaceChildren();

    if (!dv) {
      this.topSub.textContent = '314 Words · Normalized Mobile Canvas · Zero Repeats';
      const card = el('div', 'pg-card');
      card.append(el('span', 'pg-label mono', 'Rounds'));
      const rRow = el('div', 'pg-chip-grid');
      for (const r of [2, 3, 5] as const) {
        const b = el('button', 'pg-chip', `${r} Rounds`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.drawRounds === r));
        b.onclick = () => {
          synth.tap();
          this.drawRounds = r;
          this.renderDraw();
        };
        rRow.appendChild(b);
      }
      card.appendChild(rRow);

      card.append(el('span', 'pg-label mono', 'Turn Time'));
      const tRow = el('div', 'pg-chip-grid');
      for (const s of [60, 80, 100] as const) {
        const b = el('button', 'pg-chip', `${s}s`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(this.drawTurnSec === s));
        b.onclick = () => {
          synth.tap();
          this.drawTurnSec = s;
          this.renderDraw();
        };
        tRow.appendChild(b);
      }
      card.appendChild(tRow);

      const startBtn = el('button', 'pg-primary', 'Start Draw & Guess Match');
      startBtn.type = 'button';
      startBtn.disabled = !!this.generating;
      const start = (packId?: string) => {
        synth.tap();
        this.rtc.sendWs({
          packId,
          type: 'activity:drawguess',
          action: 'start-match',
          totalRounds: this.drawRounds,
          turnSec: this.drawTurnSec,
        });
      };
      startBtn.onclick = () => start();
      card.appendChild(startBtn);
      this.body.append(this.topicCard('draw', start), card);
      return;
    }

    if (dv.status === 'podium') {
      this.topSub.textContent = 'Match Complete · Winner Podium';
      const sorted = Object.entries(dv.scores)
        .map(([pid, pts]) => ({
          name: pid === this.rtc.myPeerId ? this.rtc.name : (this.rtc.members.get(pid)?.name ?? 'Peer'),
          pts,
        }))
        .sort((a, b) => b.pts - a.pts);
      const pod = el('div', 'pg-card');
      pod.append(el('span', 'pg-label mono', 'Draw & Guess Winners'));
      pod.appendChild(this.buildPodiumElement(sorted));
      const again = el('button', 'pg-primary', 'Play Again (New Words)');
      again.type = 'button';
      again.onclick = () => {
        this.drawView = null;
        this.renderDraw();
      };
      pod.appendChild(again);
      this.body.appendChild(pod);
      return;
    }

    const isDrawer = dv.drawerPeerId === this.rtc.myPeerId;
    const remSec = Math.max(0, Math.ceil((dv.endsAt - Date.now()) / 1000));
    this.topSub.textContent = isDrawer ? 'Your turn to draw!' : `${dv.drawerName} is drawing`;

    // Compact 44px Word & Timer Strip
    const strip = el('div', 'dg-word-strip mono');
    const secEl = el('strong', '', dv.status === 'picking' ? 'Pick!' : `${remSec}s`);
    secEl.dataset.liveSec = '1';
    const wordEl = el('span', 'dg-mask', isDrawer || dv.status === 'ended' ? (dv.secretWord ?? dv.maskedWord) : dv.maskedWord);
    wordEl.dataset.dgMask = '1';
    strip.append(secEl, wordEl);
    if (isDrawer && dv.status === 'active') {
      const doneBtn = el('button', 'pg-top-btn', 'End');
      doneBtn.type = 'button';
      doneBtn.onclick = () => this.rtc.sendWs({ type: 'activity:drawguess', action: 'end' });
      strip.appendChild(doneBtn);
    }
    this.body.appendChild(strip);

    // Canvas Wrap
    const wrap = el('div', `dg-canvas-wrap${isDrawer ? '' : ' is-guesser'}`);
    const canvas = el('canvas', 'dg-canvas');
    canvas.dataset.interactive = 'true';
    wrap.appendChild(canvas);
    this.dgCanvas = canvas;

    if (dv.status === 'picking') {
      const ov = el('div', 'dg-picker-overlay');
      if (isDrawer) {
        const pickSec = el('strong', 'mono', '10s');
        pickSec.dataset.pickSec = '1';
        ov.append(el('span', 'pg-label mono', 'Pick Your Word'), pickSec);
        const pg = el('div', 'dg-picker-grid');
        for (const ch of dv.choices) {
          const b = el('button', 'dg-pick-btn');
          b.type = 'button';
          b.append(
            el('strong', '', ch.word),
            el('small', 'mono', `${ch.difficulty.toUpperCase()} · +${ch.points} pts`)
          );
          b.onclick = () => {
            synth.tap();
            this.rtc.sendWs({ type: 'activity:drawguess', action: 'pick-word', wordId: ch.id });
          };
          pg.appendChild(b);
        }
        ov.appendChild(pg);
      } else {
        ov.append(el('strong', '', `${dv.drawerName} is choosing a word…`));
      }
      wrap.appendChild(ov);
    } else if (dv.status === 'ended') {
      const ov = el('div', 'dg-picker-overlay');
      ov.append(
        el('span', 'pg-label mono', 'Turn Over'),
        el('strong', '', `Word was: ${dv.secretWord ?? ''}`),
        el('small', 'mono', dv.solvedBy.map((s) => `${s.name} +${s.points}`).join(' · ') || 'No one guessed it')
      );
      const nextBtn = el('button', 'pg-primary', 'Next Turn');
      nextBtn.type = 'button';
      nextBtn.onclick = () => this.rtc.sendWs({ type: 'activity:drawguess', action: 'next-turn' });
      ov.appendChild(nextBtn);
      wrap.appendChild(ov);
    }

    this.body.appendChild(wrap);
    this.setupCanvasSizingAndPointers(canvas, isDrawer && dv.status === 'active');

    if (isDrawer) {
      this.body.appendChild(this.buildDrawerToolbar());
    } else {
      const alreadySolved = dv.solvedBy.some((s) => s.peerId === this.rtc.myPeerId);
      const gPane = el('div', 'dg-guess-pane');
      const gLog = el('div', 'dg-guess-log');
      gLog.id = 'dgGuessLog';
      gPane.appendChild(gLog);
      const form = el('form', 'dg-guess-form');
      const inp = el('input', 'dg-guess-input');
      inp.type = 'text';
      inp.maxLength = 64;
      inp.placeholder = alreadySolved ? 'You guessed it! 🎉' : 'Type your guess here…';
      inp.disabled = alreadySolved || dv.status !== 'active';
      const sendBtn = el('button', 'pg-primary', 'Guess');
      sendBtn.type = 'submit';
      sendBtn.disabled = alreadySolved || dv.status !== 'active';
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const text = inp.value.trim();
        if (!text || Date.now() - this.dgLastGuessAt < 400) return;
        this.dgLastGuessAt = Date.now();
        this.rtc.sendWs({ type: 'room-chat', id: `${this.rtc.myPeerId}.${crypto.randomUUID().slice(0, 8)}`, text });
        inp.value = '';
      });
      form.append(inp, sendBtn);
      gPane.appendChild(form);
      this.body.appendChild(gPane);
      this.renderGuessLog();
    }
  }

  private renderGuessLog(): void {
    const log = document.getElementById('dgGuessLog');
    if (!log) return;
    log.replaceChildren(
      ...this.drawGuesses.map((g) => {
        const line = el('div', `dg-guess-line${g.kind === 'hit' ? ' is-hit' : g.kind === 'close' ? ' is-close' : ''}`, g.text);
        return line;
      })
    );
    log.scrollTop = log.scrollHeight;
  }

  private buildDrawerToolbar(): HTMLElement {
    const bar = el('div', 'dg-toolbar');
    const swatches = el('div', 'dg-swatch-row');
    for (const hex of DRAW_COLORS) {
      const b = el('button', 'dg-swatch');
      b.type = 'button';
      b.style.background = hex;
      b.setAttribute('aria-label', `Color ${hex}`);
      b.setAttribute('aria-pressed', String(this.drawTool !== 'eraser' && this.drawColor === hex));
      b.onclick = () => {
        synth.tap();
        this.drawColor = hex;
        if (this.drawTool === 'eraser') this.drawTool = 'brush';
        this.refreshToolbarState(bar);
      };
      swatches.appendChild(b);
    }

    const row2 = el('div', 'dg-tool-row');
    for (const sz of ['S', 'M', 'L'] as const) {
      const b = el('button', 'dg-tool-btn', sz);
      b.type = 'button';
      b.dataset.dgBrush = sz;
      b.setAttribute('aria-pressed', String(this.drawTool === 'brush' && this.drawBrushSize === sz));
      b.onclick = () => {
        this.drawBrushSize = sz;
        this.drawTool = 'brush';
        this.refreshToolbarState(bar);
      };
      row2.appendChild(b);
    }
    const eraser = el('button', 'dg-tool-btn', 'Erase');
    eraser.type = 'button';
    eraser.dataset.dgTool = 'eraser';
    eraser.setAttribute('aria-pressed', String(this.drawTool === 'eraser'));
    eraser.onclick = () => {
      this.drawTool = 'eraser';
      this.refreshToolbarState(bar);
    };
    const fill = el('button', 'dg-tool-btn', 'Fill');
    fill.type = 'button';
    fill.dataset.dgTool = 'fill';
    fill.setAttribute('aria-pressed', String(this.drawTool === 'fill'));
    fill.onclick = () => {
      this.drawTool = 'fill';
      this.refreshToolbarState(bar);
    };
    const undo = el('button', 'dg-tool-btn', 'Undo');
    undo.type = 'button';
    undo.onclick = () => {
      synth.tap();
      this.rtc.sendWs({ type: 'activity:drawguess', action: 'undo' });
    };
    const clear = el('button', 'dg-tool-btn', 'Clear');
    clear.type = 'button';
    clear.onclick = () => {
      synth.tap();
      this.rtc.sendWs({ type: 'activity:drawguess', action: 'clear' });
    };
    row2.append(eraser, fill, undo, clear);

    bar.append(swatches, row2);
    return bar;
  }

  private refreshToolbarState(bar: HTMLElement): void {
    bar.querySelectorAll<HTMLButtonElement>('.dg-swatch').forEach((btn, i) => {
      btn.setAttribute('aria-pressed', String(this.drawTool !== 'eraser' && this.drawColor === DRAW_COLORS[i]));
    });
    bar.querySelectorAll<HTMLButtonElement>('[data-dg-brush]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(this.drawTool === 'brush' && this.drawBrushSize === btn.dataset.dgBrush));
    });
    bar.querySelectorAll<HTMLButtonElement>('[data-dg-tool]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(this.drawTool === btn.dataset.dgTool));
    });
  }

  private setupCanvasSizingAndPointers(canvas: HTMLCanvasElement, canDraw: boolean): void {
    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(rect.width * dpr);
      const targetH = Math.round(rect.height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      this.redrawDrawCanvas();
    };
    requestAnimationFrame(syncSize);

    if (!canDraw) return;

    const getNorm = (e: PointerEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect();
      return [
        clampNorm((e.clientX - rect.left) / Math.max(1, rect.width)),
        clampNorm((e.clientY - rect.top) / Math.max(1, rect.height)),
      ];
    };
    const brushWidth = () =>
      this.drawBrushSize === 'S' ? 0.008 : this.drawBrushSize === 'L' ? 0.03 : 0.016;

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.dgPointerId !== null) return;
      const [x, y] = getNorm(e);

      if (this.drawTool === 'fill') {
        const op: NormalizedFill = {
          id: crypto.randomUUID().slice(0, 12),
          peerId: this.rtc.myPeerId,
          kind: 'fill',
          color: this.drawColor,
          x,
          y,
        };
        this.drawOps.push(op);
        this.renderSingleDrawOp(op);
        this.rtc.sendWs({ type: 'activity:drawguess', action: 'op', op });
        return;
      }

      canvas.setPointerCapture?.(e.pointerId);
      this.dgPointerId = e.pointerId;
      this.dgActiveStroke = {
        id: crypto.randomUUID().slice(0, 12),
        peerId: this.rtc.myPeerId,
        kind: 'stroke',
        color: this.drawColor,
        width: this.drawTool === 'eraser' ? brushWidth() * 2 : brushWidth(),
        eraser: this.drawTool === 'eraser',
        points: [[x, y]],
      };
      this.renderSingleDrawOp(this.dgActiveStroke);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.dgPointerId !== e.pointerId || !this.dgActiveStroke) return;
      e.preventDefault();
      const [x, y] = getNorm(e);
      const pts = this.dgActiveStroke.points;
      const last = pts[pts.length - 1];
      if (last && Math.hypot(x - last[0], y - last[1]) < 0.003) return;
      pts.push([x, y]);
      if (pts.length >= 64) {
        this.commitActiveStroke();
        this.dgActiveStroke = {
          ...this.dgActiveStroke!,
          id: crypto.randomUUID().slice(0, 12),
          points: [[x, y]],
        };
      }
      this.redrawDrawCanvas();
      if (this.dgActiveStroke) this.renderSingleDrawOp(this.dgActiveStroke);
    });

    const endStroke = (e: PointerEvent) => {
      if (this.dgPointerId !== e.pointerId) return;
      this.commitActiveStroke();
      this.dgPointerId = null;
      this.dgActiveStroke = null;
    };
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);
  }

  private commitActiveStroke(): void {
    if (!this.dgActiveStroke || this.dgActiveStroke.points.length === 0) return;
    const finalized: NormalizedStroke = {
      ...this.dgActiveStroke,
      points: [...this.dgActiveStroke.points],
    };
    this.drawOps.push(finalized);
    this.rtc.sendWs({ type: 'activity:drawguess', action: 'op', op: finalized });
  }

  private redrawDrawCanvas(): void {
    const canvas = this.dgCanvas;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0A1017';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (const op of this.drawOps) {
      this.paintOp(ctx, canvas.width, canvas.height, op);
    }
  }

  private renderSingleDrawOp(op: DrawOp): void {
    const canvas = this.dgCanvas;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    this.paintOp(ctx, canvas.width, canvas.height, op);
  }

  private paintOp(ctx: CanvasRenderingContext2D, w: number, h: number, op: DrawOp): void {
    if (op.kind === 'fill') {
      floodFillCanvas(ctx, w, h, op.x * w, op.y * h, op.color);
      return;
    }
    const pts = op.points;
    if (pts.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = op.eraser ? '#0A1017' : op.color;
    ctx.lineWidth = Math.max(2, op.width * Math.min(w, h));
    ctx.beginPath();
    if (pts.length === 1) {
      ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
      ctx.lineTo(pts[0][0] * w + 0.5, pts[0][1] * h + 0.5);
    } else {
      ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = ((pts[i][0] + pts[i + 1][0]) * 0.5) * w;
        const my = ((pts[i][1] + pts[i + 1][1]) * 0.5) * h;
        ctx.quadraticCurveTo(pts[i][0] * w, pts[i][1] * h, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last[0] * w, last[1] * h);
    }
    ctx.stroke();
    ctx.restore();
  }

  private buildPodiumElement(sorted: Array<{ name: string; pts: number }>): HTMLElement {
    const pod = el('div', 'pg-podium');
    const order = [
      { idx: 1, cls: 'is-2', label: '#2' },
      { idx: 0, cls: 'is-1', label: '#1' },
      { idx: 2, cls: 'is-3', label: '#3' },
    ];
    for (const slot of order) {
      const entry = sorted[slot.idx];
      const box = el('div', `pg-pod-slot ${slot.cls}`);
      box.append(
        el('span', 'pg-label mono', slot.label),
        el('strong', '', entry ? entry.name : '—'),
        el('small', 'mono', entry ? `${entry.pts} pts` : '0 pts')
      );
      pod.appendChild(box);
    }
    return pod;
  }
}
