import { z } from 'zod'
import type {
  CheckoutObject,
  OrderItem,
  PostApiV1CheckoutsTokenConfirmBodyItemsItem,
} from '@/core/api/models'
import { errorCode } from '@/core/errors'

export const MAX_QUANTITY = 99

// Shown for a price or a stock the seller has not loaded
export const NOT_LOADED = '—'

export const checkoutSearchSchema = z.object({ token: z.string().catch('') })

type Stock = { price: string | null; currency: string | null; available: number | null }

// A part that can be ordered, known by the search, brand and code it has
export type Article = Omit<OrderItem, 'quantity'> & Stock & { key: string }

// How many pieces of each article, by its key
export type Quantities = Record<string, number>

const stockOf = ({ price = null, currency = null, available = null }: Partial<Stock>) => ({
  price,
  currency,
  available,
})

// The identity the core checks when the order is confirmed
export const articleKey = ({
  lookupId,
  original,
  brand,
  code,
}: Pick<OrderItem, 'lookupId' | 'original' | 'brand' | 'code'>) =>
  [lookupId, original ? 'OEM' : (brand ?? ''), code].join('|')

export type PartView = { key: string; position: string | null; articles: Article[] }

export type GroupView = { key: string; name: string | null; parts: PartView[] }

// One vehicle of the order, with the parts of its search
export type VehicleView = { key: number; title: string; groups: GroupView[] }

export type CheckoutView = { vehicles: VehicleView[]; articles: Article[] }

type Search = CheckoutObject['searches'][number]

export const vehicleTitle = ({ plate, vin, vehicleDescription }: Search) =>
  [plate ?? vin, vehicleDescription].filter(Boolean).join(' - ')

export function checkoutView({ searches }: Pick<CheckoutObject, 'searches'>): CheckoutView {
  const articles = new Map<string, Article>()
  // A code listed twice for a search is one article
  const listed = (article: Omit<Article, 'key'>) => {
    const key = articleKey(article)

    if (articles.has(key)) return []

    const item = { ...article, key }
    articles.set(key, item)

    return [item]
  }
  const vehicles = searches.map((search) => ({
    key: search.id,
    title: vehicleTitle(search),
    groups: search.categories.flatMap((category) =>
      category.units.flatMap((unit, at) => {
        const key = `${search.id}:${category.id}:${at}`
        const parts = unit.original.flatMap((part, index) => {
          const shown = [
            ...listed({
              lookupId: search.id,
              original: true,
              code: part.code,
              brand: null,
              description: part.name,
              ...stockOf(part),
            }),
            ...part.aftermarket.flatMap(({ code, brand, description, ...match }) =>
              listed({
                lookupId: search.id,
                original: false,
                code,
                brand,
                description,
                ...stockOf(match),
              })
            ),
          ]

          return shown.length > 0
            ? [{ key: `${key}:${index}`, position: part.position, articles: shown }]
            : []
        })

        return parts.length > 0 ? [{ key, name: unit.name ?? category.name, parts }] : []
      })
    ),
  }))

  return { vehicles, articles: [...articles.values()] }
}

// The parts chosen among the ones still on the page
export function orderItems(
  articles: Article[],
  quantities: Quantities
): PostApiV1CheckoutsTokenConfirmBodyItemsItem[] {
  return articles.flatMap(({ key, lookupId, code, brand }) => {
    const quantity = quantities[key] ?? 0

    return quantity > 0 ? [{ lookupId, code, brand, quantity }] : []
  })
}

export function pieces(articles: Article[], quantities: Quantities) {
  return articles.reduce((total, { key }) => total + (quantities[key] ?? 0), 0)
}

// The parts ordered, under the vehicle they are for
export function orderedByVehicle({ searches, items }: Pick<CheckoutObject, 'searches' | 'items'>) {
  return searches.flatMap((search) => {
    const ordered = items.filter((item) => item.lookupId === search.id)

    return ordered.length > 0
      ? [{ key: search.id, title: vehicleTitle(search), items: ordered }]
      : []
  })
}

// The price in the format of the reader, a dash when not loaded
export function priceOf({ price, currency }: Pick<Article, 'price' | 'currency'>, locale: string) {
  if (price === null || currency === null) return NOT_LOADED

  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(price))
}

export function articleCode({ brand, code }: Pick<OrderItem, 'brand' | 'code'>) {
  return [brand, code].filter(Boolean).join(' ')
}

export function unavailable(error: unknown) {
  return errorCode(error) === 'checkout-not-found'
}

export function insideWhatsapp(userAgent: string) {
  return /whatsapp/i.test(userAgent)
}
