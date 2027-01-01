import { type Ref, useEffect, useRef, useState } from 'react';
import { describeChange } from '../lib/changes';
import type { ChangeEvent, HistoryModel, PriceStep } from '../lib/history';
import { dayTicks, tickEveryDays } from '../lib/history';
import { formatExact, formatMoney } from '../lib/format';
import { statusInfo } from '../lib/status';
import type { Tone } from './ui/tone';

/** The backdrop for each stock tone. Anything else shows as no data. */
export const stockFill: Record<Tone, string> = {
  ok: 'fill-stock-in',
  bad: 'fill-stock-out',
  warn: 'fill-stock-soon',
  info: 'fill-stock-preorder',
  neutral: 'fill-chart-empty',
};

/** The narrowest the drawing is, in its own units; a narrower chart is this scaled down. */
const MIN_WIDTH = 600;
const HEIGHT = 120;
/** The most the drawing is enlarged. A chart wider than that gets a longer time axis, not a taller one with bigger text. */
const MAX_SCALE = 1.5;
/** `left` is the least room for the price labels; a longer one ("AED 1,833.00") gets more. */
const PLOT = { left: 52, right: 8, top: 8, bottom: 20 };
/** The gap between a price label and the plot. */
const LABEL_GAP = 4;

/** About how wide a price label is, a little generously, in the drawing's units: its text is 10 of them high. */
function labelWidth(text: string): number {
  return [...text].reduce((sum, c) => sum + (/[\s.,]/.test(c) ? 3 : /\p{L}/u.test(c) ? 8 : 6), 0);
}

/** Events closer together than this share a marker, so each stays hoverable. */
const MARKER_SPACING = 8;

interface HistoryChartProps {
  model: HistoryModel;
  currency: string;
  /** Names the chart for assistive tech. */
  label: string;
}

// Made once: a page of charts formats thousands of dates, and making a formatter costs far more than using one.
const shortDateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const shortDate = (ms: number) => shortDateFormat.format(ms);
const exactTime = formatExact;

interface Marker {
  x: number;
  y: number;
  events: ChangeEvent[];
}

/** How wide to draw, in the chart's own units, for the room it has. */
function useDrawingWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(MIN_WIDTH);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.max(MIN_WIDTH, entry!.contentRect.width / MAX_SCALE)),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Where a chart will be, the size it will be drawn at, for before it is drawn. */
export function ChartPlaceholder({ ref }: { ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      aria-hidden
      className="w-full"
      style={{ aspectRatio: `${MIN_WIDTH} / ${HEIGHT}`, maxHeight: HEIGHT * MAX_SCALE }}
    />
  );
}

/**
 * One variant's price (a line) over its stock status (the background colour),
 * with a point for each change that shows its details on hover, focus or tap.
 */
export function HistoryChart({ model, currency, label }: HistoryChartProps) {
  const [activeTime, setActiveTime] = useState<number | null>(null);
  const { start, end, bands, runs, events, priceRange } = model;
  const [frame, width] = useDrawingWidth();
  const left = priceRange
    ? Math.max(
        PLOT.left,
        LABEL_GAP + Math.max(...[priceRange.min, priceRange.max].map((c) => labelWidth(formatMoney(c, currency)))),
      )
    : PLOT.left;
  const plotWidth = width - left - PLOT.right;
  const plotHeight = HEIGHT - PLOT.top - PLOT.bottom;
  const x = (ms: number) => left + ((ms - start) / (end - start)) * plotWidth;

  // Pad the price range so the line doesn't graze the edges; a flat price gets a band of its own.
  const span = priceRange ? priceRange.max - priceRange.min : 0;
  const pad = span > 0 ? span * 0.1 : Math.max((priceRange?.max ?? 0) * 0.05, 50);
  const lo = (priceRange?.min ?? 0) - pad;
  const hi = (priceRange?.max ?? 0) + pad;
  const y = (cents: number) => PLOT.top + (1 - (cents - lo) / (hi - lo)) * plotHeight;

  const markers: Marker[] = [];
  for (const event of events) {
    const at = x(event.time);
    // A change with no price sits on the last known one, or mid-plot if there is none.
    const cents = event.after.cents ?? event.before.cents;
    const marker = { x: at, y: cents === null ? PLOT.top + plotHeight / 2 : y(cents), events: [event] };
    const last = markers[markers.length - 1];
    if (last && at - x(last.events[0]!.time) < MARKER_SPACING) {
      markers[markers.length - 1] = { ...marker, events: [...last.events, event] };
    } else {
      markers.push(marker);
    }
  }
  const active = markers.find((m) => m.events[0]!.time === activeTime);
  const describe = (event: ChangeEvent) => `${exactTime(event.time)}: ${describeChange(event, currency).join('; ')}`;

  const days = Math.round((end - start) / 86_400_000);
  return (
    <div ref={frame} className="relative">
      <svg viewBox={`0 0 ${width} ${HEIGHT}`} role="group" aria-label={label} className="block w-full text-[10px]">
        <rect x={left} y={PLOT.top} width={plotWidth} height={plotHeight} className="fill-chart-empty" />
        {bands.map((band) => (
          <rect
            key={band.start}
            x={x(band.start)}
            y={PLOT.top}
            width={x(band.end) - x(band.start)}
            height={plotHeight}
            className={stockFill[statusInfo(band.status).tone]}
          >
            <title>{`${statusInfo(band.status).label}, ${exactTime(band.start)} to ${exactTime(band.end)}`}</title>
          </rect>
        ))}
        <rect x={left} y={PLOT.top} width={plotWidth} height={plotHeight} className="fill-none stroke-line" />

        {bands.length === 0 && (
          <text x={left + plotWidth / 2} y={PLOT.top + plotHeight / 2} textAnchor="middle" className="fill-muted">
            No data
          </text>
        )}

        {runs.map((run) => (
          <path
            key={run[0]!.start}
            d={stepPath(run, x, y)}
            className="fill-none stroke-chart-ink"
            strokeWidth={1.75}
            strokeLinejoin="round"
          />
        ))}
        {runs.flat().map((step) => (
          // A fat invisible target, so hovering near the line names the price.
          <line
            key={step.start}
            x1={x(step.start)}
            x2={x(step.end)}
            y1={y(step.cents)}
            y2={y(step.cents)}
            stroke="transparent"
            strokeWidth={12}
          >
            <title>{`${formatMoney(step.cents, currency)}, ${exactTime(step.start)} to ${exactTime(step.end)}`}</title>
          </line>
        ))}

        {priceRange && (
          <g className="fill-muted" textAnchor="end">
            <text x={left - LABEL_GAP} y={y(priceRange.max) + 3}>
              {formatMoney(priceRange.max, currency)}
            </text>
            {priceRange.min !== priceRange.max && (
              <text x={left - LABEL_GAP} y={y(priceRange.min) + 3}>
                {formatMoney(priceRange.min, currency)}
              </text>
            )}
          </g>
        )}

        <g className="fill-muted" textAnchor="middle">
          {dayTicks(end, days, tickEveryDays(days)).map((tick, i, all) => (
            <text
              key={tick}
              x={x(tick)}
              y={HEIGHT - 6}
              textAnchor={i === 0 ? 'start' : i === all.length - 1 ? 'end' : 'middle'}
            >
              {shortDate(tick)}
            </text>
          ))}
        </g>

        {markers.map((marker) => {
          const key = marker.events[0]!.time;
          const show = () => setActiveTime(key);
          const hide = () => setActiveTime(null);
          return (
            <g
              key={key}
              role="img"
              aria-label={marker.events.map(describe).join('. ')}
              tabIndex={0}
              className="cursor-pointer outline-none"
              onMouseEnter={show}
              onMouseLeave={hide}
              onFocus={show}
              onBlur={hide}
              onClick={show}
            >
              <circle cx={marker.x} cy={marker.y} r={7} fill="transparent" />
              <circle
                cx={marker.x}
                cy={marker.y}
                r={marker === active ? 4.5 : 3}
                className="fill-chart-ink stroke-chart-empty"
                strokeWidth={1}
              />
            </g>
          );
        })}
      </svg>
      {active && (
        // Shifted left in proportion to its position, so it never overflows either side.
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 mb-2 w-max max-w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink shadow-md"
          style={{
            left: `${(active.x / width) * 100}%`,
            bottom: `${(1 - active.y / HEIGHT) * 100}%`,
            transform: `translateX(-${(active.x / width) * 100}%)`,
          }}
        >
          {active.events.map((event) => (
            <div key={event.time}>
              <div className="text-muted">{exactTime(event.time)}</div>
              {describeChange(event, currency).map((line) => (
                <div key={line}>{line}</div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A stepped line: a price holds until it changes, then jumps. */
function stepPath(run: PriceStep[], x: (ms: number) => number, y: (cents: number) => number): string {
  return run
    .map((step, i) => `${i === 0 ? `M${x(step.start)} ${y(step.cents)}` : `V${y(step.cents)}`}H${x(step.end)}`)
    .join('');
}
