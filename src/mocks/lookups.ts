import { subDays, subMinutes } from 'date-fns'
import {
  getGetApiV1LookupsLookupIdMockHandler,
  getPostApiV1LookupsMessageMockHandler,
} from '@/core/api/endpoints/lookups/lookups.msw'
import {
  getGetApiV1WorkspaceLookupsMockHandler,
  getGetApiV1WorkspaceLookupsStatsMockHandler,
} from '@/core/api/endpoints/workspace-lookups/workspace-lookups.msw'
import {
  type LookupObject,
  LookupObjectSource,
  LookupObjectStatus,
  type OrderItem,
  type Searcher,
  SearcherType,
  type TopSearcher,
} from '@/core/api/models'
import { member } from '@/mocks/auth'
import { checkedPage, page, people, type Person } from '@/mocks/data'
import { fail, invalid, rejected } from '@/mocks/errors'
import explodedView from '@/mocks/exploded-view.svg?no-inline'
import { DEFAULT_PER_PAGE, MAX_PER_PAGE } from '@/core/pagination'

type Text = [en: string, it: string]

type Language = 0 | 1

type Match = [brand: string, code: string, description: string]

type Unit = {
  code: string
  name: Text
  image: boolean
  original: { code: string; name: Text; position: string | null; aftermarket: Match[] }[]
}

type Category = { name: Text; words: string[]; units: Unit[] }

type Stored = Omit<LookupObject, 'searcher' | 'vehicleDescription' | 'categories'> & {
  company: string
  searcher: Searcher
  gone?: boolean
  cached: boolean
  orderId?: number | null
  // The language the assistant chose, for the link of the order
  language?: Language
}

type OrderStatus = 'open' | 'confirmed' | 'cancelled'

// The order of a member, like the core keeps it
export type StoredOrder = {
  id: number
  company: string
  userId: number
  status: OrderStatus
  items: OrderItem[]
}

type Archive = { lookups: Stored[]; nextId: number; orders: StoredOrder[] }

const VIN = /^[A-HJ-NPR-Z0-9]{17}$/
const STALE_MINUTES = 15
const STATS_DAYS = 30
const TOP_SEARCHERS = 5
const FAILED: LookupObjectStatus[] = ['failed', 'vehicle_not_found', 'not_matched']
const FAILING_PLATE = 'ER500ER'

// For this plate the reader is busy once per load
const BUSY_PLATE = /\bER\s?503\s?ER\b/i

let readerBusy = true

const VEHICLES: Record<string, { vin: string; description: string }> = {
  AB123CD: { vin: 'ZFA31200003456789', description: 'Fiat Panda 1.2' },
  GH482KL: { vin: 'ZFA31200007712345', description: 'Fiat Panda 1.2 8V' },
  FT915ZR: { vin: 'WVWZZZAUZHW204411', description: 'Volkswagen Golf VII 2.0 TDI' },
  DK318MP: { vin: 'VF1RFB00X56123456', description: 'Renault Clio IV 1.5 dCi' },
  // The vehicles of the example of the chat, with made up VINs
  GX345LM: { vin: '2FTDF15H5ECA94266', description: 'Ford Fiesta' },
  GH859KJ: { vin: '4T1C11AK4PU168240', description: 'Fiat Panda' },
}

// A light of the car: no word of its own, the assistant asks its position
const light = (name: Text, code: string, unit: Text, matches: Match[]): Category => ({
  name,
  words: [],
  units: [
    {
      code: '61010',
      name: unit,
      image: true,
      original: [{ code, name, position: '1', aftermarket: matches }],
    },
  ],
})

const CATALOG: Record<string, Category> = {
  'front-left-light': light(
    ['Front left headlight', 'Fanale anteriore sinistro'],
    '51988101',
    ['Front headlights', 'Fari anteriori'],
    [
      ['HELLA', '1EG 010 112-031', 'Headlight'],
      ['VALEO', '046700', 'Headlight'],
    ]
  ),
  'front-right-light': light(
    ['Front right headlight', 'Fanale anteriore destro'],
    '51988102',
    ['Front headlights', 'Fari anteriori'],
    [['HELLA', '1EG 010 112-041', 'Headlight']]
  ),
  'rear-left-light': light(
    ['Rear left light', 'Fanale posteriore sinistro'],
    '51988201',
    ['Rear lights', 'Fanali posteriori'],
    [
      ['HELLA', '2SD 010 112-011', 'Tail light'],
      ['MAGNETI MARELLI', 'LLH981', 'Tail light'],
    ]
  ),
  'rear-right-light': light(
    ['Rear right light', 'Fanale posteriore destro'],
    '51988202',
    ['Rear lights', 'Fanali posteriori'],
    [['HELLA', '2SD 010 112-021', 'Tail light']]
  ),
  'g1': {
    name: ['Oil filter', 'Filtro olio'],
    words: ['oil', 'olio'],
    units: [
      {
        code: '10106',
        name: ['Oil filter and supports', 'Filtro olio e supporti'],
        image: true,
        original: [
          {
            code: '55256470',
            name: ['Oil filter', 'Filtro olio'],
            position: '3',
            aftermarket: [
              ['MANN-FILTER', 'W 712/95', 'Oil filter'],
              ['BOSCH', 'F 026 407 209', 'Oil filter'],
              ['UFI', '23.123.00', 'Oil filter'],
            ],
          },
        ],
      },
    ],
  },
  'g2': {
    name: ['Air filter', 'Filtro aria'],
    words: ['air', 'aria'],
    units: [
      {
        code: '10420',
        name: ['Air cleaner', 'Depuratore aria'],
        image: true,
        original: [
          {
            code: '51854724',
            name: ['Air filter', 'Filtro aria'],
            position: '3',
            aftermarket: [
              ['MANN-FILTER', 'C 2433/2', 'Air filter'],
              ['MAHLE', 'LX 2826', 'Air filter'],
            ],
          },
        ],
      },
    ],
  },
  'g3': {
    name: ['Cabin filter', 'Filtro abitacolo'],
    words: ['cabin', 'pollen', 'abitacolo', 'polline'],
    units: [],
  },
  'g4': {
    name: ['Front brake pads', 'Pastiglie freno anteriori'],
    words: ['brake', 'pad', 'freno', 'freni', 'pastiglie'],
    units: [
      {
        code: '50110',
        name: ['Front brakes', 'Freni anteriori'],
        image: true,
        original: [
          {
            code: '77367141',
            name: ['Front brake pad set', 'Kit pastiglie freno anteriori'],
            position: '4',
            aftermarket: [
              ['BREMBO', 'P 23 141', 'Brake pad set, disc brake'],
              ['TRW', 'GDB1891', 'Brake pad set, disc brake'],
              ['BOSCH', '0 986 494 597', 'Brake pad set, disc brake'],
            ],
          },
        ],
      },
      {
        code: '50112',
        name: ['Front brake caliper', 'Pinza freno anteriore'],
        image: true,
        original: [
          {
            code: '77365620',
            name: ['Brake pad fitting kit', 'Kit accessori pastiglie'],
            position: '6',
            aftermarket: [['TRW', 'PFK543', 'Accessory kit, disc brake pads']],
          },
          {
            code: '46402682',
            name: ['Pad retaining spring', 'Molla fermo pastiglie'],
            position: '7',
            aftermarket: [],
          },
        ],
      },
    ],
  },
  'g5': {
    name: ['Clutch kit', 'Kit frizione'],
    words: ['clutch', 'frizione'],
    units: [
      {
        code: '18010',
        name: ['Clutch', 'Frizione'],
        image: false,
        original: [
          {
            code: '55238862',
            name: ['Clutch kit', 'Kit frizione'],
            position: null,
            aftermarket: [],
          },
        ],
      },
    ],
  },
  'g6': {
    name: ['Timing belt kit', 'Kit distribuzione'],
    words: ['timing', 'belt', 'distribuzione', 'cinghia'],
    units: [
      {
        code: '10132',
        name: ['Timing drive', 'Comando distribuzione'],
        image: true,
        original: [
          {
            code: '71771580',
            name: ['Timing belt kit', 'Kit cinghia distribuzione'],
            position: '1',
            aftermarket: [
              ['GATES', 'K015607XS', 'Timing belt kit'],
              ['CONTITECH', 'CT1028K1', 'Timing belt kit'],
            ],
          },
        ],
      },
    ],
  },
}

function imageOf(size: string) {
  const url = new URL(explodedView, window.location.origin)
  url.searchParams.set('size', size)

  return url.href
}

const user = (person: Person): Searcher => ({
  type: 'user',
  id: Number(person.id),
  name: person.name || person.email,
})

const contact = (id: number, name: string): Searcher => ({ type: 'contact', id, name })

const workshops = {
  oakfield: contact(1, 'Oakfield Garage'),
  baker: contact(2, 'Baker and Sons Motors'),
  hillside: contact(3, 'Hillside Auto Repair'),
  capitol: contact(6, 'Capitol Auto Care'),
  quickFit: contact(5, 'Quick Fit Tyres'),
}

const NUMBER_COUNTRIES: Record<number, string> = { 6: 'US' }

// Like the core: a contact searches in its number country
const countryOf = (searcher: Searcher, company: string) =>
  (searcher.type === 'contact' && NUMBER_COUNTRIES[searcher.id]) || company

const identified: LookupObjectStatus[] = ['done', 'not_matched']

type Seed = [
  identifier: string,
  status: LookupObjectStatus,
  searcher: Searcher,
  nodeIds: string[],
  query: string,
  options?: { gone?: boolean; cached?: boolean },
]

const RECENT: Seed[] = [
  ['GH482KL', 'running', user(people.julia), [], 'Front brake pads'],
  ['FT915ZR', 'done', workshops.oakfield, ['g1'], 'Oil filter'],
  ['EX204BB', 'vehicle_not_found', user(people.mark), [], 'Clutch kit'],
  ['AB123CD', 'done', user(people.mark), ['g4'], 'Front brake pads'],
  ['DK318MP', 'not_matched', workshops.baker, [], 'Wiper blades'],
  ['GH482KL', 'failed', user(people.luke), [], 'Timing belt kit'],
  ['AB123CD', 'done', workshops.hillside, ['g1', 'g2'], 'Oil and air filters'],
  ['FT915ZR', 'done', workshops.quickFit, ['g6'], 'Timing belt kit', { gone: true }],
  ['DK318MP', 'done', workshops.capitol, ['g5'], 'Clutch kit', { cached: false }],
]

const OLDER: Seed[] = [
  ['AB123CD', 'done', workshops.oakfield, ['g2'], 'Air filter'],
  ['WVWZZZAUZHW204411', 'done', user(people.sarah), ['g4'], 'Front brake pads'],
  ['ZZ999ZZ', 'vehicle_not_found', workshops.baker, [], 'Oil filter'],
  ['GH482KL', 'done', user(people.julia), ['g6'], 'Timing belt kit'],
  ['DK318MP', 'done', workshops.oakfield, ['g1'], 'Oil filter'],
]

// The VIN first, like the core
const vehicleOf = ({ plate, vin }: Pick<LookupObject, 'plate' | 'vin'>) =>
  (vin && Object.values(VEHICLES).find((vehicle) => vehicle.vin === vin)) ||
  (plate ? VEHICLES[plate] : undefined)

function seed(): Stored[] {
  const now = new Date()
  const { country } = member()
  const seeds = [...RECENT, ...OLDER, ...OLDER, ...OLDER].reverse()

  return seeds.map(([identifier, status, searcher, nodeIds, query, options], index) => {
    const minutes = (seeds.length - index - 1) ** 2 * 136 + 1
    const plate = VIN.test(identifier) ? null : identifier
    const vin =
      plate === null ? identifier : identified.includes(status) ? VEHICLES[plate]!.vin : null

    return {
      id: index + 1,
      company: 'redwood-parts',
      plate,
      vin,
      query,
      country: countryOf(searcher, country),
      nodeIds,
      status,
      source: searcher.type === 'contact' ? 'whatsapp' : 'web',
      searcher,
      createdAt: subMinutes(now, minutes).toISOString(),
      cached: options?.cached ?? true,
      gone: options?.gone,
      outcome: null,
      orderId: null,
    }
  })
}

export function archive<T>(change: (state: Archive) => T): T {
  const saved = sessionStorage.getItem('mock.lookups')
  const state: Archive = {
    orders: [],
    ...(saved ? JSON.parse(saved) : { lookups: seed(), nextId: 100 }),
  }
  const result = change(state)
  sessionStorage.setItem('mock.lookups', JSON.stringify(state))

  return result
}

export const languageOf = (request: Request): Language =>
  request.headers.get('accept-language')?.startsWith('it') ? 1 : 0

export function categoriesOf(nodeIds: string[], language: Language) {
  return nodeIds.map((id) => {
    const { name, units } = CATALOG[id]!

    return {
      id,
      name: name[language],
      units: units.map((unit) => ({
        code: unit.code,
        name: unit.name[language],
        imageUrl: unit.image ? imageOf('source') : null,
        thumbnailUrl: unit.image ? imageOf('250') : null,
        original: unit.original.map((part) => ({
          code: part.code,
          name: part.name[language],
          position: part.position,
          aftermarket: part.aftermarket.map(([brand, code, description]) => ({
            brand,
            code,
            description,
          })),
        })),
      })),
    }
  })
}

const stale = ({ status, createdAt }: Stored) =>
  status === 'running' && new Date(createdAt) < subMinutes(new Date(), STALE_MINUTES)

const statusOf = (stored: Stored) => (stale(stored) ? 'failed' : stored.status)

export const ORDER_TOKEN = 'order-'

const localeOf = (language: Language) => (language ? 'it-IT' : 'en-US')

// Like the core: the page of the open order, for who searched, once it has parts
function orderUrlOf(stored: Stored, orders: StoredOrder[], language: Language, userId?: number) {
  const mine = stored.searcher.type === 'user' && stored.searcher.id === userId
  const open = orders.some(({ id, status }) => id === stored.orderId && status === 'open')
  const parts = statusOf(stored) === 'done' && stored.nodeIds.length > 0

  return mine && open && parts ? pageOf(stored.orderId!, stored.language ?? language) : null
}

const pageOf = (orderId: number, language: Language) =>
  `${location.origin}/checkout?token=${ORDER_TOKEN}${orderId}&lang=${localeOf(language)}`

function lookupOf(
  stored: Stored,
  language: Language,
  orders: StoredOrder[] = [],
  userId?: number
): LookupObject {
  const {
    company: _company,
    gone,
    cached,
    searcher,
    orderId: _orderId,
    language: _language,
    ...lookup
  } = stored
  const status = statusOf(stored)
  const details = cached && identified.includes(status)

  return {
    ...lookup,
    status,
    outcome: stored.outcome ?? null,
    searcher: gone ? null : searcher,
    ...(details && { vehicleDescription: vehicleOf(lookup)?.description ?? null }),
    ...(details && status === 'done' && { categories: categoriesOf(lookup.nodeIds, language) }),
    orderUrl: orderUrlOf(stored, orders, language, userId),
  }
}

function checkedSearcherId(query: URLSearchParams) {
  if (!query.has('searcherId')) return null

  const value = Number(query.get('searcherId'))
  if (Number.isNaN(value)) rejected('searcherId', 'number')
  if (value <= 0) rejected('searcherId', 'positive')

  return value
}

function matching(query: string) {
  const text = query.toLowerCase()

  return Object.entries(CATALOG)
    .filter(([, { words }]) => words.some((word) => text.includes(word)))
    .map(([id]) => id)
}

const VIN_IN_TEXT = /\b[A-HJ-NPR-Z0-9]{17}\b/i
const PLATE_IN_TEXT = /\b[A-Z]{2}[\s-]?\d{3}[\s-]?[A-Z]{2}\b/i
const CONNECTORS = /^(?:\W|for|per|the|la|il)+|(?:\W|for|per|of|di|del|della)+$/gi

// Parts the assistant asks about before it searches
const UNCLEAR = /^(?:(?:brake )?pads|pastiglie(?: freno)?)$/i

// Like the model: the photos are read from their file names
function readMessage(text: string, images: File[]) {
  const photos = images.map(({ name }) => name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' '))
  const all = [text, ...photos].join(' ')
  const vin = all.match(VIN_IN_TEXT)?.[0].toUpperCase() ?? null
  const plate = all.match(PLATE_IN_TEXT)?.[0].replace(/[\s-]/g, '').toUpperCase() ?? null
  const rest = text.replace(VIN_IN_TEXT, ' ').replace(PLATE_IN_TEXT, ' ').replace(/\s+/g, ' ')
  const parts = matching(rest).length > 0 ? rest.replace(CONNECTORS, '').trim() : null

  return { vin, plate, parts }
}

function settled(lookup: Stored): Stored {
  const vehicle = vehicleOf(lookup)
  if (lookup.plate === FAILING_PLATE) return { ...lookup, status: 'failed' }
  if (!vehicle) return { ...lookup, status: 'vehicle_not_found' }

  // The categories the assistant picked, else the ones of its words
  const nodeIds = lookup.nodeIds.length > 0 ? lookup.nodeIds : matching(lookup.query ?? '')
  const status = nodeIds.length === 0 ? 'not_matched' : 'done'

  return { ...lookup, vin: vehicle.vin, nodeIds, status }
}

function checkedEnum<T extends string>(query: URLSearchParams, name: string, values: T[]) {
  const value = query.get(name)
  if (value === null) return null

  return values.find((item) => item === value) ?? rejected(name, 'enum')
}

function contains(values: (string | null)[], search: string | null) {
  return !search || values.some((value) => value?.toLowerCase().includes(search.toLowerCase()))
}

function topSearchers(lookups: Stored[]) {
  const counts = new Map<string, TopSearcher>()

  for (const { searcher, gone } of lookups) {
    const key = `${searcher.type}:${searcher.id}`
    const top = counts.get(key) ?? { searcher: gone ? null : searcher, total: 0 }
    counts.set(key, { ...top, total: top.total + 1 })
  }

  return [...counts.values()].sort((a, b) => b.total - a.total).slice(0, TOP_SEARCHERS)
}

const isSearcherType = (value: string): value is SearcherType =>
  Object.values<string>(SearcherType).includes(value)

const YES = /^\s*(?:yes|ok|s[iì])\b/i
const NO = /^\s*no\b/i
const CANCEL = /\b(?:annull\w*|cancel\w*)\b/i
const RESTORE = /\b(?:rivoglio|ripristin\w*|put (?:it )?back|restore|want (?:\w+ )?back)\b/i
const LIST = /(?:cosa c'è|what's in|nel(?:l')? ?(?:mio )?ordine\?|in (?:my|the) order\?)/i
const LIGHT = /\b(?:fanal[ei]|fari?|luc[ei]|headlights?|lights?)\b/i
const SIDE = { left: /\b(?:sin\w*|sx|left)\b/i, right: /\b(?:des\w*|dx|right)\b/i }
const END = { front: /\b(?:ant\w*|front)\b/i, rear: /\b(?:post\w*|rear|back)\b/i }

type Side = keyof typeof SIDE
type End = keyof typeof END
type Vehicle = Pick<Stored, 'plate' | 'vin'>
type Wanted = Vehicle & { query: string; nodeIds: string[] }

// What the chat of a page said so far, like the memory of the core
type Talk = Vehicle & {
  parts: string | null
  // The light asked, while its position is missing
  light: { side: Side | null; ends: End[] } | null
  // The search of lights this chat last started, to change it
  lights: { id: number; side: Side; ends: End[] } | null
  // The order asked about in the turn before, and the search waiting for it
  asked: number | null
  pending: Wanted | null
  language: Language | null
}

const NO_TALK: Talk = {
  plate: null,
  vin: null,
  parts: null,
  light: null,
  lights: null,
  asked: null,
  pending: null,
  language: null,
}

const talks = new Map<string, Talk>()

const said = (language: Language, en: string, it: string) => (language ? it : en)

const ITALIAN =
  /\b(?:ciao|grazie|serv\w*|fanal[ei]|fari|anche|quell[oa]|rivoglio|filtro|olio|ordine|annull\w*|pastiglie|freni?|targa|libretto|s[iì]|cosa)\b/i
const ENGLISH =
  /\b(?:hi|hello|need|lights?|headlights?|also|want|filters?|oil|order|cancel|pads|brakes?|plate|yes|what)\b/i

// Like the model: the words of who writes choose the language
const languageOfText = (text: string, before: Language): Language =>
  ITALIAN.test(text) ? 1 : ENGLISH.test(text) ? 0 : before

const SIDE_NAMES: Record<Side, Text> = { left: ['left', 'sinistro'], right: ['right', 'destro'] }
const END_NAMES: Record<End, Text> = { front: ['front', 'anteriore'], rear: ['rear', 'posteriore'] }

const lightOf = (side: Side, end: End) => `${end}-${side}-light`

function lightsWanted(vehicle: Vehicle, side: Side, ends: End[], language: Language): Wanted {
  const nodeIds = ends.map((end) => lightOf(side, end))

  return {
    ...vehicle,
    nodeIds,
    query: nodeIds.map((id) => CATALOG[id]!.name[language]).join(', '),
  }
}

// How the assistant names a vehicle: plate or VIN, then its model
const nameOf = (vehicle: Vehicle) =>
  [vehicle.plate ?? vehicle.vin, vehicleOf(vehicle)?.description].filter(Boolean).join(' - ')

const sameVehicle = (a: Vehicle, b: Vehicle) =>
  (a.vin !== null && a.vin === (b.vin ?? vehicleOf(b)?.vin)) ||
  (a.plate !== null && a.plate === b.plate)

// The words of the assistant once a search ended
function outcomeOf(stored: Stored, language: Language) {
  const name = nameOf(stored)

  switch (stored.status) {
    case 'done':
      return said(
        language,
        `Here is the order page for ${name}, tell me if you want to add anything else.`,
        `Ecco la pagina ordine per ${name}, dimmi se vuoi aggiungere altro.`
      )
    case 'vehicle_not_found':
      return said(
        language,
        `I found no vehicle for ${stored.plate ?? stored.vin}. Check the plate, or write the VIN.`,
        `Non trovo nessun veicolo per ${stored.plate ?? stored.vin}. Controlla la targa, o scrivi il VIN.`
      )
    case 'not_matched':
      return said(
        language,
        `I found no such part for ${name}.`,
        `Non trovo quel ricambio per ${name}.`
      )
    default:
      return said(
        language,
        'The search did not work, send it again in a few minutes.',
        'La ricerca non è riuscita, riprova tra qualche minuto.'
      )
  }
}

// The open order of a member, with its searches still alive
function openOrder(state: Archive, company: string, userId: number) {
  const order = state.orders.find(
    (item) => item.company === company && item.userId === userId && item.status === 'open'
  )
  const searches = state.lookups.filter(
    (lookup) =>
      order && lookup.orderId === order.id && ['running', 'done'].includes(statusOf(lookup))
  )

  return { order, searches }
}

// The order of a chat as its page reads it, like the core: null if unknown
export function chatOrder(id: number) {
  return archive((state) => {
    const order = state.orders.find((item) => item.id === id)
    const searches = state.lookups
      .filter((lookup) => lookup.orderId === id && statusOf(lookup) === 'done')
      .map(({ id: lookupId, plate, vin, query, nodeIds }) => ({
        id: lookupId,
        plate,
        vin,
        query,
        vehicleDescription: vehicleOf({ plate, vin })?.description ?? null,
        nodeIds,
      }))

    return order ? { status: order.status, items: order.items, searches } : null
  })
}

// What the page changed: the searches left out go back to the chat
export function saveChatOrder(
  id: number,
  { status, items, searches }: Pick<StoredOrder, 'status' | 'items'> & { searches: number[] }
) {
  archive((state) => {
    const order = state.orders.find((item) => item.id === id)
    if (order) Object.assign(order, { status, items })

    for (const lookup of state.lookups) {
      if (lookup.orderId === id && !searches.includes(lookup.id)) lookup.orderId = null
    }
  })
}

type TurnInput = {
  state: Archive
  company: string
  country: string
  userId: number
  searcher: Searcher
  language: Language
  conversation: string | null
  text: string
  images: File[]
}

// The assistant of the mocks: it answers like the model would, with the rules of the tools
function assistantTurn({
  state,
  company,
  country,
  userId,
  searcher,
  language,
  conversation,
  text,
  images,
}: TurnInput) {
  const talk = (conversation && talks.get(conversation)) || NO_TALK
  const l = languageOfText(text, talk.language ?? language)
  // A turn that asks nothing forgets the question of the turn before
  let next: Talk = { ...talk, asked: null, pending: null, language: l }
  const { order, searches } = openOrder(state, company, userId)
  let orderUrl: string | null = null
  const answer = (reply: string, lookup: Stored | null = null, vehicle: Vehicle = next) => {
    if (conversation) talks.set(conversation, next)

    return {
      data: {
        reply,
        orderUrl,
        vin: lookup?.vin ?? vehicle.vin,
        plate: lookup?.plate ?? vehicle.plate,
        parts: lookup?.query ?? null,
        missing: lookup ? [] : [...(vehicle.vin || vehicle.plate ? [] : ['vehicle']), 'parts'],
        lookup:
          lookup &&
          lookupOf(
            {
              ...lookup,
              status: lookup.status === 'done' && orderUrl ? 'done' : 'running',
              outcome: null,
            },
            l,
            state.orders,
            userId
          ),
      },
    }
  }
  const opened = () => {
    const id = Math.max(0, ...state.orders.map((item) => item.id)) + 1
    state.orders.push({ id, company, userId, status: 'open', items: [] })

    return id
  }
  // A search runs at once in the mocks, its words with it
  const run = (stored: Stored) => {
    const ran = settled(stored)

    return Object.assign(stored, ran, { outcome: outcomeOf(ran, l) })
  }
  const start = (wanted: Wanted, orderId: number) => {
    const stored = run({
      id: state.nextId++,
      company,
      ...wanted,
      country,
      status: 'running',
      source: 'web',
      searcher,
      createdAt: new Date().toISOString(),
      cached: true,
      outcome: null,
      orderId,
      language: l,
    })
    state.lookups.push(stored)

    return stored
  }
  const change = (stored: Stored, wanted: Wanted) =>
    run(
      Object.assign(stored, {
        query: wanted.query,
        nodeIds: wanted.nodeIds,
        status: 'running' as const,
        language: l,
      })
    )
  // A new search in the open order, or the question about it
  const search = (wanted: Wanted, kept = false) => {
    const same = searches.find((item) => sameVehicle(item, wanted))

    if (same) {
      return answer(
        said(
          l,
          `Ok, I change the search for ${nameOf(same)}: ${wanted.query}.`,
          `Ok, modifico la ricerca per ${nameOf(same)}: ${wanted.query}.`
        ),
        change(same, wanted)
      )
    }

    const others = [...new Set(searches.map(nameOf))]

    if (order && conversation && others.length === 1 && !kept) {
      next = { ...next, asked: order.id, pending: wanted }

      return answer(
        said(
          l,
          `Do you want to cancel the previous order for ${others[0]}?`,
          `Vuoi annullare l'ordine precedente per ${others[0]}?`
        ),
        null,
        wanted
      )
    }

    const stored = start(wanted, order?.id ?? opened())

    return answer(
      kept
        ? said(
            l,
            `Ok, I add ${nameOf(stored)} to the same order: ${wanted.query}.`,
            `Ok, aggiungo ${nameOf(stored)} allo stesso ordine: ${wanted.query}.`
          )
        : said(
            l,
            `Ok, search started for ${nameOf(stored)}: ${wanted.query}.`,
            `Ok, ricerca partita per ${nameOf(stored)}: ${wanted.query}.`
          ),
      stored
    )
  }

  // The answer to the question about the open order
  if (talk.asked && order?.id === talk.asked && (YES.test(text) || NO.test(text))) {
    if (NO.test(text)) {
      return talk.pending
        ? search(talk.pending, true)
        : answer(said(l, 'Ok, the order stays as it is.', "Ok, l'ordine resta com'è."))
    }

    order.status = 'cancelled'

    if (!talk.pending)
      return answer(said(l, 'Ok, I cancelled the order.', "Ok, ho annullato l'ordine."))

    const stored = start(talk.pending, opened())

    return answer(
      said(
        l,
        `Ok, order cancelled. I search ${talk.pending.query} for ${nameOf(stored)}.`,
        `Ok, ordine annullato. Cerco ${talk.pending.query} per ${nameOf(stored)}.`
      ),
      stored
    )
  }

  if (LIST.test(text)) {
    if (!order || searches.length === 0)
      return answer(said(l, 'There is no open order.', "Non c'è nessun ordine aperto."))

    const listed = searches.map((item) => `${nameOf(item)}: ${item.query}`).join('; ')
    if (searches.some((item) => statusOf(item) === 'done')) orderUrl = pageOf(order.id, l)

    return answer(said(l, `In the order: ${listed}.`, `Nell'ordine: ${listed}.`))
  }

  const read = readMessage(text, images)
  const named = read.vin !== null || read.plate !== null
  // A vehicle named by its model, like "la ford fiesta"
  const described = Object.values(VEHICLES).find(({ description }) =>
    text.toLowerCase().includes(description.toLowerCase())
  )
  const wantedVehicle: Vehicle | undefined = named
    ? { plate: read.plate, vin: read.vin }
    : described && { plate: null, vin: described.vin }

  if (RESTORE.test(text) && wantedVehicle) {
    const back = state.lookups
      .filter((item) => item.searcher.type === 'user' && item.searcher.id === userId)
      .filter((item) => sameVehicle(wantedVehicle, item) && statusOf(item) === 'done')
      .filter((item) => item.orderId !== order?.id)
      .filter((item) => state.orders.find(({ id }) => id === item.orderId)?.status !== 'confirmed')
      .at(-1)

    if (!back) {
      return answer(
        said(
          l,
          'I find no search of that vehicle to put back.',
          'Non trovo una ricerca di quel veicolo da rimettere.'
        )
      )
    }

    const others = [...new Set(searches.map(nameOf))].join(', ')
    Object.assign(back, { orderId: order?.id ?? opened(), language: l })
    orderUrl = pageOf(back.orderId!, l)

    return answer(
      others
        ? said(
            l,
            `Ok, order ${nameOf(back)} put back, I add it to the order ${others}.`,
            `Ok, ordine ${nameOf(back)} ripristinato, lo aggiungo all'ordine ${others}.`
          )
        : said(
            l,
            `Ok, order ${nameOf(back)} put back.`,
            `Ok, ordine ${nameOf(back)} ripristinato.`
          ),
      back
    )
  }

  if (CANCEL.test(text) && order) {
    next = { ...next, asked: order.id }

    return answer(
      said(
        l,
        `Do you want to cancel the order for ${[...new Set(searches.map(nameOf))].join(', ')}?`,
        `Vuoi annullare l'ordine per ${[...new Set(searches.map(nameOf))].join(', ')}?`
      )
    )
  }

  const vehicle: Vehicle = named
    ? { plate: read.plate, vin: read.vin }
    : { plate: talk.plate, vin: talk.vin }
  const known = vehicle.vin !== null || vehicle.plate !== null
  const side = (Object.keys(SIDE) as Side[]).find((key) => SIDE[key].test(text)) ?? null
  const ends = (Object.keys(END) as End[]).filter((key) => END[key].test(text))
  // The ends said so far, front first
  const endsWith = (before: End[]) =>
    (Object.keys(END) as End[]).filter((end) => before.includes(end) || ends.includes(end))
  next = { ...next, ...vehicle }

  // More lights for the search of lights of this chat: the same search, changed
  if (!named && !LIGHT.test(text) && talk.lights && ends.length > 0 && !talk.light) {
    const stored = searches.find(({ id }) => id === talk.lights!.id)

    if (stored) {
      const all = endsWith(talk.lights.ends)
      next = { ...next, lights: { ...talk.lights, ends: all } }

      return search(
        lightsWanted({ plate: stored.plate, vin: stored.vin }, talk.lights.side, all, l)
      )
    }
  }

  if (LIGHT.test(text) || talk.light) {
    const asked = { side: side ?? talk.light?.side ?? null, ends: endsWith(talk.light?.ends ?? []) }
    next = { ...next, light: asked }
    const name = vehicle.vin ?? vehicle.plate

    if (!known) {
      return answer(
        said(
          l,
          'Hi! Send me the plate or the VIN, a photo is fine too. Is the light front or rear, left or right?',
          'Ciao! Mi mandi la targa o il VIN, va bene anche una foto? Il fanale è anteriore o posteriore, destro o sinistro?'
        ),
        null,
        vehicle
      )
    }
    if (!asked.side && asked.ends.length === 0) {
      return answer(
        said(
          l,
          `Ok ${name}: which light, front or rear, left or right?`,
          `Ok ${name}: quale fanale, anteriore o posteriore, destro o sinistro?`
        ),
        null,
        vehicle
      )
    }
    if (!asked.side) {
      return answer(
        said(
          l,
          `Ok ${name}, ${END_NAMES[asked.ends[0]!][l]} light: left or right?`,
          `Ok ${name}, fanale ${END_NAMES[asked.ends[0]!][1]}: destro o sinistro?`
        ),
        null,
        vehicle
      )
    }
    if (asked.ends.length === 0) {
      return answer(
        said(
          l,
          `Ok ${name}, ${SIDE_NAMES[asked.side][0]} light: front or rear?`,
          `Ok ${name}, fanale ${SIDE_NAMES[asked.side][1]}: anteriore o posteriore?`
        ),
        null,
        vehicle
      )
    }

    next = { ...next, light: null }
    const result = search(lightsWanted(vehicle, asked.side, asked.ends, l))
    const started = result.data.lookup

    if (started) next = { ...next, lights: { id: started.id, side: asked.side, ends: asked.ends } }
    if (conversation) talks.set(conversation, next)

    return result
  }

  // "Front" answers which pads: the end joins the parts asked
  const which = talk.parts && UNCLEAR.test(talk.parts) && ends.length > 0
  const parts = read.parts ?? (which ? `${text} ${talk.parts!.toLowerCase()}` : talk.parts)
  next = { ...next, parts }

  if (!known && !parts) {
    return answer(
      said(
        l,
        'Tell me the plate or the VIN and the parts you need, or attach a photo of the registration document.',
        'Dimmi la targa o il VIN e i ricambi che ti servono, oppure allega una foto del libretto.'
      ),
      null,
      vehicle
    )
  }
  if (!known) {
    return answer(
      said(
        l,
        'Which vehicle is it for? Write the plate or the VIN, or attach a photo.',
        'Per quale veicolo? Scrivi la targa o il VIN, oppure allega una foto.'
      ),
      null,
      vehicle
    )
  }
  if (!parts) {
    return answer(
      said(
        l,
        `Which parts do you need for ${nameOf(vehicle)}?`,
        `Quali ricambi ti servono per ${nameOf(vehicle)}?`
      ),
      null,
      vehicle
    )
  }
  if (UNCLEAR.test(parts)) {
    return answer(
      said(l, 'Front or rear brake pads?', 'Pastiglie anteriori o posteriori?'),
      null,
      vehicle
    )
  }

  next = { ...next, parts: null }

  return search({ ...vehicle, query: parts, nodeIds: [] })
}

export const lookupMocks = [
  getGetApiV1WorkspaceLookupsMockHandler(async ({ request }) => {
    const { company } = member()
    const query = new URL(request.url).searchParams
    const currentPage = checkedPage(query, 'page', 1)
    const perPage = checkedPage(query, 'perPage', DEFAULT_PER_PAGE, MAX_PER_PAGE)
    const searcherType = query.get('searcherType')
    if (searcherType !== null && !isSearcherType(searcherType)) rejected('searcherType', 'enum')
    if (searcherType === null && query.has('searcherId')) rejected('searcherType', 'required')
    const searcherId = checkedSearcherId(query)
    const search = query.get('search')?.trim() || null
    const status = checkedEnum(query, 'status', Object.values(LookupObjectStatus))
    const source = checkedEnum(query, 'source', Object.values(LookupObjectSource))
    const since = query.has('days') ? subDays(new Date(), checkedPage(query, 'days', 1)) : null

    return archive((state) => {
      const lookups = state.lookups
        .filter((item) => item.company === company)
        .filter(({ searcher }) => searcherType === null || searcher.type === searcherType)
        .filter(({ searcher }) => searcherId === null || searcher.id === searcherId)
        .sort((a, b) => b.id - a.id)
        .map((item) => lookupOf(item, languageOf(request)))
        .filter((item) => contains([item.plate, item.vin], search))
        .filter((item) => status === null || item.status === status)
        .filter((item) => source === null || item.source === source)
        .filter((item) => since === null || new Date(item.createdAt) >= since)

      return page(lookups, currentPage, perPage)
    })
  }),
  getGetApiV1LookupsLookupIdMockHandler(async ({ request, params }) => {
    const { company } = member()

    return archive((state) => {
      const found = state.lookups.find(
        (item) => item.company === company && item.id === Number(params.lookupId)
      )

      return {
        data: lookupOf(
          found ?? fail(404, 'row-not-found', 'Row not found'),
          languageOf(request),
          state.orders,
          Number(member().user.id)
        ),
      }
    })
  }),
  getPostApiV1LookupsMessageMockHandler(async ({ request }) => {
    const { company, country, user: me } = member()
    const language = languageOf(request)
    const form = await request.formData()
    const text = String(form.get('message') ?? '').trim()
    const conversation = String(form.get('conversation') ?? '') || null
    const images = form.getAll('images').filter((value): value is File => value instanceof File)
    if (!text && images.length === 0) invalid([{ field: 'message', rule: 'requiredIfMissing' }])
    if (images.length > 4) invalid([{ field: 'images', rule: 'array.maxLength' }])
    if (readerBusy && BUSY_PLATE.test(text)) {
      readerBusy = false
      fail(503, 'service-unavailable', 'Service unavailable')
    }

    return archive((state) =>
      assistantTurn({
        state,
        company,
        country,
        userId: Number(me.id),
        searcher: user(me),
        language,
        conversation,
        text,
        images,
      })
    )
  }),
  getGetApiV1WorkspaceLookupsStatsMockHandler(async ({ request }) => {
    const { company, role } = member()
    if (role !== 'owner') fail(403, 'authorization-failure', 'Access denied')
    const days = checkedPage(new URL(request.url).searchParams, 'days', STATS_DAYS)
    const since = subDays(new Date(), days)
    const before = subDays(since, days)

    return archive((state) => {
      const lookups = state.lookups.filter((item) => item.company === company)
      const after = (date: Date) => lookups.filter((item) => new Date(item.createdAt) >= date)
      const current = after(since)
      const count = (statuses: LookupObjectStatus[]) =>
        current.filter((item) => statuses.includes(statusOf(item))).length

      return {
        data: {
          days,
          total: current.length,
          done: count(['done']),
          failed: count(FAILED),
          previousTotal: after(before).length - current.length,
          topSearchers: topSearchers(current),
        },
      }
    })
  }),
]
