import type {
  DrawGuessClientView,
  ImpostorClientView,
} from '../../worker/room-protocol';
import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import { getStudioModules, subscribeStudioModules } from './modules';

export type ActivityHubTab = 'draw' | 'impostor' | 'trivia' | 'wheel' | 'polls';

export interface TriviaQuestion {
  id: string;
  cat: 'Pop Culture' | 'Tech & Science' | 'World Facts' | 'Goethe A1/A2';
  q: string;
  choices: [string, string, string, string];
  correct: number;
}

const TRIVIA_BANK: readonly TriviaQuestion[] = [
  { id: 't1', cat: 'Pop Culture', q: 'Which sound effect is famous for dramatic zoom-ins with an 808 bass drop?', choices: ['Airhorn', 'Vine Boom', 'Crickets', 'Rimshot'], correct: 1 },
  { id: 't2', cat: 'Pop Culture', q: 'What city does "Lofi Girl" study overlooking?', choices: ['Tokyo', 'Paris', 'Lyon', 'Berlin'], correct: 2 },
  { id: 't3', cat: 'Pop Culture', q: 'Which arcade game features "GET OUT" style speedrun chaos and screaming?', choices: ['Tetris', 'Goat Simulator', 'Pac-Man', 'Minesweeper'], correct: 1 },
  { id: 't4', cat: 'Tech & Science', q: 'What does HTTP status 429 mean?', choices: ['Not Found', 'Too Many Requests', 'Bad Gateway', 'Upgrade Required'], correct: 1 },
  { id: 't5', cat: 'Tech & Science', q: 'In WebRTC, what does ICE stand for?', choices: ['Internet Connection Engine', 'Interactive Connectivity Establishment', 'Internal Codec Encryption', 'Instant Call Endpoint'], correct: 1 },
  { id: 't6', cat: 'Tech & Science', q: 'How many bits are in 1 byte?', choices: ['4', '8', '16', '32'], correct: 1 },
  { id: 't7', cat: 'World Facts', q: 'Which country has the most natural lakes?', choices: ['Finland', 'Canada', 'India', 'Norway'], correct: 1 },
  { id: 't8', cat: 'World Facts', q: 'What is the capital city of Germany?', choices: ['Munich', 'Frankfurt', 'Berlin', 'Hamburg'], correct: 2 },
  { id: 't9', cat: 'World Facts', q: 'Which ocean is the deepest on Earth?', choices: ['Atlantic', 'Indian', 'Pacific', 'Arctic'], correct: 2 },
  { id: 't10', cat: 'Goethe A1/A2', q: 'Which article goes with "Bahnhof" (train station)?', choices: ['der Bahnhof', 'die Bahnhof', 'das Bahnhof', 'den Bahnhof'], correct: 0 },
  { id: 't11', cat: 'Goethe A1/A2', q: 'How do you say "Excuse me / Sorry" politely in German?', choices: ['Guten Abend', 'Entschuldigung', 'Auf Wiedersehen', 'Gern geschehen'], correct: 1 },
  { id: 't12', cat: 'Goethe A1/A2', q: 'What does "die Fahrkarte" mean?', choices: ['Traffic light', 'Travel ticket', 'Suitcase', 'Platform'], correct: 1 },
  { id: 't13', cat: 'Goethe A1/A2', q: 'Which article is always used for nouns ending in "-ung" (e.g. Wohnung)?', choices: ['der', 'die', 'das', 'dem'], correct: 1 },
  { id: 't14', cat: 'Goethe A1/A2', q: 'Translate: "Ich hätte gern einen Kaffee."', choices: ['I dislike coffee.', 'Where is the coffee?', 'I would like a coffee.', 'Coffee is expensive.'], correct: 2 },
  { id: 't15', cat: 'Tech & Science', q: 'Which planet has the most confirmed moons in our solar system?', choices: ['Jupiter', 'Saturn', 'Uranus', 'Neptune'], correct: 1 },
];

const HOT_TAKE_PRESETS: ReadonlyArray<{ q: string; opts: [string, string] }> = [
  { q: 'Pineapple belongs on pizza — final verdict?', opts: ['Strongly Agree 🍍', 'Hard Disagree ❌'] },
  { q: 'Late night 1 AM focus beats waking up at 5 AM.', opts: ['Night Owl 🌙', 'Early Bird ☀️'] },
  { q: 'Dark Obsidian UI is non-negotiable for late-night calls.', opts: ['Dark Only 🖤', 'Light Mode Too'] },
  { q: 'Learning German articles der/die/das is hardest in A1.', opts: ['Yes, tough!', 'Vocabulary is harder'] },
];

export interface WheelPayload {
  game: 'wheel';
  roundId: string;
  slices: string[];
  winnerIdx: number;
  rotations: number;
}

export interface TriviaPayload {
  game: 'trivia';
  action: 'start' | 'answer' | 'next';
  matchId: string;
  category: string;
  questions?: TriviaQuestion[];
  qIndex?: number;
  choice?: number;
  elapsedMs?: number;
}

export interface RoomPollPayload {
  game: 'poll';
  id: string;
  question: string;
  options: string[];
  anonymous: boolean;
  revision: number;
  // Non-anonymous stores peerId->choice; anonymous stores counts per option + voter IDs separately when host owns
  counts?: number[];
  votes?: Array<[string, number]>;
}

/**
 * Multiplayer Break Room & Party Hub:
 * Draw & Guess, Impostor (Word Spy), Speed Trivia, Spin the Wheel, Anonymous Polls & Hot Takes.
 */
export class ActivitiesHubController {
  private rtc: RoomRtcEngine;
  private chatLog: HTMLElement;
  private onOpenBoard: (banner?: string) => void;
  private onToast: (msg: string) => void;
  private onLaunchArena?: (mode: 'trivia' | 'impostor' | 'draw') => void;

  private dialog = document.getElementById('activitiesDialog') as HTMLDialogElement;
  private errEl = document.getElementById('activityError')!;

  drawGuess: DrawGuessClientView | null = null;
  impostor: ImpostorClientView | null = null;
  private wheelSlices: string[] = getStudioModules().german
    ? ['Play 3D Chess', 'German Drill', 'Watch Party', 'Meme War', 'Wildcard']
    : ['Play 3D Chess', 'Spin Challenge', 'Watch Party', 'Meme War', 'Wildcard'];
  private wheelSpinning = false;
  private wheelAngle = 0;

  private triviaMatch: {
    matchId: string;
    hostPeerId: string;
    questions: TriviaQuestion[];
    qIndex: number;
    startedAt: number;
    answered: Map<string, { choice: number; pts: number }>;
    scores: Record<string, { name: string; pts: number }>;
    finished: boolean;
  } | null = null;
  private triviaTimer: number | null = null;

  private polls = new Map<
    string,
    {
      id: string;
      ownerPeerId: string;
      ownerName: string;
      question: string;
      options: string[];
      anonymous: boolean;
      revision: number;
      counts: number[];
      voterMap: Map<string, number>;
      myVote?: number;
    }
  >();

  constructor(
    rtc: RoomRtcEngine,
    chatLog: HTMLElement,
    onOpenBoard: (banner?: string) => void,
    onToast: (msg: string) => void,
    onLaunchArena?: (mode: 'trivia' | 'impostor' | 'draw') => void
  ) {
    this.rtc = rtc;
    this.chatLog = chatLog;
    this.onOpenBoard = onOpenBoard;
    this.onToast = onToast;
    this.onLaunchArena = onLaunchArena;
    this.wireUi();
  }

  open(tab?: ActivityHubTab): void {
    if ((tab === 'draw' || tab === 'impostor' || tab === 'trivia') && this.onLaunchArena) {
      if (this.dialog.open) this.dialog.close();
      this.onLaunchArena(tab);
      return;
    }
    if (tab) this.setTab(tab);
    this.renderImpostorPanel();
    this.renderDrawPanel();
    this.drawWheelCanvas();
    if (!this.dialog.open) this.dialog.showModal();
  }

  reset(): void {
    if (this.triviaTimer !== null) {
      window.clearTimeout(this.triviaTimer);
      this.triviaTimer = null;
    }
    this.drawGuess = null;
    this.impostor = null;
    this.triviaMatch = null;
    this.polls.clear();
  }

  private setTab(tab: ActivityHubTab): void {
    this.errEl.textContent = '';
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-act-tab]').forEach((btn) => {
      const on = btn.dataset.actTab === tab;
      btn.setAttribute('aria-pressed', String(on));
    });
    this.dialog.querySelectorAll<HTMLElement>('[data-act-panel]').forEach((panel) => {
      panel.classList.toggle('hidden', panel.dataset.actPanel !== tab);
    });
    if (tab === 'wheel') this.drawWheelCanvas();
  }

  private wireUi(): void {
    this.dialog.querySelectorAll<HTMLButtonElement>('[data-act-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        synth.tap();
        const t = btn.dataset.actTab as ActivityHubTab;
        if ((t === 'draw' || t === 'impostor' || t === 'trivia') && this.onLaunchArena) {
          if (this.dialog.open) this.dialog.close();
          this.onLaunchArena(t);
          return;
        }
        this.setTab(t);
      });
    });

    // 1. Draw & Guess
    document.getElementById('dgStartParty')?.addEventListener('click', () => {
      synth.tap();
      if (!this.rtc.joined) return;
      if (this.onLaunchArena) {
        this.dialog.close();
        this.onLaunchArena('draw');
        return;
      }
      this.rtc.sendWs({ type: 'activity:drawguess', action: 'start', deck: 'party' });
      this.dialog.close();
    });
    document.getElementById('dgStartGerman')?.addEventListener('click', () => {
      synth.tap();
      if (!this.rtc.joined) return;
      this.rtc.sendWs({ type: 'activity:drawguess', action: 'start', deck: 'german' });
      this.dialog.close();
    });
    document.getElementById('dgEndRound')?.addEventListener('click', () => {
      synth.tap();
      this.rtc.sendWs({ type: 'activity:drawguess', action: 'end' });
    });

    // 2. Impostor
    document.getElementById('impStartBtn')?.addEventListener('click', () => {
      synth.tap();
      if (this.onLaunchArena) {
        this.dialog.close();
        this.onLaunchArena('impostor');
        return;
      }
      const cat = (document.getElementById('impCategory') as HTMLSelectElement | null)?.value ?? '';
      this.rtc.sendWs({ type: 'activity:impostor', action: 'start', category: cat });
    });

    // 3. Speed Trivia
    document.getElementById('triviaStartBtn')?.addEventListener('click', () => {
      synth.tap();
      if (this.onLaunchArena) {
        this.dialog.close();
        this.onLaunchArena('trivia');
        return;
      }
      this.startTriviaMatch();
    });

    // 4. Spin Wheel
    document.getElementById('wheelAddBtn')?.addEventListener('click', () => {
      synth.tap();
      const inp = document.getElementById('wheelSliceInput') as HTMLInputElement;
      const val = inp.value.trim().slice(0, 28);
      if (!val || this.wheelSlices.length >= 12) return;
      this.wheelSlices.push(val);
      inp.value = '';
      this.renderWheelSlices();
      this.drawWheelCanvas();
    });
    document.getElementById('wheelUsePeersBtn')?.addEventListener('click', () => {
      synth.tap();
      const names = [this.rtc.name, ...Array.from(this.rtc.members.values()).map((m) => m.name)].slice(0, 12);
      if (names.length > 0) {
        this.wheelSlices = names;
        this.renderWheelSlices();
        this.drawWheelCanvas();
      }
    });
    document.getElementById('wheelSpinBtn')?.addEventListener('click', () => {
      synth.tap();
      if (this.wheelSpinning || this.wheelSlices.length < 2) return;
      const winnerIdx = Math.floor(Math.random() * this.wheelSlices.length);
      const rotations = 4 + Math.floor(Math.random() * 3);
      const payload: WheelPayload = {
        game: 'wheel',
        roundId: crypto.randomUUID().slice(0, 8),
        slices: [...this.wheelSlices],
        winnerIdx,
        rotations,
      };
      this.rtc.sendWs({ type: 'activity:room', payload });
      this.dialog.close();
      this.runWheelSpin(this.rtc.name, payload);
    });

    // 5. Hot Takes & Anonymous Polls
    const renderHotTakes = () => {
      const hotTakeWrap = document.getElementById('hotTakePresets');
      if (!hotTakeWrap) return;
      const germanOn = getStudioModules().german;
      hotTakeWrap.replaceChildren();
      for (const ht of HOT_TAKE_PRESETS) {
        if (!germanOn && /german|der\/die\/das/i.test(ht.q)) continue;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn-glass';
        b.textContent = ht.q;
        b.onclick = () => {
          (document.getElementById('pollQuestion') as HTMLInputElement).value = ht.q;
          (document.getElementById('pollOptions') as HTMLTextAreaElement).value = ht.opts.join('\n');
        };
        hotTakeWrap.appendChild(b);
      }
    };
    renderHotTakes();
    subscribeStudioModules(() => renderHotTakes());

    document.getElementById('createPoll')?.addEventListener('click', () => this.launchCustomPoll());
    this.renderWheelSlices();
  }

  handleWsPacket(packet: Record<string, unknown>): boolean {
    if (packet.type === 'activity:error' && typeof packet.message === 'string') {
      this.errEl.textContent = packet.message;
      this.onToast(packet.message);
      return true;
    }

    if (packet.type === 'activity:drawguess-state' && packet.state && typeof packet.state === 'object') {
      const prevRound = this.drawGuess?.roundId;
      const prevStatus = this.drawGuess?.status;
      this.drawGuess = packet.state as DrawGuessClientView;
      this.renderDrawChatCard();
      this.renderDrawPanel();
      if (this.onLaunchArena) return true;

      const bannerText =
        this.drawGuess.status === 'active' && this.drawGuess.secretWord
          ? `DRAW WORD: ${this.drawGuess.secretWord} · (${this.drawGuess.hintLabel})`
          : undefined;
      this.rtc.stage.dispatchEvent(new CustomEvent('drawguess-banner', { detail: { banner: bannerText } }));

      if (
        this.drawGuess.status === 'active' &&
        this.drawGuess.roundId !== prevRound &&
        this.drawGuess.drawerPeerId === this.rtc.myPeerId
      ) {
        this.rtc.sendWs({ type: 'blueprint:template', template: 'pictionary' });
        this.onOpenBoard(bannerText);
      } else if (prevStatus === 'active' && this.drawGuess.status === 'ended') {
        this.onToast(`Round finished! Secret word: ${this.drawGuess.secretWord ?? ''}`);
      }
      return true;
    }

    if (packet.type === 'activity:drawguess-hit') {
      synth.lockIn();
      this.onToast(`${String(packet.name ?? 'Peer')} guessed the word! (+${Number(packet.points ?? 100)} pts)`);
      return true;
    }

    if (packet.type === 'activity:drawguess-close') {
      this.onToast(`Close! "${String(packet.guess ?? '')}" is one letter away.`);
      return true;
    }

    if (packet.type === 'activity:impostor-state' && packet.state && typeof packet.state === 'object') {
      this.impostor = packet.state as ImpostorClientView;
      this.renderImpostorPanel();
      this.renderImpostorChatCard();
      return true;
    }

    if (packet.type === 'activity:room' && packet.payload && typeof packet.payload === 'object') {
      const fromPeer = typeof packet.from === 'string' ? packet.from : '';
      const fromName = typeof packet.fromName === 'string' ? packet.fromName : 'Peer';
      const p = packet.payload as Record<string, unknown>;
      if (p.game === 'wheel') {
        this.runWheelSpin(fromName, p as unknown as WheelPayload);
      } else if (p.game === 'trivia') {
        this.handleTriviaPayload(fromPeer, fromName, p as unknown as TriviaPayload);
      } else if (p.game === 'poll') {
        this.handlePollPayload(fromPeer, fromName, p as unknown as RoomPollPayload);
      } else if (p.game === 'poll-vote' && typeof p.id === 'string' && typeof p.choice === 'number') {
        this.handlePollVote(fromPeer, p.id, p.choice);
      }
      return true;
    }

    return false;
  }

  private renderDrawPanel(): void {
    const status = document.getElementById('dgDialogStatus');
    const endBtn = document.getElementById('dgEndRound');
    if (!status) return;
    if (!this.drawGuess) {
      status.textContent = 'Pick a deck to draw on the Blueprint Board while friends guess in room chat.';
      endBtn?.classList.add('hidden');
      return;
    }
    if (this.drawGuess.status === 'active') {
      status.textContent =
        this.drawGuess.secretWord
          ? `Your word: ${this.drawGuess.secretWord} · Sketch on the Blueprint Board!`
          : `${this.drawGuess.drawerName} is drawing: ${this.drawGuess.maskedWord}`;
      endBtn?.classList.toggle('hidden', this.drawGuess.drawerPeerId !== this.rtc.myPeerId);
    } else {
      status.textContent = `Last word: ${this.drawGuess.secretWord ?? ''}. Ready for the next drawer!`;
      endBtn?.classList.add('hidden');
    }
  }

  private renderDrawChatCard(): void {
    const dg = this.drawGuess;
    if (!dg) return;
    let card = this.chatLog.querySelector<HTMLElement>(`[data-activity-id="dg-${CSS.escape(dg.roundId)}"]`);
    if (!card) {
      card = document.createElement('div');
      card.className = 'activity-card act-game-card';
      card.dataset.activityId = `dg-${dg.roundId}`;
      this.chatLog.appendChild(card);
    }
    card.replaceChildren();

    const tag = document.createElement('small');
    tag.className = 'eyebrow';
    tag.textContent = dg.deck === 'german' ? 'DRAW & GUESS · GERMAN A1/A2' : 'DRAW & GUESS · PARTY';
    const title = document.createElement('b');
    title.className = 'activity-title';
    title.textContent = dg.status === 'active'
      ? (dg.secretWord ? `Draw: ${dg.secretWord}` : `${dg.drawerName} is drawing: ${dg.maskedWord}`)
      : `Round Over · Word was: ${dg.secretWord ?? ''}`;

    const meta = document.createElement('small');
    const secLeft = Math.max(0, Math.ceil((dg.endsAt - Date.now()) / 1000));
    meta.textContent = dg.status === 'active'
      ? `${dg.hintLabel} · ~${secLeft}s · Type guesses in Room Chat!`
      : `Solved by: ${dg.solvedBy.map((s) => `${s.name} (+${s.points})`).join(', ') || 'No one'}`;

    const openCanvasBtn = document.createElement('button');
    openCanvasBtn.type = 'button';
    openCanvasBtn.className = 'btn-glass';
    openCanvasBtn.textContent = dg.drawerPeerId === this.rtc.myPeerId ? 'Open Drawing Canvas' : 'Watch Live Canvas';
    openCanvasBtn.onclick = () => {
      const banner = dg.status === 'active' && dg.secretWord ? `DRAW WORD: ${dg.secretWord}` : undefined;
      this.onOpenBoard(banner);
    };

    const boardEntries = Object.entries(dg.scores)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([pid, pts]) => {
        const name = pid === this.rtc.myPeerId ? this.rtc.name : (this.rtc.members.get(pid)?.name ?? 'Peer');
        return `${name}: ${pts}`;
      });
    const scoresEl = document.createElement('small');
    scoresEl.className = 'mono';
    scoresEl.textContent = boardEntries.length ? `Scores · ${boardEntries.join(' | ')}` : 'First correct guesser wins max points!';

    card.append(tag, title, meta, scoresEl, openCanvasBtn);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  private renderImpostorPanel(): void {
    const body = document.getElementById('impLiveBody');
    if (!body) return;
    body.replaceChildren();
    const imp = this.impostor;
    if (!imp) {
      const hint = document.createElement('p');
      hint.style.fontSize = '13px';
      hint.style.color = 'var(--ink-2)';
      hint.textContent = '2+ players in the room. Everyone gets the secret word except 1 hidden Impostor.';
      body.appendChild(hint);
      return;
    }

    const roleCard = document.createElement('div');
    roleCard.className = 'act-secret-box';
    const cat = document.createElement('small');
    cat.className = 'mono';
    cat.textContent = `Category: ${imp.category}`;
    const roleTitle = document.createElement('strong');
    if (imp.status === 'revealed') {
      const culprit = imp.players.find((p) => p.peerId === imp.impostorPeerId)?.name ?? 'Unknown';
      roleTitle.textContent = `REVEALED · Impostor: ${culprit} · Word: ${imp.secretWord ?? ''}`;
    } else if (imp.yourRole === 'impostor') {
      roleTitle.textContent = 'YOU ARE THE IMPOSTOR (???) — Blend in!';
    } else {
      roleTitle.textContent = `SECRET WORD: ${imp.secretWord ?? ''}`;
    }
    roleCard.append(cat, roleTitle);
    body.appendChild(roleCard);

    if (imp.status === 'clue') {
      const row = document.createElement('div');
      row.className = 'act-inline-form';
      const inp = document.createElement('input');
      inp.className = 'dark-input';
      inp.maxLength = 32;
      inp.placeholder = 'Optional 1-word text clue…';
      const sendClue = document.createElement('button');
      sendClue.type = 'button';
      sendClue.className = 'btn-glass';
      sendClue.textContent = 'Submit Clue';
      sendClue.onclick = () => {
        if (!inp.value.trim()) return;
        this.rtc.sendWs({ type: 'activity:impostor', action: 'clue', text: inp.value.trim() });
        inp.value = '';
      };
      row.append(inp, sendClue);
      body.appendChild(row);

      const startVote = document.createElement('button');
      startVote.type = 'button';
      startVote.className = 'btn-accent';
      startVote.textContent = 'Call Suspect Vote';
      startVote.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'start-vote' });
      body.appendChild(startVote);
    }

    const list = document.createElement('div');
    list.className = 'act-player-grid';
    for (const pl of imp.players) {
      const pCard = document.createElement('div');
      pCard.className = 'act-player-chip';
      const name = document.createElement('b');
      name.textContent = pl.name;
      const clue = document.createElement('small');
      clue.textContent = imp.clues[pl.peerId] ? `Clue: ${imp.clues[pl.peerId]}` : 'No clue';
      const voteCount = Object.values(imp.votes).filter((v) => v === pl.peerId).length;
      const vc = document.createElement('small');
      vc.className = 'mono';
      vc.textContent = voteCount > 0 ? `${voteCount} vote${voteCount === 1 ? '' : 's'}` : '';
      pCard.append(name, clue, vc);

      if (imp.status === 'voting' && pl.peerId !== this.rtc.myPeerId) {
        const voteBtn = document.createElement('button');
        voteBtn.type = 'button';
        voteBtn.className = 'btn-glass';
        voteBtn.textContent = imp.votes[this.rtc.myPeerId] === pl.peerId ? 'Voted ✓' : 'Vote';
        voteBtn.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'vote', targetPeerId: pl.peerId });
        pCard.appendChild(voteBtn);
      }
      list.appendChild(pCard);
    }
    body.appendChild(list);

    if (imp.status !== 'revealed') {
      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'btn-glass';
      revBtn.textContent = 'Reveal Impostor Now';
      revBtn.onclick = () => this.rtc.sendWs({ type: 'activity:impostor', action: 'reveal' });
      body.appendChild(revBtn);
    }
  }

  private renderImpostorChatCard(): void {
    const imp = this.impostor;
    if (!imp) return;
    let card = this.chatLog.querySelector<HTMLElement>(`[data-activity-id="imp-${CSS.escape(imp.roundId)}"]`);
    if (!card) {
      card = document.createElement('div');
      card.className = 'activity-card act-game-card';
      card.dataset.activityId = `imp-${imp.roundId}`;
      this.chatLog.appendChild(card);
    }
    card.replaceChildren();
    const tag = document.createElement('small');
    tag.className = 'eyebrow';
    tag.textContent = `IMPOSTOR · ${imp.category.toUpperCase()}`;
    const title = document.createElement('b');
    title.className = 'activity-title';
    if (imp.status === 'revealed') {
      const culprit = imp.players.find((p) => p.peerId === imp.impostorPeerId)?.name ?? 'Peer';
      title.textContent = `Impostor was ${culprit}! Word: ${imp.secretWord ?? ''}`;
    } else {
      title.textContent = imp.yourRole === 'impostor'
        ? 'Your role: IMPOSTOR (???) — Listen & blend in!'
        : `Secret word: ${imp.secretWord ?? ''} (Keep secret!)`;
    }
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn-glass';
    openBtn.textContent = imp.status === 'voting' ? 'Cast Impostor Vote' : 'Open Impostor Board';
    openBtn.onclick = () => this.open('impostor');
    card.append(tag, title, openBtn);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  private startTriviaMatch(): void {
    const germanOn = getStudioModules().german;
    const rawCat = (document.getElementById('triviaCategory') as HTMLSelectElement | null)?.value ?? 'All';
    const cat = !germanOn && rawCat === 'Goethe A1/A2' ? 'All' : rawCat;
    const base = germanOn ? TRIVIA_BANK : TRIVIA_BANK.filter((q) => q.cat !== 'Goethe A1/A2');
    const pool = cat === 'All' ? [...base] : base.filter((q) => q.cat === cat);
    const picked = pool.sort(() => Math.random() - 0.5).slice(0, 5);
    if (picked.length === 0) return;

    const matchId = crypto.randomUUID().slice(0, 8);
    const payload: TriviaPayload = {
      game: 'trivia',
      action: 'start',
      matchId,
      category: cat,
      questions: picked,
      qIndex: 0,
    };
    this.rtc.sendWs({ type: 'activity:room', payload });
    this.handleTriviaPayload(this.rtc.myPeerId, this.rtc.name, payload);
    this.dialog.close();
  }

  private handleTriviaPayload(fromPeer: string, fromName: string, p: TriviaPayload): void {
    if (p.action === 'start' && Array.isArray(p.questions) && p.questions.length > 0) {
      if (this.triviaTimer !== null) window.clearTimeout(this.triviaTimer);
      this.triviaMatch = {
        matchId: p.matchId,
        hostPeerId: fromPeer,
        questions: p.questions,
        qIndex: 0,
        startedAt: Date.now(),
        answered: new Map(),
        scores: { [fromPeer]: { name: fromName, pts: 0 } },
        finished: false,
      };
      this.renderTriviaCard();
      if (fromPeer === this.rtc.myPeerId) this.scheduleTriviaAdvance(p.matchId, 0);
      return;
    }

    if (!this.triviaMatch || this.triviaMatch.matchId !== p.matchId) return;
    if (p.action === 'answer' && typeof p.choice === 'number') {
      const m = this.triviaMatch;
      if (m.answered.has(fromPeer) || m.finished) return;
      const q = m.questions[m.qIndex];
      const correct = p.choice === q.correct;
      const elapsed = Math.min(12000, Math.max(0, Number(p.elapsedMs ?? 6000)));
      const pts = correct ? 100 + Math.round(((12000 - elapsed) / 12000) * 60) : 0;
      m.answered.set(fromPeer, { choice: p.choice, pts });
      const prev = m.scores[fromPeer] ?? { name: fromName, pts: 0 };
      m.scores[fromPeer] = { name: fromName, pts: prev.pts + pts };
      this.renderTriviaCard();
      return;
    }

    if (p.action === 'next' && typeof p.qIndex === 'number') {
      const m = this.triviaMatch;
      if (fromPeer !== m.hostPeerId || p.qIndex !== m.qIndex + 1 || m.finished) return;
      m.qIndex = p.qIndex;
      m.answered.clear();
      m.startedAt = Date.now();
      m.finished = p.qIndex >= m.questions.length;
      this.renderTriviaCard();
      if (!m.finished && m.hostPeerId === this.rtc.myPeerId) {
        this.scheduleTriviaAdvance(m.matchId, m.qIndex);
      }
    }
  }

  private scheduleTriviaAdvance(matchId: string, qIndex: number): void {
    this.triviaTimer = window.setTimeout(() => {
      if (!this.triviaMatch || this.triviaMatch.matchId !== matchId || this.triviaMatch.qIndex !== qIndex) return;
      const nextIdx = qIndex + 1;
      const payload: TriviaPayload = {
        game: 'trivia',
        action: 'next',
        matchId,
        category: '',
        qIndex: nextIdx,
      };
      this.rtc.sendWs({ type: 'activity:room', payload });
      this.handleTriviaPayload(this.rtc.myPeerId, this.rtc.name, payload);
    }, 12_000);
  }

  private renderTriviaCard(): void {
    const m = this.triviaMatch;
    if (!m) return;
    let card = this.chatLog.querySelector<HTMLElement>(`[data-activity-id="trivia-${CSS.escape(m.matchId)}"]`);
    if (!card) {
      card = document.createElement('div');
      card.className = 'activity-card act-game-card';
      card.dataset.activityId = `trivia-${m.matchId}`;
      this.chatLog.appendChild(card);
    }
    card.replaceChildren();

    const tag = document.createElement('small');
    tag.className = 'eyebrow';

    if (m.finished || m.qIndex >= m.questions.length) {
      tag.textContent = 'TRIVIA COMPLETE · LEADERBOARD';
      const board = Object.values(m.scores).sort((a, b) => b.pts - a.pts);
      const title = document.createElement('b');
      title.className = 'activity-title';
      title.textContent = board[0] ? `Winner: ${board[0].name} (${board[0].pts} pts)` : 'Match finished';
      card.append(tag, title);
      for (const row of board) {
        const line = document.createElement('div');
        line.className = 'mono';
        line.style.fontSize = '12px';
        line.textContent = `${row.name}: ${row.pts} pts`;
        card.appendChild(line);
      }
      this.chatLog.scrollTop = this.chatLog.scrollHeight;
      return;
    }

    const q = m.questions[m.qIndex];
    tag.textContent = `TRIVIA Q${m.qIndex + 1}/${m.questions.length} · ${q.cat.toUpperCase()} · 12S`;
    const title = document.createElement('b');
    title.className = 'activity-title';
    title.textContent = q.q;
    card.append(tag, title);

    const myAns = m.answered.get(this.rtc.myPeerId);
    q.choices.forEach((opt, idx) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'poll-option';
      if (myAns !== undefined) {
        if (idx === q.correct) b.classList.add('is-correct');
        else if (idx === myAns.choice) b.classList.add('is-wrong');
      }
      b.setAttribute('aria-pressed', String(myAns?.choice === idx));
      b.textContent = opt;
      b.disabled = Boolean(myAns);
      b.onclick = () => {
        const elapsedMs = Date.now() - m.startedAt;
        const payload: TriviaPayload = {
          game: 'trivia',
          action: 'answer',
          matchId: m.matchId,
          category: q.cat,
          choice: idx,
          elapsedMs,
        };
        this.rtc.sendWs({ type: 'activity:room', payload });
        this.handleTriviaPayload(this.rtc.myPeerId, this.rtc.name, payload);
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
      card!.appendChild(b);
    });

    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  private renderWheelSlices(): void {
    const host = document.getElementById('wheelSliceList');
    if (!host) return;
    host.replaceChildren();
    this.wheelSlices.forEach((label, idx) => {
      const chip = document.createElement('span');
      chip.className = 'act-wheel-chip';
      const txt = document.createElement('span');
      txt.textContent = label;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', `Remove ${label}`);
      del.onclick = () => {
        if (this.wheelSlices.length <= 2) return;
        this.wheelSlices.splice(idx, 1);
        this.renderWheelSlices();
        this.drawWheelCanvas();
      };
      chip.append(txt, del);
      host.appendChild(chip);
    });
  }

  private drawWheelCanvas(angleRad = this.wheelAngle): void {
    const canvas = document.getElementById('wheelCanvas') as HTMLCanvasElement | null;
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const r = Math.min(cx, cy) - 14;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const n = Math.max(1, this.wheelSlices.length);
    const arc = (Math.PI * 2) / n;
    const palette = ['#0d1824', '#132838', '#0a2220', '#111927'];
    const strokes = ['#38BDF8', '#00F0A0'];

    this.wheelSlices.forEach((label, i) => {
      const start = angleRad + i * arc;
      const end = start + arc;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, start, end);
      ctx.closePath();
      ctx.fillStyle = palette[i % palette.length];
      ctx.fill();
      ctx.strokeStyle = strokes[i % strokes.length];
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(start + arc / 2);
      ctx.fillStyle = '#EEF2F6';
      ctx.font = '600 12px "Plus Jakarta Sans Variable", system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(label.slice(0, 18), r - 12, 4);
      ctx.restore();
    });

    // Top pointer triangle
    ctx.fillStyle = '#00F0A0';
    ctx.beginPath();
    ctx.moveTo(cx, 12);
    ctx.lineTo(cx - 10, 0);
    ctx.lineTo(cx + 10, 0);
    ctx.closePath();
    ctx.fill();
  }

  private runWheelSpin(by: string, p: WheelPayload): void {
    if (this.wheelSpinning || !Array.isArray(p.slices) || p.slices.length < 2) return;
    this.wheelSlices = p.slices;
    this.renderWheelSlices();
    const n = p.slices.length;
    const arc = (Math.PI * 2) / n;
    // Land target slice center under top pointer (-Math.PI / 2)
    const targetSliceCenter = (p.winnerIdx + 0.5) * arc;
    const endAngle = p.rotations * Math.PI * 2 - Math.PI / 2 - targetSliceCenter;
    const startAngle = this.wheelAngle;
    const startMs = performance.now();
    const duration = 3600;
    this.wheelSpinning = true;
    let lastSlice = -1;

    const card = document.createElement('div');
    card.className = 'activity-card act-game-card';
    const tag = document.createElement('small');
    tag.className = 'eyebrow';
    tag.textContent = `SPIN THE WHEEL · ${by.toUpperCase()}`;
    const msg = document.createElement('b');
    msg.className = 'activity-title';
    msg.textContent = 'Spinning wheel…';
    card.append(tag, msg);
    this.chatLog.appendChild(card);
    this.chatLog.scrollTop = this.chatLog.scrollHeight;

    const frame = (now: number) => {
      const t = Math.min(1, (now - startMs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      this.wheelAngle = startAngle + (endAngle - startAngle) * eased;
      this.drawWheelCanvas(this.wheelAngle);
      const curSlice = Math.floor(((-Math.PI / 2 - this.wheelAngle) / arc) % n);
      if (curSlice !== lastSlice && t < 0.96) {
        lastSlice = curSlice;
        synth.tick(1.05);
      }
      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        this.wheelSpinning = false;
        const winner = p.slices[p.winnerIdx] ?? p.slices[0];
        msg.textContent = `Winner: ${winner}`;
        synth.lockIn();
        this.onToast(`Wheel landed on: ${winner}`);
      }
    };
    requestAnimationFrame(frame);
  }

  private launchCustomPoll(): void {
    const question = (document.getElementById('pollQuestion') as HTMLInputElement).value.trim().slice(0, 180);
    const options = (document.getElementById('pollOptions') as HTMLTextAreaElement).value
      .split('\n')
      .map((x) => x.trim().slice(0, 70))
      .filter(Boolean);
    const anonymous = (document.getElementById('pollAnonymous') as HTMLInputElement | null)?.checked ?? false;
    if (!question || options.length < 2 || options.length > 4) {
      this.errEl.textContent = 'Enter a question and 2–4 choices (one per line).';
      return;
    }

    const id = `${this.rtc.myPeerId}.${crypto.randomUUID().slice(0, 8)}`;
    const poll = {
      id,
      ownerPeerId: this.rtc.myPeerId,
      ownerName: this.rtc.name,
      question,
      options,
      anonymous,
      revision: 1,
      counts: options.map(() => 0),
      voterMap: new Map<string, number>(),
    };
    this.polls.set(id, poll);
    const payload: RoomPollPayload = {
      game: 'poll',
      id,
      question,
      options,
      anonymous,
      revision: 1,
      counts: poll.counts,
    };
    this.rtc.sendWs({ type: 'activity:room', payload });
    this.renderPollCard(poll);
    this.dialog.close();
  }

  private handlePollPayload(fromPeer: string, fromName: string, p: RoomPollPayload): void {
    let existing = this.polls.get(p.id);
    if (existing && (existing.ownerPeerId !== fromPeer || p.revision <= existing.revision)) return;
    if (!existing) {
      const cleanOpts = Array.isArray(p.options) ? p.options.slice(0, 4).map((o) => String(o).slice(0, 70)) : [];
      existing = {
        id: p.id,
        ownerPeerId: fromPeer,
        ownerName: fromName,
        question: String(p.question ?? '').slice(0, 180),
        options: cleanOpts,
        anonymous: p.anonymous === true,
        revision: p.revision,
        counts: cleanOpts.map((_, idx) => Number(p.counts?.[idx] ?? 0)),
        voterMap: new Map(),
      };
      this.polls.set(existing.id, existing);
    } else {
      existing.revision = p.revision;
      if (Array.isArray(p.counts)) {
        existing.counts = existing.options.map((_, idx) => Number(p.counts?.[idx] ?? 0));
      }
    }
    this.renderPollCard(existing);
  }

  private handlePollVote(voterPeerId: string, id: string, choice: number): void {
    const poll = this.polls.get(id);
    if (!poll || poll.ownerPeerId !== this.rtc.myPeerId) return;
    if (!Number.isInteger(choice) || choice < 0 || choice >= poll.options.length) return;
    poll.voterMap.set(voterPeerId, choice);
    poll.counts = poll.options.map((_, idx) => [...poll.voterMap.values()].filter((v) => v === idx).length);
    poll.revision++;
    const payload: RoomPollPayload = {
      game: 'poll',
      id: poll.id,
      question: poll.question,
      options: poll.options,
      anonymous: poll.anonymous,
      revision: poll.revision,
      counts: poll.counts,
      votes: poll.anonymous ? undefined : [...poll.voterMap.entries()],
    };
    this.rtc.sendWs({ type: 'activity:room', payload });
    this.renderPollCard(poll);
  }

  private renderPollCard(poll: NonNullable<ReturnType<typeof this.polls.get>>): void {
    let row = this.chatLog.querySelector<HTMLElement>(`[data-activity-id="${CSS.escape(poll.id)}"]`);
    if (!row) {
      row = document.createElement('div');
      row.className = 'activity-card';
      row.dataset.activityId = poll.id;
      this.chatLog.appendChild(row);
    }
    row.replaceChildren();
    const tag = document.createElement('small');
    tag.className = 'eyebrow';
    tag.textContent = poll.anonymous ? 'POLL · ONLY THE HOST SEES INDIVIDUAL VOTES' : 'ROOM POLL';
    const title = document.createElement('b');
    title.className = 'activity-title';
    title.textContent = poll.question;
    const by = document.createElement('small');
    by.textContent = `Started by ${poll.ownerName}`;
    row.append(tag, title, by);

    const total = poll.counts.reduce((a, b) => a + b, 0);
    poll.options.forEach((opt, idx) => {
      const count = poll.counts[idx] ?? 0;
      const pct = total ? Math.round((count / total) * 100) : 0;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'poll-option';
      b.style.setProperty('--vote', `${pct}%`);
      b.setAttribute('aria-pressed', String(poll.myVote === idx));
      b.textContent = `${opt} · ${count} (${pct}%)`;
      b.onclick = () => {
        poll.myVote = idx;
        if (poll.ownerPeerId === this.rtc.myPeerId) {
          this.handlePollVote(this.rtc.myPeerId, poll.id, idx);
        } else {
          this.rtc.sendWs({ type: 'activity:room', payload: { game: 'poll-vote', id: poll.id, choice: idx } });
        }
        this.renderPollCard(poll);
      };
      row!.appendChild(b);
    });
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }
}
