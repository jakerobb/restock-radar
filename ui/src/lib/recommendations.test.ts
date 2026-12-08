// Checks the real file for mistakes, not for what it recommends: changing the sets shouldn't fail these.
import recommendations from '../data/recommendations.json'
import { MAX_QTY } from './plan'
import { LISTS, type Recommendations } from './recommendations'

const lists: Recommendations = recommendations
const sets = Object.values(lists).flat()

describe('data/recommendations.json', () => {
  it('has the lists the page offers, and no others', () => {
    expect(Object.keys(lists).sort()).toEqual(LISTS.map((l) => l.id).sort())
  })

  it.each(LISTS)('gives every set in the $label list its own title', ({ id }) => {
    expect(new Set(lists[id].map((s) => s.title)).size).toBe(lists[id].length)
  })

  it.each(sets)('$title is well formed', (set) => {
    const slugs = set.items.map((i) => i.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    for (const item of set.items) {
      expect(Number.isInteger(item.qty) && item.qty >= 1 && item.qty <= MAX_QTY, `${item.slug} quantity`).toBe(true)
      if (item.powers) expect(slugs, `${item.slug} powers a product in the set`).toContain(item.powers.slug)
    }
  })
})
