import type { ScoreboardEntry } from '../../worker/dj-scoreboard-protocol';
import type { RoomRtcEngine } from '../net/rtc';
import { synth } from '../audio/synth';
import {
  fetchGroups,
  fetchThreads,
  sendDmMessage,
  sendGroupMessage,
  uploadMediaFile,
} from '../net/comms-api';
import { renderDitheredFrame } from './thermal-dither';

let rankedEntries: ScoreboardEntry[] = [];
const scoreListeners = new Set<(entries: ScoreboardEntry[]) => void>();

export function receiveScoreboardPacket(packet: Record<string, unknown>): void {
  if (Array.isArray(packet.ranked)) {
    rankedEntries = packet.ranked as ScoreboardEntry[];
  } else if (packet.scoreboard && typeof packet.scoreboard === 'object') {
    const entries = (packet.scoreboard as { entries?: Record<string, ScoreboardEntry> }).entries ?? {};
    rankedEntries = Object.values(entries).sort((a, b) => b.totalPoints - a.totalPoints || b.wins - a.wins);
  }
  const pill = document.getElementById('roomScoreboardBtn');
  if (pill) {
    const top = rankedEntries[0];
    pill.classList.toggle('hidden', rankedEntries.length === 0);
    pill.textContent = top ? `🏆 ${top.name} · ${top.totalPoints}` : '🏆 Scores';
  }
  for (const cb of scoreListeners) cb(rankedEntries);
}

export function resetScoreboardClient(): void {
  rankedEntries = [];
  const pill = document.getElementById('roomScoreboardBtn');
  if (pill) {
    pill.classList.add('hidden');
    pill.textContent = '🏆 Scores';
  }
  for (const cb of scoreListeners) cb(rankedEntries);
}

export function getRankedScores(): ScoreboardEntry[] {
  return [...rankedEntries];
}

export function buildWinnerCardCanvas(
  roomCode: string,
  entries: ScoreboardEntry[],
  useThermalDither = false
): HTMLCanvasElement {
  const W = 720;
  const H = 960;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // Obsidian backdrop + faint CAD grid
  ctx.fillStyle = '#06080B';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= W; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y <= H; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Outer bezel
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, W - 48, H - 48);

  // Header
  ctx.fillStyle = '#00F0A0';
  ctx.font = '700 20px "JetBrains Mono Variable", monospace';
  ctx.fillText(`JANGAMAVAANI // ROOM #${roomCode || 'LIVE'}`, 52, 78);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 18px "JetBrains Mono Variable", monospace';
  ctx.fillText(new Date().toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }), 52, 108);

  ctx.fillStyle = '#EEF2F6';
  ctx.font = '800 50px "Plus Jakarta Sans Variable", system-ui, sans-serif';
  ctx.fillText('Game Night Recap', 52, 178);

  const mvp = entries[0];
  // MVP Crown Card
  ctx.fillStyle = 'rgba(0, 240, 160, 0.1)';
  ctx.strokeStyle = 'rgba(0, 240, 160, 0.6)';
  ctx.lineWidth = 2;
  ctx.fillRect(52, 214, W - 104, 152);
  ctx.strokeRect(52, 214, W - 104, 152);

  ctx.fillStyle = '#00F0A0';
  ctx.font = '700 18px "JetBrains Mono Variable", monospace';
  ctx.fillText('CROWNED MVP', 78, 254);
  ctx.fillStyle = '#EEF2F6';
  ctx.font = '800 44px "Plus Jakarta Sans Variable", system-ui, sans-serif';
  ctx.fillText((mvp?.name ?? 'TBD').slice(0, 18), 78, 308);
  ctx.fillStyle = '#38BDF8';
  ctx.font = '700 26px "JetBrains Mono Variable", monospace';
  ctx.fillText(`${mvp?.totalPoints ?? 0} PTS  ·  ${mvp?.wins ?? 0} WINS`, 78, 344);

  // Podium Rows
  let y = 414;
  entries.slice(0, 5).forEach((entry, idx) => {
    const isTop = idx === 0;
    ctx.fillStyle = isTop ? 'rgba(56, 189, 248, 0.14)' : 'rgba(13, 18, 27, 0.9)';
    ctx.strokeStyle = isTop ? 'rgba(56, 189, 248, 0.6)' : 'rgba(148, 163, 184, 0.25)';
    ctx.lineWidth = 1.5;
    ctx.fillRect(52, y, W - 104, 82);
    ctx.strokeRect(52, y, W - 104, 82);

    ctx.fillStyle = idx === 0 ? '#00F0A0' : idx === 1 ? '#38BDF8' : '#CBD5E1';
    ctx.font = '700 26px "JetBrains Mono Variable", monospace';
    ctx.fillText(`#${idx + 1}`, 74, y + 49);

    ctx.fillStyle = '#EEF2F6';
    ctx.font = '700 26px "Plus Jakarta Sans Variable", system-ui, sans-serif';
    ctx.fillText(entry.name.slice(0, 18), 132, y + 38);

    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 15px "JetBrains Mono Variable", monospace';
    ctx.fillText(
      `D&G ${entry.breakdown.drawGuess} · IMP ${entry.breakdown.impostor} · TRV ${entry.breakdown.trivia} · CHS ${entry.breakdown.chess}`,
      132,
      y + 66
    );

    ctx.fillStyle = '#00F0A0';
    ctx.textAlign = 'right';
    ctx.font = '700 28px "JetBrains Mono Variable", monospace';
    ctx.fillText(`${entry.totalPoints}`, W - 74, y + 50);
    ctx.textAlign = 'left';
    y += 94;
  });

  // Footer stamp
  ctx.fillStyle = '#38BDF8';
  ctx.font = '600 16px "JetBrains Mono Variable", monospace';
  ctx.fillText('OBSIDIAN HARDWARE EDITION  ·  BY ASH', 52, H - 56);

  if (!useThermalDither) return canvas;

  // Apply B&W Thermal Dither pass and composite cleanly back to 720x960
  const dithered = document.createElement('canvas');
  renderDitheredFrame(canvas, dithered, 'NOIR-DITHER', false);
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const octx = out.getContext('2d')!;
  octx.imageSmoothingEnabled = false;
  octx.drawImage(dithered, 0, 0, W, H);
  return out;
}

async function canvasToCompressedFile(canvas: HTMLCanvasElement): Promise<File> {
  const maxBytes = 295 * 1024;
  for (const q of [0.85, 0.72, 0.56]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', q));
    if (blob && blob.size > 0 && blob.size <= maxBytes) {
      return new File([blob], 'winner-recap.webp', { type: blob.type });
    }
  }
  const png = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
  if (!png) throw new Error('Could not export Winner Card.');
  return new File([png], 'winner-recap.png', { type: 'image/png' });
}

export class ScoreboardController {
  private rtc: RoomRtcEngine;
  private onToast: (msg: string) => void;
  private dialog: HTMLDialogElement;
  private bodyEl: HTMLElement;
  private previewCanvas: HTMLCanvasElement;
  private ditherToggle: HTMLInputElement;
  private shareTargetEl: HTMLSelectElement;

  constructor(rtc: RoomRtcEngine, onToast: (msg: string) => void) {
    this.rtc = rtc;
    this.onToast = onToast;

    const existing = document.getElementById('scoreboardDialog');
    if (existing instanceof HTMLDialogElement) existing.replaceChildren();
    const dlg = existing instanceof HTMLDialogElement ? existing : document.createElement('dialog');
    dlg.id = 'scoreboardDialog';
    dlg.className = 'instrument-panel sb-dialog';

    const head = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = 'Game Night Scoreboard';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn-glass icon-btn';
    closeBtn.setAttribute('aria-label', 'Close Scoreboard');
    closeBtn.textContent = '×';
    closeBtn.onclick = () => dlg.close();
    head.append(title, closeBtn);

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'sb-podium-list';

    this.ditherToggle = document.createElement('input');
    this.ditherToggle.type = 'checkbox';
    const ditherLbl = document.createElement('label');
    ditherLbl.className = 'sb-dither-toggle';
    ditherLbl.append(this.ditherToggle, document.createTextNode(' Apply B&W Thermal Dither to Winner Card'));
    this.ditherToggle.onchange = () => this.drawPreview();

    this.previewCanvas = document.createElement('canvas');
    this.previewCanvas.className = 'sb-recap-preview hidden';

    const actions = document.createElement('div');
    actions.className = 'panel-tools';

    const genBtn = document.createElement('button');
    genBtn.type = 'button';
    genBtn.className = 'btn-accent';
    genBtn.textContent = 'Share Winner Card';
    genBtn.onclick = () => {
      synth.tap();
      this.previewCanvas.classList.remove('hidden');
      this.drawPreview();
    };

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn-glass';
    dlBtn.textContent = 'Download Card';
    dlBtn.onclick = () => {
      const c = buildWinnerCardCanvas(this.rtc.code || 'LIVE', rankedEntries, this.ditherToggle.checked);
      const a = document.createElement('a');
      a.href = c.toDataURL('image/png');
      a.download = `jangamavaani-recap-${this.rtc.code || 'night'}.png`;
      a.click();
      this.onToast('Winner Card downloaded.');
    };

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-glass';
    resetBtn.textContent = 'Reset Night';
    resetBtn.onclick = () => {
      if (!this.rtc.joined) return;
      synth.tap();
      this.rtc.sendWs({ type: 'scoreboard:reset' });
      this.onToast('Game Night scores reset.');
    };

    actions.append(genBtn, dlBtn, resetBtn);

    const sendRow = document.createElement('div');
    sendRow.className = 'sb-send-row';
    this.shareTargetEl = document.createElement('select');
    this.shareTargetEl.className = 'dark-input';
    this.shareTargetEl.setAttribute('aria-label', 'Send Winner Card to squad or friend');
    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'btn-glass';
    sendBtn.textContent = 'Send to Squad / DM';
    sendBtn.onclick = async () => {
      const val = this.shareTargetEl.value;
      if (!val) {
        this.onToast('Sign in and pick a squad or @friend first.');
        return;
      }
      sendBtn.disabled = true;
      try {
        const c = buildWinnerCardCanvas(this.rtc.code || 'LIVE', rankedEntries, this.ditherToggle.checked);
        const file = await canvasToCompressedFile(c);
        const mediaKey = await uploadMediaFile(file, 'image');
        if (val.startsWith('grp:')) {
          await sendGroupMessage(val.slice(4), {
            kind: 'image',
            mediaKey,
            body: `Game Night Recap · Room #${this.rtc.code || 'LIVE'}`,
          });
        } else if (val.startsWith('dm:')) {
          await sendDmMessage(val.slice(3), {
            kind: 'image',
            mediaKey,
            body: `Game Night Recap · Room #${this.rtc.code || 'LIVE'}`,
          });
        }
        synth.lockIn();
        this.onToast('Winner Card sent!');
      } catch (err) {
        this.onToast(err instanceof Error ? err.message : 'Could not send Winner Card.');
      } finally {
        sendBtn.disabled = false;
      }
    };
    sendRow.append(this.shareTargetEl, sendBtn);

    dlg.append(head, this.bodyEl, ditherLbl, actions, this.previewCanvas, sendRow);
    document.body.appendChild(dlg);
    this.dialog = dlg;

    scoreListeners.add(() => {
      if (this.dialog.open) {
        this.renderRows();
        if (!this.previewCanvas.classList.contains('hidden')) this.drawPreview();
      }
    });
  }

  private drawPreview(): void {
    const rendered = buildWinnerCardCanvas(this.rtc.code || 'LIVE', rankedEntries, this.ditherToggle.checked);
    this.previewCanvas.width = rendered.width;
    this.previewCanvas.height = rendered.height;
    const ctx = this.previewCanvas.getContext('2d');
    ctx?.drawImage(rendered, 0, 0);
  }

  private renderRows(): void {
    this.bodyEl.replaceChildren();
    if (rankedEntries.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'comms-muted';
      empty.textContent = 'No points yet — finish a round of Draw & Guess, Impostor, Trivia Blitz, or 3D Chess!';
      this.bodyEl.appendChild(empty);
      return;
    }

    rankedEntries.forEach((entry, idx) => {
      const row = document.createElement('div');
      row.className = `sb-podium-row ${idx < 3 ? `is-rank-${idx + 1}` : ''}`;

      const rank = document.createElement('span');
      rank.className = 'mono sb-rank';
      rank.textContent = `#${idx + 1}`;

      const meta = document.createElement('div');
      meta.className = 'sb-meta';
      const name = document.createElement('strong');
      name.textContent = idx === 0 ? `👑 ${entry.name}` : entry.name;
      const br = document.createElement('small');
      br.className = 'mono';
      br.textContent = `D&G ${entry.breakdown.drawGuess} · IMP ${entry.breakdown.impostor} · TRV ${entry.breakdown.trivia} · CHS ${entry.breakdown.chess}`;
      meta.append(name, br);

      const pts = document.createElement('b');
      pts.className = 'mono sb-pts';
      pts.textContent = `${entry.totalPoints} pts`;

      row.append(rank, meta, pts);
      this.bodyEl.appendChild(row);
    });
  }

  private async loadTargets(): Promise<void> {
    this.shareTargetEl.replaceChildren();
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = 'Pick Squad or @friend…';
    this.shareTargetEl.appendChild(defOpt);
    try {
      const [groups, threads] = await Promise.all([
        fetchGroups().catch(() => []),
        fetchThreads().catch(() => []),
      ]);
      for (const g of groups) {
        const opt = document.createElement('option');
        opt.value = `grp:${g.id}`;
        opt.textContent = `${g.emoji || '⚡'} Squad: ${g.name}`;
        this.shareTargetEl.appendChild(opt);
      }
      for (const t of threads) {
        const opt = document.createElement('option');
        opt.value = `dm:${t.peer.username}`;
        opt.textContent = `@${t.peer.username} (${t.peer.displayName})`;
        this.shareTargetEl.appendChild(opt);
      }
    } catch {
      // Guest user — download remains available
    }
  }

  open(): void {
    this.renderRows();
    void this.loadTargets();
    if (!this.dialog.open) this.dialog.showModal();
  }
}
