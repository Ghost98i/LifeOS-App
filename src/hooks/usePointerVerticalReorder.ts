import React, { useCallback, useEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../lib/haptics';

export interface ReorderItemMetrics {
  top: number;
  height: number;
  left?: number;
  width?: number;
}

export interface DragClampBounds {
  minDeltaX: number;
  maxDeltaX: number;
  minDeltaY: number;
  maxDeltaY: number;
}

export function computeDragClampBounds(
  rects: readonly ReorderItemMetrics[],
  fromIndex: number,
  isGrid: boolean
): DragClampBounds {
  const currentRect = rects[fromIndex];
  if (!currentRect || rects.length === 0) {
    return { minDeltaX: 0, maxDeltaX: 0, minDeltaY: 0, maxDeltaY: 0 };
  }

  let listLeft = Infinity;
  let listRight = -Infinity;
  let listTop = Infinity;
  let listBottom = -Infinity;

  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (!r) continue;
    const rLeft = r.left ?? 0;
    const rRight = rLeft + (r.width ?? 0);
    const rTop = r.top;
    const rBottom = r.top + r.height;
    if (rLeft < listLeft) listLeft = rLeft;
    if (rRight > listRight) listRight = rRight;
    if (rTop < listTop) listTop = rTop;
    if (rBottom > listBottom) listBottom = rBottom;
  }

  const curLeft = currentRect.left ?? 0;
  const curRight = curLeft + (currentRect.width ?? 0);
  const curTop = currentRect.top;
  const curBottom = currentRect.top + currentRect.height;

  return {
    minDeltaX: isGrid ? Math.min(0, listLeft - curLeft) : 0,
    maxDeltaX: isGrid ? Math.max(0, listRight - curRight) : 0,
    minDeltaY: Math.min(0, listTop - curTop),
    maxDeltaY: Math.max(0, listBottom - curBottom),
  };
}

export function clampDragDeltas(
  rawDx: number,
  rawDy: number,
  bounds: DragClampBounds
): { dx: number; dy: number } {
  return {
    dx: Math.min(bounds.maxDeltaX, Math.max(bounds.minDeltaX, rawDx)),
    dy: Math.min(bounds.maxDeltaY, Math.max(bounds.minDeltaY, rawDy)),
  };
}

const DRAG_THRESHOLD_PX = 3;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_MAX_STEP_PX = 12;
const SIBLING_TRANSITION = 'transform 180ms cubic-bezier(0.2, 0, 0, 1)';
const SETTLE_TRANSITION = 'transform 160ms cubic-bezier(0.2, 0, 0, 1)';

export function isMultiColumnRects(rects: readonly ReorderItemMetrics[]): boolean {
  if (rects.length <= 1) return false;
  let minLeft = Infinity;
  let maxLeft = -Infinity;
  for (let i = 0; i < rects.length; i += 1) {
    const left = rects[i]?.left;
    if (typeof left !== 'number') return false;
    if (left < minLeft) minLeft = left;
    if (left > maxLeft) maxLeft = left;
  }
  return maxLeft - minLeft > 16;
}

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

export function computeGridReorderDropIndex(
  rects: readonly ReorderItemMetrics[],
  draggingIndex: number,
  dragCenterX: number,
  dragCenterY: number
): number {
  if (rects.length <= 1) return draggingIndex;

  // Prefer direct hit-test inside a slot bounding box first for crisp 2D grid feel.
  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i];
    if (!rect) continue;
    const left = rect.left ?? 0;
    const width = rect.width ?? 1;
    if (
      dragCenterX >= left &&
      dragCenterX <= left + width &&
      dragCenterY >= rect.top &&
      dragCenterY <= rect.top + rect.height
    ) {
      return i;
    }
  }

  // Fall back to nearest slot center by Euclidean distance.
  let bestIndex = draggingIndex;
  let bestDistSq = Infinity;
  for (let i = 0; i < rects.length; i += 1) {
    const rect = rects[i];
    if (!rect) continue;
    const cx = (rect.left ?? 0) + (rect.width ?? 0) / 2;
    const cy = rect.top + rect.height / 2;
    const dx = dragCenterX - cx;
    const dy = dragCenterY - cy;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIndex = i;
    }
  }
  return Math.max(0, Math.min(rects.length - 1, bestIndex));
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

export function applyGridSiblingShiftTransforms(
  elements: readonly (HTMLElement | null | undefined)[],
  rects: readonly ReorderItemMetrics[],
  fromIndex: number,
  targetIndex: number
): void {
  for (let i = 0; i < elements.length; i += 1) {
    if (i === fromIndex) continue;
    const el = elements[i];
    const currentRect = rects[i];
    if (!el || !currentRect) continue;

    let slotIndex = i;
    if (fromIndex < targetIndex && i > fromIndex && i <= targetIndex) {
      slotIndex = i - 1;
    } else if (fromIndex > targetIndex && i >= targetIndex && i < fromIndex) {
      slotIndex = i + 1;
    }

    const destRect = rects[slotIndex] ?? currentRect;
    const dx = Math.round((destRect.left ?? 0) - (currentRect.left ?? 0));
    const dy = Math.round(destRect.top - currentRect.top);
    el.style.transition = SIBLING_TRANSITION;
    el.style.willChange = 'transform';
    el.style.transform = dx === 0 && dy === 0 ? 'translate3d(0, 0, 0)' : `translate3d(${dx}px, ${dy}px, 0)`;
  }
}

export interface UsePointerVerticalReorderOptions {
  itemCount?: number;
  itemIds?: readonly string[];
  onReorder: (fromIndex: number, toIndex: number) => void;
  disabled?: boolean;
}

interface ActiveDragState {
  pointerId: number;
  pointerType: string;
  captureTarget: HTMLElement | null;
  fromIndex: number;
  startX: number;
  startY: number;
  latestX: number;
  latestY: number;
  startItemCenterX: number;
  startItemCenterY: number;
  shiftDistance: number;
  rects: ReorderItemMetrics[];
  bounds: DragClampBounds;
  initialMaxScrollY: number;
  listTopDoc: number;
  listBottomDoc: number;
  listFitsInViewport: boolean;
  isGrid: boolean;
  activated: boolean;
  targetIndex: number;
}

export function usePointerVerticalReorder({
  itemCount,
  itemIds,
  onReorder,
  disabled = false,
}: UsePointerVerticalReorderOptions) {
  const resolvedCount = itemIds ? itemIds.length : (itemCount ?? 0);
  const itemIdsSignature = itemIds ? itemIds.join('\u0000') : String(resolvedCount);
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

  const detachWindowListenersRef = useRef<(() => void) | null>(null);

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

      const rawDx = drag.isGrid ? drag.latestX - drag.startX : 0;
      const rawDy = drag.latestY - drag.startY;
      const { dx, dy } = clampDragDeltas(rawDx, rawDy, drag.bounds);
      const finalTarget = drag.isGrid
        ? computeGridReorderDropIndex(
            drag.rects,
            drag.fromIndex,
            drag.startItemCenterX + dx,
            drag.startItemCenterY + dy
          )
        : computeReorderDropIndex(
            drag.rects,
            drag.fromIndex,
            drag.startItemCenterY + dy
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

  const applyFrame = useCallback(function step() {
    rafIdRef.current = null;
    const drag = activeDragRef.current;
    if (!drag || !drag.activated) return;

    // Bounded auto-scroll near viewport edges ONLY when the list exceeds viewport height.
    let scrolledY = 0;
    if (
      !drag.listFitsInViewport &&
      typeof window !== 'undefined' &&
      typeof window.scrollBy === 'function' &&
      window.innerHeight > 0
    ) {
      let rawStep = 0;
      if (drag.latestY < AUTO_SCROLL_EDGE_PX) {
        const ratio = (AUTO_SCROLL_EDGE_PX - Math.max(0, drag.latestY)) / AUTO_SCROLL_EDGE_PX;
        rawStep = -Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
      } else if (drag.latestY > window.innerHeight - AUTO_SCROLL_EDGE_PX) {
        const ratio = (Math.min(window.innerHeight, drag.latestY) - (window.innerHeight - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX;
        rawStep = Math.ceil(ratio * AUTO_SCROLL_MAX_STEP_PX);
      }

      if (rawStep !== 0) {
        const minAllowedScrollY = Math.max(0, Math.floor(drag.listTopDoc - 24));
        const maxAllowedScrollY = Math.min(
          drag.initialMaxScrollY,
          Math.max(0, Math.ceil(drag.listBottomDoc - window.innerHeight + 24))
        );
        const clampedStep = rawStep > 0
          ? Math.max(0, Math.min(rawStep, maxAllowedScrollY - window.scrollY))
          : Math.min(0, Math.max(rawStep, minAllowedScrollY - window.scrollY));

        if (clampedStep !== 0) {
          const beforeScrollY = window.scrollY;
          window.scrollBy(0, clampedStep);
          scrolledY = window.scrollY - beforeScrollY;
          if (scrolledY !== 0) {
            drag.startY -= scrolledY;
            drag.startItemCenterY -= scrolledY;
            for (let i = 0; i < drag.rects.length; i += 1) {
              drag.rects[i] = { ...drag.rects[i], top: drag.rects[i].top - scrolledY };
            }
          }
        }
      }
    }

    const rawDx = drag.isGrid ? drag.latestX - drag.startX : 0;
    const rawDy = drag.latestY - drag.startY;
    const { dx, dy } = clampDragDeltas(rawDx, rawDy, drag.bounds);
    const draggedEl = itemRefs.current[drag.fromIndex];
    if (draggedEl) {
      draggedEl.style.transition = 'none';
      draggedEl.style.willChange = 'transform';
      draggedEl.style.position = 'relative';
      draggedEl.style.zIndex = '20';
      draggedEl.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }

    const nextTarget = drag.isGrid
      ? computeGridReorderDropIndex(
          drag.rects,
          drag.fromIndex,
          drag.startItemCenterX + dx,
          drag.startItemCenterY + dy
        )
      : computeReorderDropIndex(
          drag.rects,
          drag.fromIndex,
          drag.startItemCenterY + dy
        );

    if (nextTarget !== drag.targetIndex) {
      drag.targetIndex = nextTarget;
      triggerHaptic('light');
      const activeElements = itemRefs.current.slice(0, drag.rects.length);
      if (drag.isGrid) {
        applyGridSiblingShiftTransforms(activeElements, drag.rects, drag.fromIndex, nextTarget);
      } else {
        applySiblingShiftTransforms(activeElements, drag.fromIndex, nextTarget, drag.shiftDistance);
      }
    }

    if (scrolledY !== 0 && activeDragRef.current === drag) {
      rafIdRef.current = window.requestAnimationFrame(step);
    }
  }, []);

  const attachWindowListeners = useCallback(() => {
    detachWindowListenersRef.current?.();

    const handlePointerMove = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      drag.latestX = event.clientX;
      drag.latestY = event.clientY;
      const dx = drag.latestX - drag.startX;
      const dy = drag.latestY - drag.startY;

      if (!drag.activated) {
        const travel = drag.isGrid ? Math.hypot(dx, dy) : Math.abs(dy);
        if (travel < DRAG_THRESHOLD_PX) return;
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

  // Keep refs trimmed and cancel any active drag if the list or disabled state changes underneath.
  useEffect(() => {
    itemRefs.current.length = resolvedCount;
    handleRefs.current.length = resolvedCount;
    if (activeDragRef.current && (disabled || resolvedCount <= 1)) {
      detachWindowListenersRef.current?.();
      detachWindowListenersRef.current = null;
      finishDrag(false);
    }
  }, [disabled, resolvedCount, itemIdsSignature, finishDrag]);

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
      if (disabled || resolvedCount <= 1) return;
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
      for (let i = 0; i < resolvedCount; i += 1) {
        const el = itemRefs.current[i];
        if (el) {
          const box = el.getBoundingClientRect();
          rects.push({
            top: box.top,
            height: Math.max(1, box.height),
            left: box.left,
            width: Math.max(1, box.width),
          });
        } else {
          rects.push({ top: i * 48, height: 48, left: 0, width: 200 });
        }
      }

      const isGrid = isMultiColumnRects(rects);
      const currentRect = rects[index] ?? { top: event.clientY - 24, height: 48, left: event.clientX - 100, width: 200 };
      const bounds = computeDragClampBounds(rects, index, isGrid);
      let listTop = Infinity;
      let listBottom = -Infinity;
      for (let i = 0; i < rects.length; i += 1) {
        if (rects[i].top < listTop) listTop = rects[i].top;
        if (rects[i].top + rects[i].height > listBottom) listBottom = rects[i].top + rects[i].height;
      }
      const scrollY = typeof window !== 'undefined' ? window.scrollY : 0;
      const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
      const docScrollHeight = typeof document !== 'undefined' ? document.documentElement.scrollHeight : 0;
      const initialMaxScrollY = Math.max(0, docScrollHeight - viewportHeight);
      const listTopDoc = listTop + scrollY;
      const listBottomDoc = listBottom + scrollY;
      const listFitsInViewport = viewportHeight > 0 && (listBottom - listTop) <= Math.max(0, viewportHeight - 16);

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
        startX: event.clientX,
        startY: event.clientY,
        latestX: event.clientX,
        latestY: event.clientY,
        startItemCenterX: (currentRect.left ?? 0) + (currentRect.width ?? 0) / 2,
        startItemCenterY: currentRect.top + currentRect.height / 2,
        shiftDistance,
        rects,
        bounds,
        initialMaxScrollY,
        listTopDoc,
        listBottomDoc,
        listFitsInViewport,
        isGrid,
        activated: false,
        targetIndex: index,
      };

      attachWindowListeners();
    },
    [disabled, resolvedCount, attachWindowListeners, resetAllInlineStyles]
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
        if (disabled || resolvedCount <= 1) return;
        const moveUp = (event.key === 'ArrowUp' || event.key === 'ArrowLeft') && index > 0;
        const moveDown = (event.key === 'ArrowDown' || event.key === 'ArrowRight') && index < resolvedCount - 1;
        if (moveUp) {
          event.preventDefault();
          const nextIdx = index - 1;
          triggerHaptic('light');
          onReorderRef.current(index, nextIdx);
          window.requestAnimationFrame(() => {
            handleRefs.current[nextIdx]?.focus();
          });
        } else if (moveDown) {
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
    [beginPointerDrag, disabled, resolvedCount, registerHandleRef]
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
