import { useCan, usePinCategory, useStatus } from '../api/queries';

/**
 * For those who may pin categories: whether this product's category is pinned hot, with a link that flips it. Shows
 * nothing to anyone else, for a product whose category isn't known yet, or whose category isn't enrolled.
 */
export function CategoryPin({ region, category }: { region: string; category: string }) {
  const canPin = useCan('categories:pin');
  const pin = usePinCategory();
  const { data } = useStatus(canPin && category !== '');
  const enrolled = data?.categories.find((c) => c.region === region && c.id === category);
  if (!canPin || !enrolled) {
    return null;
  }

  const name = category.replaceAll('-', ' ');
  return (
    <p className="hint flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <span>
        This product's category, <em>{name}</em>, {enrolled.pinned ? 'is' : "isn't"} pinned as hot.
      </span>{' '}
      <button
        type="button"
        aria-pressed={enrolled.pinned}
        aria-label={`${enrolled.pinned ? 'Unpin' : 'Pin'} ${name}`}
        className="cursor-pointer underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={pin.isPending}
        onClick={() => pin.mutate({ region, id: category, pinned: !enrolled.pinned })}
      >
        {enrolled.pinned ? 'Unpin' : 'Pin'}
      </button>
      {pin.error && (
        <span role="alert" className="text-bad">
          {pin.error.message}
        </span>
      )}
    </p>
  );
}
