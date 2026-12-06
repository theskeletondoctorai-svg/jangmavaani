import type { RoomMember } from '../types';
import type { RoomRtcEngine } from './rtc';

export interface Rhythm {
  steps: number[];
  bpm: number;
  width: number;
}

function integer(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function isRhythm(value: unknown): value is Rhythm {
  if (!value || typeof value !== 'object') return false;
  const score = value as Partial<Rhythm>;
  return (
    Array.isArray(score.steps) &&
    score.steps.length === 8 &&
    score.steps.every((note) => integer(note, 0, 3)) &&
    integer(score.bpm, 72, 160) &&
    integer(score.width, 0, 100)
  );
}

export interface EchoReturn {
  member: RoomMember;
  started: number;
  ms: number | null;
}

export class LabLink extends EventTarget {
  received: { from: string; score: Rhythm } | null = null;
  returns = new Map<string, EchoReturn>();
  scanning = false;
  private scanId = '';
  private timer = 0;
  private receivedAt = new WeakMap<RoomMember, number>();
  private answeredAt = new WeakMap<RoomMember, number>();

  constructor(
    private rtc: RoomRtcEngine,
    private notify: (message: string) => void
  ) {
    super();
  }

  get peers(): RoomMember[] {
    return [...this.rtc.members.values()].filter(
      (m) => m.dc?.readyState === 'open'
    );
  }

  changed() {
    for (const [id, echo] of this.returns) {
      if (
        this.rtc.members.get(id) !== echo.member ||
        echo.member.dc?.readyState !== 'open'
      ) {
        this.returns.delete(id);
      }
    }
    if (
      this.scanning &&
      [...this.returns.values()].every((item) => item.ms !== null)
    )
      this.cancelSweep();
    this.dispatchEvent(new Event('change'));
  }

  sendRhythm(score: Rhythm): number {
    return this.rtc.joined ? this.rtc.broadcast({ t: 'lab-rhythm', score }) : 0;
  }

  sweep() {
    this.cancelSweep();
    this.returns.clear();
    const peers = this.peers;
    if (peers.length) this.scanId = crypto.randomUUID();
    for (const m of peers) {
      const started = performance.now();
      if (this.rtc.sendTo(m, { t: 'lab-echo', id: this.scanId })) {
        this.returns.set(m.peerId, { member: m, started, ms: null });
      }
    }
    this.scanning = this.returns.size > 0;
    if (this.scanning) {
      this.timer = window.setTimeout(() => {
        this.cancelSweep();
        this.changed();
      }, 3000);
    }
    this.changed();
  }

  handle(member: RoomMember, p: Record<string, unknown>): boolean {
    if (!this.rtc.joined || this.rtc.members.get(member.peerId) !== member)
      return false;
    const now = performance.now();
    switch (p.t) {
      case 'lab-rhythm':
        if (
          isRhythm(p.score) &&
          now - (this.receivedAt.get(member) ?? -Infinity) >= 900
        ) {
          this.receivedAt.set(member, now);
          this.received = { from: member.name, score: p.score };
          this.notify('Rhythm from ' + member.name + ' · Listen in Signal Lab');
          this.changed();
        }
        return true;
      case 'lab-echo':
        if (
          typeof p.id === 'string' &&
          /^[a-f\d-]{36}$/i.test(p.id) &&
          now - (this.answeredAt.get(member) ?? -Infinity) >= 350
        ) {
          this.answeredAt.set(member, now);
          this.rtc.sendTo(member, { t: 'lab-return', id: p.id });
        }
        return true;
      case 'lab-return': {
        const echo = this.returns.get(member.peerId);
        if (
          this.scanning &&
          p.id === this.scanId &&
          echo?.member === member &&
          echo.ms === null
        ) {
          echo.ms = now - echo.started;
          this.changed();
        }
        return true;
      }
      default:
        return false;
    }
  }

  private cancelSweep() {
    window.clearTimeout(this.timer);
    this.scanning = false;
    this.scanId = '';
  }

  reset() {
    this.cancelSweep();
    this.returns.clear();
    this.received = null;
    this.changed();
  }
}
