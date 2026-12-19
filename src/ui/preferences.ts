export const motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
export const lightMode = () =>
  motionQuery.matches ||
  ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 2;
export function transition(change: () => void) {
  if (lightMode() || !document.startViewTransition) {
    change();
    return;
  }
  const view = document.startViewTransition(change);
  void view.finished.catch(() => {});
}
