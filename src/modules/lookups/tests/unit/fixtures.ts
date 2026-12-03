import type { CatalogUnit, GetApiV1WorkspaceLookups200, LookupObject } from '@/core/api/models'
import { DEFAULT_PER_PAGE } from '@/core/pagination'

export function unitFixture(overrides: Partial<CatalogUnit> = {}): CatalogUnit {
  return {
    code: '115-10',
    name: 'Engine oil filter',
    imageUrl: 'https://images.example/source/115-10.png',
    thumbnailUrl: 'https://images.example/250/115-10.png',
    original: [
      {
        id: 'b1c5ee8a-56a4-5a4c-8f3e-0d4bc1f1a001',
        code: '2116445',
        name: 'Oil filter',
        position: '3',
        aftermarket: [
          {
            id: 'b1c5ee8a-56a4-5a4c-8f3e-0d4bc1f1a002',
            code: 'W 7015',
            brand: 'MANN-FILTER',
            description: 'Oil filter',
          },
          {
            id: 'b1c5ee8a-56a4-5a4c-8f3e-0d4bc1f1a003',
            code: 'F 026 407 209',
            brand: 'BOSCH',
            description: null,
          },
        ],
      },
    ],
    ...overrides,
  }
}

export function lookupFixture(id: number, overrides: Partial<LookupObject> = {}): LookupObject {
  return {
    outcome: null,
    id,
    plate: 'AB12CDE',
    vin: 'WF0FXXGCDFKA12345',
    query: 'Oil filter change',
    country: 'GB',
    nodeIds: ['g1'],
    status: 'done',
    source: 'web',
    searcher: { type: 'user', id: 101, name: 'Mark Reed' },
    vehicleDescription: 'Ford Fiesta 1.0',
    categories: [
      {
        id: 'g1',
        name: 'Oil filter',
        units: [unitFixture()],
      },
    ],
    createdAt: new Date(2026, 9, 12, 9, 59).toISOString(),
    ...overrides,
  }
}

export function pageFixture(
  data: LookupObject[],
  page = 1,
  perPage = DEFAULT_PER_PAGE,
  total = data.length
): GetApiV1WorkspaceLookups200 {
  const lastPage = Math.max(1, Math.ceil(total / perPage))
  const link = (target: number) => `/?page=${target}`

  return {
    data,
    metadata: {
      total,
      perPage,
      currentPage: page,
      lastPage,
      firstPage: 1,
      firstPageUrl: link(1),
      lastPageUrl: link(lastPage),
      previousPageUrl: page > 1 ? link(page - 1) : null,
      nextPageUrl: page < lastPage ? link(page + 1) : null,
    },
  }
}
