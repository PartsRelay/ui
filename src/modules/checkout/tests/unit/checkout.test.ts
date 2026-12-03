import { describe, expect, it } from 'vite-plus/test'
import type { CheckoutObject } from '@/core/api/models'
import {
  articleCode,
  checkoutSearchSchema,
  checkoutView,
  insideWhatsapp,
  NOT_LOADED,
  orderedByVehicle,
  orderItems,
  pieces,
  priceOf,
  unavailable,
} from '@/modules/checkout/core/checkout'

// Like the id the core gives a part of a search
const idOf = (lookupId: number, code: string, brand: string | null = null) =>
  `${lookupId}|${brand ?? ''}|${code}`

const part = (
  lookupId: number,
  code: string,
  matches: [brand: string | null, code: string][] = []
) => ({
  id: idOf(lookupId, code),
  code,
  name: `Part ${code}`,
  position: '4',
  aftermarket: matches.map(([brand, match]) => ({
    id: idOf(lookupId, match, brand),
    brand,
    code: match,
    description: null,
    // Loaded by the seller only for its own brands
    ...(brand && { price: '48.90', currency: 'EUR', available: 4 as number | null }),
  })),
})

const unknown = { price: null, currency: null, available: null }
const stock = { price: '48.90', currency: 'EUR', available: 4 }

const unit = (name: string | null, original: ReturnType<typeof part>[]) => ({
  code: '50110',
  name,
  imageUrl: null,
  thumbnailUrl: null,
  original,
})

type Search = CheckoutObject['searches'][number]

const brakes: Search['categories'] = [
  {
    id: 'g4',
    name: 'Front brake pads',
    units: [
      unit('Front brakes', [
        part(7, '77367141', [
          ['BREMBO', 'P 23 141'],
          [null, 'GDB1891'],
        ]),
      ]),
      unit(null, [part(7, '46402682')]),
      unit('Empty', []),
    ],
  },
]

const search = (id: number, overrides: Partial<Search>): Search => ({
  id,
  plate: null,
  vin: null,
  query: null,
  vehicleDescription: null,
  categories: [],
  ...overrides,
})

const panda = search(7, {
  plate: 'AB123CD',
  vin: 'ZFA31200003456789',
  query: 'Front brake pads',
  vehicleDescription: 'Fiat Panda 1.2',
  categories: brakes,
})

// The same part twice in its search, and the same code in another vehicle
const golf = search(9, {
  vin: 'WVWZZZAUZHW204411',
  query: 'Oil filter',
  categories: [
    {
      id: 'g1',
      name: 'Oil filter',
      units: [unit(null, [part(9, '46402682'), part(9, '46402682')])],
    },
  ],
})

describe('checkoutView', () => {
  const view = checkoutView({ searches: [panda, golf] })

  it('lists every part of each vehicle once, the original before its matches', () => {
    expect(view.articles).toEqual(
      [
        {
          id: idOf(7, '77367141'),
          lookupId: 7,
          original: true,
          code: '77367141',
          brand: null,
          description: 'Part 77367141',
        },
        {
          id: idOf(7, 'P 23 141', 'BREMBO'),
          lookupId: 7,
          original: false,
          code: 'P 23 141',
          brand: 'BREMBO',
          description: null,
        },
        {
          id: idOf(7, 'GDB1891'),
          lookupId: 7,
          original: false,
          code: 'GDB1891',
          brand: null,
          description: null,
        },
        {
          id: idOf(7, '46402682'),
          lookupId: 7,
          original: true,
          code: '46402682',
          brand: null,
          description: 'Part 46402682',
        },
        {
          id: idOf(9, '46402682'),
          lookupId: 9,
          original: true,
          code: '46402682',
          brand: null,
          description: 'Part 46402682',
        },
      ].map((article) => ({ ...unknown, ...article, ...(article.brand && stock) }))
    )
  })

  it('writes the price in the format of the reader, a dash when not loaded', () => {
    const [original, loaded] = view.articles

    expect(priceOf(loaded!, 'en-US')).toBe('€48.90')
    expect(priceOf(loaded!, 'it-IT')).toBe('48,90\u00a0€')
    expect(priceOf(original!, 'en-US')).toBe(NOT_LOADED)
    expect(priceOf({ price: '48.90', currency: null }, 'en-US')).toBe(NOT_LOADED)
  })

  it('shows each vehicle with its parts grouped by unit', () => {
    expect(view.vehicles.map(({ key, title }) => [key, title])).toEqual([
      [7, 'AB123CD - Fiat Panda 1.2'],
      [9, 'WVWZZZAUZHW204411'],
    ])
    const [pandaView, golfView] = view.vehicles

    expect(pandaView!.groups.map(({ key, name, parts }) => [key, name, parts.length])).toEqual([
      ['7:g4:0', 'Front brakes', 1],
      ['7:g4:1', 'Front brake pads', 1],
    ])
    expect(pandaView!.groups[0]!.parts[0]).toMatchObject({ key: '7:g4:0:0', position: '4' })
    expect(pandaView!.groups[0]!.parts[0]!.articles).toEqual(view.articles.slice(0, 3))
    expect(golfView!.groups[0]!.parts).toHaveLength(1)
  })

  it('orders the quantities of the parts still on the page only', () => {
    const quantities = {
      [idOf(7, '77367141')]: 2,
      [idOf(7, 'GDB1891')]: 1,
      [idOf(9, '46402682')]: 3,
      // A vehicle taken out of the order meanwhile
      [idOf(5, '55256470')]: 4,
    }

    expect(orderItems(view.articles, quantities)).toEqual([
      { id: idOf(7, '77367141'), quantity: 2 },
      { id: idOf(7, 'GDB1891'), quantity: 1 },
      { id: idOf(9, '46402682'), quantity: 3 },
    ])
    expect(pieces(view.articles, quantities)).toBe(6)
    expect(pieces(view.articles, {})).toBe(0)
    // The other vehicle out: its quantities stay off the order
    const pandaOnly = checkoutView({ searches: [panda] })
    expect(pieces(pandaOnly.articles, quantities)).toBe(3)
  })

  it('names the parts ordered under the vehicle they are for', () => {
    const item = (lookupId: number, code: string) => ({
      id: idOf(lookupId, code),
      lookupId,
      original: true,
      code,
      brand: null,
      description: null,
      quantity: 1,
    })

    expect(
      orderedByVehicle({
        searches: [panda, golf, search(11, { plate: 'DK318MP' })],
        items: [item(9, '46402682'), item(7, '77367141')],
      })
    ).toEqual([
      { key: 7, title: 'AB123CD - Fiat Panda 1.2', items: [item(7, '77367141')] },
      { key: 9, title: 'WVWZZZAUZHW204411', items: [item(9, '46402682')] },
    ])
  })
})

describe('checkout helpers', () => {
  it('names an aftermarket part by brand and code', () => {
    expect(articleCode({ brand: 'BREMBO', code: 'P 23 141' })).toBe('BREMBO P 23 141')
    expect(articleCode({ brand: null, code: 'GDB1891' })).toBe('GDB1891')
  })

  it('reads the token of the link, empty when missing', () => {
    expect(checkoutSearchSchema.parse({ token: 'gcm.v1:abc' })).toEqual({ token: 'gcm.v1:abc' })
    expect(checkoutSearchSchema.parse({})).toEqual({ token: '' })
  })

  it('tells a link that cannot be opened from any other failure', () => {
    const failure = (status: number, code: string) => ({
      isAxiosError: true,
      response: { status, data: { code, status, message: code } },
    })

    expect(unavailable(failure(404, 'checkout-not-found'))).toBe(true)
    expect(unavailable(failure(409, 'checkout-closed'))).toBe(false)
    expect(unavailable(new TypeError('offline'))).toBe(false)
  })

  it('knows the browser of WhatsApp by its user agent', () => {
    const chrome =
      'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36'

    expect(insideWhatsapp(`${chrome} WhatsApp/2.26.1`)).toBe(true)
    expect(insideWhatsapp(chrome)).toBe(false)
  })
})
