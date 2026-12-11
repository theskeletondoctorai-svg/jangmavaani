/** For UI clocks derived from timestamps. Signaling and media keep their own clocks. */
export function visibleInterval(render: () => void, delay: number): () => void {
  let timer: number | undefined;
  function update() {
    clearInterval(timer);
    if (!document.hidden) {
      render();
      timer = window.setInterval(render, delay);
    }
  }
  document.addEventListener("visibilitychange", update);
  update();
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", update);
  };
}
