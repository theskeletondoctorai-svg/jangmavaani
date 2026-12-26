import { readDiscoveredSignals } from '../config/easterEggs.ts';

export type ThemeId =
  | 'obsidian-cyan'
  | 'oled-stealth'
  | 'midnight-cobalt'
  | 'void-emerald'
  | 'abyssal-indigo'
  | 'crt-phosphor'
  | 'frost-pine';

export interface ThemeSpec {
  id: ThemeId;
  label: string;
  canvas: string;
  surface1: string;
  surface2: string;
  accent: string;
  accent2: string;
  border: string;
  secret?: boolean;
}

export const THEME_STORAGE_KEY = 'janga_theme';
export const DEFAULT_THEME_ID: ThemeId = 'obsidian-cyan';

export const DARK_THEMES: ReadonlyArray<ThemeSpec> = [
  {
    id: 'obsidian-cyan',
    label: 'Obsidian Cyan',
    canvas: '#05070A',
    surface1: '#0A0E14',
    surface2: '#111722',
    accent: '#38BDF8',
    accent2: '#00F0A0',
    border: 'rgba(56, 189, 248, 0.14)',
  },
  {
    id: 'oled-stealth',
    label: 'OLED Stealth',
    canvas: '#000000',
    surface1: '#08090C',
    surface2: '#111318',
    accent: '#E2E8F0',
    accent2: '#38BDF8',
    border: 'rgba(255, 255, 255, 0.10)',
  },
  {
    id: 'midnight-cobalt',
    label: 'Midnight Cobalt',
    canvas: '#04060C',
    surface1: '#090E1B',
    surface2: '#10182B',
    accent: '#3B82F6',
    accent2: '#38BDF8',
    border: 'rgba(96, 165, 250, 0.16)',
  },
  {
    id: 'void-emerald',
    label: 'Void Emerald',
    canvas: '#040806',
    surface1: '#08110D',
    surface2: '#0F1C16',
    accent: '#00F0A0',
    accent2: '#2DD4BF',
    border: 'rgba(0, 240, 160, 0.16)',
  },
  {
    id: 'abyssal-indigo',
    label: 'Abyssal Indigo',
    canvas: '#05050A',
    surface1: '#0B0B16',
    surface2: '#131325',
    accent: '#818CF8',
    accent2: '#38BDF8',
    border: 'rgba(129, 140, 248, 0.16)',
  },
  {
    id: 'crt-phosphor',
    label: 'CRT Phosphor',
    canvas: '#030805',
    surface1: '#07120B',
    surface2: '#0D1F14',
    accent: '#22C55E',
    accent2: '#4ADE80',
    border: 'rgba(34, 197, 94, 0.22)',
    secret: true,
  },
  {
    id: 'frost-pine',
    label: 'Frost Pine',
    canvas: '#040A08',
    surface1: '#081410',
    surface2: '#0D201A',
    accent: '#38BDF8',
    accent2: '#00F0A0',
    border: 'rgba(56, 189, 248, 0.22)',
    secret: true,
  },
];

const THEME_MAP = new Map<ThemeId, ThemeSpec>(DARK_THEMES.map((t) => [t.id, t]));

export function getVisibleThemes(): ReadonlyArray<ThemeSpec> {
  // Use the same janga_signals_found progress as the passport, including session-only unlocks.
  const unlocked = new Set(readDiscoveredSignals());
  return DARK_THEMES.filter((t) => {
    if (!t.secret) return true;
    if (t.id === 'crt-phosphor') return unlocked.has('crt_phosphor');
    if (t.id === 'frost-pine') return unlocked.has('holiday_frequency');
    return false;
  });
}

export function isValidThemeId(val: unknown): val is ThemeId {
  return typeof val === 'string' && THEME_MAP.has(val as ThemeId);
}

export function getThemeSpec(id: string | null | undefined): ThemeSpec {
  if (id && THEME_MAP.has(id as ThemeId)) return THEME_MAP.get(id as ThemeId)!;
  return DARK_THEMES[0];
}

export function readSavedTheme(): ThemeId {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return isValidThemeId(saved) ? saved : DEFAULT_THEME_ID;
  } catch {
    return DEFAULT_THEME_ID;
  }
}

export function applyTheme(id: ThemeId): ThemeSpec {
  const spec = getThemeSpec(id);
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = spec.id;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', spec.canvas);
    for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-janga-theme]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.jangaTheme === spec.id));
    }
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, spec.id);
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('janga:theme', { detail: spec.id }));
  }
  return spec;
}

export function buildThemeSwatches(
  onPick?: (spec: ThemeSpec) => void
): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'theme-swatch-row';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Color theme');

  const renderButtons = () => {
    const active =
      typeof document !== 'undefined' && isValidThemeId(document.documentElement.dataset.theme)
        ? document.documentElement.dataset.theme
        : readSavedTheme();
    row.replaceChildren();
    for (const t of getVisibleThemes()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'theme-swatch-btn';
      btn.dataset.jangaTheme = t.id;
      btn.title = t.label;
      btn.setAttribute('aria-label', `${t.label} theme`);
      btn.setAttribute('aria-pressed', String(t.id === active));
      btn.style.background = `linear-gradient(135deg, ${t.accent} 0%, ${t.accent} 52%, ${t.accent2} 100%)`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const applied = applyTheme(t.id);
        onPick?.(applied);
      });
      row.appendChild(btn);
    }
  };

  renderButtons();
  if (typeof window !== 'undefined') {
    window.addEventListener('janga:signals', renderButtons);
  }
  return row;
}
