export function cellPopoverTop({
  desired,
  flipped,
  panelHeight,
  viewportHeight,
  margin,
}: {
  desired: number;
  flipped: number;
  panelHeight: number;
  viewportHeight: number;
  margin: number;
}): number {
  const fits = desired + panelHeight <= viewportHeight - margin;
  const top = fits ? desired : flipped;
  return Math.max(margin, Math.min(top, viewportHeight - margin - panelHeight));
}
