import { useMemo } from 'react';
import type { Product, Variant } from '../api/types';
import { buildHistoryModel, type HistoryIndex } from '../lib/history';
import { variantName } from '../lib/status';
import { HistoryChart } from './HistoryChart';

interface VariantHistoryChartProps {
  product: Product;
  variant: Variant;
  history: HistoryIndex;
}

/** One variant's price and stock chart. */
export function VariantHistoryChart({ product, variant, history }: VariantHistoryChartProps) {
  const model = useMemo(
    () => buildHistoryModel(history.variant(product.region, variant), history.start, history.end),
    [history, product.region, variant],
  );
  const label = `${product.title}, ${variantName(variant).title}: price and stock, last ${history.days} days`;
  return <HistoryChart model={model} currency={variant.currency} label={label} />;
}
