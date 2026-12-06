import '../styles/signal-lab.css';
import { synth } from '../audio/synth';
import { isRhythm, type LabLink, type Rhythm } from '../net/lab';
import { lightMode } from './preferences';
import { drawEcho, drawScore, stereoPan } from './lab-scope';

const presets: Record<string, Rhythm> = {
  beacon: { steps: [1, 0, 2, 0, 3, 2, 0, 1], bpm: 108, width: 70 },
  orbit: { steps: [1, 2, 3, 0, 1, 3, 2, 0], bpm: 132, width: 100 },
  drift: { steps: [3, 0, 0, 2, 0, 1, 0, 2], bpm: 82, width: 45 },
};
const pitches = [0, 220, 261.63, 329.63],
  names = ['Rest', 'A3', 'C4', 'E4'];
const key = 'jv.lab.rhythm.v1';
const copy = (s: Rhythm): Rhythm => ({ ...s, steps: [...s.steps] });

function readDraft(): Rhythm {
  try {
    const draft: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (isRhythm(draft)) return draft;
  } catch {}
  return copy(presets.beacon);
}

/** Schedule the actual voices on the audio clock; the display follows the same score. */
function voice(
  ctx: AudioContext,
  note: number,
  when: number,
  duration: number,
  pan: number
) {
  if (!note || !synth.isEnabled() || !synth.analyser || ctx.state !== 'running')
    return;
  const osc = ctx.createOscillator(),
    env = ctx.createGain();
  const stereo =
    typeof ctx.createStereoPanner === 'function'
      ? ctx.createStereoPanner()
      : null;
  osc.type = note === 1 ? 'triangle' : 'sine';
  osc.frequency.setValueAtTime(pitches[note] * 1.012, when);
  osc.frequency.exponentialRampToValueAtTime(pitches[note], when + 0.035);
  env.gain.setValueAtTime(0.0001, when);
  env.gain.exponentialRampToValueAtTime(0.085, when + 0.009);
  env.gain.exponentialRampToValueAtTime(0.0001, when + duration);
  osc.connect(env);
  if (stereo) {
    stereo.pan.value = pan;
    env.connect(stereo);
    stereo.connect(synth.analyser);
  } else env.connect(synth.analyser);
  osc.onended = () => {
    osc.disconnect();
    env.disconnect();
    stereo?.disconnect();
  };
  osc.start(when);
  osc.stop(when + duration + 0.01);
  return () => {
    env.gain.cancelScheduledValues(ctx.currentTime);
    env.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.004);
    osc.stop(ctx.currentTime + 0.02);
  };
}

export function setupSignalLab(link: LabLink) {
  const dialog = document.querySelector<HTMLDialogElement>('#signalLab')!;
  const get = <T extends HTMLElement = HTMLElement>(id: string) =>
    dialog.querySelector<T>('#' + id)!;
  const bpm = get<HTMLInputElement>('labBpm'),
    width = get<HTMLInputElement>('labWidth'),
    preset = get<HTMLSelectElement>('labPreset');
  const play = get<HTMLButtonElement>('labPlay'),
    send = get<HTMLButtonElement>('labSend'),
    sweep = get<HTMLButtonElement>('labSweep');
  const trace = get<HTMLCanvasElement>('rhythmTrace'),
    radar = get<HTMLCanvasElement>('echoTrace');
  const msg = get('labMessage'),
    echoStatus = get('echoStatus');
  let draft = readDraft(),
    mode: 'rhythm' | 'echo' = 'rhythm',
    position = -1,
    frame = 0,
    playGeneration = 0,
    animation = 0,
    pulse = -1;
  let lastSent = -Infinity,
    sendTimer = 0,
    lastSweep = -Infinity,
    sweepTimer = 0;
  let stops: Array<() => void> = [];
  let seen = link.received,
    previewedPulse = false;
  const accents = () =>
    document.documentElement.dataset.overclock === 'on' ? '#c8ff00' : '#58d9ef';
  const redraw = () => {
    if (!dialog.open) return;
    if (mode === 'rhythm') drawScore(trace, draft, position, accents());
    else drawEcho(radar, link.returns.values(), pulse, accents());
  };
  const pads = draft.steps.map((_, i) => {
    const pad = document.createElement('button');
    pad.type = 'button';
    pad.className = 'lab-pad';
    const number = document.createElement('small'),
      bars = document.createElement('i'),
      label = document.createElement('strong');
    number.textContent = String(i + 1).padStart(2, '0');
    bars.setAttribute('aria-hidden', 'true');
    for (let j = 0; j < 3; j++) bars.append(document.createElement('b'));
    pad.append(number, bars, label);
    get('labPads').append(pad);
    pad.onclick = async () => {
      stop();
      draft.steps[i] = (draft.steps[i] + 1) % 4;
      edited();
      const note = draft.steps[i];
      await synth.unlock();
      const ctx = synth.getContext();
      if (ctx && dialog.open && note)
        voice(ctx, note, ctx.currentTime, 0.15, stereoPan(i, draft.width));
      if (!lightMode()) navigator.vibrate?.(5);
    };
    return { pad, label };
  });
  function renderScore() {
    pads.forEach(({ pad, label }, i) => {
      const n = draft.steps[i];
      pad.dataset.note = String(n);
      label.textContent = names[n];
      pad.setAttribute(
        'aria-label',
        'Step ' + (i + 1) + ', ' + names[n] + '. Cycle note.'
      );
      pad.classList.toggle('playing', i === Math.floor(position));
    });
    bpm.value = String(draft.bpm);
    width.value = String(draft.width);
    get('bpmValue').textContent = draft.bpm + ' BPM';
    get('widthValue').textContent = draft.width + '%';
    const match = Object.keys(presets).find((id) => {
      const p = presets[id];
      return (
        p.bpm === draft.bpm &&
        p.width === draft.width &&
        p.steps.every((n, i) => n === draft.steps[i])
      );
    });
    preset.value = match ?? 'custom';
    play.disabled = !draft.steps.some(Boolean);
    redraw();
  }
  function sync() {
    if (!dialog.open) return;
    const peers = link.peers;
    get('labPeers').textContent = peers.length
      ? peers.length + ' connected ' + (peers.length === 1 ? 'peer' : 'peers')
      : 'Local instrument';
    send.disabled =
      !peers.length ||
      !draft.steps.some(Boolean) ||
      performance.now() - lastSent < 1000;
    get('labInbox').hidden = !link.received;
    if (link.received)
      get('labSender').textContent = 'Rhythm from ' + link.received.from;
    if (link.received !== seen) {
      if (link.received) msg.textContent = 'Incoming rhythm ready to listen.';
      seen = link.received;
    }
    const scanning = link.scanning;
    sweep.disabled = scanning || performance.now() - lastSweep < 650;
    sweep.textContent = scanning
      ? 'Listening…'
      : peers.length
        ? 'Sweep peers'
        : 'Preview pulse';
    const list = get('echoList');
    list.replaceChildren();
    get('echoHint').textContent = peers.length
      ? 'Round-trip time over the room connection.'
      : 'Join a room with a peer to measure a return.';
    let answered = 0;
    for (const peer of peers) {
      const item = link.returns.get(peer.peerId),
        ms = item?.ms;
      const row = document.createElement('li'),
        slot = document.createElement('small'),
        who = document.createElement('span'),
        value = document.createElement('b');
      slot.textContent = String(peer.slot).padStart(2, '0');
      who.textContent = peer.name;
      if (typeof ms === 'number') {
        value.textContent = ms < 1 ? '<1 ms' : Math.round(ms) + ' ms';
        answered++;
      } else
        value.textContent = item
          ? scanning
            ? 'Listening…'
            : 'No return'
          : 'Ready';
      row.append(slot, who, value);
      list.append(row);
    }
    if (peers.length) {
      echoStatus.textContent = scanning
        ? 'Pulse sent. Listening for returns.'
        : link.returns.size
          ? answered + ' of ' + peers.length + ' returned.'
          : 'Send a pulse to measure the current link.';
    } else
      echoStatus.textContent = previewedPulse
        ? 'Local pulse. No peer connected.'
        : 'Audition the pulse on this device.';
    redraw();
  }
  function edited() {
    try {
      localStorage.setItem(key, JSON.stringify(draft));
    } catch {}
    msg.textContent = '';
    renderScore();
    sync();
  }
  function stop() {
    playGeneration++;
    cancelAnimationFrame(frame);
    stops.forEach((cancel) => cancel());
    stops = [];
    position = -1;
    pads.forEach(({ pad }) => pad.classList.remove('playing'));
    play.textContent = 'Play rhythm';
    get('labTransport').textContent = 'READY';
    redraw();
  }
  async function playDraft() {
    stop();
    const token = playGeneration;
    await synth.unlock();
    if (
      token !== playGeneration ||
      !dialog.open ||
      document.hidden ||
      mode !== 'rhythm'
    )
      return;
    const ctx = synth.getContext(),
      score = copy(draft),
      seconds = 30 / score.bpm;
    const audioStart = (ctx?.currentTime ?? 0) + 0.025,
      wallStart = performance.now() + 25;
    if (ctx && ctx.state === 'running')
      score.steps.forEach((n, i) => {
        const cancel = voice(
          ctx,
          n,
          audioStart + i * seconds,
          seconds * 0.93,
          stereoPan(i, score.width)
        );
        if (cancel) stops.push(cancel);
      });
    play.textContent = 'Stop';
    if (!synth.isEnabled())
      msg.textContent = 'Sound is muted. The score will play visually.';
    let previous = -1;
    const advance = () => {
      const time =
        ctx?.state === 'running'
          ? ctx.currentTime - audioStart
          : (performance.now() - wallStart) / 1000;
      const next = Math.max(0, time / seconds),
        step = Math.floor(next);
      if (step >= 8) {
        stop();
        return;
      }
      position = lightMode() ? step : next;
      if (step !== previous) {
        pads.forEach(({ pad }, i) =>
          pad.classList.toggle('playing', i === step)
        );
        get('labTransport').textContent =
          'STEP ' + String(step + 1).padStart(2, '0') + ' / 08';
      }
      if (!lightMode() || step !== previous) redraw();
      previous = step;
      frame = requestAnimationFrame(advance);
    };
    advance();
  }
  play.onclick = () => {
    if (position >= 0) stop();
    else void playDraft();
  };
  preset.onchange = () => {
    if (!presets[preset.value]) return;
    stop();
    draft = copy(presets[preset.value]);
    edited();
  };
  bpm.oninput = () => {
    stop();
    draft.bpm = Number(bpm.value);
    edited();
  };
  width.oninput = () => {
    stop();
    draft.width = Number(width.value);
    edited();
  };
  send.onclick = () => {
    if (send.disabled) return;
    const n = link.sendRhythm(copy(draft));
    msg.textContent = n
      ? 'Rhythm sent to ' + n + ' ' + (n === 1 ? 'peer.' : 'peers.')
      : 'Waiting for a peer connection.';
    lastSent = performance.now();
    sync();
    clearTimeout(sendTimer);
    sendTimer = window.setTimeout(sync, 1020);
  };
  get('labLoad').onclick = () => {
    if (!link.received) return;
    stop();
    draft = copy(link.received.score);
    edited();
    void playDraft();
  };
  sweep.onclick = () => {
    if (sweep.disabled) return;
    lastSweep = performance.now();
    previewedPulse = !link.peers.length;
    link.sweep();
    void synth.unlock().then(() => {
      const ctx = synth.getContext();
      if (ctx && dialog.open && mode === 'echo')
        voice(ctx, 3, ctx.currentTime, 0.22, 0);
    });
    const start = performance.now();
    cancelAnimationFrame(animation);
    const sweepFrame = () => {
      const t = (performance.now() - start) / 600;
      pulse = lightMode() || t >= 1 ? -1 : t;
      redraw();
      if (pulse >= 0) animation = requestAnimationFrame(sweepFrame);
    };
    sweepFrame();
    clearTimeout(sweepTimer);
    sweepTimer = window.setTimeout(sync, 670);
  };
  function setMode(next: typeof mode) {
    stop();
    cancelAnimationFrame(animation);
    pulse = -1;
    mode = next;
    get('rhythmMode').setAttribute('aria-pressed', String(next === 'rhythm'));
    get('echoMode').setAttribute('aria-pressed', String(next === 'echo'));
    get('rhythmPanel').hidden = next !== 'rhythm';
    get('echoPanel').hidden = next !== 'echo';
    sync();
    redraw();
  }
  get('rhythmMode').onclick = () => setMode('rhythm');
  get('echoMode').onclick = () => setMode('echo');
  link.addEventListener('change', sync);
  const resize = new ResizeObserver(redraw);
  resize.observe(trace);
  resize.observe(radar);
  const pause = () => {
    stop();
    cancelAnimationFrame(animation);
    pulse = -1;
  };
  // A native dialog queues its close event for a later frame. Stop scheduled
  // notes as soon as it leaves the top layer, including keyboard dismissal.
  new MutationObserver(() => {
    if (!dialog.open) pause();
  }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) pause();
  });
  return {
    open() {
      if (dialog.open) return;
      dialog.showModal();
      setMode('rhythm');
      renderScore();
      msg.textContent = link.peers.length
        ? 'Send this rhythm to connected peers.'
        : 'Play locally, or connect a peer to send a rhythm.';
      dialog.scrollTop = 0;
    },
  };
}
