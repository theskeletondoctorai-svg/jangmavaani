import type { DjQueueState } from '../../worker/dj-scoreboard-protocol';
import type { RoomRtcEngine } from '../net/rtc';
import { synth } from '../audio/synth';
import { extractYouTubeId } from './watch';

const titleCache = new Map<string, string>();
let latestDjState: DjQueueState = {
  mode: 'watch',
  currentItem: null,
  queue: [],
  skipVotes: [],
  updatedAt: 0,
};
let latestSkipThreshold = 1;
const djListeners = new Set<(state: DjQueueState, threshold: number, advanced: boolean) => void>();

export function receiveDjStatePacket(packet: Record<string, unknown>): void {
  const dj = packet.dj as DjQueueState | undefined;
  if (!dj || typeof dj !== 'object' || !Array.isArray(dj.queue)) return;
  latestDjState = dj;
  if (typeof packet.skipThreshold === 'number' && Number.isFinite(packet.skipThreshold)) {
    latestSkipThreshold = Math.max(1, Math.floor(packet.skipThreshold));
  }
  const advanced = packet.advanced === true;
  for (const cb of djListeners) cb(latestDjState, latestSkipThreshold, advanced);
}

export function getLatestDjState(): { state: DjQueueState; skipThreshold: number } {
  return { state: latestDjState, skipThreshold: latestSkipThreshold };
}

export function resetDjClientState(): void {
  latestDjState = { mode: 'watch', currentItem: null, queue: [], skipVotes: [], updatedAt: 0 };
  latestSkipThreshold = 1;
  for (const cb of djListeners) cb(latestDjState, latestSkipThreshold, false);
}

function decodeBasicEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export async function resolveYouTubeTitle(videoId: string): Promise<string> {
  const cached = titleCache.get(videoId);
  if (cached) return cached;
  const fallback = `YouTube · ${videoId}`;
  try {
    const oembedUrl = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${videoId}`
    )}`;
    const res = await fetch(oembedUrl, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return fallback;
    const data = (await res.json()) as { title?: unknown; html?: unknown };
    const topTitle = typeof data.title === 'string' ? data.title.trim() : '';
    let resolved = topTitle;
    if (!resolved && typeof data.html === 'string') {
      const m = data.html.match(/\btitle="([^"]+)"/i);
      if (m?.[1]) resolved = decodeBasicEntities(m[1]).trim();
    }
    const finalTitle = resolved.slice(0, 72) || fallback;
    titleCache.set(videoId, finalTitle);
    return finalTitle;
  } catch {
    return fallback;
  }
}

export function createDjQueuePanel(
  rtc: RoomRtcEngine,
  mode: 'watch' | 'radio',
  onToast: (msg: string) => void
): { el: HTMLElement; destroy: () => void } {
  const wrap = document.createElement('section');
  wrap.className = 'dj-queue-box';
  wrap.setAttribute('aria-label', 'Shared DJ Queue');

  const head = document.createElement('div');
  head.className = 'dj-queue-head';
  const titleEl = document.createElement('strong');
  titleEl.textContent = 'Shared DJ Queue';
  const countBadge = document.createElement('span');
  countBadge.className = 'mono dj-queue-count';
  countBadge.textContent = '0 queued';
  head.append(titleEl, countBadge);

  const form = document.createElement('form');
  form.className = 'dj-queue-form';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'dark-input dj-queue-input';
  input.placeholder = 'Queue YouTube link or ID…';
  input.setAttribute('aria-label', 'YouTube URL to queue');
  const addBtn = document.createElement('button');
  addBtn.type = 'submit';
  addBtn.className = 'btn-glass';
  addBtn.textContent = '+ Queue';
  form.append(input, addBtn);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!rtc.joined) {
      onToast('Join a 4-digit room to use the Shared DJ Queue.');
      return;
    }
    const videoId = extractYouTubeId(input.value);
    if (!videoId) {
      onToast('Paste a valid YouTube link or 11-character ID.');
      return;
    }
    addBtn.disabled = true;
    input.value = '';
    const title = await resolveYouTubeTitle(videoId);
    rtc.sendWs({ type: 'dj:enqueue', videoId, title, mode });
    synth.tap();
    addBtn.disabled = false;
  });

  const nowRow = document.createElement('div');
  nowRow.className = 'dj-now-row';

  const listEl = document.createElement('div');
  listEl.className = 'dj-queue-list';

  const render = (state: DjQueueState, threshold: number) => {
    countBadge.textContent = `${state.queue.length} queued`;
    nowRow.replaceChildren();

    if (state.currentItem) {
      const info = document.createElement('div');
      info.className = 'dj-item-copy';
      const label = document.createElement('small');
      label.className = 'mono';
      label.textContent = `NOW SPINNING · ${state.currentItem.addedByName}`;
      const name = document.createElement('b');
      name.textContent = state.currentItem.title;
      info.append(label, name);

      const controls = document.createElement('div');
      controls.className = 'dj-item-actions';

      const myVoted = state.skipVotes.includes(rtc.myPeerId);
      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = `btn-glass ${myVoted ? 'is-voted' : ''}`;
      skipBtn.textContent = `Skip (${state.skipVotes.length}/${threshold})`;
      skipBtn.setAttribute('aria-pressed', String(myVoted));
      skipBtn.onclick = () => {
        synth.tap();
        rtc.sendWs({ type: 'dj:vote-skip' });
      };

      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'btn-glass';
      nextBtn.textContent = 'Next ⏭';
      nextBtn.onclick = () => {
        synth.tap();
        rtc.sendWs({ type: 'dj:advance', currentId: state.currentItem?.id ?? '' });
      };

      controls.append(skipBtn, nextBtn);
      nowRow.append(info, controls);
    } else {
      const empty = document.createElement('span');
      empty.className = 'dj-empty-note';
      empty.textContent = 'Queue is clear — add a YouTube track to spin together.';
      nowRow.appendChild(empty);
    }

    listEl.replaceChildren();
    state.queue.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'dj-queue-item';
      const copy = document.createElement('div');
      copy.className = 'dj-item-copy';
      const idxSpan = document.createElement('small');
      idxSpan.className = 'mono';
      idxSpan.textContent = `#${idx + 1} · ${item.addedByName}`;
      const tSpan = document.createElement('span');
      tSpan.textContent = item.title;
      copy.append(idxSpan, tSpan);
      row.appendChild(copy);

      if (item.addedByPeerId === rtc.myPeerId) {
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'btn-glass';
        rm.setAttribute('aria-label', `Remove ${item.title}`);
        rm.textContent = '×';
        rm.onclick = () => {
          synth.tap();
          rtc.sendWs({ type: 'dj:remove', itemId: item.id });
        };
        row.appendChild(rm);
      }
      listEl.appendChild(row);
    });
  };

  const listener = (state: DjQueueState, threshold: number) => render(state, threshold);
  djListeners.add(listener);
  render(latestDjState, latestSkipThreshold);

  wrap.append(head, form, nowRow, listEl);
  return {
    el: wrap,
    destroy: () => {
      djListeners.delete(listener);
    },
  };
}
