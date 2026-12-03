'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Landmark,
  Loader2,
  MapPin,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AdminBillboardDetail,
  AdminBillboardListItem,
  AdminBillboardListResponse,
  AdminSiteModerationAction,
} from '@abonten/contracts/platform-admin';
import {
  bulkModerateAdminBillboards,
  downloadAdminCsv,
  getAdminBillboardDetail,
  listAdminBillboards,
  moderateAdminBillboardStatus,
  updateAdminBillboard,
} from '../../lib/platform-admin-api';
import { useLocale } from '../LocaleProvider';

function formatMoney(amount: number | null, currency: string, locale: string): string {
  if (amount === null || !Number.isFinite(amount)) return '—';
  return `${currency} ${Math.round(amount).toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-US')}`;
}

function siteStatusPill(status: string, fr: boolean): { label: string; cls: string } {
  switch (status) {
    case 'listed':
      return {
        label: fr ? 'Publié' : 'Listed',
        cls: 'border-success/40 bg-success/15 text-success',
      };
    case 'approved':
      return {
        label: fr ? 'Approuvé' : 'Approved',
        cls: 'border-success/40 bg-success/15 text-success',
      };
    case 'pending_review':
      return {
        label: fr ? 'En validation' : 'Pending Review',
        cls: 'border-warning/40 bg-warning/15 text-warning',
      };
    case 'draft':
      return {
        label: fr ? 'Brouillon' : 'Draft',
        cls: 'border-border bg-surface text-muted',
      };
    case 'rejected':
      return {
        label: fr ? 'Rejeté' : 'Rejected',
        cls: 'border-error/40 bg-error/15 text-error',
      };
    case 'suspended':
      return {
        label: fr ? 'Suspendu' : 'Suspended',
        cls: 'border-error/40 bg-error/15 text-error',
      };
    case 'decommissioned':
      return {
        label: fr ? 'Retiré' : 'Decommissioned',
        cls: 'border-border bg-surface text-muted',
      };
    default:
      return { label: status, cls: 'border-border bg-surface text-muted' };
  }
}

function formatLabel(fmt: string): string {
  if (fmt === 'digital_led') return 'Digital LED';
  if (fmt === '3d') return '3D';
  if (fmt === 'static') return 'Static';
  return fmt.replace(/_/g, ' ');
}

export function GlobalBillboardsExplorer() {
  const searchParams = useSearchParams();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const [statusFilter, setStatusFilter] = useState<string>(searchParams.get('status') ?? 'all');
  const [cityFilter, setCityFilter] = useState<string>(searchParams.get('city') ?? 'all');
  const [formatFilter, setFormatFilter] = useState<string>('all');
  const [partnerFilter, setPartnerFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [page, setPage] = useState<number>(1);

  const [listData, setListData] = useState<AdminBillboardListResponse | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedSiteId, setSelectedSiteId] = useState<string | null>(
    searchParams.get('siteId') ?? null,
  );
  const [detail, setDetail] = useState<AdminBillboardDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Editable metadata form state for active inspector
  const [editName, setEditName] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editPermitRef, setEditPermitRef] = useState('');
  const [editIlluminationHours, setEditIlluminationHours] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  // Moderation action state
  const [modReason, setModReason] = useState('');
  const [moderating, setModerating] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Debounce search input cleanly
  useEffect(() => {
    const id = setTimeout(() => {
      setPage(1);
      setSearchQuery(searchInput);
    }, 250);
    return () => clearTimeout(id);
  }, [searchInput]);

  const loadList = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const res = await listAdminBillboards({
        search: searchQuery,
        status: statusFilter,
        city: cityFilter,
        format: formatFilter,
        organizationId: partnerFilter,
        page,
        limit: 20,
      });
      setListData(res);
      setSelectedSiteId((prev) => {
        if (prev && res.items.some((i) => i.id === prev)) return prev;
        return prev ?? res.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load global billboards.', 'Impossible de charger les panneaux.'),
      );
    } finally {
      setLoadingList(false);
    }
  }, [searchQuery, statusFilter, cityFilter, formatFilter, partnerFilter, page, fr]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const loadDetail = useCallback(
    async (siteId: string) => {
      setLoadingDetail(true);
      try {
        const d = await getAdminBillboardDetail(siteId);
        setDetail(d);
        setEditName(d.name);
        setEditAddress(d.address ?? '');
        setEditCity(d.city === 'Unknown' ? '' : d.city);
        setEditPermitRef(d.permitRef ?? '');
        setEditIlluminationHours(d.illuminationHours ?? '');
        setEditDescription(d.description ?? '');
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t('Could not load billboard detail.', 'Impossible de charger les détails du panneau.'),
        );
      } finally {
        setLoadingDetail(false);
      }
    },
    [fr],
  );

  useEffect(() => {
    if (selectedSiteId) {
      void loadDetail(selectedSiteId);
    } else {
      setDetail(null);
    }
  }, [selectedSiteId, loadDetail]);

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setSavingMeta(true);
    setError('');
    setToast('');
    try {
      const updated = await updateAdminBillboard(detail.id, {
        name: editName.trim(),
        address: editAddress.trim(),
        city: editCity.trim(),
        permitRef: editPermitRef.trim(),
        illuminationHours: editIlluminationHours.trim(),
        description: editDescription.trim(),
      });
      setDetail(updated);
      setToast(
        t(
          `Saved metadata for ${updated.code} and recorded entry in audit log.`,
          `Métadonnées enregistrées pour ${updated.code} et journalisées.`,
        ),
      );
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Save failed.', 'Échec de la sauvegarde.'));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleModerate = async (action: AdminSiteModerationAction) => {
    if (!detail) return;
    if ((action === 'reject' || action === 'suspend') && modReason.trim().length < 3) {
      setError(
        t(
          'Enter a moderation reason (at least 3 characters) before rejecting or suspending.',
          'Indiquez un motif (3 caractères minimum) avant de rejeter ou suspendre.',
        ),
      );
      return;
    }
    setModerating(action);
    setError('');
    setToast('');
    try {
      const updated = await moderateAdminBillboardStatus(detail.id, {
        action,
        reason: modReason.trim() || undefined,
      });
      setDetail(updated);
      setModReason('');
      setToast(
        t(
          `Updated ${updated.code} → ${updated.status} (recorded in audit log).`,
          `${updated.code} mis à jour → ${updated.status} (journalisé).`,
        ),
      );
      await loadList();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Moderation action failed.', 'Échec.'));
    } finally {
      setModerating(null);
    }
  };

  const handleBulkAction = async (action: 'approve_list' | 'suspend') => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    if (action === 'suspend' && modReason.trim().length < 3) {
      setError(
        t(
          'Enter a moderation reason in the inspector panel before bulk-suspending.',
          'Saisissez un motif de modération avant une suspension groupée.',
        ),
      );
      return;
    }
    setBulkBusy(true);
    setError('');
    setToast('');
    try {
      const res = await bulkModerateAdminBillboards({
        siteIds: ids,
        action,
        reason: action === 'suspend' ? modReason.trim() : undefined,
      });
      setCheckedIds(new Set());
      setModReason('');
      setToast(
        t(
          `Updated ${res.updatedCount} billboard(s) → ${res.targetStatus}.`,
          `${res.updatedCount} panneau(x) mis à jour → ${res.targetStatus}.`,
        ),
      );
      await loadList();
      if (selectedSiteId && ids.includes(selectedSiteId)) {
        await loadDetail(selectedSiteId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Bulk update failed.', 'Échec groupé.'));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (cityFilter !== 'all') qs.set('city', cityFilter);
      if (formatFilter !== 'all') qs.set('format', formatFilter);
      if (partnerFilter !== 'all') qs.set('organizationId', partnerFilter);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      await downloadAdminCsv(
        `/api/platform-admin/billboards/export.csv${suffix}`,
        'abonten_global_billboards.csv',
      );
      setToast(t('Exported filtered billboards CSV.', 'Export CSV des panneaux téléchargé.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Export failed.', 'Échec de l’export.'));
    } finally {
      setExportingCsv(false);
    }
  };

  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const statusTabs: Array<{ id: string; label: string; count: number; cls: string }> = [
    {
      id: 'all',
      label: t('All', 'Tous'),
      count: listData?.statusCounts.all ?? 0,
      cls: 'border-primary/40 bg-primary/15 text-foreground',
    },
    {
      id: 'listed',
      label: t('Listed', 'Publiés'),
      count: listData?.statusCounts.listed ?? 0,
      cls: 'border-success/40 bg-success/15 text-success',
    },
    {
      id: 'pending_review',
      label: t('Pending', 'En validation'),
      count: listData?.statusCounts.pending_review ?? 0,
      cls: 'border-warning/40 bg-warning/15 text-warning',
    },
    {
      id: 'draft',
      label: t('Draft', 'Brouillons'),
      count: listData?.statusCounts.draft ?? 0,
      cls: 'border-border bg-surface text-muted',
    },
    {
      id: 'suspended',
      label: t('Suspended', 'Suspendus'),
      count: listData?.statusCounts.suspended ?? 0,
      cls: 'border-error/40 bg-error/15 text-error',
    },
    {
      id: 'rejected',
      label: t('Rejected', 'Rejetés'),
      count: listData?.statusCounts.rejected ?? 0,
      cls: 'border-error/40 bg-error/15 text-error',
    },
  ];

  const totalPages = Math.max(1, Math.ceil((listData?.total ?? 0) / (listData?.limit ?? 20)));
  const pendingCount = listData?.statusCounts.pending_review ?? 0;

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-7 sm:px-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-muted">
            <Landmark className="h-4 w-4 text-primary" />
            <span>OMG WeCA</span>
            <span>·</span>
            <span>{t('Global Inventory Control', 'Contrôle inventaire global')}</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Global Billboards Inventory', 'Inventaire global des panneaux')}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            {t(
              'Inspect, filter, moderate, edit, and manage every billboard across all WeCA media partners.',
              'Inspectez, filtrez, modérez et gérez chaque panneau de toutes les régies WeCA.',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:flex-nowrap">
          <button
            type="button"
            disabled={exportingCsv}
            onClick={() => void handleExportCsv()}
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2 disabled:opacity-50"
          >
            {exportingCsv ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4 text-success" />
            )}
            {t('Export CSV', 'Exporter CSV')}
          </button>
          <Link
            href="/admin/review"
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
          >
            <ShieldAlert className="h-4 w-4" />
            {t(`Review Queue (${pendingCount})`, `Validation (${pendingCount})`)}
          </Link>
        </div>
      </div>

      {/* Status Filter Pills Strip */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 p-2.5">
        {statusTabs.map((tab) => {
          const active = statusFilter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setStatusFilter(tab.id);
                setPage(1);
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-bold leading-tight transition ${
                active
                  ? tab.cls
                  : 'border-border bg-surface text-muted hover:border-primary/40 hover:text-foreground'
              }`}
            >
              <span>{tab.label}</span>
              <span className="tabular-nums opacity-85">({tab.count})</span>
            </button>
          );
        })}
      </div>

      {/* Search + Facets + Bulk Actions Bar */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-border bg-surface p-3">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={t(
              'Search site code, name, street, permit or partner…',
              'Rechercher code, nom, rue, permis ou régie…',
            )}
            className="h-10 w-full rounded-lg border border-border bg-surface-2 pl-9 pr-3 text-sm text-foreground outline-none focus:border-primary"
          />
        </div>

        <select
          aria-label={t('Filter by city', 'Filtrer par ville')}
          value={cityFilter}
          onChange={(e) => {
            setCityFilter(e.target.value);
            setPage(1);
          }}
          className="h-10 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary"
        >
          <option value="all">{t('City: All Markets', 'Ville : Tous marchés')}</option>
          {(listData?.filterOptions.cities ?? []).map((city) => (
            <option key={city} value={city}>
              {city}
            </option>
          ))}
        </select>

        <select
          aria-label={t('Filter by format', 'Filtrer par format')}
          value={formatFilter}
          onChange={(e) => {
            setFormatFilter(e.target.value);
            setPage(1);
          }}
          className="h-10 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary"
        >
          <option value="all">{t('Format: All', 'Format : Tous')}</option>
          {(listData?.filterOptions.formats ?? []).map((fmt) => (
            <option key={fmt} value={fmt}>
              {formatLabel(fmt)}
            </option>
          ))}
        </select>

        <select
          aria-label={t('Filter by partner', 'Filtrer par régie')}
          value={partnerFilter}
          onChange={(e) => {
            setPartnerFilter(e.target.value);
            setPage(1);
          }}
          className="h-10 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary"
        >
          <option value="all">{t('Partner: All Partners', 'Régie : Toutes')}</option>
          {(listData?.filterOptions.partners ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>

        {(statusFilter !== 'all' ||
          cityFilter !== 'all' ||
          formatFilter !== 'all' ||
          partnerFilter !== 'all' ||
          searchInput.trim()) && (
          <button
            type="button"
            onClick={() => {
              setStatusFilter('all');
              setCityFilter('all');
              setFormatFilter('all');
              setPartnerFilter('all');
              setSearchInput('');
              setSearchQuery('');
              setPage(1);
            }}
            className="inline-flex h-10 items-center gap-1 rounded-lg border border-border px-3 text-xs font-semibold text-muted hover:text-foreground"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('Reset', 'Réinitialiser')}
          </button>
        )}

        {checkedIds.size > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-primary">
              {checkedIds.size} {t('selected', 'sélectionné(s)')}
            </span>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkAction('approve_list')}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-success/50 bg-success/15 px-3 text-xs font-bold text-success hover:bg-success/25 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t('Approve & List', 'Approuver')}
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleBulkAction('suspend')}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-error/50 bg-error/15 px-3 text-xs font-bold text-error hover:bg-error/25 disabled:opacity-50"
            >
              <Ban className="h-3.5 w-3.5" />
              {t('Suspend', 'Suspendre')}
            </button>
          </div>
        )}
      </div>

      {/* Feedback */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-sm text-error"
        >
          <span className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError('')} aria-label={t('Dismiss', 'Fermer')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {toast && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast('')} aria-label={t('Dismiss', 'Fermer')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Main 12-Col Split: Left 7 cols Table + Right 5 cols Interactive Inspector */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Table */}
        <div className="space-y-4 rounded-xl border border-border bg-surface p-4 lg:col-span-7">
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <span className="font-bold uppercase tracking-wider">
              {t(
                `Showing ${listData?.items.length ?? 0} of ${listData?.total ?? 0} billboards`,
                `${listData?.items.length ?? 0} sur ${listData?.total ?? 0} panneaux`,
              )}
            </span>
            <button
              type="button"
              onClick={() => void loadList()}
              className="inline-flex items-center gap-1 font-semibold text-muted hover:text-foreground"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingList ? 'animate-spin' : ''}`} />
              {t('Refresh', 'Actualiser')}
            </button>
          </div>

          {loadingList && !listData ? (
            <div className="space-y-2.5">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-16 animate-pulse rounded-lg bg-surface-2" />
              ))}
            </div>
          ) : !listData?.items.length ? (
            <div className="rounded-xl border border-dashed border-border bg-surface-2 p-10 text-center text-sm text-muted">
              {t('No billboards match the current filters.', 'Aucun panneau ne correspond à ces filtres.')}
            </div>
          ) : (
            <div className="space-y-2">
              {listData.items.map((item: AdminBillboardListItem) => {
                const selected = item.id === selectedSiteId;
                const pill = siteStatusPill(item.status, fr);
                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedSiteId(item.id)}
                    className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3.5 transition ${
                      selected
                        ? 'border-primary bg-surface-2 ring-1 ring-primary/30'
                        : 'border-border bg-surface-2/60 hover:border-primary/40 hover:bg-surface-2'
                    }`}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.code}`}
                      checked={checkedIds.has(item.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleChecked(item.id)}
                      className="h-4 w-4 shrink-0 accent-primary"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-bold text-foreground">
                          {item.code} · {item.name}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-bold leading-tight ${pill.cls}`}
                        >
                          {pill.label}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-xs text-muted">
                        {item.city}, {item.country} · {formatLabel(item.format)} ·{' '}
                        {item.width && item.height
                          ? `${item.width}×${item.height}${item.units ?? 'm'}`
                          : `${item.faceCount} ${t('faces', 'faces')}`}{' '}
                        · {item.partnerOrgName}
                      </p>
                    </div>
                    <div className="hidden shrink-0 text-right sm:block">
                      <p className="whitespace-nowrap text-xs font-bold tabular-nums text-foreground">
                        {item.sampleRateMonthly
                          ? formatMoney(item.sampleRateMonthly, item.sampleCurrency, locale)
                          : `${item.bookableFaceCount} ${t('faces', 'faces')}`}
                      </p>
                      <p className="mt-0.5 whitespace-nowrap text-[11px] text-muted">
                        {item.activeBookingCount > 0
                          ? `${item.activeBookingCount} ${t('booking', 'résa')}`
                          : t('Idle', 'Libre')}
                        {item.openIssueCount > 0 ? ` · ${item.openIssueCount} ${t('issue', 'inc.')}` : ''}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-border pt-3 text-xs">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface-2 px-3 font-semibold text-foreground disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                {t('Previous', 'Précédent')}
              </button>
              <span className="font-semibold tabular-nums text-muted">
                {t(`Page ${page} of ${totalPages}`, `Page ${page} sur ${totalPages}`)}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-surface-2 px-3 font-semibold text-foreground disabled:opacity-40"
              >
                {t('Next', 'Suivant')}
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Right Interactive Inspector & Management Panel */}
        <aside className="rounded-xl border border-border bg-surface p-5 lg:col-span-5">
          {loadingDetail && !detail ? (
            <div className="flex h-64 items-center justify-center text-sm text-muted">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              {t('Loading billboard details…', 'Chargement des détails…')}
            </div>
          ) : !detail ? (
            <div className="flex h-64 flex-col items-center justify-center text-center text-sm text-muted">
              <Landmark className="mb-2 h-6 w-6 opacity-50" />
              {t('Select any billboard on the left to inspect or manage it.', 'Sélectionnez un panneau pour le gérer.')}
            </div>
          ) : (
            <div className="space-y-5">
              {/* Top Inspector Summary */}
              <div className="space-y-2 border-b border-border pb-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(() => {
                      const p = siteStatusPill(detail.status, fr);
                      return (
                        <span
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold leading-tight ${p.cls}`}
                        >
                          {p.label}
                        </span>
                      );
                    })()}
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-xs font-bold leading-tight text-info">
                      {formatLabel(detail.format)}
                    </span>
                  </div>
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${detail.latitude}&mlon=${detail.longitude}#map=16/${detail.latitude}/${detail.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-info hover:underline"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    {detail.latitude.toFixed(4)}, {detail.longitude.toFixed(4)}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <h2 className="text-lg font-extrabold text-foreground">
                  {detail.code} · {detail.name}
                </h2>
                <p className="text-xs text-muted">
                  {detail.partnerOrgName} · {detail.city}, {detail.country}
                  {detail.permitRef ? ` · Permit: ${detail.permitRef}` : ''}
                </p>

                {detail.rejectionReason && (
                  <div className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
                    <strong>{t('Moderation note:', 'Note de modération :')}</strong>{' '}
                    {detail.rejectionReason}
                  </div>
                )}
              </div>

              {/* Faces, Rate Cards & Commercial Activity */}
              <div className="space-y-2.5 rounded-xl border border-border bg-surface-2 p-3.5 text-xs">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t('Specs, Faces & Rate Cards', 'Spécifications, faces & tarifs')}
                </h3>
                {detail.faces.length === 0 ? (
                  <p className="text-muted">{t('No faces registered.', 'Aucune face enregistrée.')}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {detail.faces.map((f) => (
                      <li key={f.id} className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          {t('Face', 'Face')} {f.faceLabel} · {f.width}×{f.height}
                          {f.units} ({f.area}m²)
                          {f.spotLengthSeconds ? ` · ${f.spotLengthSeconds}s spot` : ''}
                        </span>
                        <span
                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-bold leading-tight ${
                            f.bookable
                              ? 'border-success/40 bg-success/15 text-success'
                              : 'border-border bg-surface text-muted'
                          }`}
                        >
                          {f.bookable ? t('Bookable', 'Réservable') : t('Paused', 'Inactif')}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {detail.rateCards.length > 0 && (
                  <div className="border-t border-border pt-2 text-success font-semibold">
                    {t('Rate Card:', 'Tarif :')}{' '}
                    {detail.rateCards[0].perDay
                      ? `${formatMoney(detail.rateCards[0].perDay, detail.rateCards[0].currency, locale)}/day · `
                      : ''}
                    {formatMoney(detail.rateCards[0].perMonth, detail.rateCards[0].currency, locale)}
                    /month
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3 border-t border-border pt-2 text-[11px] text-muted">
                  <span>
                    <strong className="text-foreground">{detail.activeBookingCount}</strong>{' '}
                    {t('active bookings', 'réservations actives')}
                  </span>
                  <span>
                    <strong className="text-foreground">{detail.popCount}</strong>{' '}
                    {t('POP checks', 'contrôles POP')}
                  </span>
                  <span className={detail.openIssueCount > 0 ? 'font-bold text-error' : ''}>
                    <strong>{detail.openIssueCount}</strong> {t('open issues', 'incidents ouverts')}
                  </span>
                </div>
              </div>

              {/* Audited Metadata Edit Form */}
              <form
                onSubmit={(e) => void handleSaveMetadata(e)}
                className="space-y-2.5 rounded-xl border border-border bg-surface-2 p-3.5"
              >
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t('Edit Listing Metadata (Audited)', 'Modifier métadonnées (audité)')}
                </h3>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder={t('Billboard name', 'Nom du panneau')}
                  aria-label={t('Billboard name', 'Nom du panneau')}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground outline-none focus:border-primary"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={editCity}
                    onChange={(e) => setEditCity(e.target.value)}
                    placeholder={t('City', 'Ville')}
                    aria-label={t('City', 'Ville')}
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-primary"
                  />
                  <input
                    type="text"
                    value={editPermitRef}
                    onChange={(e) => setEditPermitRef(e.target.value)}
                    placeholder={t('Permit Ref (e.g. LASAA-002)', 'Réf. permis')}
                    aria-label={t('Permit reference', 'Référence permis')}
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={editAddress}
                    onChange={(e) => setEditAddress(e.target.value)}
                    placeholder={t('Street / Address', 'Adresse')}
                    aria-label={t('Street address', 'Adresse')}
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-primary"
                  />
                  <input
                    type="text"
                    value={editIlluminationHours}
                    onChange={(e) => setEditIlluminationHours(e.target.value)}
                    placeholder={t('Illumination (18:00-06:00)', 'Éclairage')}
                    aria-label={t('Illumination hours', 'Heures d’éclairage')}
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingMeta}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-bold text-foreground transition hover:border-primary/60 disabled:opacity-50"
                >
                  {savingMeta ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5 text-primary" />
                  )}
                  {t('Save Metadata Changes', 'Enregistrer les modifications')}
                </button>
              </form>

              {/* Direct Lifecycle & Moderation Actions */}
              <div className="space-y-2.5">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t('Lifecycle & Moderation Actions', 'Actions de modération & cycle de vie')}
                </h3>
                <input
                  type="text"
                  value={modReason}
                  onChange={(e) => setModReason(e.target.value)}
                  placeholder={t(
                    'Moderation note / reason (required for Suspend or Reject)…',
                    'Motif de modération (requis pour Suspendre ou Rejeter)…',
                  )}
                  aria-label={t('Moderation reason', 'Motif de modération')}
                  className="h-9 w-full rounded-lg border border-border bg-surface-2 px-3 text-xs text-foreground outline-none focus:border-primary"
                />
                <div className="grid grid-cols-2 gap-2">
                  {detail.status !== 'listed' ? (
                    <button
                      type="button"
                      disabled={moderating !== null}
                      onClick={() =>
                        void handleModerate(
                          detail.status === 'suspended' ? 'reinstate' : 'approve_list',
                        )
                      }
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-success/50 bg-success/15 px-3 text-xs font-bold text-success transition hover:bg-success/25 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {detail.status === 'suspended'
                        ? t('Reinstate Listing', 'Réactiver')
                        : t('Approve & List', 'Approuver & Publier')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={moderating !== null}
                      onClick={() => void handleModerate('suspend')}
                      className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-warning/50 bg-warning/15 px-3 text-xs font-bold text-warning transition hover:bg-warning/25 disabled:opacity-50"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      {t('Suspend Listing', 'Suspendre')}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={moderating !== null}
                    onClick={() => void handleModerate('reject')}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-error/50 bg-error/15 px-3 text-xs font-bold text-error transition hover:bg-error/25 disabled:opacity-50"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    {t('Send Back / Reject', 'Rejeter')}
                  </button>

                  {detail.status !== 'decommissioned' && (
                    <button
                      type="button"
                      disabled={moderating !== null}
                      onClick={() => void handleModerate('decommission')}
                      className="col-span-2 inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-muted transition hover:border-error/40 hover:text-error disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('Decommission Site', 'Retirer définitivement')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
