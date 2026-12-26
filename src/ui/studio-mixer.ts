import type { RoomRtcEngine, VoiceFxId } from '../net/rtc';
import { FUNNY_VOICE_PRESETS, getFunnyVoicePreset } from '../audio/funnyVoicePresets';
import { synth } from '../audio/synth';
import { button, element, panel } from './instrument-panel';

/**
 * Room Audio Mixer (0%-150% per-peer levels + local mute) &
 * 10 Funny Character Voices DSP rack (5-col desktop grid, solo 10s loop preview).
 */
export function openMixer(rtc: RoomRtcEngine): void {
  const dialog = panel('Studio Mixer & Funny Voice FX');
  dialog.classList.add('mixer-panel');

  const fxSection = element('section');
  fxSection.className = 'mixer-section';

  const fxHeaderRow = element('div');
  fxHeaderRow.className = 'mixer-peer-head';
  const fxHead = element('h3', '10 Funny Character Voices');

  const offBtn = button('OFF (Raw Mic)', () => {
    synth.tap();
    void rtc.setVoiceFx('off').then(syncFxUi);
  });
  offBtn.classList.add('mixer-off-btn');
  fxHeaderRow.append(fxHead, offBtn);

  const fxStatus = element('small');
  fxStatus.className = 'mixer-hint';

  const fxGrid = element('div');
  fxGrid.className = 'mixer-fx-grid mixer-fx-grid-5';
  const fxButtons = new Map<VoiceFxId, HTMLButtonElement>();

  // Intensity slider + Headphones Monitor + 10s Solo Test bar
  const fxTools = element('div');
  fxTools.className = 'mixer-fx-tools';

  const intensityWrap = element('label');
  intensityWrap.className = 'mixer-intensity-wrap';
  const intensityLabel = element('span', `Intensity ${Math.round(rtc.getVoiceIntensity() * 100)}%`);
  intensityLabel.className = 'mono';
  const intensitySlider = element('input') as HTMLInputElement;
  intensitySlider.type = 'range';
  intensitySlider.min = '0';
  intensitySlider.max = '100';
  intensitySlider.value = String(Math.round(rtc.getVoiceIntensity() * 100));
  intensitySlider.setAttribute('aria-label', 'Voice FX intensity');
  intensitySlider.oninput = () => {
    const pct = Number(intensitySlider.value);
    intensityLabel.textContent = `Intensity ${pct}%`;
    rtc.setVoiceIntensity(pct / 100);
  };
  intensityWrap.append(intensityLabel, intensitySlider);

  const fxActionRow = element('div');
  fxActionRow.className = 'mixer-fx-actions';

  const monitorBtn = button('Self-Monitor: OFF', () => {
    synth.tap();
    rtc.setVoiceMonitor(!rtc.isVoiceMonitorOn());
    syncFxUi();
  });
  monitorBtn.classList.add('mixer-tool-btn');
  monitorBtn.title = 'Use headphones to prevent speaker feedback';

  const soloBtn = button('Record 10s Test', () => {
    synth.tap();
    void rtc
      .toggleVoiceSoloTest()
      .then(syncFxUi)
      .catch(() => {
        fxStatus.textContent = 'Allow mic access to record a 10-second solo loop preview.';
      });
  });
  soloBtn.classList.add('mixer-tool-btn', 'is-accent');

  const clearSoloBtn = button('Clear Clip', () => {
    synth.tap();
    rtc.getVoiceFxEngine().clearSoloClip();
    syncFxUi();
  });
  clearSoloBtn.classList.add('mixer-tool-btn');
  clearSoloBtn.hidden = true;

  fxActionRow.append(monitorBtn, soloBtn, clearSoloBtn);

  const monitorHint = element('small', 'Tip: Self-Monitor stays OFF by default — use headphones when monitoring live.');
  monitorHint.className = 'mixer-sub-note';
  fxTools.append(intensityWrap, fxActionRow, monitorHint);

  const syncFxUi = () => {
    const snap = rtc.getVoiceFxEngine().getSnapshot();
    const active = rtc.voiceFx;
    offBtn.setAttribute('aria-pressed', String(active === 'off'));
    offBtn.classList.toggle('is-bypassed', active === 'off');

    for (const [id, btn] of fxButtons.entries()) {
      btn.setAttribute('aria-pressed', String(active === id));
    }
    const spec = getFunnyVoicePreset(active);
    if (spec) {
      const workletTag =
        spec.id === 'arcade-8bit' && snap.workletMode === 'worklet'
          ? ' · AudioWorklet'
          : spec.id === 'arcade-8bit' && snap.workletMode === 'fallback'
            ? ' · Fallback DSP'
            : '';
      fxStatus.textContent = rtc.micOn
        ? `Live on mic: ${spec.icon} ${spec.label} (${spec.hint})${workletTag}`
        : `Armed: ${spec.icon} ${spec.label} — unmute mic or tap Record 10s Test`;
    } else {
      fxStatus.textContent = 'Bypassed (OFF) — raw dry microphone audio.';
    }

    const mon = rtc.isVoiceMonitorOn();
    monitorBtn.setAttribute('aria-pressed', String(mon));
    monitorBtn.textContent = mon ? 'Headphones Monitor: ON' : 'Self-Monitor: OFF';

    if (snap.soloState === 'recording') {
      soloBtn.textContent = `Stop Rec (${snap.soloSecLeft}s)`;
      soloBtn.setAttribute('aria-pressed', 'true');
    } else if (snap.soloState === 'playing') {
      soloBtn.textContent = 'Stop Loop Preview';
      soloBtn.setAttribute('aria-pressed', 'true');
    } else {
      soloBtn.textContent = snap.hasSoloClip ? 'Loop Solo Test' : 'Record 10s Test';
      soloBtn.setAttribute('aria-pressed', 'false');
    }
    clearSoloBtn.hidden = !snap.hasSoloClip || snap.soloState === 'recording';
  };

  for (const preset of FUNNY_VOICE_PRESETS) {
    const btn = element('button') as HTMLButtonElement;
    btn.type = 'button';
    btn.className = 'btn-glass mixer-fx-btn mixer-funny-card';
    btn.title = preset.hint;
    const icon = element('span', preset.icon);
    icon.className = 'mixer-fx-icon';
    const title = element('strong', preset.shortLabel);
    const sub = element('small', preset.hint);
    btn.append(icon, title, sub);
    btn.onclick = () => {
      synth.tap();
      void rtc.setVoiceFx(preset.id).then(syncFxUi).catch(() => {
        fxStatus.textContent = 'Allow mic access to activate live Voice FX.';
      });
    };
    fxButtons.set(preset.id, btn);
    fxGrid.append(btn);
  }
  fxSection.append(fxHeaderRow, fxStatus, fxGrid, fxTools);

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

  const unsubFx = rtc.getVoiceFxEngine().onStateChange(() => syncFxUi());
  const close = () => dialog.close();
  rtc.stage.addEventListener('members', renderPeers);
  rtc.stage.addEventListener('leave', close);
  dialog.addEventListener('close', () => {
    unsubFx();
    rtc.stage.removeEventListener('members', renderPeers);
    rtc.stage.removeEventListener('leave', close);
  });

  dialog.showModal();
  renderPeers();
}
