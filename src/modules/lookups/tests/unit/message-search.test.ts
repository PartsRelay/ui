import { describe, expect, it } from 'vite-plus/test'
import type { LookupMessageObject } from '@/core/api/models'
import { message } from '@/core/message'
import { coreError } from '@/modules/contacts/tests/unit/fixtures'
import {
  addImages,
  assistantReply,
  awaitsOutcome,
  MAX_IMAGE_BYTES,
  messageError,
  messageOf,
  messageRequest,
  readOfLookup,
  requestOfLookup,
  retryable,
  searchOutcome,
  searchTrace,
} from '@/modules/lookups/core/message-search'
import { lookupFixture } from '@/modules/lookups/tests/unit/fixtures'

const read = (overrides: Partial<LookupMessageObject> = {}): LookupMessageObject => ({
  vin: null,
  plate: 'AB123CD',
  parts: 'front brake pads',
  missing: [],
  reply: '',
  orderUrl: null,
  lookup: null,
  ...overrides,
})

const photo = (name: string, type = 'image/jpeg', size = 1000) =>
  new File([new Uint8Array(size)], name, { type })

const idle = { sending: false, error: null, read: undefined, lookup: undefined }

describe('message search', () => {
  it('starts a failed search again as one message, VIN first', () => {
    expect(messageOf({ plate: 'AB123CD', query: 'Oil filter' })).toBe('AB123CD Oil filter')
    expect(messageOf({ vin: 'WF0FXXGCDFKA12345', query: 'Oil filter' })).toBe(
      'WF0FXXGCDFKA12345 Oil filter'
    )
    expect(messageOf({})).toBe('')
  })

  it('keeps up to 4 photos of an image type and size, and counts the others', () => {
    const kept = addImages(
      [photo('1.jpg')],
      [photo('2.png', 'image/png'), photo('doc.pdf', 'application/pdf')]
    )
    expect(kept.images.map(({ name }) => name)).toEqual(['1.jpg', '2.png'])
    expect(kept.refused).toBe(1)

    const full = addImages(
      [photo('1.jpg'), photo('2.jpg'), photo('3.jpg')],
      [photo('4.jpg'), photo('5.jpg'), photo('big.jpg', 'image/jpeg', MAX_IMAGE_BYTES + 1)]
    )
    expect(full.images).toHaveLength(4)
    expect(full.refused).toBe(2)
  })

  it('shows the reading, then what was read, and nothing for words alone', () => {
    expect(searchTrace({ ...idle, sending: true })).toEqual([
      { key: 'read', status: 'running', title: message('lookups.ai.trace.reading') },
    ])
    expect(searchTrace({ ...idle, read: read({ plate: null, missing: ['vehicle'] }) })).toEqual([
      { key: 'read', title: message('lookups.ai.trace.read'), description: 'front brake pads' },
    ])
    expect(
      searchTrace({ ...idle, read: read({ plate: null, parts: null, reply: 'Ciao!' }) })
    ).toEqual([])
    expect(searchTrace({ ...idle, error: new Error('down') })).toMatchObject([
      { key: 'read', status: 'error', title: message('lookups.ai.trace.read-failed') },
    ])
  })

  it('follows the search it started until its outcome', () => {
    const running = lookupFixture(7, { status: 'running', categories: undefined })
    const started = read({ vin: 'WF0FXXGCDFKA12345', lookup: running })

    expect(searchTrace({ ...idle, read: started }).at(-1)).toEqual({
      key: 'search',
      status: 'running',
      title: message('lookups.ai.trace.searching'),
    })
    expect(searchTrace({ ...idle, read: started, lookup: lookupFixture(7) })).toEqual([
      {
        key: 'read',
        title: message('lookups.ai.trace.read'),
        description: 'WF0FXXGCDFKA12345 · AB123CD · front brake pads',
      },
      {
        key: 'vehicle',
        title: message('lookups.ai.trace.vehicle'),
        description: 'Ford Fiesta 1.0',
      },
      { key: 'search', title: message('lookups.ai.trace.found'), description: 'Oil filter' },
    ])
    expect(
      searchTrace({
        ...idle,
        read: started,
        lookup: lookupFixture(7, { status: 'vehicle_not_found', categories: undefined }),
      }).at(-1)
    ).toMatchObject({ status: 'error', title: message('lookups.ai.trace.vehicle-not-found') })
    // A newer turn follows the search: this one shows what it read only
    expect(searchTrace({ ...idle, read: started, lookup: lookupFixture(7) }, false)).toHaveLength(1)
  })

  it('puts the errors of the fields under the request', () => {
    expect(
      messageError(coreError(422, 'validation-error', [{ field: 'images', rule: 'file.size' }]))
    ).toEqual(message('lookups.ai.errors.images'))
    expect(messageError(null)).toBeNull()
  })

  it('shows a search kept in the address as read from its row', () => {
    const lookup = lookupFixture(7)

    expect(readOfLookup(lookup)).toEqual({
      vin: 'WF0FXXGCDFKA12345',
      plate: 'AB12CDE',
      parts: 'Oil filter change',
      missing: [],
      reply: '',
      orderUrl: null,
      lookup,
    })
  })

  it('shows a search kept in the address as the request it stands for', () => {
    expect(requestOfLookup(lookupFixture(7))).toBe('AB12CDE Oil filter change')
    expect(requestOfLookup(lookupFixture(7, { plate: null }))).toBe(
      'WF0FXXGCDFKA12345 Oil filter change'
    )
  })

  it('sends one message of the chat of the page at a time', () => {
    const plate = photo('libretto.jpg')
    const chat = 'b6f1d3f0-0c5e-4f5e-9f43-2a4e0c4bdf0e'

    expect(messageRequest(chat, ' sin ', [plate])).toEqual({
      conversation: chat,
      message: 'sin',
      images: [plate],
    })
    expect(messageRequest(chat, '  ', [plate])).toEqual({ conversation: chat, images: [plate] })
    expect(messageRequest(chat, 'ant', [])).toEqual({ conversation: chat, message: 'ant' })
  })

  it('answers with the words of the assistant, before and after a search starts', () => {
    const answer = (said: LookupMessageObject) => assistantReply({ error: null, read: said })

    expect(assistantReply({ error: null, read: undefined })).toBeNull()
    expect(answer(read({ reply: 'Front or rear?' }))).toBe('Front or rear?')
    expect(
      answer(read({ reply: 'Search started.', lookup: lookupFixture(7, { status: 'running' }) }))
    ).toBe('Search started.')
    expect(answer(read({ reply: '' }))).toBeNull()
  })

  it('tells the end of a search in the words of the assistant, once they come', () => {
    const running = lookupFixture(7, { status: 'running', categories: undefined })
    const written = lookupFixture(7, { outcome: 'Here is the order page for AB12CDE.' })

    expect(searchOutcome(undefined)).toBeNull()
    expect(searchOutcome(running)).toBeNull()
    expect(searchOutcome(lookupFixture(7))).toBeNull()
    expect(searchOutcome(written)).toBe('Here is the order page for AB12CDE.')
  })

  it('waits for the words of a search that ended, for a minute at most', () => {
    const running = lookupFixture(7, { status: 'running', categories: undefined })

    expect(awaitsOutcome(undefined, 0)).toBe(false)
    expect(awaitsOutcome(running, 100)).toBe(true)
    expect(awaitsOutcome(lookupFixture(7), 3)).toBe(true)
    expect(awaitsOutcome(lookupFixture(7), 30)).toBe(false)
    expect(awaitsOutcome(lookupFixture(7, { outcome: 'Done.' }), 3)).toBe(false)
  })

  it('names the order button in under 20 characters in every language, as on WhatsApp', () => {
    const files = import.meta.glob<{ ai: { order: string } }>(
      '../../../../../locales/*/lookups.json',
      {
        eager: true,
        import: 'default',
      }
    )

    expect(Object.keys(files)).toHaveLength(2)
    for (const [path, { ai }] of Object.entries(files)) {
      expect(ai.order.length, path).toBeLessThan(20)
    }
  })

  it('answers a refused request with its reason, and offers to send again the others', () => {
    const refused = coreError(422, 'validation-error', [{ field: 'message', rule: 'maxLength' }])

    expect(assistantReply({ error: refused, read: undefined })).toEqual(
      message('lookups.ai.errors.message')
    )
    expect(retryable(refused)).toBe(false)
    expect(retryable(coreError(503, 'service-unavailable'))).toBe(true)
  })
})
