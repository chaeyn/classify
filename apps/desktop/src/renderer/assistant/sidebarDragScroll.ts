export const SIDEBAR_SCROLL_EDGE = 48
export const SIDEBAR_SCROLL_MAX_SPEED = 18

export function sidebarScrollVelocity(
  clientY: number,
  rect: { top: number; bottom: number },
  zone = SIDEBAR_SCROLL_EDGE,
  maxSpeed = SIDEBAR_SCROLL_MAX_SPEED,
): number {
  if (rect.bottom <= rect.top) return 0
  const fromTop = clientY - rect.top
  const fromBottom = rect.bottom - clientY
  if (fromTop < 0 || fromBottom < 0) return 0
  const nearTop = fromTop < zone
  const nearBottom = fromBottom < zone
  if (!nearTop && !nearBottom) return 0
  if (nearTop && (!nearBottom || fromTop <= fromBottom)) {
    return -Math.max(1, Math.ceil(maxSpeed * (1 - fromTop / zone)))
  }
  return Math.max(1, Math.ceil(maxSpeed * (1 - fromBottom / zone)))
}
