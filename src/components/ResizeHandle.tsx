import { useEffect, useRef } from 'react';

interface ResizeHandleProps {
  panel: 'sidebar' | 'stage';
  label: string;
  value: number;
  min: number;
  max: number;
  direction: 1 | -1;
  onResize: (value: number) => void;
}

export function ResizeHandle({ panel, label, value, min, max, direction, onResize }: ResizeHandleProps) {
  const drag = useRef<{ pointerId: number; x: number; value: number } | null>(null);

  useEffect(
    () => () => {
      document.body.classList.remove('panel-resizing');
    },
    [],
  );

  return (
    <div
      className={`resize-handle ${panel}-resize-handle`}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, value };
        document.body.classList.add('panel-resizing');
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        const next = drag.current.value + (event.clientX - drag.current.x) * direction;
        onResize(Math.max(min, Math.min(max, next)));
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        document.body.classList.remove('panel-resizing');
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.body.classList.remove('panel-resizing');
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const step = event.shiftKey ? 40 : 16;
        const delta = event.key === 'ArrowRight' ? step : -step;
        onResize(Math.max(min, Math.min(max, value + delta * direction)));
      }}
    />
  );
}
