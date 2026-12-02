import {
  getDeleteApiV1CheckoutsTokenSearchesLookupIdMockHandler,
  getGetApiV1CheckoutsTokenMockHandler,
  getPostApiV1CheckoutsTokenCancelMockHandler,
  getPostApiV1CheckoutsTokenConfirmMockHandler,
} from '@/core/api/endpoints/checkouts/checkouts.msw'
import type {
  CheckoutObject,
  CheckoutSearch,
  OrderItem,
  PostApiV1CheckoutsTokenConfirmBody,
} from '@/core/api/models'
import { apiBody, fail, rejected } from '@/mocks/errors'
import { categoriesOf, chatOrder, languageOf, ORDER_TOKEN, saveChatOrder } from '@/mocks/lookups'

// A search of an order, with the categories it found
type Search = Omit<CheckoutSearch, 'categories'> & { nodeIds: string[] }

// An order behind a link, as the mocks keep it
type MockOrder = Pick<CheckoutObject, 'status' | 'chatUrl' | 'items'> & { searches: Search[] }

type Saved = Pick<CheckoutObject, 'status' | 'items'> & { removed: number[] }

const EXPIRED = 'expired'
const MAX_ITEMS = 50
const MAX_QUANTITY = 99

// The demo order: two vehicles of a workshop on WhatsApp
const DEMO: Search[] = [
  {
    id: 1,
    plate: 'AB123CD',
    vin: 'ZFA31200003456789',
    query: 'Front brake pads',
    vehicleDescription: 'Fiat Panda 1.2',
    nodeIds: ['g4'],
  },
  {
    id: 2,
    plate: 'FT915ZR',
    vin: 'WVWZZZAUZHW204411',
    query: 'Oil filter',
    vehicleDescription: 'Volkswagen Golf VII 2.0 TDI',
    nodeIds: ['g1'],
  },
]

// What the seller loaded: the other parts show no price or stock
const STOCK: Record<string, { price: string; currency: string; available: number }> = {
  'P 23 141': { price: '48.90', currency: 'EUR', available: 4 },
  'GDB1891': { price: '39.50', currency: 'EUR', available: 0 },
}

function stocked(categories: CheckoutSearch['categories']): CheckoutSearch['categories'] {
  return categories.map((category) => ({
    ...category,
    units: category.units.map((unit) => ({
      ...unit,
      original: unit.original.map((part) => ({
        ...part,
        aftermarket: part.aftermarket.map((match) => ({ ...match, ...STOCK[match.code] })),
      })),
    })),
  }))
}

function demos<T>(change: (state: Record<string, Saved>) => T): T {
  const state = JSON.parse(sessionStorage.getItem('mock.checkouts') ?? '{}')
  const result = change(state)
  sessionStorage.setItem('mock.checkouts', JSON.stringify(state))

  return result
}

// The id of an order a chat of the page opened, else null
const chatOrderId = (token: string) =>
  token.startsWith(ORDER_TOKEN) ? Number(token.slice(ORDER_TOKEN.length)) : null

function orderOf(token: string): MockOrder {
  const chat = chatOrderId(token)
  const order = chat === null ? null : chatOrder(chat)

  if (token === EXPIRED || (chat !== null && !order)) {
    fail(404, 'checkout-not-found', 'The checkout link is not valid or has expired')
  }
  // The order of a member: nothing to say on WhatsApp
  if (order) return { ...order, chatUrl: null }

  const saved: Saved | undefined = demos((state) => state[token])

  return {
    status: saved?.status ?? 'open',
    chatUrl: 'https://wa.me/390287341190',
    searches: DEMO.filter(({ id }) => !saved?.removed.includes(id)),
    items: saved?.items ?? [],
  }
}

function save(token: string, order: MockOrder) {
  const chat = chatOrderId(token)

  if (chat !== null) {
    return saveChatOrder(chat, { ...order, searches: order.searches.map(({ id }) => id) })
  }

  demos((state) => {
    state[token] = {
      status: order.status,
      items: order.items,
      removed: DEMO.flatMap(({ id }) =>
        order.searches.some((search) => search.id === id) ? [] : [id]
      ),
    }
  })
}

function viewOf(order: MockOrder, request: Request): CheckoutObject {
  const open = order.status === 'open'

  return {
    status: order.status,
    company: 'Redwood Parts Ltd',
    chatUrl: order.chatUrl,
    searches: order.searches.map(({ nodeIds, ...search }) => ({
      ...search,
      categories: open ? stocked(categoriesOf(nodeIds, languageOf(request))) : [],
    })),
    items: order.items,
  }
}

// An open order, or 409 like the core
function openOrder(token: string) {
  const order = orderOf(token)

  if (order.status !== 'open') {
    fail(409, 'checkout-closed', 'The order was already confirmed or cancelled')
  }

  return order
}

function offers(order: CheckoutObject): Omit<OrderItem, 'quantity'>[] {
  return order.searches.flatMap((search) =>
    search.categories
      .flatMap((category) => category.units)
      .flatMap((unit) => unit.original)
      .flatMap((part) => [
        {
          lookupId: search.id,
          original: true,
          code: part.code,
          brand: null,
          description: part.name,
        },
        ...part.aftermarket.map(({ code, brand, description }) => ({
          lookupId: search.id,
          original: false,
          code,
          brand,
          description,
        })),
      ])
  )
}

function ordered(view: CheckoutObject, picks: unknown): OrderItem[] {
  const items: PostApiV1CheckoutsTokenConfirmBody['items'] = Array.isArray(picks) ? picks : []

  if (items.length === 0) return rejected('items', 'array.minLength')
  if (items.length > MAX_ITEMS) return rejected('items', 'array.maxLength')

  return items.map(({ lookupId, code, brand = null, quantity }, index) => {
    const offer = offers(view).find(
      (item) => item.lookupId === lookupId && item.code === code && item.brand === brand
    )

    if (!Number.isInteger(quantity) || quantity < 1)
      return rejected(`items.${index}.quantity`, 'min')
    if (quantity > MAX_QUANTITY) return rejected(`items.${index}.quantity`, 'max')
    if (!offer) return rejected(`items.${index}.code`, 'offered')

    return { ...offer, quantity }
  })
}

export const checkoutMocks = [
  getGetApiV1CheckoutsTokenMockHandler(({ params, request }) => ({
    data: viewOf(orderOf(String(params.token)), request),
  })),
  getPostApiV1CheckoutsTokenConfirmMockHandler(async ({ params, request }) => {
    const token = String(params.token)
    const order = openOrder(token)
    const { items } = await apiBody<PostApiV1CheckoutsTokenConfirmBody>(request)
    const decided = {
      ...order,
      status: 'confirmed' as const,
      items: ordered(viewOf(order, request), items),
    }
    save(token, decided)

    return { data: viewOf(decided, request) }
  }),
  getPostApiV1CheckoutsTokenCancelMockHandler(({ params, request }) => {
    const token = String(params.token)
    const decided = { ...openOrder(token), status: 'cancelled' as const, items: [] }
    save(token, decided)

    return { data: viewOf(decided, request) }
  }),
  getDeleteApiV1CheckoutsTokenSearchesLookupIdMockHandler(({ params, request }) => {
    const token = String(params.token)
    const order = openOrder(token)
    const id = Number(params.lookupId)
    const rest = order.searches.filter((search) => search.id !== id)

    if (rest.length === order.searches.length) return { data: viewOf(order, request) }

    // The last vehicle out cancels the order, which still names it
    const changed =
      rest.length > 0 ? { ...order, searches: rest } : { ...order, status: 'cancelled' as const }
    save(token, changed)

    return { data: viewOf(changed, request) }
  }),
]
