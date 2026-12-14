import type { DraggableSyntheticListeners } from "@dnd-kit/core";
import type { KeyboardEventHandler, MouseEventHandler, TouchEventHandler } from "react";

/**
 * dnd-kit's listeners split by input: mouse and touch go on the whole card, the keyboard
 * listener on its grip, so Enter on a link inside the card still follows the link.
 */
export function pointerListeners(listeners: DraggableSyntheticListeners) {
  return {
    onMouseDown: listeners?.onMouseDown as MouseEventHandler | undefined,
    onTouchStart: listeners?.onTouchStart as TouchEventHandler | undefined,
  };
}

export function keyboardListener(listeners: DraggableSyntheticListeners) {
  return listeners?.onKeyDown as KeyboardEventHandler | undefined;
}
