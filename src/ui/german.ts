import { visibleInterval } from './visible-interval';
import { pickGermanVoice } from '../audio/ash-voice';
import '../styles/german.css';
import { synth } from '../audio/synth';
import type { RoomRtcEngine } from '../net/rtc';
import {
  ARTICLE_RULES,
  GERMAN_NOUNS,
  GERMAN_PHRASES,
  GERMAN_PROMPTS,
  GERMAN_SOUND_GUIDE,
  TOPIC_ROLEPLAYS,
  explainArticle,
  type Article,
  type CefrLevel,
  type GermanNoun,
  type PhraseLevel,
  type PromptTopic,
} from '../data/german-deck';

type DeutschTab = 'blitz' | 'prompts' | 'pronounce' | 'vault' | 'examiner';
type LevelFilter = 'ALL' | CefrLevel;
type TopicFilter = 'All' | PromptTopic;
type PhraseFilter = 'DAY1' | 'A1' | 'A2' | 'B1' | 'ALL';

interface PeerScore {
  peerId: string;
  name: string;
  score: number;
  streak: number;
  answered: number;
  total: number;
  seed: number;
}

type ExamScore = {scoreOutOf15:number; mode:string; at:number};
function validScores(raw:unknown): ExamScore[] {
  return Array.isArray(raw) ? raw.filter(v=>v && Number.isInteger(v.scoreOutOf15) && v.scoreOutOf15>=0 && v.scoreOutOf15<=15 && ['sprechen','schreiben'].includes(v.mode) && Number.isFinite(v.at)).slice(-20) : [];
}
interface ProgressVault {
  exams?: ExamScore[];
  masteredIds: string[];
  weakMap: Record<string, number>;
  streakDays: number;
  lastStudyDate: string;
  totalCorrect: number;
  totalAttempts: number;
}

export interface SpeechRecInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

const STORAGE_KEY = 'jv.deutsch.progress.v1';
const DEUTSCH_LEVELS = new Set<string>(['ALL', 'A1', 'A2', 'B1']);
const DEUTSCH_TOPICS = new Set<string>(['All', 'Café', 'Travel', 'Work', 'Small Talk', 'Tech']);
const NOUN_BY_ID = new Map(GERMAN_NOUNS.map((n) => [n.id, n]));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return 1 + (buf[0] % 999_998);
}

function todayStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizeGerman(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function similarityPercent(targetRaw: string, spokenRaw: string): number {
  const a = normalizeGerman(targetRaw);
  const b = normalizeGerman(spokenRaw);
  if (!a || !b) return 0;
  if (a === b) return 100;

  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  const dist = dp[n];
  return Math.max(0, Math.round((1 - dist / Math.max(m, n)) * 100));
}

function loadVault(): ProgressVault {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<ProgressVault> | null;
    if (raw && typeof raw === 'object') {
      const weakMap: Record<string, number> = {};
      if (raw.weakMap && typeof raw.weakMap === 'object' && !Array.isArray(raw.weakMap)) {
        for (const [k, v] of Object.entries(raw.weakMap)) {
          if (NOUN_BY_ID.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
            weakMap[k] = Math.min(99, Math.floor(v));
          }
        }
      }
      const masteredIds = Array.isArray(raw.masteredIds)
        ? raw.masteredIds.filter((id): id is string => typeof id === 'string' && NOUN_BY_ID.has(id))
        : [];
      return {
        exams: validScores(raw.exams),
        masteredIds: Array.from(new Set(masteredIds)),
        weakMap,
        streakDays: typeof raw.streakDays === 'number' && raw.streakDays >= 0 ? Math.floor(raw.streakDays) : 0,
        lastStudyDate: typeof raw.lastStudyDate === 'string' ? raw.lastStudyDate.slice(0, 10) : '',
        totalCorrect: typeof raw.totalCorrect === 'number' && raw.totalCorrect >= 0 ? Math.floor(raw.totalCorrect) : 0,
        totalAttempts: typeof raw.totalAttempts === 'number' && raw.totalAttempts >= 0 ? Math.floor(raw.totalAttempts) : 0,
      };
    }
  } catch {
    // Ignore storage errors
  }
  return {
    masteredIds: [],
    weakMap: {},
    streakDays: 0,
    lastStudyDate: '',
    totalCorrect: 0,
    totalAttempts: 0,
  };
}

function saveVault(vault: ProgressVault): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(vault));
  } catch {
    // Ignore quota errors
  }
  document.dispatchEvent(
    new CustomEvent('jv:memory-dirty', { detail: { section: 'german', data: vault } })
  );
}

export class DeutschLabController {
  private rtc: RoomRtcEngine;
  private toast: (msg: string) => void;
  private dialog: HTMLDialogElement;
  private titleEl!: HTMLElement;
  private modeBadgeEl!: HTMLElement;
  private tabButtons = new Map<DeutschTab, HTMLButtonElement>();
  private tabPanels = new Map<DeutschTab, HTMLElement>();

  private activeTab: DeutschTab = 'pronounce';
  private levelFilter: LevelFilter = 'ALL';
  private autoSpeakBlitz = true;
  private drillMissedOnly = false;
  private roundSeed = randomSeed();
  private deck: GermanNoun[] = [];
  private cardIndex = 0;
  private roundScore = 0;
  private streak = 0;
  private roundAnswered = 0;
  private cardLocked = false;

  // Prompt state
  private topicFilter: TopicFilter = 'All';
  private promptIndex = 0;
  private showPromptEn = true;

  // Audio & Pronunciation state
  private phraseFilter: PhraseFilter = 'DAY1';
  private phraseIndex = 0;
  private meterTimer: (()=>void) | null = null;
  private recActive = false;
  private rec: SpeechRecInstance | null = null;

  // Multiplayer scoreboard
  private peerScores = new Map<string, PeerScore>();
  private vault: ProgressVault = loadVault();

  // Dynamic UI refs
  private blitzCounterEl!: HTMLElement;
  private blitzScoreEl!: HTMLElement;
  private blitzStreakEl!: HTMLElement;
  private blitzLevelEl!: HTMLElement;
  private blitzWordEl!: HTMLElement;
  private blitzEnEl!: HTMLElement;
  private blitzPluralEl!: HTMLElement;
  private blitzFeedbackEl!: HTMLElement;
  private blitzNextBtn!: HTMLButtonElement;
  private blitzSyncBtn!: HTMLButtonElement;
  private blitzAutoBtn!: HTMLButtonElement;
  private blitzRuleEl!: HTMLElement;
  private drillBtn!: HTMLButtonElement;
  private artButtons = new Map<Article, HTMLButtonElement>();
  private levelChips = new Map<LevelFilter, HTMLButtonElement>();
  private scoreboardWrap!: HTMLElement;
  private scoreListEl!: HTMLUListElement;

  private promptLevelEl!: HTMLElement;
  private promptTopicEl!: HTMLElement;
  private promptDeEl!: HTMLElement;
  private promptEnEl!: HTMLElement;
  private promptStarterEl!: HTMLElement;
  private promptVocabEl!: HTMLElement;
  private roleplayListEl!: HTMLUListElement;
  private promptNextBtn!: HTMLButtonElement;
  private topicChips = new Map<TopicFilter, HTMLButtonElement>();

  private phraseFilterChips = new Map<PhraseFilter, HTMLButtonElement>();
  private phraseStripEl!: HTMLElement;
  private pronLevelEl!: HTMLElement;
  private pronDeEl!: HTMLElement;
  private pronEnEl!: HTMLElement;
  private pronPhoneticEl!: HTMLElement;
  private soundGuidePanel!: HTMLElement;
  private meterBarsWrap!: HTMLElement;
  private meterBars: HTMLElement[] = [];
  private pronResultEl!: HTMLElement;
  private speakCheckBtn!: HTMLButtonElement;
  private typingFallbackWrap!: HTMLElement;
  private typingInput!: HTMLInputElement;

  private statMasteredEl!: HTMLElement;
  private statWeakEl!: HTMLElement;
  private statStreakEl!: HTMLElement;
  private weakListEl!: HTMLUListElement;
  private vaultDrillBtn!: HTMLButtonElement;

  constructor(rtc: RoomRtcEngine, toast: (msg: string) => void) {
    this.rtc = rtc;
    this.toast = toast;
    this.dialog = this.createDialogDom();
    document.body.appendChild(this.dialog);
    this.buildDeck();
    this.wireShortcuts();
    this.renderAll();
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

  private createDialogDom(): HTMLDialogElement {
    const existing = document.getElementById('deutschDialog');
    if (existing instanceof HTMLDialogElement) {
      existing.replaceChildren();
    }
    const dialog =
      existing instanceof HTMLDialogElement ? existing : document.createElement('dialog');
    dialog.id = 'deutschDialog';
    dialog.setAttribute('aria-labelledby', 'deutschTitle');

    // Header
    const head = this.el('div', 'de-head');
    const headLeft = this.el('div');
    const kickerRow = this.el('div', 'de-kicker-row');
    const brandBadge = this.el('span', 'de-badge', 'DEUTSCH LAB · de-DE');
    this.modeBadgeEl = this.el('span', 'de-badge', 'SOLO PRACTICE');
    kickerRow.append(brandBadge, this.modeBadgeEl);

    this.titleEl = this.el('h2', 'de-title', 'German Signal Studio');
    this.titleEl.id = 'deutschTitle';
    headLeft.append(kickerRow, this.titleEl);

    const closeBtn = this.el('button', 'btn-glass icon-btn', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close Deutsch Lab');
    closeBtn.addEventListener('click', () => this.close());
    head.append(headLeft, closeBtn);

    // Tab Navigation
    const tabs = this.el('div', 'de-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Deutsch Lab modes');
    const tabDefs: Array<[DeutschTab, string]> = [
      ['examiner', 'AI Examiner'],
      ['pronounce', 'Day 1 · Speak'],
      ['prompts', 'Roleplay'],
      ['blitz', 'Der / Die / Das'],
      ['vault', 'Vault & Rules'],
    ];
    for (const [id, label] of tabDefs) {
      const btn = this.el('button', 'de-tab', label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === this.activeTab));
      btn.addEventListener('click', () => {
        synth.tap();
        this.switchTab(id);
      });
      this.tabButtons.set(id, btn);
      tabs.appendChild(btn);
    }

    const blitzPanel = this.buildBlitzPanel();
    const promptsPanel = this.buildPromptsPanel();
    const pronouncePanel = this.buildPronouncePanel();
    const vaultPanel = this.buildVaultPanel();

    this.tabPanels.set('pronounce', pronouncePanel);
    this.tabPanels.set('prompts', promptsPanel);
    this.tabPanels.set('blitz', blitzPanel);
    this.tabPanels.set('vault', vaultPanel);

    for (const [id, panel] of this.tabPanels.entries()) {
      panel.hidden = id !== this.activeTab;
    }

    const exam = this.el('section','examiner-panel'); exam.hidden = true;
    this.tabPanels.set('examiner',exam);
    dialog.append(head, tabs, pronouncePanel, promptsPanel, blitzPanel, vaultPanel, exam);

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close();
    });
    dialog.addEventListener('close', () => {
      this.stopRecognition();
      this.stopSpeech();
    });

    return dialog;
  }

  private buildBlitzPanel(): HTMLElement {
    const panel = this.el('section');
    panel.setAttribute('aria-label', 'Der Die Das Blitz');

    const toolbar = this.el('div', 'de-toolbar');
    const chipRow = this.el('div', 'de-chip-row');
    for (const lvl of ['ALL', 'A1', 'A2', 'B1'] as LevelFilter[]) {
      const btn = this.el('button', 'de-chip', lvl);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(lvl === this.levelFilter));
      btn.addEventListener('click', () => {
        synth.tap();
        this.drillMissedOnly = false;
        this.levelFilter = lvl;
        this.roundSeed = randomSeed();
        this.buildDeck();
        this.renderBlitz();
      });
      this.levelChips.set(lvl, btn);
      chipRow.appendChild(btn);
    }
    this.drillBtn = this.el('button', 'de-chip', 'Drill Missed (0)');
    this.drillBtn.type = 'button';
    this.drillBtn.setAttribute('aria-pressed', 'false');
    this.drillBtn.addEventListener('click', () => {
      synth.tap();
      if (Object.keys(this.vault.weakMap).length === 0) {
        this.toast('No missed words saved yet. Great accuracy!');
        return;
      }
      this.drillMissedOnly = !this.drillMissedOnly;
      this.roundSeed = randomSeed();
      this.buildDeck();
      this.renderBlitz();
    });
    chipRow.appendChild(this.drillBtn);

    const metrics = this.el('div', 'de-metrics');
    this.blitzCounterEl = this.el('span', '', 'CARD 01/10');
    const scoreWrap = this.el('span', '', 'SCORE ');
    this.blitzScoreEl = this.el('strong', '', '0');
    scoreWrap.appendChild(this.blitzScoreEl);
    const streakWrap = this.el('span', '', 'STREAK ');
    this.blitzStreakEl = this.el('strong', '', '0');
    streakWrap.appendChild(this.blitzStreakEl);
    metrics.append(this.blitzCounterEl, scoreWrap, streakWrap);
    toolbar.append(chipRow, metrics);

    const card = this.el('div', 'de-card');
    const meta = this.el('div', 'de-card-meta');
    this.blitzLevelEl = this.el('span', '', 'A1 · HOME');
    const shortcutHint = this.el('span', '', 'KEYS 1 / 2 / 3');
    meta.append(this.blitzLevelEl, shortcutHint);

    this.blitzWordEl = this.el('h3', 'de-specimen', 'Tisch');
    this.blitzEnEl = this.el('p', 'de-sub', 'table');
    this.blitzPluralEl = this.el('p', 'de-plural', '');
    card.append(meta, this.blitzWordEl, this.blitzEnEl, this.blitzPluralEl);

    const artGrid = this.el('div', 'de-article-grid');
    const defs: Array<[Article, string]> = [
      ['der', '1'],
      ['die', '2'],
      ['das', '3'],
    ];
    for (const [art, keyNum] of defs) {
      const btn = this.el('button', 'de-art-btn');
      btn.type = 'button';
      btn.dataset.art = art;
      const label = this.el('span', '', art);
      const kbd = this.el('kbd', '', keyNum);
      btn.append(label, kbd);
      btn.addEventListener('click', () => this.answerArticle(art));
      this.artButtons.set(art, btn);
      artGrid.appendChild(btn);
    }

    this.blitzFeedbackEl = this.el('div', 'de-feedback', 'New to German? Tap Hear, pick der / die / das, and learn the ending rule.');
    this.blitzRuleEl = this.el('p', 'de-rule-note hidden');

    const actions = this.el('div', 'de-actions');
    const hearBtn = this.el('button', 'btn-glass', 'Hear 1.0× Normal');
    hearBtn.type = 'button';
    hearBtn.addEventListener('click', () => {
      const noun = this.currentNoun();
      if (noun) this.speak(`${noun.article} ${noun.noun}`, 1);
    });

    const slowHear = this.el('button','btn-glass','0.8× Slow Learner');
    slowHear.onclick = () => {
      const noun = this.currentNoun();
      if (noun) this.speak(noun.article+' '+noun.noun,0.8);
    };
    actions.append(slowHear);
    this.blitzAutoBtn = this.el('button', 'de-chip', 'Auto-speak: ON');
    this.blitzAutoBtn.type = 'button';
    this.blitzAutoBtn.setAttribute('aria-pressed', 'true');
    this.blitzAutoBtn.addEventListener('click', () => {
      synth.tap();
      this.autoSpeakBlitz = !this.autoSpeakBlitz;
      this.blitzAutoBtn.textContent = this.autoSpeakBlitz ? 'Auto-speak: ON' : 'Auto-speak: OFF';
      this.blitzAutoBtn.setAttribute('aria-pressed', String(this.autoSpeakBlitz));
    });

    this.blitzNextBtn = this.el('button', 'btn-accent', 'Next card');
    this.blitzNextBtn.type = 'button';
    this.blitzNextBtn.addEventListener('click', () => {
      synth.tap();
      this.advanceCard();
    });

    this.blitzSyncBtn = this.el('button', 'btn-glass', 'Sync room round');
    this.blitzSyncBtn.type = 'button';
    this.blitzSyncBtn.addEventListener('click', () => {
      synth.lockIn();
      this.roundSeed = randomSeed();
      this.drillMissedOnly = false;
      this.buildDeck();
      this.peerScores.clear();
      this.sendRoomPacket({
        action: 'round-sync',
        seed: this.roundSeed,
        level: this.levelFilter,
      });
      this.renderBlitz();
      this.toast('Synced new Deutsch round to room peers.');
    });
    actions.append(hearBtn, this.blitzAutoBtn, this.blitzNextBtn, this.blitzSyncBtn);

    this.scoreboardWrap = this.el('div', 'de-scoreboard hidden');
    const sbHead = this.el('span', 'de-badge is-live', 'LIVE ROOM SCOREBOARD');
    this.scoreListEl = this.el('ul', 'de-score-list');
    this.scoreboardWrap.append(sbHead, this.scoreListEl);

    panel.append(toolbar, card, artGrid, this.blitzFeedbackEl, this.blitzRuleEl, actions, this.scoreboardWrap);
    return panel;
  }

  private buildPromptsPanel(): HTMLElement {
    const panel = this.el('section');
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Live Speaking Room Prompts');

    const toolbar = this.el('div', 'de-toolbar');
    const chipRow = this.el('div', 'de-chip-row');
    for (const topic of ['All', 'Café', 'Travel', 'Work', 'Small Talk', 'Tech'] as TopicFilter[]) {
      const btn = this.el('button', 'de-chip', topic);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(topic === this.topicFilter));
      btn.addEventListener('click', () => {
        synth.tap();
        this.topicFilter = topic;
        this.promptIndex = 0;
        this.renderPrompts();
      });
      this.topicChips.set(topic, btn);
      chipRow.appendChild(btn);
    }
    toolbar.appendChild(chipRow);

    const card = this.el('div', 'de-card');
    const meta = this.el('div', 'de-card-meta');
    this.promptTopicEl = this.el('span', '', 'TOPIC');
    this.promptLevelEl = this.el('span', '', 'CEFR A1');
    meta.append(this.promptTopicEl, this.promptLevelEl);

    this.promptDeEl = this.el('h3', 'de-specimen');
    this.promptDeEl.style.fontSize = 'clamp(19px, 3vw, 23px)';
    this.promptEnEl = this.el('p', 'de-sub');
    this.promptStarterEl = this.el('p', 'de-starter');
    this.promptVocabEl = this.el('div', 'de-vocab-grid');

    const roleplayBox = this.el('div', 'de-roleplay-wrap');
    const roleplayHead = this.el('span', 'de-badge is-live', '2-PERSON VOICE ROLEPLAY SCRIPT (A & B)');
    this.roleplayListEl = this.el('ul', 'de-roleplay-list');
    roleplayBox.append(roleplayHead, this.roleplayListEl);

    card.append(meta, this.promptDeEl, this.promptEnEl, this.promptStarterEl, this.promptVocabEl, roleplayBox);

    const actions = this.el('div', 'de-actions');
    const toggleEnBtn = this.el('button', 'btn-glass', 'Hide English cue');
    toggleEnBtn.type = 'button';
    toggleEnBtn.addEventListener('click', () => {
      synth.tap();
      this.showPromptEn = !this.showPromptEn;
      toggleEnBtn.textContent = this.showPromptEn ? 'Hide English cue' : 'Show English cue';
      this.promptEnEl.classList.toggle('hidden', !this.showPromptEn);
    });

    const hearBtn = this.el('button', 'btn-glass', 'Read prompt (de-DE)');
    hearBtn.type = 'button';
    hearBtn.addEventListener('click', () => {
      const p = this.currentPrompt();
      this.speak(p.promptDe, 1);
    });

    this.promptNextBtn = this.el('button', 'btn-accent', 'Next prompt');
    this.promptNextBtn.type = 'button';
    this.promptNextBtn.addEventListener('click', () => {
      synth.tap();
      const pool = this.filteredPrompts();
      this.promptIndex = (this.promptIndex + 1) % pool.length;
      this.renderPrompts();
      if (this.rtc.joined) {
        this.sendRoomPacket({
          action: 'prompt',
          promptIndex: this.promptIndex,
          topic: this.topicFilter,
        });
      }
    });

    actions.append(toggleEnBtn, hearBtn, this.promptNextBtn);
    panel.append(toolbar, card, actions);
    return panel;
  }

  private buildPronouncePanel(): HTMLElement {
    const panel = this.el('section');
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Day 1 Survival German and Pronunciation Check');

    const toolbar = this.el('div', 'de-toolbar');
    const filterRow = this.el('div', 'de-chip-row');
    const filterDefs: Array<[PhraseFilter, string]> = [
      ['DAY1', 'Day 1 Basics'],
      ['A1', 'A1'],
      ['A2', 'A2'],
      ['B1', 'B1'],
      ['ALL', 'ALL'],
    ];
    for (const [lvl, label] of filterDefs) {
      const btn = this.el('button', 'de-chip', label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(lvl === this.phraseFilter));
      btn.addEventListener('click', () => {
        synth.tap();
        this.phraseFilter = lvl;
        this.phraseIndex = 0;
        this.renderPronounce();
      });
      this.phraseFilterChips.set(lvl, btn);
      filterRow.appendChild(btn);
    }

    const guideBtn = this.el('button', 'de-chip', 'How letters sound');
    guideBtn.type = 'button';
    guideBtn.setAttribute('aria-pressed', 'false');
    guideBtn.addEventListener('click', () => {
      synth.tap();
      const hidden = this.soundGuidePanel.classList.toggle('hidden');
      guideBtn.setAttribute('aria-pressed', String(!hidden));
    });
    toolbar.append(filterRow, guideBtn);

    this.soundGuidePanel = this.el('div', 'de-sound-guide hidden');
    const sgTitle = this.el('span', 'de-badge', '20-SECOND READING CHEAT SHEET');
    const sgGrid = this.el('div', 'de-sound-grid');
    for (const item of GERMAN_SOUND_GUIDE) {
      const box = this.el('div', 'de-sound-item');
      const sym = this.el('strong', '', item.symbol);
      const desc = this.el('small', '', `${item.sound} · ${item.example}`);
      box.append(sym, desc);
      sgGrid.appendChild(box);
    }
    this.soundGuidePanel.append(sgTitle, sgGrid);

    this.phraseStripEl = this.el('div', 'de-phrase-list');
    this.phraseStripEl.setAttribute('aria-label', 'Choose a phrase');

    const card = this.el('div', 'de-card');
    const meta = this.el('div', 'de-card-meta');
    this.pronLevelEl = this.el('span', '', 'DAY 1 · SURVIVAL');
    const voiceHint = this.el('span', '', 'VOICE de-DE');
    meta.append(this.pronLevelEl, voiceHint);

    this.pronDeEl = this.el('h3', 'de-specimen');
    this.pronDeEl.style.fontSize = 'clamp(22px, 3.4vw, 28px)';
    this.pronEnEl = this.el('p', 'de-sub');
    this.pronPhoneticEl = this.el('p', 'de-phonetic');

    this.meterBarsWrap = this.el('div', 'de-meter-bars');
    this.meterBarsWrap.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 12; i++) {
      const bar = this.el('i');
      this.meterBars.push(bar);
      this.meterBarsWrap.appendChild(bar);
    }

    this.pronResultEl = this.el('div', 'de-feedback', 'Start here: play 0.8× Slow Learner, read the phonetic line, then repeat aloud.');
    card.append(meta, this.pronDeEl, this.pronEnEl, this.pronPhoneticEl, this.meterBarsWrap, this.pronResultEl);

    const actions = this.el('div', 'de-actions');
    const normalBtn = this.el('button', 'btn-glass', '1.0× Normal');
    normalBtn.type = 'button';
    normalBtn.addEventListener('click', () => {
      const p = this.currentPhrase();
      this.speak(p.de, 1.0);
    });

    const slowBtn = this.el('button', 'btn-glass', 'Play 0.8× Slow Learner');
    slowBtn.type = 'button';
    slowBtn.addEventListener('click', () => {
      const p = this.currentPhrase();
      this.speak(p.de, 0.8);
    });

    this.speakCheckBtn = this.el('button', 'btn-accent', 'Speak & Check');
    this.speakCheckBtn.type = 'button';
    this.speakCheckBtn.addEventListener('click', () => this.toggleSpeakCheck());

    const nextPhraseBtn = this.el('button', 'btn-glass', 'Next phrase');
    nextPhraseBtn.type = 'button';
    nextPhraseBtn.addEventListener('click', () => {
      synth.tap();
      this.stopRecognition();
      const list = this.filteredPhrases();
      this.phraseIndex = (this.phraseIndex + 1) % list.length;
      this.pronResultEl.className = 'de-feedback';
      this.pronResultEl.textContent = 'Play 0.8× Slow Learner, read the phonetic line, then repeat aloud.';
      this.renderPronounce();
    });

    const toggleTypeBtn = this.el('button', 'btn-glass', 'Type check');
    toggleTypeBtn.type = 'button';
    toggleTypeBtn.addEventListener('click', () => {
      synth.tap();
      const hidden = this.typingFallbackWrap.classList.toggle('hidden');
      if (!hidden) this.typingInput.focus();
    });

    actions.append(normalBtn, slowBtn, this.speakCheckBtn, toggleTypeBtn, nextPhraseBtn);

    // Fallback Typing Practice when Web SpeechRecognition is unavailable
    this.typingFallbackWrap = this.el('div', 'de-typing-fallback hidden');
    this.typingInput = this.el('input', 'dark-input');
    this.typingInput.placeholder = 'Typing Practice Mode: type the German phrase above';
    this.typingInput.setAttribute('aria-label', 'Type the German phrase to check accuracy');
    const checkTypeBtn = this.el('button', 'btn-accent', 'Check typing');
    checkTypeBtn.type = 'button';
    const evaluateTyped = () => {
      const phrase = this.currentPhrase();
      const typed = this.typingInput.value.trim();
      if (!typed) return;
      const pct = similarityPercent(phrase.de, typed);
      this.showPronunciationScore(pct, typed);
    };
    checkTypeBtn.addEventListener('click', evaluateTyped);
    this.typingInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        evaluateTyped();
      }
    });
    this.typingFallbackWrap.append(this.typingInput, checkTypeBtn);

    if (!this.hasSpeechRecognition()) {
      this.speakCheckBtn.hidden = true;
      toggleTypeBtn.hidden = true;
      this.typingFallbackWrap.classList.remove('hidden');
      this.pronResultEl.textContent =
        'SpeechRecognition is unavailable in this browser — Typing Practice Mode is active.';
    }

    panel.append(toolbar, this.soundGuidePanel, this.phraseStripEl, card, actions, this.typingFallbackWrap);
    return panel;
  }

  private buildVaultPanel(): HTMLElement {
    const panel = this.el('section');
    panel.hidden = true;
    panel.setAttribute('aria-label', 'Spaced Repetition Progress Vault');

    const stats = this.el('div', 'de-vault-stats');
    const mkStat = (label: string): [HTMLElement, HTMLElement] => {
      const box = this.el('div', 'de-stat-box');
      const lbl = this.el('span', '', label);
      const val = this.el('strong', '', '0');
      box.append(lbl, val);
      return [box, val];
    };
    const [mBox, mVal] = mkStat('MASTERED');
    const [wBox, wVal] = mkStat('WEAK / MISSED');
    const [sBox, sVal] = mkStat('DAY STREAK');
    this.statMasteredEl = mVal;
    this.statWeakEl = wVal;
    this.statStreakEl = sVal;
    stats.append(mBox, wBox, sBox);

    const actions = this.el('div', 'de-actions');
    this.vaultDrillBtn = this.el('button', 'btn-accent', 'Drill Missed Words');
    this.vaultDrillBtn.type = 'button';
    this.vaultDrillBtn.addEventListener('click', () => {
      synth.tap();
      if (Object.keys(this.vault.weakMap).length === 0) {
        this.toast('No missed words in vault yet.');
        return;
      }
      this.drillMissedOnly = true;
      this.roundSeed = randomSeed();
      this.buildDeck();
      this.switchTab('blitz');
    });

    const resetBtn = this.el('button', 'btn-glass', 'Reset progress');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      this.vault = {
        masteredIds: [],
        weakMap: {},
        streakDays: 0,
        lastStudyDate: '',
        totalCorrect: 0,
        totalAttempts: 0,
      };
      saveVault(this.vault);
      this.drillMissedOnly = false;
      this.buildDeck();
      this.renderAll();
      this.toast('Deutsch Lab progress cleared.');
    });
    actions.append(this.vaultDrillBtn, resetBtn);

    const weakCard = this.el('div', 'de-card');
    weakCard.style.marginTop = '14px';
    const weakHead = this.el('span', 'de-badge', 'MISSED ARTICLES QUEUE');
    this.weakListEl = this.el('ul', 'de-weak-list');
    weakCard.append(weakHead, this.weakListEl);

    const rulesCard = this.el('div', 'de-card');
    const rulesHead = this.el('span', 'de-badge is-live', 'BEGINNER ARTICLE SHORTCUTS (DER / DIE / DAS)');
    const rulesList = this.el('ul', 'de-weak-list');
    for (const r of ARTICLE_RULES) {
      const li = this.el('li', 'de-weak-item');
      const left = this.el('div');
      left.style.display = 'flex';
      left.style.alignItems = 'center';
      left.style.gap = '8px';
      const pill = this.el('span', `de-art-pill is-${r.article}`, r.article);
      const copy = this.el('span', 'text-sm', `${r.rule} (${r.examples})`);
      left.append(pill, copy);
      li.appendChild(left);
      rulesList.appendChild(li);
    }
    rulesCard.append(rulesHead, rulesList);

    panel.append(stats, actions, weakCard, rulesCard);
    return panel;
  }

  private hasSpeechRecognition(): boolean {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
  }

  private switchTab(tab: DeutschTab): void {
    if (tab === 'examiner') {
      const panel = this.tabPanels.get(tab)!;
      if (!panel.dataset.loaded) {
        panel.dataset.loaded = '1';
        void import('./examiner').then(({ mountExaminer }) => mountExaminer(panel,(score,mode) => {
          this.recordStudyDay();
          this.vault.exams=[...(this.vault.exams ?? []),{scoreOutOf15:score,mode,at:Date.now()}].slice(-20);
          saveVault(this.vault);
        })).catch(() => { delete panel.dataset.loaded; this.toast('Could not load the examiner.'); });
      }
    }
    this.activeTab = tab;
    for (const [id, btn] of this.tabButtons.entries()) {
      btn.setAttribute('aria-selected', String(id === tab));
    }
    for (const [id, panel] of this.tabPanels.entries()) {
      panel.hidden = id !== tab;
    }
    this.renderAll();
  }

  private buildDeck(): void {
    const missedIds = Object.keys(this.vault.weakMap)
      .filter((id) => NOUN_BY_ID.has(id))
      .sort((a, b) => (this.vault.weakMap[b] ?? 0) - (this.vault.weakMap[a] ?? 0));

    let pool: GermanNoun[];
    if (this.drillMissedOnly && missedIds.length > 0) {
      pool = missedIds.map((id) => NOUN_BY_ID.get(id)!).slice(0, 10);
      if (pool.length < 10) {
        const extra = GERMAN_NOUNS.filter((n) => !missedIds.includes(n.id));
        const rng = mulberry32(this.roundSeed);
        const shuffled = [...extra].sort(() => rng() - 0.5);
        pool = [...pool, ...shuffled.slice(0, 10 - pool.length)];
      }
    } else {
      const base =
        this.levelFilter === 'ALL'
          ? [...GERMAN_NOUNS]
          : GERMAN_NOUNS.filter((n) => n.level === this.levelFilter);
      const rng = mulberry32(this.roundSeed);
      pool = [...base].sort(() => rng() - 0.5).slice(0, 10);
    }

    this.deck = pool;
    this.cardIndex = 0;
    this.roundScore = 0;
    this.streak = 0;
    this.roundAnswered = 0;
    this.cardLocked = false;
  }

  private currentNoun(): GermanNoun | undefined {
    return this.deck[this.cardIndex];
  }

  private filteredPrompts() {
    if (this.topicFilter === 'All') return GERMAN_PROMPTS;
    const list = GERMAN_PROMPTS.filter((p) => p.topic === this.topicFilter);
    return list.length > 0 ? list : GERMAN_PROMPTS;
  }

  private currentPrompt() {
    const pool = this.filteredPrompts();
    return pool[this.promptIndex % pool.length];
  }

  private filteredPhrases() {
    if (this.phraseFilter === 'ALL') return GERMAN_PHRASES;
    const match = GERMAN_PHRASES.filter((p) => p.level === (this.phraseFilter as PhraseLevel));
    return match.length > 0 ? match : GERMAN_PHRASES;
  }

  private currentPhrase() {
    const pool = this.filteredPhrases();
    return pool[this.phraseIndex % pool.length];
  }

  private recordStudyDay(): void {
    const today = todayStamp();
    if (this.vault.lastStudyDate === today) return;
    if (this.vault.lastStudyDate) {
      const prev = new Date(`${this.vault.lastStudyDate}T00:00:00Z`).getTime();
      const cur = new Date(`${today}T00:00:00Z`).getTime();
      const diffDays = Math.round((cur - prev) / 86_400_000);
      this.vault.streakDays = diffDays === 1 ? this.vault.streakDays + 1 : 1;
    } else {
      this.vault.streakDays = 1;
    }
    this.vault.lastStudyDate = today;
  }

  private answerArticle(choice: Article): void {
    const noun = this.currentNoun();
    if (!noun || this.cardLocked) return;
    this.cardLocked = true;
    this.roundAnswered++;
    this.vault.totalAttempts++;
    this.recordStudyDay();

    const correct = choice === noun.article;
    if (correct) {
      this.streak++;
      this.roundScore += 10 + Math.min(10, this.streak * 2);
      this.vault.totalCorrect++;
      if (!this.vault.masteredIds.includes(noun.id)) {
        this.vault.masteredIds.push(noun.id);
      }
      if (this.vault.weakMap[noun.id]) {
        if (this.vault.weakMap[noun.id] <= 1) delete this.vault.weakMap[noun.id];
        else this.vault.weakMap[noun.id]--;
      }
      if (this.streak >= 3) synth.lockIn();
      else synth.tap(8);
    } else {
      this.streak = 0;
      this.vault.weakMap[noun.id] = (this.vault.weakMap[noun.id] ?? 0) + 1;
      synth.error();
    }
    saveVault(this.vault);

    for (const [art, btn] of this.artButtons.entries()) {
      btn.classList.toggle('is-correct', art === noun.article);
      btn.classList.toggle('is-wrong', !correct && art === choice);
    }

    this.blitzPluralEl.textContent = `Plural: ${noun.plural}`;
    this.blitzFeedbackEl.className = `de-feedback ${correct ? 'is-good' : 'is-bad'}`;
    this.blitzFeedbackEl.textContent = correct
      ? `Richtig! ${noun.article} ${noun.noun} (${noun.en})`
      : `Not quite — it is "${noun.article} ${noun.noun}" (${noun.en}). Added to Vault.`;
    this.blitzRuleEl.textContent = explainArticle(noun);
    this.blitzRuleEl.classList.remove('hidden');

    if (this.autoSpeakBlitz) {
      this.speak(`${noun.article} ${noun.noun}`, 1);
    }

    this.blitzNextBtn.textContent =
      this.cardIndex >= this.deck.length - 1 ? 'Start new round' : 'Next card';
    this.blitzScoreEl.textContent = String(this.roundScore);
    this.blitzStreakEl.textContent = String(this.streak);
    this.renderVault();

    if (this.rtc.joined) {
      this.peerScores.set('me', {
        peerId: 'me',
        name: `${this.rtc.name} · you`,
        score: this.roundScore,
        streak: this.streak,
        answered: this.roundAnswered,
        total: this.deck.length,
        seed: this.roundSeed,
      });
      this.sendRoomPacket({
        action: 'score',
        seed: this.roundSeed,
        score: this.roundScore,
        streak: this.streak,
        answered: this.roundAnswered,
        total: this.deck.length,
      });
      this.renderScoreboard();
    }
  }

  private advanceCard(): void {
    if (this.cardIndex >= this.deck.length - 1) {
      this.roundSeed = randomSeed();
      this.buildDeck();
    } else {
      this.cardIndex++;
      this.cardLocked = false;
    }
    this.renderBlitz();
  }

  private wireShortcuts(): void {
    window.addEventListener('keydown', (e) => {
      if (!this.dialog.open || this.activeTab !== 'blitz') return;
      if (/INPUT|TEXTAREA|SELECT/.test((e.target as Element)?.tagName ?? '')) return;
      if (e.key === '1') {
        e.preventDefault();
        this.answerArticle('der');
      } else if (e.key === '2') {
        e.preventDefault();
        this.answerArticle('die');
      } else if (e.key === '3') {
        e.preventDefault();
        this.answerArticle('das');
      } else if (e.key === 'Enter' && this.cardLocked) {
        e.preventDefault();
        this.advanceCard();
      }
    });
  }

  private sendRoomPacket(payload: Record<string, unknown>): void {
    if (!this.rtc.joined) return;
    // Relay via validated RoomSessionDO WebSocket + instant WebRTC DataChannel
    this.rtc.sendWs({ type: 'deutsch', ...payload });
    this.rtc.broadcast({ t: 'de-sync', ...payload });
  }

  handleRoomPacket(fromPeerId: string, fromName: string, raw: Record<string, unknown>): void {
    const action = typeof raw.action === 'string' ? raw.action : '';
    if (action === 'round-sync') {
      const seed = Number(raw.seed);
      const lvl = typeof raw.level === 'string' && DEUTSCH_LEVELS.has(raw.level)
        ? (raw.level as LevelFilter)
        : 'ALL';
      if (!Number.isInteger(seed) || seed < 1 || seed > 999_999) return;
      if (seed === this.roundSeed) return;
      this.roundSeed = seed;
      this.levelFilter = lvl;
      this.drillMissedOnly = false;
      this.peerScores.clear();
      this.buildDeck();
      this.renderAll();
      this.toast(`${fromName} synced a new Deutsch Lab round.`);
      return;
    }

    if (action === 'score') {
      const seed = Number(raw.seed);
      const score = Number(raw.score);
      const streak = Number(raw.streak);
      const answered = Number(raw.answered);
      const total = Number(raw.total);
      if (
        !Number.isInteger(score) ||
        score < 0 ||
        score > 500 ||
        !Number.isInteger(streak) ||
        streak < 0 ||
        streak > 50 ||
        !Number.isInteger(answered) ||
        answered < 0 ||
        answered > 50 ||
        !Number.isInteger(total) ||
        total < 1 ||
        total > 50
      ) {
        return;
      }
      this.peerScores.set(fromPeerId, {
        peerId: fromPeerId,
        name: fromName.slice(0, 24) || 'Peer',
        score,
        streak,
        answered,
        total,
        seed: Number.isInteger(seed) ? seed : this.roundSeed,
      });
      this.renderScoreboard();
      return;
    }

    if (action === 'prompt') {
      const idx = Number(raw.promptIndex);
      const topic =
        typeof raw.topic === 'string' && DEUTSCH_TOPICS.has(raw.topic)
          ? (raw.topic as TopicFilter)
          : 'All';
      if (!Number.isInteger(idx) || idx < 0 || idx > 199) return;
      this.topicFilter = topic;
      this.promptIndex = idx;
      this.renderPrompts();
    }
  }

  private speak(text: string, rate = 1): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.toast('Speech synthesis is unavailable in this browser.');
      return;
    }
    this.stopSpeech();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'de-DE';
    utter.rate = rate;
    const voices = window.speechSynthesis.getVoices();
    const deVoice = pickGermanVoice(voices);
    if (deVoice) utter.voice = deVoice;

    this.startMeterPulse();
    utter.onend = () => this.stopMeterPulse();
    utter.onerror = () => this.stopMeterPulse();
    window.speechSynthesis.speak(utter);
  }

  private stopSpeech(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    this.stopMeterPulse();
  }

  private startMeterPulse(): void {
    this.stopMeterPulse();
    this.meterBarsWrap.classList.add('is-active');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      this.meterBars.forEach((b, i) => {
        b.style.height = `${8 + ((i * 5) % 14)}px`;
      });
      return;
    }
    this.meterTimer = visibleInterval(() => {
      this.meterBars.forEach((b) => {
        b.style.height = `${4 + Math.floor(Math.random() * 18)}px`;
      });
    }, 95);
  }

  private stopMeterPulse(): void {
    if (this.meterTimer !== null) {
      this.meterTimer();
      this.meterTimer = null;
    }
    this.meterBarsWrap?.classList.remove('is-active');
    this.meterBars.forEach((b) => {
      b.style.height = '4px';
    });
  }

  private toggleSpeakCheck(): void {
    if (this.recActive) {
      this.stopRecognition();
      return;
    }
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      this.typingFallbackWrap.classList.remove('hidden');
      return;
    }

    const phrase = this.currentPhrase();
    const rec = new SR();
    rec.lang = 'de-DE';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.recActive = true;
    this.speakCheckBtn.textContent = 'Listening… (tap to stop)';
    this.startMeterPulse();

    rec.onresult = (ev) => {
      const spoken = ev.results?.[0]?.[0]?.transcript ?? '';
      const pct = similarityPercent(phrase.de, spoken);
      this.showPronunciationScore(pct, spoken);
    };
    rec.onerror = () => {
      this.pronResultEl.className = 'de-feedback is-bad';
      this.pronResultEl.textContent = 'Microphone speech capture did not complete. Try again or type below.';
      this.typingFallbackWrap.classList.remove('hidden');
      this.stopRecognition();
    };
    rec.onend = () => {
      this.stopRecognition();
    };

    try {
      rec.start();
    } catch {
      this.stopRecognition();
    }
  }

  private stopRecognition(): void {
    this.recActive = false;
    try {
      this.rec?.stop();
    } catch {
      // Ignore
    }
    this.rec = null;
    if (this.speakCheckBtn) this.speakCheckBtn.textContent = 'Speak & Check';
    this.stopMeterPulse();
  }

  private showPronunciationScore(pct: number, heard: string): void {
    const pass = pct >= 70;
    this.pronResultEl.className = `de-feedback ${pass ? 'is-good' : 'is-bad'}`;
    this.pronResultEl.textContent = `Match: ${pct}% · Heard: "${heard}"`;
    if (pass) synth.lockIn();
    else synth.error();
  }

  private renderBlitz(): void {
    for (const [lvl, btn] of this.levelChips.entries()) {
      btn.setAttribute('aria-pressed', String(!this.drillMissedOnly && lvl === this.levelFilter));
    }
    const missedCount = Object.keys(this.vault.weakMap).length;
    this.drillBtn.textContent = `Drill Missed (${missedCount})`;
    this.drillBtn.setAttribute('aria-pressed', String(this.drillMissedOnly));

    const noun = this.currentNoun();
    this.blitzCounterEl.textContent = `CARD ${String(this.cardIndex + 1).padStart(2, '0')}/${String(this.deck.length).padStart(2, '0')}`;
    this.blitzScoreEl.textContent = String(this.roundScore);
    this.blitzStreakEl.textContent = String(this.streak);

    for (const btn of this.artButtons.values()) {
      btn.classList.remove('is-correct', 'is-wrong');
    }

    if (noun) {
      this.blitzLevelEl.textContent = `${noun.level} · ${noun.topic.toUpperCase()}`;
      this.blitzWordEl.textContent = noun.noun;
      this.blitzEnEl.textContent = noun.en;
    }
    if (!this.cardLocked) {
      this.blitzPluralEl.textContent = '';
      this.blitzRuleEl.textContent = '';
      this.blitzRuleEl.classList.add('hidden');
      this.blitzFeedbackEl.className = 'de-feedback';
      this.blitzFeedbackEl.textContent = 'New to German? Tap Hear, pick der / die / das, and learn the ending rule.';
      this.blitzNextBtn.textContent = 'Skip card';
    }

    this.blitzSyncBtn.hidden = !this.rtc.joined;
    this.renderScoreboard();
  }

  private renderScoreboard(): void {
    const show = this.rtc.joined && this.peerScores.size > 0;
    this.scoreboardWrap.classList.toggle('hidden', !show);
    if (!show) return;
    const rows = Array.from(this.peerScores.values()).sort((a, b) => b.score - a.score);
    this.scoreListEl.replaceChildren(
      ...rows.map((row) => {
        const li = this.el('li', 'de-score-row');
        const name = this.el('strong', '', row.name);
        const stat = this.el(
          'span',
          '',
          `${row.score} pts · streak ${row.streak} · ${row.answered}/${row.total}`
        );
        li.append(name, stat);
        return li;
      })
    );
  }

  private renderPrompts(): void {
    for (const [topic, btn] of this.topicChips.entries()) {
      btn.setAttribute('aria-pressed', String(topic === this.topicFilter));
    }
    const p = this.currentPrompt();
    this.promptTopicEl.textContent = `${p.topic.toUpperCase()} · ${String((this.promptIndex % this.filteredPrompts().length) + 1).padStart(2, '0')}/${String(this.filteredPrompts().length).padStart(2, '0')}`;
    this.promptLevelEl.textContent = `CEFR ${p.level}`;
    this.promptDeEl.textContent = p.promptDe;
    this.promptEnEl.textContent = p.promptEn;
    this.promptEnEl.classList.toggle('hidden', !this.showPromptEn);
    this.promptStarterEl.textContent = `Starter: "${p.starterDe}"`;
    this.promptNextBtn.textContent = this.rtc.joined ? 'Next prompt (sync room)' : 'Next prompt';

    this.promptVocabEl.replaceChildren(
      ...p.vocab.map((item) => {
        const chip = this.el('button', 'de-vocab-chip');
        chip.type = 'button';
        chip.setAttribute('aria-expanded', 'false');
        const de = this.el('strong', '', item.de);
        const en = this.el('small', 'hidden', item.en);
        let pinned = false;
        let hovered = false;
        const sync = () => {
          const open = pinned || hovered;
          chip.setAttribute('aria-expanded', String(open));
          en.classList.toggle('hidden', !open);
        };
        chip.addEventListener('pointerenter', () => {
          hovered = true;
          sync();
        });
        chip.addEventListener('pointerleave', () => {
          hovered = false;
          sync();
        });
        chip.addEventListener('click', () => {
          pinned = !pinned;
          sync();
          this.speak(item.de, 0.9);
        });
        chip.append(de, en);
        return chip;
      })
    );

    const turns = TOPIC_ROLEPLAYS[p.topic];
    this.roleplayListEl.replaceChildren(
      ...turns.map((turn) => {
        const li = this.el('li', 'de-roleplay-row');
        const speaker = this.el('span', `de-speaker is-${turn.speaker.toLowerCase()}`, turn.speaker);
        const body = this.el('div', 'de-roleplay-copy');
        const deLine = this.el('strong', '', turn.de);
        const metaLine = this.el('small', '', `${turn.phonetic} — ${turn.en}`);
        body.append(deLine, metaLine);

        const playBtn = this.el('button', 'btn-glass', 'Play');
        playBtn.type = 'button';
        playBtn.style.minHeight = '40px';
        playBtn.style.padding = '0 10px';
        playBtn.addEventListener('click', () => {
          synth.tap();
          this.speak(turn.de, 0.85);
        });
        li.append(speaker, body, playBtn);
        return li;
      })
    );
  }

  private renderPronounce(): void {
    for (const [lvl, btn] of this.phraseFilterChips.entries()) {
      btn.setAttribute('aria-pressed', String(lvl === this.phraseFilter));
    }
    const pool = this.filteredPhrases();
    const safeIdx = this.phraseIndex % pool.length;
    const start = Math.max(0, safeIdx - 2);
    const slice = pool.slice(start, start + 6);
    this.phraseStripEl.replaceChildren(
      ...slice.map((ph, offset) => {
        const idx = start + offset;
        const btn = this.el('button', 'de-phrase-pill', ph.de);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', String(idx === safeIdx));
        btn.addEventListener('click', () => {
          synth.tap();
          this.phraseIndex = idx;
          this.renderPronounce();
        });
        return btn;
      })
    );

    const p = this.currentPhrase();
    this.pronLevelEl.textContent = `${p.level} · ${p.category.toUpperCase()} (${safeIdx + 1}/${pool.length})`;
    this.pronDeEl.textContent = p.de;
    this.pronEnEl.textContent = p.en;
    this.pronPhoneticEl.textContent = `Say it like: ${p.phonetic}`;
  }

  private renderVault(): void {
    const weakEntries = Object.entries(this.vault.weakMap)
      .filter(([id]) => NOUN_BY_ID.has(id))
      .sort((a, b) => b[1] - a[1]);
    this.statMasteredEl.textContent = String(this.vault.masteredIds.length);
    this.statWeakEl.textContent = String(weakEntries.length);
    this.statStreakEl.textContent = String(this.vault.streakDays);
    this.vaultDrillBtn.disabled = weakEntries.length === 0;

    if (weakEntries.length === 0) {
      const empty = this.el('li', 'de-weak-item');
      empty.appendChild(this.el('span', 'text-muted', 'No missed articles yet — play a round of Der/Die/Das Blitz.'));
      this.weakListEl.replaceChildren(empty);
      return;
    }

    this.weakListEl.replaceChildren(
      ...weakEntries.map(([id, misses]) => {
        const noun = NOUN_BY_ID.get(id)!;
        const li = this.el('li', 'de-weak-item');
        const left = this.el('div');
        left.style.display = 'flex';
        left.style.alignItems = 'center';
        left.style.gap = '8px';
        const pill = this.el('span', `de-art-pill is-${noun.article}`, noun.article);
        const word = this.el('strong', '', `${noun.noun} (${noun.en})`);
        left.append(pill, word);

        const right = this.el('div');
        right.style.display = 'flex';
        right.style.alignItems = 'center';
        right.style.gap = '8px';
        const missSpan = this.el('small', 'mono', `${misses}x`);
        missSpan.style.color = '#ef4444';
        const hearBtn = this.el('button', 'btn-glass', 'Play');
        hearBtn.type = 'button';
        hearBtn.style.minHeight = '36px';
        hearBtn.style.padding = '0 10px';
        hearBtn.addEventListener('click', () => this.speak(`${noun.article} ${noun.noun}`, 0.9));
        right.append(missSpan, hearBtn);

        li.append(left, right);
        return li;
      })
    );
  }

  renderAll(): void {
    this.modeBadgeEl.textContent = this.rtc.joined
      ? `ROOM SYNC · ${this.rtc.code}`
      : 'SOLO PRACTICE';
    this.modeBadgeEl.classList.toggle('is-live', this.rtc.joined);
    this.renderBlitz();
    this.renderPrompts();
    this.renderPronounce();
    this.renderVault();
  }

  hydrateFromMemory(raw: Record<string, unknown>): void {
    const incomingIds = Array.isArray(raw.masteredIds)
      ? raw.masteredIds.filter((id): id is string => typeof id === 'string' && NOUN_BY_ID.has(id))
      : [];
    const mergedIds = Array.from(new Set([...this.vault.masteredIds, ...incomingIds]));
    const weakMap: Record<string, number> = { ...this.vault.weakMap };
    if (raw.weakMap && typeof raw.weakMap === 'object' && !Array.isArray(raw.weakMap)) {
      for (const [k, v] of Object.entries(raw.weakMap)) {
        if (NOUN_BY_ID.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
          weakMap[k] = Math.max(weakMap[k] ?? 0, Math.min(99, Math.floor(v)));
        }
      }
    }
    const streakDays = typeof raw.streakDays === 'number' ? Math.floor(raw.streakDays) : 0;
    const totalCorrect = typeof raw.totalCorrect === 'number' ? Math.floor(raw.totalCorrect) : 0;
    const totalAttempts = typeof raw.totalAttempts === 'number' ? Math.floor(raw.totalAttempts) : 0;
    const lastStudyDate = typeof raw.lastStudyDate === 'string' ? raw.lastStudyDate.slice(0, 10) : '';

    this.vault = {
      exams: Array.from(new Map([...validScores(raw.exams), ...validScores(this.vault.exams)].map(v=>[v.at,v])).values()).sort((a,b)=>a.at-b.at).slice(-20),
      masteredIds: mergedIds,
      weakMap,
      streakDays: Math.max(this.vault.streakDays, streakDays),
      lastStudyDate:
        lastStudyDate > this.vault.lastStudyDate ? lastStudyDate : this.vault.lastStudyDate,
      totalCorrect: Math.max(this.vault.totalCorrect, totalCorrect),
      totalAttempts: Math.max(this.vault.totalAttempts, totalAttempts),
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.vault));
    } catch {
      // Ignore
    }
    this.renderVault();
  }

  open(tab?: DeutschTab): void {
    if (tab) this.switchTab(tab);
    this.renderAll();
    if (!this.dialog.open) this.dialog.showModal();
  }

  close(): void {
    this.stopRecognition();
    this.stopSpeech();
    if (this.dialog.open) this.dialog.close();
  }
}
