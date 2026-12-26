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

export function initStudioReveals() {
  // Trigger above-the-fold staggered clip masks without any blocking loader curtain
  const masks = Array.from(document.querySelectorAll<HTMLElement>('.reveal-mask'));
  if (lightMode()) {
    masks.forEach((m) => m.classList.add('is-revealed'));
  } else {
    window.requestAnimationFrame(() => {
      masks.forEach((m) => m.classList.add('is-revealed'));
    });
  }

  // One-shot IntersectionObserver for bento strip & Field Guide rows
  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal-stagger]'));
  if (lightMode() || !('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('is-visible'));
  } else {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: '0px 0px -4% 0px' }
    );
    items.forEach((el) => io.observe(el));
  }

  // Live tabular-nums local clock chip (pauses cleanly when tab is hidden)
  const clockEl = document.getElementById('localClockChip');
  if (clockEl) {
    const renderClock = () => {
      const now = new Date();
      const hrs = now.getHours();
      const h12 = hrs % 12 || 12;
      const mins = String(now.getMinutes()).padStart(2, '0');
      const meridiem = hrs >= 12 ? 'pm' : 'am';
      clockEl.textContent = `LOCAL ${h12}:${mins}${meridiem}`;
    };
    renderClock();
    let timer = 0;
    const syncTimer = () => {
      window.clearInterval(timer);
      if (!document.hidden) {
        renderClock();
        timer = window.setInterval(renderClock, 1000);
      }
    };
    syncTimer();
    document.addEventListener('visibilitychange', syncTimer);
  }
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
    const syncScroll = () => {
      gsap.ticker.remove(tick);
      if (!document.hidden && !document.body.classList.contains('in-room')) gsap.ticker.add(tick);
    };
    syncScroll();
    document.addEventListener('visibilitychange', syncScroll);
    window.addEventListener('janga:peer-count', syncScroll);
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener(
      'change',
      () => {
        if (lightMode()) {
          document.removeEventListener('visibilitychange', syncScroll);
          window.removeEventListener('janga:peer-count', syncScroll);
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
