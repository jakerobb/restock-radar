import { useMemo } from 'react';
import type { Product, Variant } from '../api/types';
import { useNearViewport } from '../hooks/useNearViewport';
import { buildHistoryModel, type HistoryIndex } from '../lib/history';
import { variantName } from '../lib/status';
import { ChartPlaceholder, HistoryChart } from './HistoryChart';

interface VariantHistoryChartProps {
  product: Product;
  variant: Variant;
  history: HistoryIndex;
}

/**
 * One variant's price and stock chart. The product list has a chart for every variant, close to a thousand, and
 * drawing them all at once holds the page up for seconds, so each is drawn only once it comes near the window,
 * with a space of its size kept for it until then.
 */
export function VariantHistoryChart(props: VariantHistoryChartProps) {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  return near ? <Chart {...props} /> : <ChartPlaceholder ref={ref} />;
}

function Chart({ product, variant, history }: VariantHistoryChartProps) {
  const model = useMemo(
    () => buildHistoryModel(history.variant(product.region, variant), history.start, history.end),
    [history, product.region, variant],
  );
  const label = `${product.title}, ${variantName(variant).title}: price and stock, last ${history.days} days`;
  return <HistoryChart model={model} currency={variant.currency} label={label} />;
}
