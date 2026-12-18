'use client';

import { displayUiText } from '../../lib/display-ui-text';

import { CheckCircle2, Handshake, Loader2, MapPin, PlusCircle, Search, ShieldCheck, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { useAuth } from '../../components/auth/AuthProvider';
import { useLocale } from '../../components/LocaleProvider';
import {
  AuthAssetThumb,
  StatusBadge,
  displayStatus,
  formatCount,
  inputClass,
  prettyFormat,
} from '../../components/sites/sites-ui';
import { getAccountCopy } from '../../lib/account-locale';
import {
  acceptNegotiatedRate,
  declineNegotiatedRate,
  listPartnerNegotiatedRates,
  listSites,
  siteThumbUrl,
  type PartnerNegotiatedRateProposal,
  type SiteSummary,
} from '../../lib/sites-api';
import { canManageSites, canSeeSitesArea } from '../../lib/sites-access';
import { getSitesCopy } from '../../lib/sites-locale';
import { localizedRejectionReason } from '../../lib/location-verification-locale';

const STATUS_ORDER: Record<string, number> = {
  rejected: 0,
  draft: 1,
  pending_review: 2,
  approved: 3,
  listed: 4,
  suspended: 5,
  decommissioned: 6,
};

export default function SitesPage() {
  const router = useRouter();
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const copy = getSitesCopy(locale);
  const orgId = activeOrganization?.organizationId;
  const canView = canSeeSitesArea({ capabilities, orgType: activeOrganization?.type });
  // Mirror of the server rule: only media-partner organizations can manage
  // billboard sites (assertMediaPartnerOrg), whatever role capabilities say.
  const canManage = canManageSites({ capabilities, orgType: activeOrganization?.type });
  const isPlatformAdmin = capabilities.includes('PLATFORM_ADMIN');

  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [pendingProposals, setPendingProposals] = useState<PartnerNegotiatedRateProposal[]>([]);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [proposalToast, setProposalToast] = useState('');
  const [error, setError] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get('status');
    if (param && Object.prototype.hasOwnProperty.call(STATUS_ORDER, param)) {
      setStatusFilter(param);
    }
  }, []);

  useEffect(() => {
    // Platform admins review through /admin/review; non-partner orgs have no
    // inventory of their own (the server would return an empty list), so skip
    // the pointless request and show the dedicated notice.
    if (isPlatformAdmin || !canView || !orgId) return;
    let cancelled = false;
    setSites(null);
    setTotal(null);
    setError('');
    // Collect every page so totals, search and filters cover the organization's
    // full inventory — not just the first API window.
    (async () => {
      try {
        const [collected, negRes] = await Promise.all([
          (async () => {
            const list: SiteSummary[] = [];
            for (let page = 1; ; page += 1) {
              const result = await listSites(orgId, { page });
              list.push(...result.items);
              if (result.items.length === 0 || list.length >= result.total) {
                return { list, knownTotal: result.total };
              }
            }
          })(),
          listPartnerNegotiatedRates(orgId).catch(() => null),
        ]);
        if (!cancelled) {
          setSites(collected.list);
          setTotal(collected.knownTotal);
          setPendingProposals(
            (negRes?.proposals ?? []).filter(
              (p) => p.negotiationStatus === 'pending_partner_acceptance',
            ),
          );
        }
      } catch {
        if (!cancelled) setError(getAccountCopy('en').settings.genericError);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [orgId, canView, isPlatformAdmin]);

  async function handleAcceptProposal(proposal: PartnerNegotiatedRateProposal) {
    if (!orgId) return;
    setBusyProposalId(proposal.id);
    setProposalToast('');
    try {
      await acceptNegotiatedRate(orgId, proposal.id);
      setPendingProposals((prev) => prev.filter((p) => p.id !== proposal.id));
      setProposalToast(
        locale === 'fr'
          ? `Tarif négocié accepté pour ${proposal.siteName}. Il est maintenant actif.`
          : `Accepted negotiated rate for ${proposal.siteName}. It is now live for selected agencies/brands.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not accept negotiated rate.');
    } finally {
      setBusyProposalId(null);
    }
  }

  async function handleDeclineProposal(proposal: PartnerNegotiatedRateProposal) {
    if (!orgId) return;
    const reason = window.prompt(
      locale === 'fr' ? 'Motif du refus (optionnel) :' : 'Optional reason for declining:',
    );
    if (reason === null) return;
    setBusyProposalId(proposal.id);
    setProposalToast('');
    try {
      await declineNegotiatedRate(orgId, proposal.id, reason || undefined);
      setPendingProposals((prev) => prev.filter((p) => p.id !== proposal.id));
      setProposalToast(
        locale === 'fr'
          ? `Proposition refusée pour ${proposal.siteName}.`
          : `Declined negotiated rate proposal for ${proposal.siteName}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not decline negotiated rate.');
    } finally {
      setBusyProposalId(null);
    }
  }

  const filtered = useMemo(() => {
    if (!sites) return null;
    const query = search.trim().toLowerCase();
    return sites
      .map((site) => ({ site, display: displayStatus(site) }))
      .filter((row) => (statusFilter === 'all' ? true : row.display === statusFilter))
      .filter((row) =>
        query
          ? row.site.name.toLowerCase().includes(query) ||
            row.site.code.toLowerCase().includes(query)
          : true,
      )
      .sort(
        (a, b) =>
          (STATUS_ORDER[a.display] ?? 9) - (STATUS_ORDER[b.display] ?? 9) ||
          b.site.createdAt.localeCompare(a.site.createdAt),
      )
      .map((row) => row.site);
  }, [sites, statusFilter, search]);

  const pendingCount = sites?.filter((site) => site.status === 'pending_review').length ?? 0;
  if (isPlatformAdmin) {
    return (
      <WorkspaceFrame current="sites">
        <h1 className="text-3xl font-extrabold tracking-[-0.045em]">{copy.list.platformTitle}</h1>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">{copy.list.platformNotice}</p>
        <button
          type="button"
          onClick={() => router.push('/admin/review')}
          className="mt-6 inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
        >
          <ShieldCheck className="h-4 w-4" />
          {copy.list.reviewCta}
        </button>
      </WorkspaceFrame>
    );
  }
  const statuses = Array.from(new Set(sites?.map((site) => displayStatus(site)) ?? []));

  if (!canView) {
    return (
      <WorkspaceFrame current="sites">
        <h1 className="text-3xl font-extrabold tracking-[-0.045em]">{copy.list.title}</h1>
        <p className="mt-2 max-w-xl text-sm leading-6 text-muted">{copy.list.notPartnerNotice}</p>
      </WorkspaceFrame>
    );
  }

  const reasonSnippetOf = (site: SiteSummary) => {
    if (displayStatus(site) !== 'rejected') return null;
    return (
      <span className="mt-1 block truncate text-xs font-medium text-error">
        {localizedRejectionReason(site.rejectionReason ?? '', locale)}
      </span>
    );
  };

  return (
    <WorkspaceFrame current="sites">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-extrabold tracking-[-0.045em]">{copy.list.title}</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
            {copy.list.intro}
            {total != null && total > 0 && (
              <span className="font-semibold text-foreground">
                {' · '}
                {copy.list.countLabel.replace('{{label}}', formatCount(total, locale))}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {canManage && capabilities.includes('INVENTORY_BULK_IMPORT') && (
            <button
              type="button"
              onClick={() => router.push('/sites/import')}
              className="inline-flex min-h-10 items-center rounded-lg border border-border bg-surface-2 px-4 text-sm font-bold transition hover:bg-surface focus-visible:ring-2 focus-visible:ring-primary"
            >
              {locale === 'fr' ? 'Importer des sites' : 'Import sites'}
            </button>
          )}
          {isPlatformAdmin && pendingCount > 0 && (
            <button
              type="button"
              onClick={() => router.push('/admin/review')}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 text-sm font-bold text-warning transition hover:bg-warning/20"
            >
              <ShieldCheck className="h-4 w-4" />
              {copy.list.reviewCta} ({pendingCount})
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => router.push('/sites/new')}
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
            >
              <PlusCircle className="h-4 w-4" />
              {copy.list.register}
            </button>
          )}
        </div>
      </div>

      {proposalToast && (
        <div
          role="status"
          className="mt-5 flex items-center gap-2 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm font-semibold text-success"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{proposalToast}</span>
        </div>
      )}

      {pendingProposals.length > 0 && (
        <section className="mt-6 space-y-3 rounded-2xl border border-warning/40 bg-warning/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-warning">
              <Handshake className="h-4 w-4" />
              {locale === 'fr'
                ? `Propositions de tarifs négociés OMG WeCA (${pendingProposals.length})`
                : `OMG WeCA Negotiated Rate Proposals Awaiting Your Acceptance (${pendingProposals.length})`}
            </h2>
            <span className="text-xs text-muted">
              {locale === 'fr'
                ? 'Inactif jusqu’à votre acceptation en un clic'
                : 'Inactive until you click Accept'}
            </span>
          </div>
          <div className="space-y-2.5">
            {pendingProposals.map((proposal) => (
              <div
                key={proposal.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-3.5"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        router.push(`/sites/detail?id=${encodeURIComponent(proposal.siteId)}`)
                      }
                      className="text-sm font-bold text-foreground hover:text-primary hover:underline"
                    >
                      {proposal.siteName}
                    </button>
                    <span className="text-xs text-muted">
                      {proposal.city}, {proposal.country}
                    </span>
                    {proposal.discountPct != null && (
                      <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">
                        -{proposal.discountPct}% {locale === 'fr' ? 'sur tarif public' : 'off Rack'}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-muted">
                      {locale === 'fr' ? 'S’applique à :' : 'Applies to:'}
                    </span>
                    {proposal.targetOrgs.map((org) => (
                      <span
                        key={org.id}
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          org.type === 'agency'
                            ? 'border border-info/30 bg-info/10 text-info'
                            : 'border border-success/30 bg-success/10 text-success'
                        }`}
                      >
                        {org.name} (
                        {org.type === 'agency'
                          ? locale === 'fr'
                            ? 'Agence'
                            : 'Agency'
                          : locale === 'fr'
                            ? 'Marque'
                            : 'Brand'}
                        )
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-3 text-xs">
                    {proposal.rackRates?.perDay != null && (
                      <span className="text-muted line-through">
                        {locale === 'fr' ? 'Votre tarif public' : 'Your Rack'}: {proposal.currency}{' '}
                        {proposal.rackRates.perDay.toLocaleString()}/d
                      </span>
                    )}
                    <span className="font-extrabold text-foreground">
                      {locale === 'fr' ? 'Proposé' : 'Proposed'}: {proposal.currency}{' '}
                      {(proposal.rates.perDay ?? 0).toLocaleString()}/d
                    </span>
                    {proposal.notes && <span className="text-muted">· {proposal.notes}</span>}
                  </div>
                </div>
                {canManage && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busyProposalId === proposal.id}
                      onClick={() => void handleAcceptProposal(proposal)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-success px-3.5 text-xs font-extrabold text-background transition hover:opacity-90 disabled:opacity-60"
                    >
                      {busyProposalId === proposal.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {locale === 'fr' ? 'Accepter en un clic' : 'Accept Rate'}
                    </button>
                    <button
                      type="button"
                      disabled={busyProposalId === proposal.id}
                      onClick={() => void handleDeclineProposal(proposal)}
                      className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-error/30 bg-error/10 px-2.5 text-xs font-bold text-error transition hover:bg-error/20 disabled:opacity-60"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      {locale === 'fr' ? 'Refuser' : 'Decline'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {sites !== null && sites.length > 0 && (
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <label className="relative sm:max-w-xs sm:flex-1">
            <span className="sr-only">{copy.list.searchLabel}</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={copy.list.searchPlaceholder}
              className={`${inputClass} pl-9`}
            />
          </label>
          {statuses.length > 1 && (
            <nav aria-label={copy.list.all} className="flex flex-wrap gap-2">
              {['all', ...statuses].map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  aria-pressed={statusFilter === status}
                  className={`min-h-9 rounded-full px-3 text-xs font-bold transition ${
                    statusFilter === status
                      ? 'bg-primary text-white'
                      : 'border border-border text-muted hover:text-foreground'
                  }`}
                >
                  {status === 'all'
                    ? copy.list.all
                    : copy.status[status as keyof typeof copy.status]}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}

      {error && (
        <p
          role="alert"
          className="mt-6 rounded-lg bg-error/10 px-4 py-3 text-sm font-medium text-error"
        >
          {displayUiText(error, locale)}
        </p>
      )}

      {!error && filtered === null && (
        <div className="mt-8 space-y-3" aria-hidden>
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="h-20 animate-pulse rounded-xl border border-border bg-surface"
            />
          ))}
        </div>
      )}

      {filtered !== null && filtered.length === 0 && sites !== null && sites.length > 0 && (
        <p className="mt-8 rounded-xl border border-border bg-surface px-5 py-6 text-sm text-muted">
          {copy.list.noMatch}
        </p>
      )}

      {filtered !== null && filtered.length > 0 && (
        <ul className="mt-6 grid gap-3">
          {filtered.map((site) => (
            <li key={site.id}>
              <button
                type="button"
                onClick={() => router.push(`/sites/detail/?id=${site.id}`)}
                className="flex w-full items-center gap-4 rounded-xl border border-border bg-surface px-4 py-3.5 text-left transition hover:border-primary/50 hover:bg-surface-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <AuthAssetThumb display={siteThumbUrl(site)} alt="" />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate font-bold">{site.name}</span>
                    <code className="rounded bg-muted/15 px-1.5 py-0.5 text-xs font-semibold text-muted">
                      {site.code}
                    </code>
                    <StatusBadge status={displayStatus(site)} locale={locale} />
                  </span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                    <span className="font-semibold">{prettyFormat(site.format, locale)}</span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3 w-3" />
                      {[site.city, site.region].filter(Boolean).join(', ')}
                    </span>
                  </span>
                  {reasonSnippetOf(site)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {sites !== null && sites.length === 0 && !error && !canManage && (
        <p className="mt-8 rounded-xl border border-border bg-surface px-5 py-6 text-sm text-muted">
          {copy.list.viewOnlyDetail}
        </p>
      )}

      {sites !== null && sites.length === 0 && canManage && (
        <div className="mt-8 rounded-2xl border border-dashed border-border bg-surface px-6 py-12 text-center">
          <h2 className="text-lg font-bold">{copy.list.emptyTitle}</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted">
            {copy.list.emptyDetail}
          </p>
          <button
            type="button"
            onClick={() => router.push('/sites/new')}
            className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-bold text-white transition hover:bg-primary-hover"
          >
            <PlusCircle className="h-4 w-4" />
            {copy.list.register}
          </button>
        </div>
      )}
    </WorkspaceFrame>
  );
}
