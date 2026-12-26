export function randomStart(
  duration: number,
  enabled: boolean,
  random = Math.random,
): number {
  if (!enabled || !Number.isFinite(duration) || duration <= 10) return 0;
  const min = duration * 0.05,
    max = Math.min(duration * 0.8, duration - 10);
  return max > min ? min + random() * (max - min) : 0;
}
