import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import { createPortal } from 'react-dom'

type PointerMenuAnchorProps = ComponentPropsWithoutRef<'span'> & {
  readonly x?: number | null
  readonly y?: number | null
}

export const PointerMenuAnchor = forwardRef<HTMLSpanElement, PointerMenuAnchorProps>(
  function PointerMenuAnchor({ x, y, className, style, ...props }, ref) {
    if (typeof document === 'undefined') return null
    return createPortal(
      <span
        {...props}
        ref={ref}
        aria-hidden="true"
        className={className ? `pointer-menu-anchor ${className}` : 'pointer-menu-anchor'}
        style={{ ...style, left: x ?? 0, top: y ?? 0 }}
      />,
      document.body,
    )
  },
)
