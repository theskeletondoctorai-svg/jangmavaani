import type { RoomRtcEngine, VoiceFxId } from '../net/rtc';
import { synth } from '../audio/synth';
import { button, element, panel } from './instrument-panel';

const VOICE_FX_PRESETS: ReadonlyArray<{ id: VoiceFxId; label: string; hint: string }> = [
  { id: 'clean', label: 'Studio Clean', hint: 'Natural mic (bypassed)' },
  { id: 'walkie', label: 'Walkie-Talkie', hint: 'Bandpass radio grit' },
  { id: 'deep', label: 'Deep Radio', hint: 'Warm bass broadcast' },
  { id: 'echo', label: 'Echo Hall', hint: 'Spacious cavern tail' },
  { id: 'chipmunk', label: 'Pitch Vibe', hint: 'High energetic pitch' },
];

/**
 * Room Audio Mixer (0%-150% per-peer levels + local mute) & Real-Time Web Audio Voice FX.
 */
export function openMixer(rtc: RoomRtcEngine): void {
  const dialog = panel('Studio Mixer & Voice FX');
  dialog.classList.add('mixer-panel');

  const fxSection = element('section');
  fxSection.className = 'mixer-section';
  const fxHead = element('h3', 'Outgoing Voice FX');
  const fxStatus = element('small');
  fxStatus.className = 'mixer-hint';

  const fxGrid = element('div');
  fxGrid.className = 'mixer-fx-grid';
  const fxButtons = new Map<VoiceFxId, HTMLButtonElement>();

  const syncFxUi = () => {
    for (const [id, btn] of fxButtons.entries()) {
      btn.setAttribute('aria-pressed', String(rtc.voiceFx === id));
    }
    const spec = VOICE_FX_PRESETS.find((p) => p.id === rtc.voiceFx);
    fxStatus.textContent = rtc.micOn
      ? `Active on mic: ${spec?.label ?? 'Studio Clean'} · ${spec?.hint ?? ''}`
      : `Preset armed: ${spec?.label ?? 'Studio Clean'} (unmute mic to transmit)`;
  };

  for (const preset of VOICE_FX_PRESETS) {
    const btn = element('button') as HTMLButtonElement;
    btn.type = 'button';
    btn.className = 'btn-glass mixer-fx-btn';
    const title = element('strong', preset.label);
    const sub = element('small', preset.hint);
    btn.append(title, sub);
    btn.onclick = () => {
      synth.tap();
      void rtc.setVoiceFx(preset.id).then(syncFxUi).catch(() => {
        fxStatus.textContent = 'Allow mic access to activate live Voice FX.';
      });
    };
    fxButtons.set(preset.id, btn);
    fxGrid.append(btn);
  }
  fxSection.append(fxHead, fxStatus, fxGrid);

  const peerSection = element('section');
  peerSection.className = 'mixer-section';
  const peerHeaderRow = element('div');
  peerHeaderRow.className = 'mixer-peer-head';
  const peerTitle = element('h3', 'Connected Friend Volumes (0%–150%)');
  const resetBtn = button('Reset 100%', () => {
    synth.tap();
    for (const m of rtc.members.values()) {
      rtc.setPeerMix(m.peerId, 1, false);
    }
    renderPeers();
  });
  peerHeaderRow.append(peerTitle, resetBtn);

  const peerList = element('div');
  peerList.className = 'mixer-peer-list';

  function renderPeers() {
    syncFxUi();
    peerList.replaceChildren();
    if (rtc.members.size === 0) {
      const empty = element('p', 'No friends connected yet. Sliders appear here once peers join.');
      empty.className = 'mixer-empty';
      peerList.append(empty);
      return;
    }

    for (const m of rtc.members.values()) {
      const row = element('div');
      row.className = 'mixer-peer-row';

      const top = element('div');
      top.className = 'mixer-peer-top';
      const nameEl = element('b', m.name);
      const pct = Math.round((m.volume ?? 1) * 100);
      const readout = element('span', m.localMuted ? 'Muted' : `${pct}%`);
      readout.className = 'mono mixer-readout';

      const muteBtn = button(m.localMuted ? 'Unmute' : 'Mute', () => {
        synth.tap();
        const nextMuted = !m.localMuted;
        rtc.setPeerMix(m.peerId, m.volume ?? 1, nextMuted);
        renderPeers();
      });
      muteBtn.classList.add('mixer-mute-btn');
      muteBtn.setAttribute('aria-pressed', String(Boolean(m.localMuted)));

      top.append(nameEl, readout, muteBtn);

      const slider = element('input') as HTMLInputElement;
      slider.type = 'range';
      slider.min = '0';
      slider.max = '150';
      slider.value = String(pct);
      slider.setAttribute('aria-label', `${m.name} volume`);
      slider.oninput = () => {
        const nextVol = Number(slider.value) / 100;
        readout.textContent = m.localMuted ? 'Muted' : `${slider.value}%`;
        rtc.setPeerMix(m.peerId, nextVol, Boolean(m.localMuted));
      };

      row.append(top, slider);
      peerList.append(row);
    }
  }

  peerSection.append(peerHeaderRow, peerList);
  dialog.append(fxSection, peerSection);

  const close = () => dialog.close();
  rtc.stage.addEventListener('members', renderPeers);
  rtc.stage.addEventListener('leave', close);
  dialog.addEventListener('close', () => {
    rtc.stage.removeEventListener('members', renderPeers);
    rtc.stage.removeEventListener('leave', close);
  });

  dialog.showModal();
  renderPeers();
}
