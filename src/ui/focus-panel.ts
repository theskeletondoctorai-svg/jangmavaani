import { FOCUS_STATIONS, FocusRadio } from '../audio/focus-radio';
import type { RoomRtcEngine } from '../net/rtc';
import { synth } from '../audio/synth';
import { extractYouTubeId } from './watch';
import { createDjQueuePanel } from './dj-queue-ui';
import { button, element, field, panel } from './instrument-panel';

const radio = new FocusRadio();
let syncEnabled = false;
let boundRtc: RoomRtcEngine | null = null;

export function handleFocusSyncPacket(packet: Record<string, unknown>): void {
  if (packet.type !== 'radio:sync') return;
  const videoId = typeof packet.videoId === 'string' ? packet.videoId : '';
  const title = typeof packet.title === 'string' ? packet.title : '';
  if (!videoId) return;
  const matched = FOCUS_STATIONS.find((s) => s.videoId === videoId);
  radio.playYouTube(videoId, matched?.label || title || 'Synced Station', matched?.id ?? 'custom');
  if (packet.playing === false && radio.playing) {
    radio.togglePlay();
  }
}

export function showFocus(rtc: RoomRtcEngine): void {
  if (boundRtc !== rtc) {
    boundRtc = rtc;
    rtc.stage.removeEventListener('leave', resetFocus);
    rtc.stage.addEventListener('leave', resetFocus, { once: true });
  }

  const dialog = panel('Focus Radio & Study Sprint');
  dialog.classList.add('focus-panel');

  const statusPill = element('p');
  statusPill.className = 'focus-status-line';

  // Curated stream pills
  const stationGrid = element('div');
  stationGrid.className = 'focus-station-grid';
  const presetBtns = new Map<string, HTMLButtonElement>();

  const broadcastSync = () => {
    if (syncEnabled && rtc.joined && radio.kind === 'youtube' && radio.videoId) {
      rtc.sendWs({
        type: 'radio:sync',
        videoId: radio.videoId,
        title: radio.title,
        playing: radio.playing,
      });
    }
  };

  for (const st of FOCUS_STATIONS) {
    const b = element('button') as HTMLButtonElement;
    b.type = 'button';
    b.className = 'btn-glass focus-station-btn';
    const strong = element('strong', st.label);
    const small = element('small', st.hint);
    b.append(strong, small);
    b.onclick = () => {
      synth.tap();
      radio.playPreset(st.id);
      broadcastSync();
    };
    presetBtns.set(st.id, b);
    stationGrid.append(b);
  }

  // Custom YouTube link row
  const ytRow = element('div');
  ytRow.className = 'focus-yt-row';
  const ytInput = element('input') as HTMLInputElement;
  ytInput.type = 'url';
  ytInput.placeholder = 'Paste any YouTube music / lo-fi link…';
  ytInput.setAttribute('aria-label', 'YouTube music link');
  const ytLoad = button('Play Link', () => {
    synth.tap();
    const id = extractYouTubeId(ytInput.value);
    if (!id) {
      statusPill.textContent = 'Enter a valid YouTube link or 11-char ID.';
      return;
    }
    radio.playYouTube(id, 'Custom YouTube Radio', 'custom');
    ytInput.value = '';
    broadcastSync();
  });
  ytRow.append(ytInput, ytLoad);

  // Local audio file picker
  const fileInput = element('input') as HTMLInputElement;
  fileInput.type = 'file';
  fileInput.accept = 'audio/*';
  fileInput.hidden = true;
  fileInput.onchange = () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    radio.playLocalFile(file);
  };

  // Player preview slot (stays active cleanly in mini-bar on dialog close!)
  const playerSlot = element('div');
  playerSlot.className = 'focus-player-slot';

  // Volume + Mute + Play/Pause + Stop + Room Sync row
  const volume = element('input') as HTMLInputElement;
  volume.type = 'range';
  volume.min = '0';
  volume.max = '100';
  volume.value = String(Math.round(radio.volume * 100));
  volume.oninput = () => radio.setVolume(Number(volume.value) / 100);

  const playPauseBtn = button(radio.playing ? 'Pause' : 'Play', () => {
    synth.tap();
    radio.togglePlay();
    broadcastSync();
  });
  const muteBtn = button(radio.muted ? 'Unmute' : 'Mute', () => {
    synth.tap();
    radio.setMuted(!radio.muted);
  });
  const stopBtn = button('Stop', () => {
    synth.tap();
    radio.stop();
  });
  const localBtn = button('Pick Local Audio', () => {
    synth.tap();
    fileInput.click();
  });
  const syncToggle = element('label');
  syncToggle.className = 'focus-sync-toggle';
  const syncCb = element('input') as HTMLInputElement;
  syncCb.type = 'checkbox';
  syncCb.checked = syncEnabled;
  syncCb.onchange = () => {
    syncEnabled = syncCb.checked;
    if (syncEnabled) broadcastSync();
  };
  syncToggle.append(syncCb, document.createTextNode(' Sync station to room'));

  const transport = element('div');
  transport.className = 'panel-tools';
  transport.append(playPauseBtn, muteBtn, stopBtn, localBtn);

  // Study sprint section
  const clock = element('output');
  clock.className = 'sprint-clock';
  let timer = 0;
  const tick = () => {
    clearTimeout(timer);
    if (document.hidden) return;
    const c = rtc.stage.clock();
    if (c) {
      const sec = Math.ceil(c.remaining / 1000);
      clock.textContent = `${c.phase} · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
      timer = window.setTimeout(tick, Math.max(30, (c.remaining % 1000) + 5));
    } else {
      clock.textContent = 'Sprint Ready';
    }
  };

  const sprintRow = element('div');
  sprintRow.className = 'panel-tools';
  for (const minutes of [25, 50] as const) {
    sprintRow.append(
      button(`${minutes}m focus / ${minutes / 5}m break`, () => {
        synth.tap();
        rtc.sendWs({ type: 'sprint:start', minutes });
      })
    );
  }

  const refreshRadioUi = () => {
    for (const [id, btn] of presetBtns.entries()) {
      btn.setAttribute('aria-pressed', String(radio.stationId === id));
    }
    playPauseBtn.disabled = radio.kind === 'off';
    playPauseBtn.textContent = radio.playing ? 'Pause' : 'Play';
    muteBtn.setAttribute('aria-pressed', String(radio.muted));
    muteBtn.textContent = radio.muted ? 'Unmute' : 'Mute';
    stopBtn.disabled = radio.kind === 'off';
    playerSlot.classList.toggle('hidden', radio.kind === 'off');
    statusPill.textContent =
      radio.kind === 'off'
        ? 'Choose a curated Lo-Fi / Ambient stream, paste a YouTube link, or pick a local MP3.'
        : `${radio.playing ? 'Streaming' : 'Paused'}: ${radio.title} · Audio continues if you close this panel.`;
  };

  const unsubRadio = radio.onChange(refreshRadioUi);
  const djPanel = createDjQueuePanel(rtc, 'radio', (msg) => {
    statusPill.textContent = msg;
  });
  const close = () => dialog.close();
  rtc.stage.addEventListener('change', tick);
  rtc.stage.addEventListener('leave', close);
  document.addEventListener('visibilitychange', tick);
  dialog.addEventListener('close', () => {
    clearTimeout(timer);
    unsubRadio();
    djPanel.destroy();
    radio.attachDialogSlot(null);
    rtc.stage.removeEventListener('change', tick);
    rtc.stage.removeEventListener('leave', close);
    document.removeEventListener('visibilitychange', tick);
  });

  dialog.append(
    statusPill,
    stationGrid,
    ytRow,
    playerSlot,
    djPanel.el,
    fileInput,
    field('Radio Volume', volume),
    transport,
    syncToggle,
    clock,
    sprintRow
  );
  dialog.showModal();
  radio.attachDialogSlot(playerSlot);
  refreshRadioUi();
  tick();
}

function resetFocus(): void {
  syncEnabled = false;
  radio.stop();
  radio.attachDialogSlot(null);
}
