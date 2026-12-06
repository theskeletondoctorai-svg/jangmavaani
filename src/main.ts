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
    void ashPromise?.then((a) => a.syncTelemetry()).catch(() => {});
  },
  onRemoteStream: (m, s) => room.attachRemoteStream(m, s),
  onSpeakingChange: (i, s) => room.setSpeaking(i, s),
  onWsPacket: (p) => {
    if (p.type === 'deutsch') {
      const fromId = typeof p.from === 'string' ? p.from : 'peer';
      const fromName = typeof p.fromName === 'string' ? p.fromName : 'Peer';
      void getGerman().then((g) => g.handleRoomPacket(fromId, fromName, p));
    }
  },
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
            openSignalLab: () => {
              document.querySelector<HTMLButtonElement>('[data-open-lab]')?.click();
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
    let voiceAllowed = true;
    try {
      voiceAllowed = localStorage.getItem('jv.ashVoice') !== 'off';
    } catch {}
    if (
      synth.isEnabled() &&
      voiceAllowed &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      try {
        const utter = new SpeechSynthesisUtterance(ashWakeGreetingText);
        utter.lang = 'en-GB';
        utter.pitch = 0.94;
        utter.rate = 1.03;
        const voices = window.speechSynthesis.getVoices();
        const en =
          voices.find((v) => v.lang.toLowerCase() === 'en-gb') ??
          voices.find((v) => v.lang.toLowerCase().startsWith('en'));
        if (en) utter.voice = en;
        window.speechSynthesis.speak(utter);
      } catch {}
    }
  });
};
window.addEventListener('pointerdown', wakeAshOnFirstGesture, { passive: true });
window.addEventListener('keydown', wakeAshOnFirstGesture, { passive: true });
const room = new RoomUI(
  rtc,
  toast,
  () => {
    labLink.reset();
    studio.setLive(false);
    pings.clear();
    lobby.renderRecentRooms();
    void germanPromise?.then((g) => g.renderAll()).catch(() => {});
  },
  (member, packet) => {
    void getGerman().then((g) => g.handleRoomPacket(member.peerId, member.name, packet));
  }
);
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
      label: 'Signal Lab · Rhythm & Echo Scope',
      hint: 'Synthesized 8-step sequencer & RTT trace',
      run: () => {
        document.querySelector<HTMLButtonElement>('[data-open-lab]')?.click();
      },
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
        label: 'Generate new 4-digit room code',
        hint: 'Allocate a fresh frequency',
        run: () => void lobby.generateCode(),
      },
      {
        label: 'Toggle Hardware Blueprint wireframe',
        hint: 'X-ray CAD mesh mode',
        shortcut: 'B',
        run: () => studio.toggleBlueprint(),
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
