/** The lists the Recommendations page chooses between, the first being the one it opens on. */
export const LISTS = [
  { id: 'network', label: 'Network' },
  { id: 'protect', label: 'Protect' },
  { id: 'both', label: 'Both' },
] as const;

export type ListId = (typeof LISTS)[number]['id'];

/** What is in `data/recommendations.json`. */
export type Recommendations = Record<ListId, Recommendation[]>;

/** A set of products offered on the Recommendations page. */
export interface Recommendation {
  title: string;
  /** Markdown. Each string is a block of its own (a paragraph, or a list written with "\n" between its lines). */
  text: string[];
  items: RecommendedItem[];
}

/** The page's address says which list: `?list=protect`, or nothing for the first. */
export function validateRecommendationsSearch(raw: Record<string, unknown>): { list?: ListId } {
  const chosen = LISTS.find((l) => l.id === raw.list);
  return { list: chosen && chosen !== LISTS[0] ? chosen.id : undefined };
}

export interface RecommendedItem {
  /** The product's slug in the US store, which finds it in the other stores too. */
  slug: string;
  /**
   * Which of the product's variants, by SKU without its region ("UX7-3" is the US store's "UX7-3-US"). Left out, it is
   * the cheapest in stock. A store without that variant is said not to sell the item.
   */
  variant?: string;
  qty: number;
  /**
   * For a power adapter: the switch in the same set that it powers (by slug), and what the switch's specs call that way
   * of powering it ("210W AC adapter input"), so the plan has it chosen.
   */
  powers?: { slug: string; input: string };
}
