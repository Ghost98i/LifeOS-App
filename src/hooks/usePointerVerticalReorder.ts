import React, { useCallback, useEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../lib/haptics';

export interface ReorderItemMetrics {
  top: number;
  height: number;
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

export interface UsePointerVerticalReorderOptions {
  itemCount: number;
  onReorder: (fromIndex: number, toIndex: number) => void;
  disabled?: boolean;
}

interface ActiveDragState {
  pointerId: number;
  fromIndex: number;
  startY: number;
  startItemCenterY: number;
  rects: ReorderItemMetrics[];
}

export function usePointerVerticalReorder({
  itemCount,
  onReorder,
  disabled = false,
}: UsePointerVerticalReorderOptions) {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const itemRefs = useRef<Array<HTMLElement | null>>([]);
  const handleRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const overIndexRef = useRef<number | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const registerItemRef = useCallback((index: number) => (node: HTMLElement | null) => {
    itemRefs.current[index] = node;
  }, []);

  const registerHandleRef = useCallback((index: number) => (node: HTMLButtonElement | null) => {
    handleRefs.current[index] = node;
  }, []);

  const clearDrag = useCallback(() => {
    activeDragRef.current = null;
    overIndexRef.current = null;
    setDraggingIndex(null);
    setOverIndex(null);
    setDragOffsetY(0);
  }, []);

  useEffect(() => {
    if (draggingIndex === null) return;

    const handlePointerMove = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (event.cancelable) event.preventDefault();
      const deltaY = event.clientY - drag.startY;
      setDragOffsetY(deltaY);
      const nextOver = computeReorderDropIndex(
        drag.rects,
        drag.fromIndex,
        drag.startItemCenterY + deltaY
      );
      if (nextOver !== overIndexRef.current) {
        overIndexRef.current = nextOver;
        setOverIndex(nextOver);
        triggerHaptic('light');
      }
    };

    const handlePointerUp = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      const targetIndex = overIndexRef.current;
      const fromIndex = drag.fromIndex;
      clearDrag();
      if (targetIndex !== null && targetIndex !== fromIndex) {
        onReorderRef.current(fromIndex, targetIndex);
      }
    };

    const handlePointerCancel = (event: PointerEvent) => {
      const drag = activeDragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      clearDrag();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        clearDrag();
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [draggingIndex, clearDrag]);

  const getHandleProps = useCallback(
    (index: number, itemLabel: string) => ({
      ref: registerHandleRef(index),
      type: 'button' as const,
      'data-reorder-handle': 'true',
      'aria-label': `Reordenar ${itemLabel}. Usá flecha arriba o abajo para mover.`,
      title: 'Arrastrá o usá ↑/↓ para reordenar',
      style: { touchAction: 'none' } as React.CSSProperties,
      onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
        if (disabled || itemCount <= 1) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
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
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // Synthetic events in tests may not support pointer capture.
        }
        activeDragRef.current = {
          pointerId: event.pointerId,
          fromIndex: index,
          startY: event.clientY,
          startItemCenterY: currentRect.top + currentRect.height / 2,
          rects,
        };
        overIndexRef.current = index;
        setDraggingIndex(index);
        setOverIndex(index);
        setDragOffsetY(0);
        triggerHaptic('light');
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
    [disabled, itemCount, registerHandleRef]
  );

  const getItemProps = useCallback(
    (index: number) => {
      const isDragging = draggingIndex === index;
      const isDropTarget = draggingIndex !== null && overIndex === index && overIndex !== draggingIndex;
      const dropPosition = !isDropTarget
        ? undefined
        : draggingIndex !== null && index < draggingIndex
          ? 'before'
          : 'after';

      return {
        ref: registerItemRef(index),
        'data-dragging': isDragging ? 'true' : undefined,
        'data-drop-position': dropPosition,
        style: isDragging
          ? ({
              transform: `translate3d(0, ${dragOffsetY}px, 0)`,
              zIndex: 30,
              position: 'relative',
            } as React.CSSProperties)
          : undefined,
      };
    },
    [draggingIndex, overIndex, dragOffsetY, registerItemRef]
  );

  return {
    draggingIndex,
    overIndex,
    isDragging: draggingIndex !== null,
    getHandleProps,
    getItemProps,
  };
}
