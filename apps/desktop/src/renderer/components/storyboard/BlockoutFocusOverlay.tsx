import type { NormalizedBox } from '../../types';

interface Props {
  focusStart: NormalizedBox;
  focusEnd: NormalizedBox;
  onStartMove: (e: React.PointerEvent, kind: 'focusStart' | 'focusEnd', origin: NormalizedBox) => void;
  onStartResize: (e: React.PointerEvent, kind: 'focusStart' | 'focusEnd', origin: NormalizedBox) => void;
}

/**
 * Interactive green Start (`focusStart`) -> gold End (`focusEnd`) camera focus boxes
 * with drag/resize handles and live directional trajectory arrow between their centers.
 */
export function BlockoutFocusOverlay({ focusStart, focusEnd, onStartMove, onStartResize }: Props) {
  const startCx = (focusStart.x + focusStart.w / 2) * 100;
  const startCy = (focusStart.y + focusStart.h / 2) * 100;
  const endCx = (focusEnd.x + focusEnd.w / 2) * 100;
  const endCy = (focusEnd.y + focusEnd.h / 2) * 100;

  return (
    <>
      <svg className="sd-bo-trajectory" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <marker id="sd-focus-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 Z" fill="#eab308" />
          </marker>
        </defs>
        <line
          x1={startCx}
          y1={startCy}
          x2={endCx}
          y2={endCy}
          stroke="#eab308"
          strokeWidth="0.9"
          strokeDasharray="2 1.5"
          markerEnd="url(#sd-focus-arrow)"
        />
      </svg>

      <div
        className="sd-bo-focus start"
        data-testid="focus-start-box"
        style={{
          left: `${focusStart.x * 100}%`,
          top: `${focusStart.y * 100}%`,
          width: `${focusStart.w * 100}%`,
          height: `${focusStart.h * 100}%`,
        }}
      >
        <span
          className="sd-bo-focus-tag"
          title="拖动调整开场取景框位置"
          onPointerDown={(e) => onStartMove(e, 'focusStart', { ...focusStart })}
        >
          开场 Start
        </span>
        <div
          className="sd-bo-resize"
          aria-label="调整开场取景框尺寸"
          onPointerDown={(e) => onStartResize(e, 'focusStart', { ...focusStart })}
        />
      </div>

      <div
        className="sd-bo-focus end"
        data-testid="focus-end-box"
        style={{
          left: `${focusEnd.x * 100}%`,
          top: `${focusEnd.y * 100}%`,
          width: `${focusEnd.w * 100}%`,
          height: `${focusEnd.h * 100}%`,
        }}
      >
        <span
          className="sd-bo-focus-tag"
          title="拖动调整落幅聚焦框位置"
          onPointerDown={(e) => onStartMove(e, 'focusEnd', { ...focusEnd })}
        >
          落幅 End
        </span>
        <div
          className="sd-bo-resize"
          aria-label="调整落幅聚焦框尺寸"
          onPointerDown={(e) => onStartResize(e, 'focusEnd', { ...focusEnd })}
        />
      </div>
    </>
  );
}
