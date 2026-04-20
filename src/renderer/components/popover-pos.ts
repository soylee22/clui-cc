/**
 * Shared popover positioner.
 *
 * In the pill overlay, popovers have unlimited space above (transparent pixels),
 * so they always open upward. In the full app window, the viewport IS the
 * window — opening upward off the top clips the popover. This helper picks
 * the direction that actually fits.
 */

export interface PopoverPos {
  top?: number
  bottom?: number
  maxHeight?: number
}

export interface ComputePopoverPosOpts {
  /** Anchor element rect (from getBoundingClientRect). */
  rect: DOMRect
  /** Estimated popover height, used to decide flip direction. */
  estimatedHeight: number
  /** Gap in px between trigger and popover. */
  gap?: number
  /** Screen-edge safety margin. */
  margin?: number
}

export function computePopoverPos({
  rect,
  estimatedHeight,
  gap = 6,
  margin = 8,
}: ComputePopoverPosOpts): PopoverPos {
  const spaceAbove = rect.top
  const spaceBelow = window.innerHeight - rect.bottom

  // Prefer upward (pill-native behaviour). Flip only when it clearly won't fit.
  const preferUp = spaceAbove >= estimatedHeight + margin || spaceAbove >= spaceBelow

  if (preferUp) {
    return {
      bottom: window.innerHeight - rect.top + gap,
      maxHeight: Math.max(160, spaceAbove - gap - margin),
    }
  }

  return {
    top: rect.bottom + gap,
    maxHeight: Math.max(160, spaceBelow - gap - margin),
  }
}
