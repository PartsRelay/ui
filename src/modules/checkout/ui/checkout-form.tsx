import { useForm } from '@tanstack/react-form'
import { cn } from 'cn'
import { Trash2Icon } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CheckoutObject } from '@/core/api/models'
import {
  type Article,
  checkoutView,
  NOT_LOADED,
  orderItems,
  pieces,
  priceOf,
  type Quantities,
  type VehicleView,
} from '@/modules/checkout/core/checkout'
import { useArticleName } from '@/modules/checkout/ui/hooks/use-article-name'
import { useDecideCheckout } from '@/modules/checkout/ui/hooks/use-decide-checkout'
import { useRemoveSearch } from '@/modules/checkout/ui/hooks/use-remove-search'
import { QuantityStepper } from '@/modules/checkout/ui/quantity-stepper'
import { CardHeading } from '@/ui/components/card-heading'
import { ConfirmDialog } from '@/ui/components/confirm-dialog'
import { Form } from '@/ui/components/form'
import { SubmitButton } from '@/ui/components/submit-button'
import { Badge } from '@/ui/components/ui/badge'
import { Button } from '@/ui/components/ui/button'
import { Card, CardContent, CardHeader } from '@/ui/components/ui/card'

type CheckoutFormProps = { token: string; checkout: CheckoutObject }

export function CheckoutForm({ token, checkout }: CheckoutFormProps) {
  const { t, i18n } = useTranslation()
  const articleName = useArticleName()
  const decide = useDecideCheckout(token)
  const remove = useRemoveSearch(token)
  const [declining, setDeclining] = useState(false)
  const [removing, setRemoving] = useState<VehicleView | null>(null)
  const { company, chatUrl } = checkout
  const { vehicles, articles } = checkoutView(checkout)
  const busy = decide.isPending || remove.isPending
  // The confirmation comes in the chat, when the order comes from one
  const worded = (key: string, values: Record<string, string> = {}) =>
    t(chatUrl ? key : `${key}-web`, { company, ...values })
  const form = useForm({
    defaultValues: { quantities: {} as Quantities },
    onSubmit: ({ value }) =>
      decide.mutateAsync(orderItems(articles, value.quantities)).catch(() => {}),
  })
  const row = (article: Article) => {
    const name = articleName(article)

    return (
      <li
        key={article.key}
        className={cn(
          'flex items-center justify-between gap-3 px-3 py-2.5',
          article.original && 'bg-muted/50'
        )}
      >
        <span className="grid min-w-0 gap-0.5">
          <span className="flex flex-wrap items-baseline gap-x-2 font-semibold tracking-wide">
            {name}
            {article.original && <Badge variant="outline">{t('checkout.original')}</Badge>}
          </span>
          {article.description && (
            <span className="text-muted-foreground">{article.description}</span>
          )}
          <span className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
            <span>
              {t('checkout.price')}{' '}
              <span className="font-semibold text-foreground">
                {priceOf(article, i18n.language)}
              </span>
            </span>
            <span>
              {t('checkout.availability')}{' '}
              <span className="font-semibold text-foreground">
                {article.available ?? NOT_LOADED}
              </span>
            </span>
          </span>
        </span>
        <form.Field name="quantities">
          {(field) => (
            <QuantityStepper
              name={name}
              value={field.state.value[article.key] ?? 0}
              onChange={(quantity) =>
                field.handleChange({ ...field.state.value, [article.key]: quantity })
              }
            />
          )}
        </form.Field>
      </li>
    )
  }

  return (
    <Form form={form} className="grid gap-6 pb-24">
      <header className="grid gap-2">
        <h1 className="font-heading text-2xl font-bold wrap-anywhere">
          {t('checkout.heading', { company })}
        </h1>
        <p className="text-muted-foreground">{worded('checkout.description')}</p>
      </header>
      {vehicles.length === 0 && (
        <p role="status" className="text-muted-foreground">
          {t('checkout.searching')}
        </p>
      )}
      {vehicles.map((vehicle) => (
        <section key={vehicle.key} aria-label={vehicle.title} className="grid gap-4">
          <div className="flex items-center justify-between gap-3">
            <p className="font-semibold wrap-anywhere">{vehicle.title}</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              aria-label={t('checkout.remove', { vehicle: vehicle.title })}
              onClick={() => setRemoving(vehicle)}
            >
              <Trash2Icon />
              {t('checkout.remove-short')}
            </Button>
          </div>
          {vehicle.groups.map((group) => (
            <Card key={group.key}>
              {group.name && (
                <CardHeader>
                  <CardHeading>{group.name}</CardHeading>
                </CardHeader>
              )}
              <CardContent className="grid gap-3">
                {group.parts.map((part) => (
                  <ul key={part.key} className="divide-y overflow-hidden rounded-lg border">
                    {part.articles.map(row)}
                  </ul>
                ))}
              </CardContent>
            </Card>
          ))}
        </section>
      ))}
      <div className="fixed inset-x-0 bottom-0 border-t bg-background">
        <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <form.Subscribe selector={(state) => pieces(articles, state.values.quantities)}>
            {(count) => (
              <>
                <p role="status" className="font-semibold">
                  {t('checkout.selected', { count })}
                </p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setDeclining(true)}
                  >
                    {t('checkout.cancel')}
                  </Button>
                  <SubmitButton form={form} disabled={count === 0 || busy}>
                    {t('checkout.confirm')}
                  </SubmitButton>
                </div>
              </>
            )}
          </form.Subscribe>
        </div>
      </div>
      <ConfirmDialog
        open={declining}
        title={t('checkout.decline.title')}
        description={worded('checkout.decline.description')}
        action={t('checkout.cancel')}
        pending={decide.isPending}
        onClose={() => setDeclining(false)}
        onConfirm={() => decide.mutate(undefined, { onSettled: () => setDeclining(false) })}
      />
      <ConfirmDialog
        open={removing !== null}
        title={t('checkout.remove-vehicle.title', { vehicle: removing?.title ?? '' })}
        description={worded(
          vehicles.length > 1
            ? 'checkout.remove-vehicle.description'
            : 'checkout.remove-vehicle.last',
          { vehicle: removing?.title ?? '' }
        )}
        action={t('checkout.remove-short')}
        pending={remove.isPending}
        onClose={() => setRemoving(null)}
        onConfirm={() =>
          removing && remove.mutate(removing.key, { onSettled: () => setRemoving(null) })
        }
      />
    </Form>
  )
}
