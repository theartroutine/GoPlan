// Use the same trajectory in the lab and on the live trip ruler.
export const curves = {
  Standard: (x) => 1 - (1 - x) ** 4,
  Spring: (x) => 1 - Math.exp(-6 * x) * (Math.cos(8 * x) + 0.75 * Math.sin(8 * x)),
  Linear: (x) => x,
};
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

export function moveMarker(el, destination, { from, duration, curve = 'Standard', instant = false } = {}) {
  const start = from ?? (parseFloat(getComputedStyle(el).left) / el.parentElement.clientWidth) * 100;
  el.getAnimations().forEach((animation) => animation.cancel());
  el.style.left = destination + '%';
  if (instant || reduced.matches) return;
  const frames = Array.from({ length: 41 }, (_, i) => ({
    left: start + (destination - start) * curves[curve](i / 40) + '%',
  }));
  el.animate(frames, {
    duration: duration ?? parseFloat(getComputedStyle(el).getPropertyValue('--duration')),
  });
}
