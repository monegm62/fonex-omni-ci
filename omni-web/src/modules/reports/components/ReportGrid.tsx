import type { CSSProperties, ReactNode } from 'react';
import type { ReportCardDef } from './reportStructure';

/**
 * Reference dashboard layout grid (work order R7 B3): CSS grid with
 * 24 columns, a 50px row unit and a 16px gap, exactly like the
 * reference dashboards. Each card is placed from its structure
 * definition with gridColumn: c+1 / span W and gridRow: r+1 / span H.
 * The grid keeps a minimum width and scrolls horizontally on narrow
 * screens so card positions never collapse or overlap.
 */
export const REPORT_GRID_COLUMNS = 24;
export const REPORT_GRID_ROW_PX = 50;
export const REPORT_GRID_GAP_PX = 16;

interface ReportGridProps {
  testId?: string;
  children: ReactNode;
}

export function ReportGrid({ testId, children }: ReportGridProps) {
  return (
    <div className="overflow-x-auto">
      <div
        data-testid={testId}
        className="grid min-w-[1024px]"
        style={{
          gridTemplateColumns: `repeat(${REPORT_GRID_COLUMNS}, minmax(0, 1fr))`,
          gridAutoRows: `${REPORT_GRID_ROW_PX}px`,
          gap: `${REPORT_GRID_GAP_PX}px`,
        }}
      >
        {children}
      </div>
    </div>
  );
}

interface ReportGridItemProps {
  /** Structure card whose r/c/w/h place this item. */
  card?: ReportCardDef;
  /** Explicit placement when no structure card applies (extra tabs). */
  r?: number;
  c?: number;
  w?: number;
  h?: number;
  testId?: string;
  children: ReactNode;
}

export function ReportGridItem({ card, r, c, w, h, testId, children }: ReportGridItemProps) {
  const row = card?.r ?? r ?? 0;
  const col = card?.c ?? c ?? 0;
  const width = card?.w ?? w ?? REPORT_GRID_COLUMNS;
  const height = card?.h ?? h ?? 3;
  const style: CSSProperties = {
    gridColumn: `${col + 1} / span ${width}`,
    gridRow: `${row + 1} / span ${height}`,
    minWidth: 0,
    minHeight: 0,
  };
  return (
    <div data-testid={testId} style={style} className="[&>*]:h-full">
      {children}
    </div>
  );
}
