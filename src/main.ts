import '@fontsource-variable/plus-jakarta-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles/main.css';
import './styles/studio.css';
import { synth } from './audio/synth';
import { speakWithAshSettings } from './audio/ash-voice';
import { fetchMe, type AuthUserProfile } from './net/comms-api';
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
    void thermalPromise?.then((t) => t.syncRoomState()).catch(() => {});
    void ashPromise?.then((a) => a.syncTelemetry()).catch(() => {});
  },
  onRemoteStream: (m, s) => room.attachRemoteStream(m, s),
  onSpeakingChange: (i, s) => room.setSpeaking(i, s),
  onWsPacket: (p) => {
    if (p.type === 'deutsch') {
      const fromId = typeof p.from === 'string' ? p.from : 'peer';
      const fromName = typeof p.fromName === 'string' ? p.fromName : 'Peer';
      void getGerman().then((g) => g.handleRoomPacket(fromId, fromName, p));
      return;
    }
    if (p.type === 'thermal' || p.type === 'thermal-wall') {
      if (p.type === 'thermal-wall' && Array.isArray(p.strips)) {
        pendingThermalWall = p.strips;
      }
      void getThermal().then((t) => t.handleRoomPacket(p));
      return;
    }
    if (p.type === 'chess') {
      room.handleChessWsPacket(p);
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
        const ctrl = new ThermalBoothController(rtc, toast, (file, caption) => {
          void getComms()
            .then((c) => c.openWithMediaBlob(file, caption))
            .catch(() => toast('Could not open @username Messenger.'));
        });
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
let germanPromise: Promise<import('./ui/german').DeutschLabController> | undefined;
const getGerman = async () => {
  if (!germanPromise) {
    germanPromise = import('./ui/german')
      .then(({ DeutschLabController }) => new DeutschLabController(rtc, toast))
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

function updateCommsHud(user: AuthUserProfile | null, unreadTotal: number): void {
  if (commsTriggerLabel) {
    commsTriggerLabel.textContent = user ? `@${user.username}` : 'Sign In';
  }
  commsTriggerBtn?.classList.toggle('is-signed-in', Boolean(user));
  if (commsUnreadBadge) {
    commsUnreadBadge.textContent = unreadTotal > 99 ? '99+' : String(unreadTotal);
    commsUnreadBadge.classList.toggle('hidden', !user || unreadTotal <= 0);
  }
}

const getComms = async () => {
  if (!commsPromise) {
    commsPromise = import('./ui/comms-drawer')
      .then(({ CommsDrawerController }) =>
        new CommsDrawerController({
          getRoomCode: () => (rtc.joined && rtc.code ? rtc.code : null),
          joinRoomCode: async (code) => {
            if (rtc.joined) room.leave();
            await lobby.joinRoom(code);
          },
          startRoomAndChallenge: async () => {
            if (!rtc.joined || !rtc.code) {
              await lobby.createAndEnterRoom();
            }
            return rtc.joined && rtc.code ? rtc.code : null;
          },
          openChess: () => room.openChess(),
          onAuthChange: (user, _memory, unreadTotal) => updateCommsHud(user, unreadTotal),
          onSyncDeutschMemory: (german) => {
            void getGerman()
              .then((g) => g.hydrateFromMemory(german))
              .catch(() => {});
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

let ashWakeGreetingText = '';
let ashPromise: Promise<import('./ui/ash').AshController> | undefined;
const ashFabTimer = document.getElementById('ashFabTimer');
const getAsh = async () => {
  if (!ashPromise) {
    ashPromise = import('./ui/ash')
      .then(({ AshController }) =>
        new AshController(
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
        )
      )
      .catch((err) => {
        ashPromise = undefined;
        throw err;
      });
  }
  return ashPromise;
};

const ashWakeEl = document.getElementById('ashWake');
const ashWakeOpen = document.getElementById('ashWakeOpen');
document.getElementById('ashWakeClose')?.addEventListener('click', () => {
  ashWakeEl?.classList.add('hidden');
});
ashWakeOpen?.addEventListener('click', () => {
  synth.tap();
  ashWakeEl?.classList.add('hidden');
  void getAsh().then((a) => a.open());
});
document.getElementById('ashFab')?.addEventListener('click', () => {
  synth.tap();
  ashWakeEl?.classList.add('hidden');
  void getAsh()
    .then((a) => a.open())
    .catch(() => toast('Could not open ASH assistant.'));
});

// Jarvis-inspired ASH arrival greeting on first interaction in session
let ashGreeted = false;
const wakeAshOnFirstGesture = () => {
  if (ashGreeted) return;
  ashGreeted = true;
  window.removeEventListener('pointerdown', wakeAshOnFirstGesture);
  window.removeEventListener('keydown', wakeAshOnFirstGesture);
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
      ? `${part}, ${name}. ASH online inside room telemetry.`
      : `${part}, ${name}. ASH online. Studio calibrated — tap to ask or start Day 1 German.`;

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
const room = new RoomUI(
  rtc,
  toast,
  () => {
    pendingThermalWall = null;
    room.resetChessOnLeave();
    studio.setLive(false);
    pings.clear();
    lobby.renderRecentRooms();
    void thermalPromise?.then((t) => t.syncRoomState()).catch(() => {});
    void germanPromise?.then((g) => g.renderAll()).catch(() => {});
    void commsPromise?.then((c) => c.syncRoomPresence()).catch(() => {});
  },
  (member, packet) => {
    void getGerman().then((g) => g.handleRoomPacket(member.peerId, member.name, packet));
  },
  (chessActive) => {
    studio.setPaused(chessActive);
  },
  () => {
    void getComms().then((c) => c.open('friends'));
  }
);
lobby = new LobbyUI(rtc, room, toast, () => {
  studio.setLive(true);
  void commsPromise?.then((c) => c.syncRoomPresence()).catch(() => {});
});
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
    void getAsh().then((a) => a.open());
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
interface QuickCommand {
  label: string;
  hint: string;
  shortcut?: string;
  run: () => void | Promise<void>;
}
const cmdDialog = document.getElementById('commandDialog') as HTMLDialogElement | null;
const cmdSearch = document.getElementById('cmdSearch') as HTMLInputElement | null;
const cmdList = document.getElementById('cmdList') as HTMLUListElement | null;
let cmdSelectedIdx = 0;

function availableCommands(): QuickCommand[] {
  const list: QuickCommand[] = [
    {
      label: 'Account & @username Messenger',
      hint: 'Sign in, saved memory, DMs & 1-tap room invites',
      run: async () => (await getComms()).open(),
    },
    {
      label: 'ASH · Studio & German AI Assistant',
      hint: 'Voice/text Jarvis companion for tasks, timers & German',
      shortcut: 'J',
      run: async () => (await getAsh()).open(),
    },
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
    },
    {
      label: 'Start 3D Precision Hardware Chess',
      hint: rtc.joined ? 'Play room opponent or ASH Core' : 'Solo sparring vs ASH Core (Staunton 3D)',
      run: () => room.openChess(),
    },
    {
      label: 'Open Watch Party Theater',
      hint: rtc.joined ? 'Synced peer cinema player' : 'Open Watch Party controls',
      run: () => room.openWatch(),
    },
    {
      label: 'Thermal Snap-Strip · Lo-Fi Photo Booth',
      hint: '1-bit dithering, burst strip & ephemeral room wall',
      run: async () => (await getThermal()).open(),
    },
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
    },
  ];
  if (!rtc.joined) {
    list.push(
      {
        label: 'Create 4-Digit Room',
        hint: 'Allocate & enter a private 4-digit frequency',
        run: () => void lobby.createAndEnterRoom(),
      },
      {
        label: 'Generate new 4-digit room code',
        hint: 'Preview a fresh room frequency',
        run: () => void lobby.generateCode(),
      },
      {
        label: 'Toggle Hardware Blueprint wireframe',
        hint: 'X-ray CAD mesh mode',
        shortcut: 'B',
        run: () => studio.toggleBlueprint(),
      },
      {
        label: 'Switch Hardware Chassis Finish · Titanium',
        hint: 'Brushed satin titanium chassis',
        run: () => document.querySelector<HTMLButtonElement>('[data-finish="titanium"]')?.click(),
      },
      {
        label: 'Switch Hardware Chassis Finish · Carbon',
        hint: 'Stealth anodized matte carbon chassis',
        run: () => document.querySelector<HTMLButtonElement>('[data-finish="carbon"]')?.click(),
      },
      {
        label: 'Switch Hardware Chassis Finish · Gold',
        hint: 'Warm anodized champagne gold chassis',
        run: () => document.querySelector<HTMLButtonElement>('[data-finish="gold"]')?.click(),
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

function renderCommands(): void {
  if (!cmdList || !cmdSearch) return;
  const q = cmdSearch.value.trim().toLowerCase();
  const filtered = availableCommands().filter(
    (c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)
  );
  if (cmdSelectedIdx >= filtered.length) cmdSelectedIdx = 0;

  cmdList.replaceChildren(
    ...filtered.map((cmd, idx) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cmd-item${idx === cmdSelectedIdx ? ' is-selected' : ''}`;
      const left = document.createElement('div');
      const strong = document.createElement('div');
      strong.style.fontWeight = '600';
      strong.textContent = cmd.label;
      const small = document.createElement('small');
      small.textContent = cmd.hint;
      left.append(strong, small);
      btn.appendChild(left);
      if (cmd.shortcut) {
        const kbd = document.createElement('kbd');
        kbd.textContent = cmd.shortcut;
        btn.appendChild(kbd);
      }
      btn.addEventListener('click', () => {
        synth.tap();
        cmdDialog?.close();
        void cmd.run();
      });
      li.appendChild(btn);
      return li;
    })
  );
}

function toggleCommandPalette(): void {
  if (!cmdDialog || !cmdSearch) return;
  if (cmdDialog.open) {
    cmdDialog.close();
    return;
  }
  cmdSearch.value = '';
  cmdSelectedIdx = 0;
  renderCommands();
  cmdDialog.showModal();
  cmdSearch.focus();
}

document.getElementById('openCmdBtn')?.addEventListener('click', () => {
  synth.tap();
  toggleCommandPalette();
});
cmdSearch?.addEventListener('input', () => {
  cmdSelectedIdx = 0;
  renderCommands();
});
cmdSearch?.addEventListener('keydown', (e) => {
  const buttons = cmdList?.querySelectorAll<HTMLButtonElement>('.cmd-item') ?? [];
  if (!buttons.length) return;
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    cmdSelectedIdx = (cmdSelectedIdx + 1) % buttons.length;
    renderCommands();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    cmdSelectedIdx = (cmdSelectedIdx - 1 + buttons.length) % buttons.length;
    renderCommands();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    buttons[cmdSelectedIdx]?.click();
  }
});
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

if ('serviceWorker' in navigator && window.isSecureContext) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing || rtc.joined) return;
    refreshing = true;
    window.location.reload();
  });
  navigator.serviceWorker
    .register('/sw.js')
    .then((reg) => {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void reg.update().catch(() => {});
      });
    })
    .catch(() => {});
}
void initWeightedScroll();
