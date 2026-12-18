export interface StudioModules {
  german: boolean;
  chess: boolean;
  thermal: boolean;
}

const STORAGE_KEY = 'jv.modules';
const HINT_DISMISSED_KEY = 'jv.modules.hintDismissed';

export const DEFAULT_STUDIO_MODULES: StudioModules = {
  german: true,
  chess: true,
  thermal: true,
};

let currentModules: StudioModules | null = null;
const listeners = new Set<(mods: StudioModules) => void>();

export function sanitizeModules(raw: unknown): StudioModules {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    german: src.german !== false,
    chess: src.chess !== false,
    thermal: src.thermal !== false,
  };
}

export function getStudioModules(): StudioModules {
  if (currentModules) return { ...currentModules };
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    currentModules = saved ? sanitizeModules(JSON.parse(saved)) : { ...DEFAULT_STUDIO_MODULES };
  } catch {
    currentModules = { ...DEFAULT_STUDIO_MODULES };
  }
  return { ...currentModules };
}

export function applyModulesToDom(mods: StudioModules): void {
  const root = document.documentElement;
  root.dataset.modGerman = mods.german ? 'on' : 'off';
  root.dataset.modChess = mods.chess ? 'on' : 'off';
  root.dataset.modThermal = mods.thermal ? 'on' : 'off';

  const syncSelectOption = (selectId: string, value: string, enabled: boolean, fallbackVal: string) => {
    const sel = document.getElementById(selectId) as HTMLSelectElement | null;
    if (!sel) return;
    const opt = sel.querySelector<HTMLOptionElement>(`option[value="${value}"]`);
    if (opt) {
      opt.hidden = !enabled;
      opt.disabled = !enabled;
    }
    if (!enabled && sel.value === value) {
      sel.value = fallbackVal;
    }
  };

  syncSelectOption('impCategory', 'German A1', mods.german, '');
  syncSelectOption('triviaCategory', 'Goethe A1/A2', mods.german, 'All');

  const settingsChecks: Array<[string, boolean]> = [
    ['modToggleGerman', mods.german],
    ['modToggleChess', mods.chess],
    ['modToggleThermal', mods.thermal],
  ];
  for (const [id, checked] of settingsChecks) {
    const box = document.getElementById(id) as HTMLInputElement | null;
    if (box && box.checked !== checked) box.checked = checked;
  }
}

export function setStudioModules(patch: Partial<StudioModules>, emit = true): StudioModules {
  const next = sanitizeModules({ ...getStudioModules(), ...patch });
  currentModules = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  applyModulesToDom(next);
  if (emit) {
    document.dispatchEvent(new CustomEvent('studio:modules', { detail: { ...next } }));
    for (const cb of listeners) cb({ ...next });
  }
  return { ...next };
}

export function subscribeStudioModules(cb: (mods: StudioModules) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function isModulesHintDismissed(): boolean {
  try {
    return localStorage.getItem(HINT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissModulesHint(): void {
  try {
    localStorage.setItem(HINT_DISMISSED_KEY, '1');
  } catch {}
}
