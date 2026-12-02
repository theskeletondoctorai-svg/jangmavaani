import './styles/main.css';
import { synth } from './audio/synth';
import { RoomRtcEngine } from './net/rtc';
import { JangamavaniThreeEngine } from './three/engine';
import { wireHoldVerb } from './three/hold-verb';
import { LobbyUI } from './ui/lobby';
import { RoomUI } from './ui/room';

function showToast(message: string): void {
  const el = document.getElementById('toast')!;
  el.textContent = message;
  el.classList.remove('hidden');
  window.setTimeout(() => {
    if (el.textContent === message) el.classList.add('hidden');
  }, 3500);
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('bg-canvas') as HTMLCanvasElement;
  const loaderCurtain = document.getElementById('loaderCurtain')!;
  const calloutLayer = document.getElementById('calloutLayer')!;
  const calloutSvg = document.getElementById('calloutSvg') as unknown as SVGSVGElement;

  const three = new JangamavaniThreeEngine(canvas);

  let lobbyUi!: LobbyUI;
  let roomUi!: RoomUI;

  const rtc = new RoomRtcEngine({
    onStatusChange: (status, label) => roomUi.setStatus(status, label),
    onMembersChange: () => roomUi.renderPeople(),
    onRemoteStream: (member, stream) => roomUi.attachRemoteStream(member, stream),
    onSpeakingChange: (id, speaking) => roomUi.setSpeaking(id, speaking),
    onDataPacket: (member, pkt) => roomUi.handleDataPacket(member, pkt),
    onSystemMessage: (txt) => roomUi.addSystemMessage(txt),
    onNotice: (txt) => roomUi.setNotice(txt),
    onPreviewUpdate: () => lobbyUi.syncPreview(),
    onControlsSync: () => {
      lobbyUi.syncPreview();
      roomUi.syncControls();
    },
  });

  roomUi = new RoomUI(rtc, showToast, () => {
    three.setActiveCall(false);
    three.setPaused(false);
    lobbyUi.renderRecentRooms();
  });

  lobbyUi = new LobbyUI(rtc, roomUi, showToast, () => {
    three.setActiveCall(true);
    three.setPaused(true); // Yield full mobile GPU/CPU to WebRTC during active calls
  });

  // Wire Hold-to-Power-Up / Connect one-thumb verb
  const holdBtn = document.getElementById('holdVerbBtn');
  if (holdBtn) {
    wireHoldVerb(
      holdBtn,
      document.getElementById('holdRingFg') as unknown as SVGCircleElement | null,
      document.getElementById('holdVerbTitle'),
      {
        onProgress: (p) => three.setHoldPower(p),
        onTiltData: (nx, ny) => three.setTilt(nx, ny),
        onComplete: () => {
          void lobbyUi.createAndEnterRoom();
        },
      }
    );
  }

  // Palette switcher (6 curated themes + 3D material & meta theme-color sync)
  const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const themeColors: Record<string, string> = {
    noir: '#0E1515',
    obsidian: '#0B0D12',
    ocean: '#0B172A',
    berry: '#1B1122',
    forest: '#0E1D16',
    paper: '#F2ECDF',
    blueprint: '#07121E',
  };
  let activePalette = 'noir';
  try {
    const saved = localStorage.getItem('jv.theme');
    if (saved && saved in themeColors && saved !== 'blueprint') {
      activePalette = saved;
    }
  } catch {}

  const applyTheme = (themeId: string, persist = true) => {
    document.documentElement.dataset.theme = themeId;
    if (themeMeta) themeMeta.content = themeColors[themeId] ?? '#0E1515';
    three.setPalette(themeId);
    document.querySelectorAll<HTMLElement>('[data-palette]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.palette === themeId));
    });
    if (persist && themeId !== 'blueprint') {
      activePalette = themeId;
      try {
        localStorage.setItem('jv.theme', themeId);
      } catch {}
    }
  };

  ['paletteBtn', 'roomPaletteBtn'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => {
      synth.tap();
      (document.getElementById('paletteDialog') as HTMLDialogElement).showModal();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-palette]').forEach((btn) => {
    btn.addEventListener('click', () => {
      synth.tap();
      const id = btn.dataset.palette ?? 'noir';
      if (three.isBlueprint()) {
        three.setBlueprint(false);
        document.getElementById('blueprintToggle')?.setAttribute('aria-pressed', 'false');
      }
      applyTheme(id, true);
    });
  });

  // Blueprint Mode toggle (syncs 3D wireframe + HUD blueprint palette)
  const bpBtn = document.getElementById('blueprintToggle');
  bpBtn?.addEventListener('click', () => {
    synth.tap();
    const next = !three.isBlueprint();
    three.setBlueprint(next);
    bpBtn.setAttribute('aria-pressed', String(next));
    applyTheme(next ? 'blueprint' : activePalette, false);
  });

  // Unlock Web Audio on first user interaction anywhere
  document.addEventListener(
    'pointerdown',
    () => {
      void synth.unlock();
    },
    { once: true, passive: true }
  );

  // Resilient online/offline hooks
  window.addEventListener('online', () => rtc.onOnline());
  window.addEventListener('offline', () => rtc.onOffline());
  window.addEventListener('pagehide', () => rtc.leave());

  // PWA Service Worker + Install prompt
  const installBtn = document.getElementById('installApp') as HTMLButtonElement | null;
  let deferredInstall: BeforeInstallPromptEvent | null = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e as BeforeInstallPromptEvent;
    if (installBtn) installBtn.hidden = false;
  });
  installBtn?.addEventListener('click', async () => {
    if (!deferredInstall) return;
    await deferredInstall.prompt();
    installBtn.hidden = true;
    deferredInstall = null;
  });

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Compile Three.js shaders behind loader curtain
  await three.init({ layer: calloutLayer, svg: calloutSvg });
  applyTheme(activePalette, false);
  loaderCurtain.classList.add('is-done');
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

void bootstrap();
