import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { Coins, CreditCard, Receipt } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Page } from '@/components/layout';
import { Badge, Button, Card, CardHeader, EmptyState, PageHeader, Pager, Skeleton } from '@/components/ui';
import { api, type Credits, type Paginated } from '@/lib/api';
import { cn, fmtDate, fmtMoney, fmtNumber } from '@/lib/format';
import { useCan } from '@/lib/store';

interface Tx {
  id: string;
  type: string;
  amount: number;
  reservedDelta: number;
  balanceAfter: number;
  description: string | null;
  createdAt: string;
}
interface Invoice {
  id: string;
  amountCents: number;
  currency: string;
  credits: number;
  status: string;
  createdAt: string;
}
const TX_LABEL: Record<string, string> = {
  PURCHASE: 'Achat',
  RESERVATION: 'Réservation',
  CONSUMPTION: 'Consommation',
  REFUND: 'Remboursement',
  RESERVATION_RELEASE: 'Libération',
  BONUS: 'Bonus',
  ADJUSTMENT: 'Ajustement',
};

export function CreditsPage() {
  const isAdmin = useCan('ADMIN');
  const [params] = useSearchParams();
  const [page, setPage] = useState(1);
  const { data: credits, isPending } = useQuery({ queryKey: ['credits'], queryFn: () => api<Credits>('/credits') });
  const { data: txs } = useQuery({ queryKey: ['credits', 'tx', page], queryFn: () => api<Paginated<Tx>>(`/credits/transactions?page=${page}&pageSize=25`), placeholderData: keepPreviousData });
  const { data: invoices } = useQuery({ queryKey: ['credits', 'invoices'], queryFn: () => api<Invoice[]>('/credits/invoices'), enabled: isAdmin });
  const checkout = useMutation({ mutationFn: (packId: string) => api<{ url: string }>('/credits/checkout', { body: { packId } }), onSuccess: ({ url }) => window.location.assign(url) });
  useEffect(() => {
    const c = params.get('checkout');
    if (c === 'success') toast.success('Paiement reçu — les crédits seront ajoutés dès la confirmation de Stripe.');
    if (c === 'cancelled') toast('Paiement annulé');
  }, [params]);

  return (
    <Page>
      <PageHeader title="Crédits et facturation" description="Chaque génération et chaque export réserve des crédits, puis les ajuste au coût réel." />
      <div className="grid gap-4 md:grid-cols-3">
        {isPending || !credits ? Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-28" />) : (
          <>
            <Card className="p-5"><p className="text-xs text-muted">Disponibles</p><p className="mt-2 text-3xl font-semibold tabular-nums" data-testid="credits-available">{fmtNumber(credits.available)}</p></Card>
            <Card className="p-5"><p className="text-xs text-muted">Solde</p><p className="mt-2 text-3xl font-semibold tabular-nums">{fmtNumber(credits.balance)}</p></Card>
            <Card className="p-5"><p className="text-xs text-muted">Réservés (en cours)</p><p className="mt-2 text-3xl font-semibold tabular-nums">{fmtNumber(credits.reserved)}</p><p className="mt-1 text-xs text-faint">Offre : {credits.plan}</p></Card>
          </>
        )}
      </div>

      <Card className="mt-6">
        <CardHeader title="Acheter des crédits" icon={CreditCard} description={!credits?.billingEnabled ? 'Le paiement en ligne n’est pas configuré sur cette instance (Stripe).' : !isAdmin ? 'Réservé aux administrateurs de l’organisation.' : undefined} />
        <div className="grid gap-4 px-5 pb-5 md:grid-cols-3">
          {credits?.packs.map((p) => (
            <div key={p.id} className="rounded-xl border border-line bg-surface-2 p-5">
              <p className="font-medium">{p.name}</p>
              <p className="mt-2 text-2xl font-semibold">{fmtNumber(p.credits)} <span className="text-sm font-normal text-muted">crédits</span></p>
              <p className="text-sm text-muted">{fmtMoney(p.priceCents, p.currency)}</p>
              <Button className="mt-4 w-full" disabled={!credits.billingEnabled || !isAdmin} loading={checkout.isPending && checkout.variables === p.id} onClick={() => checkout.mutate(p.id)}>Acheter</Button>
            </div>
          ))}
        </div>
      </Card>

      <Card className="mt-6">
        <CardHeader title="Historique des crédits" icon={Coins} />
        {!txs?.items.length ? <div className="p-5"><EmptyState icon={Coins} title="Aucun mouvement" /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="credit-transactions">
              <thead className="bg-surface-2 text-left text-xs text-muted">
                <tr><th className="px-5 py-2.5">Date</th><th>Type</th><th>Description</th><th className="text-right">Montant</th><th className="text-right">Réservé</th><th className="px-5 text-right">Solde</th></tr>
              </thead>
              <tbody className="divide-y divide-line">
                {txs.items.map((t) => (
                  <tr key={t.id}>
                    <td className="px-5 py-2.5 whitespace-nowrap text-muted">{fmtDate(t.createdAt)}</td>
                    <td><Badge>{TX_LABEL[t.type] ?? t.type}</Badge></td>
                    <td className="max-w-md truncate">{t.description}</td>
                    <td className={cn('text-right tabular-nums', t.amount > 0 ? 'text-success' : t.amount < 0 ? 'text-danger' : 'text-muted')}>{t.amount > 0 ? '+' : ''}{fmtNumber(t.amount)}</td>
                    <td className="text-right text-muted tabular-nums">{t.reservedDelta ? `${t.reservedDelta > 0 ? '+' : ''}${fmtNumber(t.reservedDelta)}` : '—'}</td>
                    <td className="px-5 text-right tabular-nums">{fmtNumber(t.balanceAfter)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {txs && <div className="px-5 pb-4"><Pager page={txs.page} pageSize={txs.pageSize} total={txs.total} onPage={setPage} /></div>}
      </Card>

      {isAdmin && (
        <Card className="mt-6">
          <CardHeader title="Factures" icon={Receipt} />
          {!invoices?.length ? <p className="px-5 pb-5 text-sm text-muted">Aucune facture.</p> : (
            <ul className="divide-y divide-line">
              {invoices.map((i) => (
                <li key={i.id} className="flex items-center gap-4 px-5 py-3 text-sm">
                  <span className="text-muted">{fmtDate(i.createdAt)}</span>
                  <span className="flex-1">{fmtNumber(i.credits)} crédits</span>
                  <span>{fmtMoney(i.amountCents, i.currency)}</span>
                  <Badge tone={i.status === 'paid' ? 'success' : 'neutral'}>{i.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </Page>
  );
}
