export type KeyboardViewportInput = {
  editableFocused: boolean;
  viewportHeight: number;
  viewportWidth: number;
  viewportOffsetTop: number;
  viewportScale: number;
  innerHeight: number;
  clientHeight: number;
  baselineHeight: number;
  baselineWidth: number;
};

export type KeyboardViewportResult = {
  open: boolean;
  height: number;
  top: number;
  baselineHeight: number;
  baselineWidth: number;
};

const KEYBOARD_MIN_SHRINK_PX = 80;
const ORIENTATION_WIDTH_DELTA_PX = 40;

/**
 * Detect whether an on-screen virtual keyboard is active and compute `--keyboard-height` / `--keyboard-top`.
 * Tracks the unfocused layout baseline so iOS Standalone PWAs and Android browsers where `window.innerHeight`
 * shrinks alongside `visualViewport.height` still report the keyboard as open.
 */
export function computeKeyboardViewport(input: KeyboardViewportInput): KeyboardViewportResult {
  const vw = Math.round(input.viewportWidth || 0);
  let baselineWidth = input.baselineWidth || vw;
  let baselineHeight = Math.max(input.baselineHeight || 0, input.innerHeight, input.clientHeight);

  if (vw > 0 && Math.abs(vw - baselineWidth) > ORIENTATION_WIDTH_DELTA_PX) {
    baselineWidth = vw;
    baselineHeight = Math.max(input.innerHeight, input.clientHeight, input.viewportHeight);
  }

  if (!input.editableFocused) {
    baselineHeight = Math.max(input.innerHeight, input.clientHeight, input.viewportHeight);
    if (vw > 0) baselineWidth = vw;
    return {
      open: false,
      height: Math.max(200, Math.round(input.viewportHeight)),
      top: 0,
      baselineHeight,
      baselineWidth,
    };
  }

  if (Math.abs(input.viewportScale - 1) > 0.05) {
    return {
      open: false,
      height: Math.max(200, Math.round(input.viewportHeight)),
      top: 0,
      baselineHeight,
      baselineWidth,
    };
  }

  const shrink = baselineHeight - input.viewportHeight;
  const open = shrink >= KEYBOARD_MIN_SHRINK_PX || input.viewportOffsetTop > 0;
  return {
    open,
    height: Math.max(200, Math.round(input.viewportHeight)),
    top: Math.max(0, Math.round(input.viewportOffsetTop)),
    baselineHeight,
    baselineWidth,
  };
}
