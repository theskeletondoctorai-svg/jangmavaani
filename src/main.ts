import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles/main.css';
import './styles/studio.css';
import { synth } from './audio/synth';
import { LabLink } from './net/lab';
import { RoomRtcEngine } from './net/rtc';
import { LobbyUI } from './ui/lobby';
import { RoomUI } from './ui/room';
import { sonar } from './ui/sonar';
import { setupStudio } from './ui/studio';
import { initWeightedScroll } from './ui/motion';

function toast(message: string) {
  const el = document.getElementById('toast')!;
  el.textContent = message;
  el.classList.remove('hidden');
  setTimeout(() => {
    if (el.textContent === message) el.classList.add('hidden');
  }, 2800);
}
let studio: ReturnType<typeof setupStudio>;
let lobby: LobbyUI;
const pings = new Map<string, number>();
const rtc: RoomRtcEngine = new RoomRtcEngine({
  onStatusChange: (s, l) => room.setStatus(s, l),
  onMembersChange: () => {
    room.renderPeople();
    labLink.changed();
  },
  onRemoteStream: (m, s) => room.attachRemoteStream(m, s),
  onSpeakingChange: (i, s) => room.setSpeaking(i, s),
  onDataPacket: (m, p) => {
    if (labLink.handle(m, p)) return;
    if (p.t !== 'tap-ping') {
      room.handleDataPacket(m, p);
      return;
    }
    const now = performance.now();
    if (
      !rtc.joined ||
      typeof p.x !== 'number' ||
      typeof p.y !== 'number' ||
      !Number.isFinite(p.x) ||
      !Number.isFinite(p.y) ||
      p.x < 0 ||
      p.x > 1 ||
      p.y < 0 ||
      p.y > 1 ||
      now - (pings.get(m.peerId) ?? -Infinity) < 350
    )
      return;
    pings.set(m.peerId, now);
    studio.ping(m.name, p.x, p.y);
  },
  onSystemMessage: (t) => room.addSystemMessage(t),
  onNotice: (t) => (rtc.joined ? room.setNotice(t) : toast(t)),
  onPreviewUpdate: () => lobby.syncPreview(),
  onControlsSync: () => {
    lobby.syncPreview();
    room.syncControls();
  },
});
const labLink = new LabLink(rtc, toast);
let lab:
  | Promise<ReturnType<typeof import('./ui/signal-lab').setupSignalLab>>
  | undefined;
document
  .querySelectorAll<HTMLButtonElement>('[data-open-lab]')
  .forEach((button) => {
    button.onclick = async () => {
      try {
        lab ??= import('./ui/signal-lab').then(({ setupSignalLab }) =>
          setupSignalLab(labLink)
        );
        (await lab).open();
      } catch {
        lab = undefined;
        toast('Could not open Signal Lab. Please try again.');
      }
    };
  });
const room = new RoomUI(rtc, toast, () => {
  labLink.reset();
  studio.setLive(false);
  pings.clear();
  lobby.renderRecentRooms();
});
lobby = new LobbyUI(rtc, room, toast, () => studio.setLive(true));
studio = setupStudio(lobby, rtc, toast);
let lastPing = -Infinity;
const ping = (e: MouseEvent) => {
  if (!rtc.joined || performance.now() - lastPing < 400) return;
  const x = e.detail ? e.clientX / innerWidth : 0.5,
    y = e.detail ? e.clientY / innerHeight : 0.5;
  const delivered = rtc.broadcast({ t: 'tap-ping', x, y });
  if (!delivered) {
    toast('A peer needs to connect before you can ping.');
    return;
  }
  lastPing = performance.now();
  sonar(x * innerWidth, y * innerHeight);
  toast('Ping sent');
};
document.getElementById('pingButton')!.addEventListener('click', ping);
document.getElementById('stage')!.addEventListener('click', (e) => {
  if (
    !(e.target as HTMLElement).closest(
      'button,input,a,video[controls],audio[controls],#watchTheater,[role="button"]'
    )
  )
    ping(e);
});
const sound = document.getElementById('soundToggle')!;
const soundUI = () => {
  sound.setAttribute('aria-pressed', String(synth.isEnabled()));
  document
    .getElementById('soundIconUse')!
    .setAttribute('href', synth.isEnabled() ? '#i-speaker' : '#i-speaker-off');
};
soundUI();
sound.onclick = () => {
  const box = document.querySelector<HTMLInputElement>('#sounds')!;
  box.checked = !synth.isEnabled();
  box.dispatchEvent(new Event('change'));
  soundUI();
};
document.addEventListener('pointerdown', () => void synth.unlock(), {
  once: true,
  passive: true,
});
document.addEventListener('keydown', (e) => {
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    /INPUT|TEXTAREA|SELECT/.test((e.target as Element).tagName) ||
    document.querySelector('dialog[open]')
  )
    return;
  if (e.key.toLowerCase() === 'b' && !rtc.joined) studio.toggleBlueprint();
  if (e.key.toLowerCase() === 's' && !rtc.joined) sound.click();
  if (e.key === '?')
    document.querySelector<HTMLDialogElement>('#helpDialog')!.showModal();
  if (rtc.joined && e.key === 'm') void rtc.setMicrophone(!rtc.micOn);
  if (rtc.joined && e.key === 'v') void rtc.setCamera(!rtc.camOn);
});
window.addEventListener('online', () => rtc.onOnline());
window.addEventListener('offline', () => rtc.onOffline());
window.addEventListener('pagehide', () => rtc.leave());
let install: (Event & { prompt(): Promise<void> }) | null = null;
const installBtn = document.querySelector<HTMLButtonElement>('#installApp')!;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install = e as typeof install & Event & { prompt(): Promise<void> };
  installBtn.hidden = false;
});
installBtn.onclick = async () => {
  await install?.prompt();
  install = null;
  installBtn.hidden = true;
};
if ('serviceWorker' in navigator && window.isSecureContext)
  navigator.serviceWorker.register('/sw.js').catch(() => {});
void initWeightedScroll();
