import { lightMode } from './preferences';

export function springOtpBox(input: HTMLInputElement) {
  if (!lightMode())
    input.animate(
      [
        { transform: 'scale(.96)' },
        { transform: 'scale(1.025)' },
        { transform: 'scale(1)' },
      ],
      { duration: 180 }
    );
}
export function setPortalState(
  state: 'idle' | 'connecting' | 'live',
  label?: string
) {
  const pill = document.getElementById('lobbyStatusPill'),
    text = document.getElementById('lobbyStatusText');
  if (pill) pill.dataset.state = state;
  if (text)
    text.textContent =
      label ??
      { idle: 'System ready', connecting: 'Linking…', live: 'Live room' }[
        state
      ];
}
export function animateRoomTransition(el: HTMLElement) {
  if (!lightMode() && !('startViewTransition' in document))
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
}

export function initWeightedScroll() {
  if (lightMode()) return;
  // Leave scrolling native until the first wheel gesture. Touch keeps the platform gesture model.
  const start = async () => {
    if (lightMode()) return;
    const [{ default: Lenis }, { default: gsap }, { ScrollTrigger }] =
      await Promise.all([
        import('lenis'),
        import('gsap'),
        import('gsap/ScrollTrigger'),
      ]);
    if (lightMode()) return;
    gsap.registerPlugin(ScrollTrigger);
    const lenis = new Lenis({
      lerp: 0.16,
      smoothWheel: true,
      syncTouch: false,
      anchors: true,
      prevent: (el) => Boolean(el.closest('dialog,.room-shell')),
    });
    lenis.on('scroll', ScrollTrigger.update);
    const dialog = document.querySelector<HTMLDialogElement>('#engineering')!;
    const wrapper = dialog.querySelector<HTMLElement>('.assembly-scroll')!,
      content = dialog.querySelector<HTMLElement>('.assembly-track')!;
    const inspection = new Lenis({
      wrapper,
      content,
      lerp: 0.16,
      smoothWheel: true,
      syncTouch: false,
    });
    inspection.on('scroll', ScrollTrigger.update);
    const indicator = ScrollTrigger.create({
      trigger: content,
      scroller: wrapper,
      start: 'top top',
      end: 'bottom bottom',
      onUpdate: (t) => {
        if (dialog.open)
          wrapper.dispatchEvent(
            new CustomEvent('studio:scroll-cue', { detail: t.progress })
          );
      },
    });
    wrapper.dataset.driver = 'gsap';
    const resize = () => {
      inspection.resize();
      ScrollTrigger.refresh();
    };
    document.addEventListener('studio:inspection', resize);
    const tick = (s: number) => {
      lenis.raf(s * 1000);
      if (dialog.open) inspection.raf(s * 1000);
    };
    gsap.ticker.add(tick);
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener(
      'change',
      () => {
        if (lightMode()) {
          gsap.ticker.remove(tick);
          delete wrapper.dataset.driver;
          indicator.kill();
          inspection.destroy();
          lenis.destroy();
          document.removeEventListener('studio:inspection', resize);
        }
      },
      { once: true }
    );
  };
  window.addEventListener('wheel', () => void start(), {
    once: true,
    passive: true,
  });
}
