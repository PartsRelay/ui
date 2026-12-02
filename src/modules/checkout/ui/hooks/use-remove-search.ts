import { useMutation, useQueryClient } from '@tanstack/react-query'
import { removeSearch } from '@/modules/checkout/core/checkout.query'
import { reportError } from '@/query-client'

export function useRemoveSearch(token: string) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: (lookupId: number) => removeSearch(client, token, lookupId),
    onError: (error) => reportError(error),
  })
}
