import './styles/instruments.css';
import type { QuickCommand } from './ui/command-palette';
import './styles/main.css';
import './styles/studio.css';
import './styles/mobile-shell.css';
import './styles/carbon-hardware.css';
import { synth } from './audio/synth';
import { speakWithAshSettings } from './audio/ash-voice';
import { setProgressUser } from './net/progress-sync';
import { fetchMe, saveUserMemory, type AuthUserProfile } from './net/comms-api';
import {
  applyModulesToDom,
  dismissModulesHint,
  getStudioModules,
  isModulesHintDismissed,
  setStudioModules,
  subscribeStudioModules,
  type StudioModules,
} from './ui/modules';
import { RoomRtcEngine } from './net/rtc';
import { LobbyUI } from './ui/lobby';
import { RoomUI } from './ui/room';
import { sonar } from './ui/sonar';
import { lightMode, motionQuery } from './ui/preferences';
import { setupStudio } from './ui/studio';
import { initStudioReveals, initWeightedScroll } from './ui/motion';
import { applyTheme, buildThemeSwatches, getThemeSpec, readSavedTheme } from './ui/themes';
import { makeDraggableOrb } from './ui/floating-ash';
import { AshController } from './ui/ash';
import { EasterEggsController } from './ui/easter-eggs';
import { ContourBackdropController } from './ui/contour-backdrop';
import { mountCornerBrackets } from './ui/corner-brackets';
import { HolidaySnowController, readHolidaySnowPref } from './ui/holiday-snow';

// Apply saved ultra-dark theme immediately before first interactive paint
applyTheme(readSavedTheme());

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
    rtc.stage.dispatchEvent(new Event('members'));
    void thermalPromise?.then((t) => t.syncRoomState()).catch(() => {});
    ashInstance?.syncTelemetry();
  },
  onRemoteStream: (m, s) => room.attachRemoteStream(m, s),
  onRemoteScreenStream: (m, s) => room.attachRemoteScreenStream(m, s),
  onWsReconnect: () => room.handleWsReconnect(),
  onSpeakingChange: (i, s) => room.setSpeaking(i, s),
  onWsPacket: (p) => {
    rtc.stage.receive(p);
    if (p.type === 'deutsch') {
      const fromId = typeof p.from === 'string' ? p.from : 'peer';
      const fromName = typeof p.fromName === 'string' ? p.fromName : 'Peer';
      void getGerman().then((g) => g.handleRoomPacket(fromId, fromName, p));
      return;
    }
    if (p.type === 'thermal' || p.type === 'thermal-wall') {
      if (p.type === 'thermal-wall' && Array.isArray(p.strips)) {
        pendingThermalWall = p.strips;
        if (!thermalPromise) return;
      }
      void getThermal().then((t) => t.handleRoomPacket(p));
      return;
    }
    if (p.type === 'chess') {
      room.handleChessWsPacket(p);
      return;
    }
    if (p.type === 'ash_room_reply' || p.type === 'room-chat' || p.type === 'room-chat-ack' || p.type === 'room-chat-history') {
      room.handleChatWsPacket(p);
      return;
    }
    if (p.type === 'watch') {
      room.handleWatchWsPacket(p);
      return;
    }
    if (typeof p.type === 'string' && p.type.startsWith('activity:')) {
      room.handleActivityWsPacket(p);
      return;
    }
    if (p.type === 'radio:sync') {
      void import('./ui/focus-panel').then((m) => m.handleFocusSyncPacket(p));
      return;
    }
    if (p.type === 'dj:state') {
      void import('./ui/dj-queue-ui').then((m) => m.receiveDjStatePacket(p));
      return;
    }
    if (p.type === 'scoreboard:state') {
      void getScoreboard().then(() =>
        import('./ui/scoreboard').then((m) => m.receiveScoreboardPacket(p))
      );
      return;
    }
    if (p.type === 'meme_play' || p.type === 'meme_stop') {
      room.handleMemeWsPacket(p);
      return;
    }
    if (p.type === 'dual_ping_shockwave') {
      easterEggs.triggerDualPingShockwave();
      return;
    }
    if (p.type === 'self_destruct') {
      easterEggs.triggerSelfDestructSequence(typeof p.by === 'string' ? p.by : undefined);
      return;
    }
    if (p.type === 'self_destruct_cooldown') {
      toast(`Self-destruct cooling down — wait ${Number(p.waitSec ?? 30)}s.`);
      return;
    }
    if (p.type === 'bass_mode') {
      easterEggs.setBassMode(Boolean(p.enabled));
      return;
    }
  },
  onDataPacket: (m, p) => {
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
let pendingThermalWall: unknown[] | null = null;
let thermalPromise: Promise<import('./ui/thermal-booth').ThermalBoothController> | undefined;
const getThermal = async () => {
  if (!thermalPromise) {
    thermalPromise = import('./ui/thermal-booth')
      .then(({ ThermalBoothController }) => {
        const ctrl = new ThermalBoothController(rtc, toast);
        if (pendingThermalWall) {
          ctrl.handleRoomPacket({ type: 'thermal-wall', strips: pendingThermalWall });
          pendingThermalWall = null;
        }
        return ctrl;
      })
      .catch((err) => {
        thermalPromise = undefined;
        throw err;
      });
  }
  return thermalPromise;
};
document
  .querySelectorAll<HTMLButtonElement>('[data-open-thermal]')
  .forEach((button) => {
    button.onclick = async () => {
      synth.tap();
      try {
        (await getThermal()).open();
      } catch {
        toast('Could not open Thermal Snap-Strip. Please try again.');
      }
    };
  });
let scoreboardPromise: Promise<import('./ui/scoreboard').ScoreboardController> | undefined;
const getScoreboard = async () => {
  if (!scoreboardPromise) {
    scoreboardPromise = import('./ui/scoreboard')
      .then(({ ScoreboardController }) => new ScoreboardController(rtc, toast))
      .catch((err) => {
        scoreboardPromise = undefined;
        throw err;
      });
  }
  return scoreboardPromise;
};
document.getElementById('roomScoreboardBtn')?.addEventListener('click', () => {
  synth.tap();
  void getScoreboard().then((sb) => sb.open()).catch(() => toast('Could not open Scoreboard.'));
});

let pendingGermanMemory: Record<string,unknown> | undefined;
let germanPromise: Promise<import('./ui/german').DeutschLabController> | undefined;
const getGerman = async () => {
  if (!germanPromise) {
    germanPromise = import('./ui/german')
       .then(({ DeutschLabController }) => {
        const lab = new DeutschLabController(rtc,toast);
        if (pendingGermanMemory) lab.hydrateFromMemory(pendingGermanMemory);
        pendingGermanMemory=undefined;
        return lab;
      })
      .catch((err) => {
        germanPromise = undefined;
        throw err;
      });
  }
  return germanPromise;
};

let commsPromise: Promise<import('./ui/comms-drawer').CommsDrawerController> | undefined;
const commsTriggerBtn = document.getElementById('commsTrigger') as HTMLButtonElement | null;
const commsTriggerLabel = document.getElementById('commsTriggerLabel');
const commsUnreadBadge = document.getElementById('commsUnreadBadge');

let currentUserId: string | null = null;
function updateCommsHud(user: AuthUserProfile | null, unreadTotal: number): void {
  currentUserId = user?.id ?? null;
  setProgressUser(currentUserId);
  if (commsTriggerLabel) {
    commsTriggerLabel.textContent = user ? `@${user.username}` : 'Sign In';
  }
  commsTriggerBtn?.classList.toggle('is-signed-in', Boolean(user));
  if (commsUnreadBadge) {
    commsUnreadBadge.textContent = unreadTotal > 99 ? '99+' : String(unreadTotal);
    commsUnreadBadge.classList.toggle('hidden', !user || unreadTotal <= 0);
  }
}

// Wire minimal landing top-nav overflow menu, Inspect popover, and Share QR quick pill
const lobbyMenuBtn = document.getElementById('lobbyMenuBtn');
const lobbyMenuPopover = document.getElementById('lobbyMenuPopover');
const lobbyThemeSlot = document.getElementById('lobbyThemeSlot');
if (lobbyThemeSlot) {
  const lbl = document.createElement('div');
  lbl.className = 'theme-menu-label';
  const titleSpan = document.createElement('span');
  titleSpan.textContent = 'Theme';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'mono';
  nameSpan.textContent = getThemeSpec(readSavedTheme()).label;
  lbl.append(titleSpan, nameSpan);
  const swatches = buildThemeSwatches((spec) => {
    nameSpan.textContent = spec.label;
    studio?.setPalette(spec.id);
  });
  window.addEventListener('janga:theme', (ev) => {
    const id = (ev as CustomEvent<string>).detail;
    nameSpan.textContent = getThemeSpec(id).label;
    studio?.setPalette(id);
  });
  lobbyThemeSlot.append(lbl, swatches);
}
const closeLobbyMenu = () => {
  lobbyMenuPopover?.classList.add('hidden');
  lobbyMenuBtn?.setAttribute('aria-expanded', 'false');
};
lobbyMenuBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = lobbyMenuPopover?.classList.toggle('hidden') === false;
  lobbyMenuBtn.setAttribute('aria-expanded', String(open));
});
lobbyMenuPopover?.addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.closest('[data-janga-theme]')) return;
  if (el.closest('button, a')) {
    window.setTimeout(closeLobbyMenu, 0);
  }
});
document.getElementById('lobbyFinishBtn')?.addEventListener('click', () => {
  synth.tap();
  (document.getElementById('paletteDialog') as HTMLDialogElement | null)?.showModal();
});
document.getElementById('lobbyQrQuick')?.addEventListener('click', () => {
  synth.tap();
  const shareBtn = document.getElementById('lobbyToggleQr');
  if (shareBtn && !document.getElementById('lobbyShareBar')?.classList.contains('hidden')) {
    shareBtn.click();
  } else {
    document.getElementById('createRoomBtn')?.click();
  }
});

const inspectMenuBtn = document.getElementById('inspectMenuBtn');
const inspectPopover = document.getElementById('inspectPopover');
inspectMenuBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = inspectPopover?.classList.toggle('hidden') === false;
  inspectMenuBtn.setAttribute('aria-expanded', String(open));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeLobbyMenu();
    inspectPopover?.classList.add('hidden');
    inspectMenuBtn?.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('click', (e) => {
  const t = e.target as Node;
  if (lobbyMenuPopover && !lobbyMenuPopover.contains(t) && t !== lobbyMenuBtn) {
    closeLobbyMenu();
  }
  if (inspectPopover && !inspectPopover.contains(t) && t !== inspectMenuBtn) {
    inspectPopover.classList.add('hidden');
    inspectMenuBtn?.setAttribute('aria-expanded', 'false');
  }
});

// Initialize Studio Modules toggles immediately (zero flicker, no reload needed)
applyModulesToDom(getStudioModules());
const modulesHintBar = document.getElementById('modulesHintBar');
if (modulesHintBar && isModulesHintDismissed()) {
  modulesHintBar.classList.add('hidden');
}
document.getElementById('modulesHintOpen')?.addEventListener('click', () => {
  synth.tap();
  const dlg = document.getElementById('settingsDialog') as HTMLDialogElement | null;
  if (dlg && !dlg.open) dlg.showModal();
  window.setTimeout(() => {
    document.getElementById('settingsModulesSection')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 60);
});
document.getElementById('modulesHintDismiss')?.addEventListener('click', () => {
  dismissModulesHint();
  modulesHintBar?.classList.add('hidden');
});

const bindModuleToggle = (id: string, key: keyof StudioModules) => {
  const box = document.getElementById(id) as HTMLInputElement | null;
  if (!box) return;
  box.addEventListener('change', () => {
    const next = setStudioModules({ [key]: box.checked });
    if (currentUserId) {
      void saveUserMemory({ preferences: { modules: next } }, currentUserId).catch(() => {});
    }
    toast(
      key === 'german'
        ? (next.german ? 'Deutsch Lab enabled.' : 'Deutsch Lab hidden.')
        : key === 'chess'
          ? (next.chess ? '3D Chess enabled.' : '3D Chess hidden.')
          : (next.thermal ? 'Thermal Booth enabled.' : 'Thermal Booth hidden.')
    );
  });
};
bindModuleToggle('modToggleGerman', 'german');
bindModuleToggle('modToggleChess', 'chess');
bindModuleToggle('modToggleThermal', 'thermal');
subscribeStudioModules((mods) => applyModulesToDom(mods));

const getComms = async () => {
  if (!commsPromise) {
    commsPromise = import('./ui/comms-drawer')
      .then(({ CommsDrawerController }) =>
        new CommsDrawerController({
          ensureRoom: async () => {
            if (!rtc.joined) {
              const name = document.querySelector<HTMLInputElement>('#name');
              if (name && !name.value.trim()) name.value = commsTriggerLabel?.textContent?.replace(/^@/, '') || 'Friend';
              await lobby.createAndEnterRoom();
            }
            if (!rtc.joined || !rtc.code) throw Error('Could not open a room. Try again.');
            return rtc.code;
          },
          getRoomCode: () => (rtc.joined && rtc.code ? rtc.code : null),
          joinRoomCode: async (code) => {
            if (rtc.joined) room.leave();
            await lobby.joinRoom(code);
          },
          onAuthChange: (user, _memory, unreadTotal) => updateCommsHud(user, unreadTotal),
          onSyncDeutschMemory: (german) => {
            pendingGermanMemory = german;
            void germanPromise?.then(g => g.hydrateFromMemory(german)).catch(()=>{});
          },
          toast,
        })
      )
      .catch((err) => {
        commsPromise = undefined;
        throw err;
      });
  }
  return commsPromise;
};

commsTriggerBtn?.addEventListener('click', () => {
  synth.tap();
  void getComms()
    .then((c) => c.open())
    .catch(() => toast('Could not open Messenger right now.'));
});

void fetchMe()
  .then(async (me) => {
    setProgressUser(me.user?.id ?? null);
    if (me.user) {
      updateCommsHud(me.user, 0);
      const c = await getComms();
      await c.bootstrap(me);
    }
  })
  .catch(() => {});
document
  .querySelectorAll<HTMLButtonElement>('[data-open-deutsch]')
  .forEach((button) => {
    button.onclick = async () => {
      synth.tap();
      try {
        (await getGerman()).open();
      } catch {
        toast('Could not open Deutsch Lab. Please try again.');
      }
    };
  });
document
  .querySelectorAll<HTMLButtonElement>('[data-open-chess]')
  .forEach((button) => {
    button.onclick = () => {
      synth.tap();
      document.getElementById('openChess')?.click();
    };
  });
document
  .querySelectorAll<HTMLButtonElement>('[data-open-examiner]')
  .forEach((button) => {
    button.onclick = async () => {
      synth.tap();
      try {
        (await getGerman()).open('examiner');
      } catch {
        toast('Could not open Goethe AI Examiner. Please try again.');
      }
    };
  });

let ashWakeGreetingText = '';
let ashInstance: AshController | null = null;
const ashFabTimer = document.getElementById('ashFabTimer');
const ensureAsh = (): AshController => {
  if (!ashInstance) {
    ashInstance = new AshController(
      {
        rtc,
        toast,
        getCallsign: () =>
          (document.getElementById('name') as HTMLInputElement | null)?.value.trim() ||
          rtc.name ||
          'Operator',
        createRoom: () => lobby.createAndEnterRoom(),
        joinCode: (code) => lobby.joinRoom(code),
        toggleBlueprint: () => {
          studio.toggleBlueprint();
        },
        toggleSound: () => sound.click(),
        openThermalBooth: () => {
          document.querySelector<HTMLButtonElement>('[data-open-thermal]')?.click();
        },
        openComms: () => {
          void getComms().then((c) => c.open('friends'));
        },
        openDeutsch: async (tab) => {
          (await getGerman()).open(tab);
        },
        openChess: () => document.getElementById('openChess')?.click(),
        setTheme: (id) => applyTheme(id).label,
        playMeme: (id) => room.playAshMeme(id),
        openGame: (mode) => room.openPartyArena(mode),
        openWatch: () => document.getElementById('openWatch')?.click(),
        openSoundboard: () => document.getElementById('openSoundboard')?.click(),
        openInvite: () => room.openInviteDialog(),
        openActivities: () => document.getElementById('activitiesBtn')?.click(),
        testMic: () => document.getElementById('micTestQuick')?.click(),
        setFinish: (fin) => {
          document
            .querySelector<HTMLButtonElement>(`[data-finish="${fin}"]`)
            ?.click();
        },
        onTimerTick: (txt) => {
          if (!ashFabTimer) return;
          ashFabTimer.textContent = txt ?? '';
          ashFabTimer.classList.toggle('hidden', !txt);
        },
      },
      ashWakeGreetingText || undefined
    );
  }
  return ashInstance;
};
const getAsh = async (): Promise<AshController> => ensureAsh();

const ashWakeEl = document.getElementById('ashWake');
const ashWakeOpen = document.getElementById('ashWakeOpen');
document.getElementById('ashWakeClose')?.addEventListener('click', () => {
  ashWakeEl?.classList.add('hidden');
});
ashWakeOpen?.addEventListener('click', () => {
  synth.tap();
  ashWakeEl?.classList.add('hidden');
  ensureAsh().open();
});
const ashFabEl = document.getElementById('ashFab');
const ashOrbDrag = ashFabEl
  ? makeDraggableOrb(ashFabEl, {
      onTap: () => {
        synth.tap();
        ashWakeEl?.classList.add('hidden');
        ensureAsh().toggle();
      },
      onMove: () => {
        if (ashInstance?.isExpanded()) ashInstance.anchorNearOrb(false);
      },
    })
  : null;

// Jarvis-inspired ASH arrival greeting on first interaction in session
let ashGreeted = false;
const wakeAshOnFirstGesture = () => {
  if (ashGreeted) return;
  ashGreeted = true;
  window.removeEventListener('pointerdown', wakeAshOnFirstGesture);
  window.removeEventListener('keydown', wakeAshOnFirstGesture);
  if (lobby.hunt) {
    // Leave the first gesture to the hunt ticks, without talking over them.
    void synth.unlock().catch(() => {});
    return;
  }
  void synth.unlock().then(() => {
    const hr = new Date().getHours();
    const part = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
    const rawName =
      (document.getElementById('name') as HTMLInputElement | null)?.value.trim() ||
      (() => {
        try {
          return localStorage.getItem('jv.name')?.trim() || '';
        } catch {
          return '';
        }
      })();
    const name = rawName || 'Operator';
    ashWakeGreetingText = rtc.joined
      ? `${part}, ${name}. ASH here. Pick a game or set a timer.`
      : `${part}, ${name}. ASH here. Ready to open a room or play 3D Chess?`;

    if (ashWakeEl && ashWakeOpen) {
      ashWakeOpen.textContent = ashWakeGreetingText;
      ashWakeEl.classList.remove('hidden');
      window.setTimeout(() => ashWakeEl.classList.add('hidden'), 6800);
    }

    synth.ashBoot();
    if (synth.isEnabled()) {
      speakWithAshSettings(ashWakeGreetingText);
    }
  });
};
window.addEventListener('pointerdown', wakeAshOnFirstGesture, { passive: true });
window.addEventListener('keydown', wakeAshOnFirstGesture, { passive: true });
let chessOpen = false;
const room = new RoomUI(
  rtc,
  toast,
  () => {
    pendingThermalWall = null;
    room.resetChessOnLeave();
    studio.setLive(false);
    chessOpen = false;
    syncAmbientBackdrops();
    pings.clear();
    lobby.renderRecentRooms();
    void import('./ui/dj-queue-ui').then((m) => m.resetDjClientState()).catch(() => {});
    void import('./ui/scoreboard').then((m) => m.resetScoreboardClient()).catch(() => {});
    void thermalPromise?.then((t) => t.syncRoomState()).catch(() => {});
    void germanPromise?.then((g) => g.renderAll()).catch(() => {});
    void commsPromise?.then((c) => c.syncRoomPresence()).catch(() => {});
  },
  (member, packet) => {
    void getGerman().then((g) => g.handleRoomPacket(member.peerId, member.name, packet));
  },
  (chessActive) => {
    chessOpen = chessActive;
    syncAmbientBackdrops();
  },
  () => {
    void getComms().then((c) => c.open('friends'));
  },
  () => {
    ashWakeEl?.classList.add('hidden');
    void getAsh().then((a) => a.toggle());
  }
);
lobby = new LobbyUI(rtc, room, toast, () => {
  studio.setLive(true);
  syncAmbientBackdrops();
  ashOrbDrag?.reposition();
  void commsPromise?.then((c) => c.syncRoomPresence()).catch(() => {});
});
studio = setupStudio(lobby, rtc, toast);
studio.setPalette(readSavedTheme());
const easterEggs = new EasterEggsController({
  rtc,
  toast,
  clearVisibleChat: () => room.clearVisibleChat(),
  addSystemMessage: (text) => room.addSystemMessage(text),
});
room.setEasterEggs(easterEggs);
lobby.hunt?.passport.addEventListener('click', () => easterEggs.openSignalsDialog());
document.getElementById('lobbySignalsBtn')?.addEventListener('click', () => {
  synth.tap();
  easterEggs.openSignalsDialog();
});
let flowWaveCtrl: import('./three/flow-wave').FlowWaveController | null = null;
let flowWavePromise: Promise<import('./three/flow-wave').FlowWaveController | null> | undefined;
const initFlowWave = () => {
  if (lightMode() || document.hidden || rtc.joined || chessOpen) return Promise.resolve(null);
  if (!flowWavePromise) {
    const fc = document.getElementById('flow-canvas');
    if (!(fc instanceof HTMLCanvasElement)) return Promise.resolve(null);
    flowWavePromise = import('./three/flow-wave')
      .then(({ createFlowWave }) => {
        if (lightMode() || document.hidden || rtc.joined || chessOpen) {
          flowWavePromise = undefined;
          return null;
        }
        flowWaveCtrl = createFlowWave(fc);
        if (flowWaveCtrl) {
          flowWaveCtrl.setPaused(rtc.joined);
          studio.onSpectrum((bass, high) => flowWaveCtrl?.setAudioPulse(bass, high));
        }
        return flowWaveCtrl;
      })
      .catch(() => null);
  }
  return flowWavePromise;
};
document.addEventListener('studio:overclock', () => {
  flowWaveCtrl?.setOverclock(document.documentElement.dataset.overclock === 'on');
});
// Do not allocate a second WebGL context before the first paint or in a hidden tab.
let flowReady = false;
window.requestAnimationFrame(() => {
  window.setTimeout(() => {
    flowReady = true;
    void initFlowWave();
  }, 90);
});
let lastPing = -Infinity;
const ping = (e: MouseEvent) => {
  if (!rtc.joined || performance.now() - lastPing < 400) return;
  const x = e.detail ? e.clientX / innerWidth : 0.5,
    y = e.detail ? e.clientY / innerHeight : 0.5;
  const delivered = rtc.broadcast({ t: 'tap-ping', x, y });
  rtc.sendWs({ type: 'tap-ping' });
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
// Retry after an iOS interruption, including on the first activation after returning.
const resumeCallAudio = () => {
  if (document.hidden || (!rtc.joined && !rtc.joining)) return;
  rtc.resumeAudioContext();
  void synth.unlock().catch(() => {});
};
document.addEventListener('visibilitychange', resumeCallAudio);
document.addEventListener('click', resumeCallAudio, { capture: true, passive: true });
document.addEventListener('keydown', resumeCallAudio, { capture: true });
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    toggleCommandPalette();
    return;
  }
  if (
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    /INPUT|TEXTAREA|SELECT/.test((e.target as Element).tagName) ||
    document.querySelector('dialog[open]')
  )
    return;
  if (e.key.toLowerCase() === 'j') {
    e.preventDefault();
    ashWakeEl?.classList.add('hidden');
    void getAsh().then((a) => a.toggle());
    return;
  }
  if (e.key.toLowerCase() === 'b' && !rtc.joined) studio.toggleBlueprint();
  if (e.key.toLowerCase() === 's' && !rtc.joined) sound.click();
  if (e.key === '?')
    document.querySelector<HTMLDialogElement>('#helpDialog')!.showModal();
  if (rtc.joined && e.key === 'm') void rtc.setMicrophone(!rtc.micOn);
  if (rtc.joined && e.key === 'v') void rtc.setCamera(!rtc.camOn);
});

// ⌘K Quick Command Palette
let palette: Promise<() => void> | undefined;
function toggleCommandPalette() {
  palette ??= import('./ui/command-palette').then(m => m.makePalette(availableCommands,toast));
  void palette.then(toggle=>toggle()).catch(()=>{palette=undefined;toast('Command palette unavailable.');});
}
document.getElementById('openCmdBtn')?.addEventListener('click',toggleCommandPalette);
async function roomAction(action:()=>void | Promise<void>) {
  if (!rtc.joined) await lobby.createAndEnterRoom();
  if (rtc.joined) await action();
}
function availableCommands(): QuickCommand[] {
  const mods = getStudioModules();
  const list: QuickCommand[] = [];
  if (mods.german) {
    list.push({label:'Goethe A1/A2 AI Examiner',hint:'Sprechen and Schreiben',run:async()=>(await getGerman()).open('examiner')});
  }
  if (mods.chess) {
    list.push({label:'3D Hardware Chess',hint:'Play or spectate',run:()=>document.getElementById('openChess')?.click()});
  }
  list.push(
    {label:'Watch Party',hint:'Watch together in a room',run:()=>roomAction(()=>document.getElementById('openWatch')?.click())},
    {label:'Blueprint Whiteboard',hint:'Smart shapes, text, sticky notes & Thermal Print',run:()=>roomAction(()=>document.getElementById('openBoard')?.click())},
    {label:'Focus Radio & Sprint',hint:'Curated Lo-Fi YouTube radio, local MP3s & timer',run:()=>roomAction(()=>document.getElementById('openFocus')?.click())},
    {label:'Studio Mixer & Voice FX',hint:'0-150% peer levels & live mic Voice FX',run:()=>roomAction(()=>document.getElementById('openMixer')?.click())},
    {label:'Viral Meme Soundboard',hint:'Meme clips + custom uploader inside room',run:()=>roomAction(()=>document.getElementById('openSoundboard')?.click())},
    {label:'Game Night Scoreboard',hint:'Live podium scores & Winner Recap Card',run:()=>roomAction(async()=>(await getScoreboard()).open())},
    {label:'Switch Chassis Finish',hint:'Titanium, Carbon, Blueprint or Ice Cyan',run:()=>document.querySelector<HTMLDialogElement>('#paletteDialog')?.showModal()},
    {label:'Customize Studio Modules',hint:'Toggle Deutsch Lab, 3D Chess & Thermal Booth',run:()=>document.querySelector<HTMLDialogElement>('#settingsDialog')?.showModal()},
    {
      label: 'Account, Squads & @username Messenger',
      hint: 'Sign in, group chats, voice notes, avatars & invites',
      run: async () => (await getComms()).open(),
    },
    {
      label: 'ASH · Studio AI Assistant',
      hint: 'Co-host for rooms, games, timers and general questions',
      shortcut: 'J',
      run: async () => (await getAsh()).toggle(),
    }
  );
  if (mods.german) {
    list.push(
      {
        label: 'Deutsch Lab · Day 1 German & Voice',
        hint: rtc.joined ? 'Start from zero with room peers' : 'Day 1 survival phrases + phonetics',
        run: async () => (await getGerman()).open('pronounce'),
      },
      {
        label: 'Deutsch Lab · Der/Die/Das Blitz',
        hint: 'Article matching with gender rule clues',
        run: async () => (await getGerman()).open('blitz'),
      },
      {
        label: 'Deutsch Lab · 2-Person Roleplay Prompts',
        hint: 'Partner A & B scripts + vocab chips',
        run: async () => (await getGerman()).open('prompts'),
      },
      {
        label: 'Deutsch Lab · Progress Vault',
        hint: 'Missed words & spaced-repetition queue',
        run: async () => (await getGerman()).open('vault'),
      }
    );
  }
  if (mods.thermal) {
    list.push({
      label: 'Thermal Snap-Strip · B&W Camera Booth',
      hint: '6 monochrome effects, burst strip & ephemeral room wall',
      run: async () => (await getThermal()).open(),
    });
  }
  list.push(
    {
      label: synth.isEnabled() ? 'Mute interface audio' : 'Enable interface audio',
      hint: 'Web Audio detents & chimes',
      shortcut: 'S',
      run: () => sound.click(),
    },
    {
      label: 'Open Field Guide & Shortcuts',
      hint: 'Help & studio manual',
      shortcut: '?',
      run: () => document.querySelector<HTMLDialogElement>('#helpDialog')?.showModal(),
    }
  );
  if (!rtc.joined) {
    list.push(
      {
        label: 'Create 4-Digit Room',
        hint: 'Allocate a fresh frequency',
        run: () => lobby.createAndEnterRoom(),
      },
      {
        label: 'Blueprint Camera Mode',
        hint: 'X-ray CAD mesh mode',
        shortcut: 'B',
        run: () => studio.toggleBlueprint(),
      },
      {
        label: flowWaveCtrl?.isEnabled() === false ? 'Enable Flow Wave Backdrop' : 'Pause Flow Wave Backdrop',
        hint: 'Obsidian / Cyan / Mint particle waves',
        run: async () => {
          const fw = await initFlowWave();
          if (!fw) {
            toast('Flow Wave paused on low-power / reduced-motion device.');
            return;
          }
          const next = !fw.isEnabled();
          fw.setEnabled(next);
          toast(next ? 'Flow Wave cyan/mint aura enabled' : 'Flow Wave paused');
        },
      }
    );
  } else {
    list.push(
      {
        label: rtc.micOn ? 'Mute microphone' : 'Unmute microphone',
        hint: 'Live call audio toggle',
        shortcut: 'M',
        run: () => void rtc.setMicrophone(!rtc.micOn),
      },
      {
        label: rtc.camOn ? 'Turn camera off' : 'Turn camera on',
        hint: 'Live call video toggle',
        shortcut: 'V',
        run: () => void rtc.setCamera(!rtc.camOn),
      },
      {
        label: 'Invite friends to room',
        hint: 'Open 4-digit code & QR Sync Pass',
        run: () => room.openInviteDialog(),
      }
    );
  }
  return list;
}

window.addEventListener('online', () => rtc.onOnline());
window.addEventListener('offline', () => rtc.onOffline());
window.addEventListener('pagehide', () => rtc.leave());
let install: (Event & { prompt(): Promise<void>; userChoice?: Promise<{ outcome: string }> }) | null = null;
const installBtn = document.querySelector<HTMLButtonElement>('#installApp')!;
const installMobileBtn = document.getElementById('installMobileBtn') as HTMLButtonElement | null;
const installHelpBtn = document.getElementById('installHelpBtn') as HTMLButtonElement | null;
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as unknown as { standalone?: boolean }).standalone === true;

const triggerAppInstall = async () => {
  synth.tap();
  if (isStandalone()) {
    toast('Jangamavaani App is already installed & auto-updating.');
    return;
  }
  if (install) {
    await install.prompt();
    await install.userChoice?.catch(() => {});
    install = null;
    installBtn.hidden = true;
    return;
  }
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) {
    toast('In Safari: tap Share (↑) → Add to Home Screen.');
  } else {
    toast('In Chrome: tap ⋮ Menu → Install app (no APK warning).');
  }
};

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  install = e as typeof install & Event & { prompt(): Promise<void> };
  installBtn.hidden = false;
  if (installMobileBtn) installMobileBtn.textContent = 'Install App (1-Tap)';
});
window.addEventListener('appinstalled', () => {
  install = null;
  installBtn.hidden = true;
  if (installMobileBtn) installMobileBtn.textContent = 'App Installed';
  toast('Jangamavaani installed! Updates arrive automatically.');
});
installBtn.onclick = () => void triggerAppInstall();
installMobileBtn?.addEventListener('click', () => void triggerAppInstall());
installHelpBtn?.addEventListener('click', () => void triggerAppInstall());

if (import.meta.env.PROD && 'serviceWorker' in navigator && window.isSecureContext) {
  let controlled = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true; // First install claims this tab. It already has the latest shell.
      return;
    }
    if (refreshing || rtc.joined || rtc.joining) return;
    refreshing = true;
    window.location.reload();
  });
  navigator.serviceWorker
    .register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      const activateWaitingWhenIdle = () => {
        if (!rtc.joined && !rtc.joining && reg.waiting) {
          reg.waiting.postMessage({ type: 'ACTIVATE' });
        }
      };
      activateWaitingWhenIdle();
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed') activateWaitingWhenIdle();
        });
      });
      rtc.stage.addEventListener('leave', activateWaitingWhenIdle);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          activateWaitingWhenIdle();
          void reg.update().catch(() => {});
        }
      });
    })
    .catch(() => {});
}
document.documentElement.dataset.appVersion = '8.0';
initStudioReveals();
void initWeightedScroll();

// Hardware motifs: Marching-squares contour backdrop, corner brackets, and toggleable Arctic snow
const contourBackdrop = new ContourBackdropController();
const holidaySnow = new HolidaySnowController();
mountCornerBrackets('.session-panel, #roomEmpty');

const syncAmbientBackdrops = () => {
  const peerCount = rtc.joined ? 1 + rtc.members.size : 0;
  const pauseForCall = peerCount >= 2;
  const stageEl = document.getElementById('stage');
  const paused = pauseForCall || chessOpen || document.hidden || motionQuery.matches;
  studio.setPaused(paused);
  flowWaveCtrl?.setPaused(paused || rtc.joined);
  if (flowReady && !paused && !rtc.joined && !flowWavePromise) void initFlowWave();
  contourBackdrop.setPaused(pauseForCall);
  contourBackdrop.attachTo(peerCount === 1 && stageEl ? stageEl : document.body);
  holidaySnow.setPaused(pauseForCall);
};
motionQuery.addEventListener('change', syncAmbientBackdrops);
document.addEventListener('visibilitychange', syncAmbientBackdrops);
rtc.stage.addEventListener('members', syncAmbientBackdrops);
rtc.stage.addEventListener('leave', syncAmbientBackdrops);
window.addEventListener('janga:peer-count', syncAmbientBackdrops);
syncAmbientBackdrops();

const snowBtn = document.getElementById('holidaySnowBtn');
const snowStateEl = document.getElementById('holidaySnowState');
const syncSnowBtn = (on: boolean) => {
  snowBtn?.setAttribute('aria-checked', String(on));
  if (snowStateEl) snowStateEl.textContent = on ? 'ON' : 'OFF';
};
syncSnowBtn(readHolidaySnowPref());
snowBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  synth.tap();
  const next = !holidaySnow.isEnabled();
  holidaySnow.setEnabled(next);
  syncSnowBtn(next);
});
window.addEventListener('janga:holiday-snow', (ev) => {
  syncSnowBtn(Boolean((ev as CustomEvent<boolean>).detail));
});

const openParam = new URLSearchParams(window.location.search).get('open')?.toLowerCase();
if (openParam) {
  window.setTimeout(() => {
    if (rtc.joined) return;
    if (openParam === 'chess') document.getElementById('openChess')?.click();
    else if (openParam === 'deutsch' || openParam === 'german') void getGerman().then((g) => g.open()).catch(() => {});
    else if (openParam === 'examiner' || openParam === 'goethe') void getGerman().then((g) => g.open('examiner')).catch(() => {});
    else if (openParam === 'thermal' || openParam === 'booth') void getThermal().then((t) => t.open()).catch(() => {});
    else if (openParam === 'ash') void getAsh().then((a) => a.open()).catch(() => {});
    else if (openParam === 'comms' || openParam === 'friends' || openParam === 'messages') void getComms().then((c) => c.open()).catch(() => {});
  }, 180);
}
