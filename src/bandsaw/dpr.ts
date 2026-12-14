/** Calls `onChange` whenever devicePixelRatio changes (zoom, moving between displays), which fires no resize. Returns a stop function. */
export function watchDpr(onChange: () => void): () => void {
  let query: MediaQueryList;
  const fire = () => {
    onChange();
    arm();
  };
  const arm = () => {
    query = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change', fire, { once: true });
  };
  arm();
  return () => query.removeEventListener('change', fire);
}
