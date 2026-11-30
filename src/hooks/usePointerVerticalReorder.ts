import React, { useCallback, useEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../lib/haptics';

export interface ReorderItemMetrics {
  top: number;
  height: number;
}

const DRAG_THRESHOLD_PX = 3;
const SIBLING_TRANSITION = 'transform 180ms cubic-bezier(0.2, 0, 0, 1)';
const SETTLE_TRANSITION = 'transform 160ms cubic-bezier(0.2, 0, 0, 1)';

export function computeReorderDropIndex(
  rects: readonly ReorderItemMetrics[],
  draggingIndex: number,
  dragCenterY: number
): number {
  if (rects.length <= 1) return draggingIndex;
  let targetIndex = draggingIndex;

  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i];
    if (!rect) continue;
    const midpoint = rect.top + rect.height / 2;
    if (i < draggingIndex && dragCenterY < midpoint) {
      targetIndex = i;
      break;
    }
    if (i > draggingIndex && dragCenterY > midpoint) {
      targetIndex = i;
    }
  }
  return Math.max(0, Math.min(rects.length - 1, targetIndex));
}

export function computeSiblingShiftPx(
  itemIndex: number,
  fromIndex: number,
  targetIndex: number,
  shiftDistance: number
): number {
  if (itemIndex === fromIndex || fromIndex === targetIndex || shiftDistance <= 0) {
    return 0;
  }
  if (fromIndex < targetIndex && itemIndex > fromIndex && itemIndex <= targetIndex) {
    return -shiftDistance;
  }
  if (fromIndex > targetIndex && itemIndex >= targetIndex && itemIndex < fromIndex) {
    return shiftDistance;
  }
  return 0;
}

export function applySiblingShiftTransforms(
  elements: readonly (HTMLElement | null | undefined)[],
  fromIndex: number,
  targetIndex: number,
  shiftDistance: number
): void {
  for (let i = 0; i < elements.length; i += 1) {
    if (i === fromIndex) continue;
    const el = elements[i];
    if (!el) continue;
    const shiftPx = computeSiblingShiftPx(i, fromIndex, targetIndex, shiftDistance);
    el.style.transition = SIBLING_TRANSITION;
    el.style.willChange = 'transform';
    el.style.transform = shiftPx === 0 ? 'translate3d(0, 0, 0)' : `translate3d(0, ${shiftPx}px, 0)`;
  }
}

export interface UsePointerVerticalReorderOptions {
  itemCount: number;
  onReorder: (fromIndex: number, toIndex: number) => void;
  disabled?: boolean;
}

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  captureTarget: HTMLElement | null;
  fromIndex: number;
  startY: number;
  latestY: number;
  startItemCenterY: number;
  shiftDistance: number;
  rects: ReorderItemMetrics[];
  activated: boolean;
  targetIndex: number;
}

export function usePointerVerticalReorder({
  itemCount,
  onReorder,
  disabled = false,
}: UsePointerVerticalReorderOptions) {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const handleRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const settleTimerRef = useRef<number | null>(null);
  const prevUserSelectRef = useRef<string>('');
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const registerItemRef = useCallback((index: number) => (node: HTMLElement | null) => {
    itemRefs.current[index] = node;
  }, []);

  const registerHandleRef = useCallback((index: number) => (node: HTMLButtonElement | null) => {
    handleRefs.current[index] = node;
  }, []);

  const resetAllInlineStyles = useCallback(() => {
    for (let i = 0; i < itemRefs.current.length; i += 1) {
      const el = itemRefs.current[i];
      if (!el) continue;
      el.style.transform = '';
      el.style.transition = '';
      el.style.willChange = '';
      el.style.zIndex = '';
      el.style.position = '';
    }
  }, []);

  const restoreUserSelect = useCallback(() => {
    if (typeof document !== 'undefined') {
      document.body.style.userSelect = prevUserSelectRef.current;
    }
  }, []);

  const finishDrag = useCallback(
    (commit: boolean) => {
      const drag = activeDragRef.current;
      if (!drag) return;
      activeDragRef.current = null;

      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }

      try {
        drag.captureTarget?.releasePointerCapture?.(drag.pointerId);
      } catch {
        // Ignore if pointer capture was not active.
      }
      restoreUserSelect();

      if (!drag.activated) {
        return;
      }

      const finalTarget = computeReorderDropIndex(
        drag.rects,
        drag.fromIndex,
        drag.startItemCenterY + (drag.latestY - drag.startY)
      );
      drag.targetIndex = finalTarget;

      const moved = commit && finalTarget !== drag.fromIndex;
      if (moved) {
        resetAllInlineStyles();
        setDraggingIndex(null);
        onReorderRef.current(drag.fromIndex, finalTarget);
        return;
      }

      // Smooth spring-back to resting position when cancelled or dropped in place.
      for (let i = 0; i < itemRefs.current.length; i += 1) {
        const el = itemRefs.current[i];
        if (!el) continue;
        el.style.transition = SETTLE_TRANSITION;
        el.style.transform = 'translate3d(0, 0, 0)';
      }

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
      }
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        resetAllInlineStyles();
        setDraggingIndex(null);
      }, 165);
    },
    [resetAllInlineStyles, restoreUserSelect]
  );

  const applyFrame = useCallback(() => {
    rafIdRef.current = null;
    const drag = activeDragRef.current;
    if (!drag || !drag.activated) return;

    const dy = drag.latestY - drag.startY;
    const draggedEl = itemRefs.current[drag.fromIndex];
    if (draggedEl) {
      draggedEl.style.transition = 'none';
      draggedEl.style.willChange = 'transform';
      draggedEl.style.position = 'relative';
      draggedEl.style.zIndex = '30';
      draggedEl.style.transform = `translate3d(0, ${dy}px, 0) scale(1.015)`;
    }

    const nextTarget = computeReorderDropIndex(
      drag.rects,
      drag.fromIndex,
      drag.startItemCenterY + dy
    );
    if (nextTarget !== drag.targetIndex) {
      drag.targetIndex = nextTarget;
      triggerHaptic('light');
      applySiblingShiftTransforms(
        itemRefs.current.slice(0, drag.rects.length),
        drag.fromIndex,
        nextTarget,
        drag.shiftDistance
      );
    }
  }, []);

  const detachWindowListenersRef = useRef<(() => void) | null>(null);

  const attachWindowListeners = useCallback(() => {
    detachWindowListenersRef.current?.();

    const handlePointerMove = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.latestY = event.clientY;
      const dy = drag.latestY - drag.startY;

      if (!drag.activated) {
        if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
        drag.activated = true;
        if (typeof document !== 'undefined') {
          prevUserSelectRef.current = document.body.style.userSelect;
          document.body.style.userSelect = 'none';
        }
        setDraggingIndex(drag.fromIndex);
        triggerHaptic('light');
      }

      if (event.cancelable) event.preventDefault();
      if (rafIdRef.current === null) {
        rafIdRef.current = window.requestAnimationFrame(applyFrame);
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;
      finishDrag(true);
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;
      finishDrag(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        detachWindowListenersRef.current?.();
        detachWindowListenersRef.current = null;
        finishDrag(false);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyDown);

    detachWindowListenersRef.current = () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [applyFrame, finishDrag]);

  useEffect(() => {
    return () => {
      detachWindowListenersRef.current?.();
      if (rafIdRef.current !== null) window.cancelAnimationFrame(rafIdRef.current);
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      restoreUserSelect();
    };
  }, [restoreUserSelect]);

  const beginPointerDrag = useCallback(
    (index: number, event: React.PointerEvent<HTMLElement>, allowMouseOnly = false) => {
      if (disabled || itemCount <= 1) return;
      if (allowMouseOnly && event.pointerType !== 'mouse') return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;

      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
        resetAllInlineStyles();
      }

      event.preventDefault();
      event.stopPropagation();

      const rects: ReorderItemMetrics[] = [];
      for (let i = 0; i < itemCount; i += 1) {
        const el = itemRefs.current[i];
        if (el) {
          const box = el.getBoundingClientRect();
          rects.push({ top: box.top, height: Math.max(1, box.height) });
        } else {
          rects.push({ top: i * 48, height: 48 });
        }
      }

      const currentRect = rects[index] ?? { top: event.clientY - 24, height: 48 };
      let measuredGap = 6;
      if (index + 1 < rects.length) {
        measuredGap = Math.max(0, rects[index + 1].top - (currentRect.top + currentRect.height));
      } else if (index > 0) {
        measuredGap = Math.max(0, currentRect.top - (rects[index - 1].top + rects[index - 1].height));
      }
      const shiftDistance = currentRect.height + measuredGap;

      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not support pointer capture.
      }

      activeDragRef.current = {
        pointerId: event.pointerId,
        pointerType: event.pointerType || 'mouse',
        captureTarget: event.currentTarget,
        fromIndex: index,
        startY: event.clientY,
        latestY: event.clientY,
        startItemCenterY: currentRect.top + currentRect.height / 2,
        shiftDistance,
        rects,
        activated: false,
        targetIndex: index,
      };

      attachWindowListeners();
    },
    [disabled, itemCount, attachWindowListeners, resetAllInlineStyles]
  );

  const getHandleProps = useCallback(
    (index: number, itemLabel: string) => ({
      ref: registerHandleRef(index),
      type: 'button' as const,
      'data-reorder-handle': 'true',
      'aria-label': `Reordenar ${itemLabel}. Usá flecha arriba o abajo para mover.`,
      title: 'Arrastrá o usá ↑/↓ para reordenar',
      style: { touchAction: 'none' } as React.CSSProperties,
      onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
        beginPointerDrag(index, event, false);
      },
      onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
        if (disabled || itemCount <= 1) return;
        if (event.key === 'ArrowUp' && index > 0) {
          event.preventDefault();
          const nextIdx = index - 1;
          triggerHaptic('light');
          onReorderRef.current(index, nextIdx);
          window.requestAnimationFrame(() => {
            handleRefs.current[nextIdx]?.focus();
          });
        } else if (event.key === 'ArrowDown' && index < itemCount - 1) {
          event.preventDefault();
          const nextIdx = index + 1;
          triggerHaptic('light');
          onReorderRef.current(index, nextIdx);
          window.requestAnimationFrame(() => {
            handleRefs.current[nextIdx]?.focus();
          });
        }
      },
    }),
    [beginPointerDrag, disabled, itemCount, registerHandleRef]
  );

  /**
   * For compact non-editable rows (e.g., Routine Editor Reordenar playlist mode):
   * lets desktop mouse users grab anywhere on the row while keeping touch drag strictly on the wide handle.
   */
  const getCompactRowDragProps = useCallback(
    (index: number) => ({
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if ((event.target as HTMLElement | null)?.closest('button[data-reorder-handle="true"]')) {
          return;
        }
        beginPointerDrag(index, event, true);
      },
    }),
    [beginPointerDrag]
  );

  const getItemProps = useCallback(
    (index: number) => {
      const isDragging = draggingIndex === index;
      return {
        ref: registerItemRef(index),
        'data-dragging': isDragging ? 'true' : undefined,
      };
    },
    [draggingIndex, registerItemRef]
  );

  return {
    draggingIndex,
    isDragging: draggingIndex !== null,
    getHandleProps,
    getCompactRowDragProps,
    getItemProps,
  };
}
