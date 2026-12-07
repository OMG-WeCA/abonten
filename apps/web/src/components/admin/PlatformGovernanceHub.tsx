'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Coins,
  Download,
  FileSearch,
  Globe2,
  Handshake,
  Loader2,
  Mic,
  MicOff,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  PlatformAiUsageSummaryResponse,
  PlatformAuditLogItem,
  PlatformAuditLogListResponse,
  PlatformMarketsAndFxResponse,
  PlatformNegotiatedRatesResponse,
  PlatformOrganizationItem,
} from '@abonten/contracts/platform-admin';
import {
  createPlatformMarket,
  downloadAdminCsv,
  getPlatformAiUsage,
  getPlatformMarketsAndFx,
  listPlatformAuditLogs,
  listPlatformNegotiatedRates,
  listPlatformOrganizations,
  updatePlatformOrganizationAiVoice,
  updatePlatformOrganizationStatus,
} from '../../lib/platform-admin-api';
import { useLocale } from '../LocaleProvider';
import { NegotiatedRatesAdminPanel } from './NegotiatedRatesAdminPanel';

function orgTypeLabel(type: string, fr: boolean): string {
  if (type === 'media_partner') return fr ? 'Régie' : 'Media Partner';
  if (type === 'agency') return fr ? 'Agence' : 'Agency';
  if (type === 'brand') return fr ? 'Annonceur' : 'Brand Client';
  if (type === 'platform') return fr ? 'Plateforme' : 'Platform';
  return type;
}

export function PlatformGovernanceHub() {
  const searchParams = useSearchParams();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const initialTab = searchParams.get('tab');
  const [tab, setTab] = useState<'orgs' | 'rates' | 'ai' | 'audit' | 'markets'>(
    initialTab === 'rates'
      ? 'rates'
      : initialTab === 'audit'
        ? 'audit'
        : initialTab === 'markets'
          ? 'markets'
          : initialTab === 'ai'
            ? 'ai'
            : 'orgs',
  );

  const [orgs, setOrgs] = useState<PlatformOrganizationItem[]>([]);
  const [negotiatedRates, setNegotiatedRates] = useState<PlatformNegotiatedRatesResponse | null>(
    null,
  );
  const [aiUsage, setAiUsage] = useState<PlatformAiUsageSummaryResponse | null>(null);
  const [aiWindowDays, setAiWindowDays] = useState<7 | 30 | 90>(30);
  const [voiceDrafts, setVoiceDrafts] = useState<
    Record<string, { enabled: boolean; maxMinutes: number }>
  >({});
  const [busyVoiceOrgId, setBusyVoiceOrgId] = useState<string | null>(null);
  const [auditData, setAuditData] = useState<PlatformAuditLogListResponse | null>(null);
  const [marketsFx, setMarketsFx] = useState<PlatformMarketsAndFxResponse | null>(null);
  const [selectedAudit, setSelectedAudit] = useState<PlatformAuditLogItem | null>(null);

  const [auditSearch, setAuditSearch] = useState('');
  const [auditAction, setAuditAction] = useState('all');
  const [auditPage, setAuditPage] = useState(1);

  const [newMarketName, setNewMarketName] = useState('');
  const [newMarketCountry, setNewMarketCountry] = useState('Nigeria');
  const [addingMarket, setAddingMarket] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busyOrgId, setBusyOrgId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [orgsRes, ratesRes, aiRes, auditRes, marketsRes] = await Promise.all([
        listPlatformOrganizations(),
        listPlatformNegotiatedRates(),
        getPlatformAiUsage(aiWindowDays),
        listPlatformAuditLogs({
          search: auditSearch,
          action: auditAction,
          page: auditPage,
          limit: 25,
        }),
        getPlatformMarketsAndFx(),
      ]);
      setOrgs(orgsRes);
      setNegotiatedRates(ratesRes);
      setVoiceDrafts(
        Object.fromEntries(
          orgsRes.map((o) => [
            o.id,
            {
              enabled: Boolean(o.liveVoiceEnabled),
              maxMinutes: Number(o.liveVoiceMaxSessionMinutes ?? 15),
            },
          ]),
        ),
      );
      setAiUsage(aiRes);
      setAuditData(auditRes);
      setMarketsFx(marketsRes);
      setSelectedAudit((prev) => {
        if (prev && auditRes.items.some((i) => i.id === prev.id)) return prev;
        return auditRes.items[0] ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load governance data.', 'Impossible de charger la gouvernance.'),
      );
    } finally {
      setLoading(false);
    }
  }, [auditSearch, auditAction, auditPage, aiWindowDays, fr]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveOrgVoice = async (org: PlatformOrganizationItem) => {
    const draft = voiceDrafts[org.id] ?? {
      enabled: org.liveVoiceEnabled,
      maxMinutes: org.liveVoiceMaxSessionMinutes,
    };
    const minutes = Math.min(60, Math.max(1, Math.round(Number(draft.maxMinutes) || 15)));
    setBusyVoiceOrgId(org.id);
    setError('');
    setToast('');
    try {
      await updatePlatformOrganizationAiVoice(org.id, {
        liveVoiceEnabled: draft.enabled,
        liveVoiceMaxSessionMinutes: minutes,
        reason: draft.enabled
          ? `Enabled Live Voice Co-Plan (${minutes} min max session)`
          : 'Disabled Live Voice Co-Plan',
      });
      setToast(
        draft.enabled
          ? t(
              `Live Voice enabled for ${org.name} (max ${minutes} min/session, audit logged).`,
              `Vocal en direct activé pour ${org.name} (max ${minutes} min/session, journalisé).`,
            )
          : t(
              `Live Voice disabled for ${org.name} (audit logged).`,
              `Vocal en direct désactivé pour ${org.name} (journalisé).`,
            ),
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Voice settings update failed.', 'Échec.'));
    } finally {
      setBusyVoiceOrgId(null);
    }
  };

  const handleToggleOrgStatus = async (org: PlatformOrganizationItem) => {
    const nextStatus = org.status === 'active' ? 'suspended' : 'active';
    setBusyOrgId(org.id);
    setError('');
    setToast('');
    try {
      await updatePlatformOrganizationStatus(
        org.id,
        nextStatus,
        nextStatus === 'suspended' ? 'Suspended via OMG WeCA Governance Console' : 'Reinstated',
      );
      setToast(
        t(
          `Updated ${org.name} → ${nextStatus} (audit logged).`,
          `${org.name} mis à jour → ${nextStatus} (journalisé).`,
        ),
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Status update failed.', 'Échec.'));
    } finally {
      setBusyOrgId(null);
    }
  };

  const handleAddMarket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newMarketName.trim().length < 2) return;
    setAddingMarket(true);
    setError('');
    setToast('');
    try {
      const created = await createPlatformMarket({
        name: newMarketName.trim(),
        country: newMarketCountry.trim(),
      });
      setNewMarketName('');
      setToast(
        t(
          `Added WeCA market "${created.name}" (${created.country}).`,
          `Marché WeCA « ${created.name} » ajouté.`,
        ),
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Could not add market.', 'Échec.'));
    } finally {
      setAddingMarket(false);
    }
  };

  const handleExportAuditCsv = async () => {
    setError('');
    try {
      const qs = new URLSearchParams();
      if (auditSearch.trim()) qs.set('search', auditSearch.trim());
      if (auditAction !== 'all') qs.set('action', auditAction);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      await downloadAdminCsv(
        `/api/platform-admin/audit-logs/export.csv${suffix}`,
        'abonten_audit_logs.csv',
      );
      setToast(t('Audit log CSV exported.', 'Journal d’audit CSV téléchargé.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Export failed.', 'Échec.'));
    }
  };

  const fxEntries = Object.entries(marketsFx?.fxSnapshot.rates ?? {}).filter(([k]) =>
    ['NGN', 'GHS', 'XAF', 'XOF', 'EUR'].includes(k),
  );

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-muted">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <span>OMG WeCA</span>
            <span>·</span>
            <span>{t('SPEC 5.8 Governance', 'Gouvernance SPEC 5.8')}</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Platform Governance & Audit Trail', 'Gouvernance et journal d’audit')}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            {t(
              'Manage tenant organizations, inspect append-only audit logs, and oversee WeCA markets & live FX reference rates.',
              'Gérez les organisations, explorez les journaux d’audit immuables et pilotez les marchés et taux FX.',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:flex-nowrap">
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {t('Refresh', 'Actualiser')}
          </button>
          <button
            type="button"
            onClick={() => void handleExportAuditCsv()}
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
          >
            <Download className="h-4 w-4" />
            {t('Export Audit CSV', 'Exporter audit CSV')}
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 p-2">
        {(
          [
            {
              id: 'orgs' as const,
              icon: Building2,
              label: t(`Organizations (${orgs.length})`, `Organisations (${orgs.length})`),
            },
            {
              id: 'rates' as const,
              icon: Handshake,
              label: t(
                `Negotiated Rates (${negotiatedRates?.summary.total ?? 0})`,
                `Tarifs négociés (${negotiatedRates?.summary.total ?? 0})`,
              ),
            },
            {
              id: 'ai' as const,
              icon: Coins,
              label: t(
                `AI Controls & Tokens ($${(aiUsage?.totals.estimatedCostUsd ?? 0).toFixed(2)})`,
                `IA & Jetons ($${(aiUsage?.totals.estimatedCostUsd ?? 0).toFixed(2)})`,
              ),
            },
            {
              id: 'audit' as const,
              icon: FileSearch,
              label: t(
                `Append-Only Audit Log (${auditData?.total ?? 0})`,
                `Journal d’audit (${auditData?.total ?? 0})`,
              ),
            },
            {
              id: 'markets' as const,
              icon: Globe2,
              label: t(
                `Markets & Live FX (${marketsFx?.markets.length ?? 0})`,
                `Marchés & FX (${marketsFx?.markets.length ?? 0})`,
              ),
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                active
                  ? 'border border-primary/40 bg-primary/15 text-foreground'
                  : 'text-muted hover:bg-surface hover:text-foreground'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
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

      {/* TAB: NEGOTIATED RATES */}
      {tab === 'rates' && (
        <NegotiatedRatesAdminPanel
          data={negotiatedRates}
          onChanged={loadAll}
          onError={setError}
          onToast={setToast}
        />
      )}

      {/* TAB 1: ORGANIZATIONS + LIVE FX PREVIEW + AUDIT DIFF SIDEBAR */}
      {tab === 'orgs' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-8">
            <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
              <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Tenant Organizations & Lifecycle Status', 'Organisations & statut du cycle de vie')}
              </h2>
              <div className="space-y-2.5">
                {orgs.map((o) => {
                  const isPlatform = o.type === 'platform';
                  const isActive = o.status === 'active';
                  const vDraft = voiceDrafts[o.id] ?? {
                    enabled: o.liveVoiceEnabled,
                    maxMinutes: o.liveVoiceMaxSessionMinutes,
                  };
                  const voiceDirty =
                    vDraft.enabled !== o.liveVoiceEnabled ||
                    Number(vDraft.maxMinutes) !== Number(o.liveVoiceMaxSessionMinutes);
                  return (
                    <div
                      key={o.id}
                      className="space-y-3 rounded-xl border border-border bg-surface-2 p-4"
                      data-testid={`gov-org-${o.id}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-extrabold text-foreground">{o.name}</span>
                            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-info">
                              {orgTypeLabel(o.type, fr)}
                            </span>
                          </div>
                          <p className="text-xs text-muted">
                            {o.country ?? 'WeCA'} · {o.defaultCurrency ?? 'NGN'} · {o.memberCount}{' '}
                            {t('members', 'membres')}
                            {o.type === 'media_partner'
                              ? ` · ${o.listedSiteCount}/${o.siteCount} ${t('sites listed', 'sites publiés')}`
                              : o.campaignCount > 0
                                ? ` · ${o.campaignCount} ${t('campaigns', 'campagnes')}`
                                : ''}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2.5">
                          <span
                            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-bold leading-tight ${
                              isPlatform
                                ? 'border-info/40 bg-info/15 text-info'
                                : isActive
                                  ? 'border-success/40 bg-success/15 text-success'
                                  : 'border-error/40 bg-error/15 text-error'
                            }`}
                          >
                            {isPlatform
                              ? t('Protected', 'Protégé')
                              : isActive
                                ? t('Active', 'Actif')
                                : t('Suspended', 'Suspendu')}
                          </span>
                          {!isPlatform && (
                            <button
                              type="button"
                              disabled={busyOrgId === o.id}
                              onClick={() => void handleToggleOrgStatus(o)}
                              className={`inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border px-3 text-xs font-bold transition disabled:opacity-50 ${
                                isActive
                                  ? 'border-warning/50 bg-warning/15 text-warning hover:bg-warning/25'
                                  : 'border-success/50 bg-success/15 text-success hover:bg-success/25'
                              }`}
                            >
                              {busyOrgId === o.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : isActive ? (
                                t('Suspend', 'Suspendre')
                              ) : (
                                t('Activate', 'Réactiver')
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Per-account Live Voice Co-Plan toggle & session duration */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border/60 pt-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={vDraft.enabled}
                            data-testid={`gov-voice-toggle-${o.id}`}
                            onClick={() =>
                              setVoiceDrafts((prev) => ({
                                ...prev,
                                [o.id]: { ...vDraft, enabled: !vDraft.enabled },
                              }))
                            }
                            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-bold transition ${
                              vDraft.enabled
                                ? 'border-success/50 bg-success/15 text-success'
                                : 'border-border bg-surface text-muted'
                            }`}
                          >
                            {vDraft.enabled ? (
                              <Mic className="h-3 w-3" />
                            ) : (
                              <MicOff className="h-3 w-3" />
                            )}
                            {vDraft.enabled
                              ? t('Live Voice: ON', 'Vocal live : ACTIVÉ')
                              : t('Live Voice: OFF (Hidden)', 'Vocal live : DÉSACTIVÉ')}
                          </button>

                          <label className="inline-flex items-center gap-1.5 text-xs text-muted">
                            <span>{t('Session cap:', 'Durée max :')}</span>
                            <input
                              type="number"
                              min={1}
                              max={60}
                              value={vDraft.maxMinutes}
                              data-testid={`gov-voice-minutes-${o.id}`}
                              onChange={(e) =>
                                setVoiceDrafts((prev) => ({
                                  ...prev,
                                  [o.id]: {
                                    ...vDraft,
                                    maxMinutes: Math.max(1, Math.min(60, Number(e.target.value) || 1)),
                                  },
                                }))
                              }
                              className="h-7 w-16 rounded-md border border-border bg-background px-2 text-center text-xs font-bold tabular-nums text-foreground outline-none focus:border-primary"
                            />
                            <span>{t('min', 'min')}</span>
                          </label>
                        </div>

                        <button
                          type="button"
                          disabled={busyVoiceOrgId === o.id || !voiceDirty}
                          data-testid={`gov-voice-save-${o.id}`}
                          onClick={() => void handleSaveOrgVoice(o)}
                          className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-3 text-[11px] font-bold text-white transition hover:bg-primary-hover disabled:opacity-40"
                        >
                          {busyVoiceOrgId === o.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            t('Save Voice Policy', 'Enregistrer')
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Live FX Preview Card */}
            <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                  {t('Live WeCA FX Reference Rates (vs USD)', 'Taux de change de référence WeCA (vs USD)')}
                </h2>
                <span className="text-[11px] text-muted">
                  {marketsFx?.fxSnapshot.source ?? 'FX snapshot'}
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {fxEntries.map(([cur, rate]) => (
                  <div
                    key={cur}
                    className="rounded-xl border border-border bg-surface-2 p-3.5"
                  >
                    <p className="text-xs font-extrabold text-primary">{cur}</p>
                    <p className="mt-1 text-lg font-extrabold tabular-nums text-foreground">
                      {Number(rate).toLocaleString(fr ? 'fr-FR' : 'en-US', {
                        maximumFractionDigits: 2,
                      })}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted">per 1 USD</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Right Audit Snapshot Sidebar */}
          <aside className="space-y-3 rounded-xl border border-border bg-surface p-5 lg:col-span-4">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Latest Governance & Moderation Events', 'Derniers événements d’audit')}
            </h2>
            <div className="space-y-2.5">
              {(auditData?.items ?? []).slice(0, 6).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedAudit(item);
                    setTab('audit');
                  }}
                  className="block w-full rounded-xl border border-border bg-surface-2 p-3 text-left transition hover:border-primary/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2 py-0.5 text-[10px] font-bold leading-tight text-info">
                      {item.action}
                    </span>
                    <span className="text-[10px] tabular-nums text-muted">
                      {item.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <p className="mt-1.5 truncate text-xs font-bold text-foreground">
                    {item.entityType} {item.entityId ? `· ${item.entityId.slice(0, 8)}` : ''}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-muted">
                    {item.actorName ?? item.actorEmail ?? 'System'}
                    {item.actorOrgName ? ` · ${item.actorOrgName}` : ''}
                  </p>
                </button>
              ))}
            </div>
          </aside>
        </div>
      )}

      {/* TAB 2: APPEND-ONLY AUDIT LOG EXPLORER + JSON DIFF */}
      {tab === 'audit' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-border bg-surface p-5 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <input
                  type="search"
                  value={auditSearch}
                  onChange={(e) => {
                    setAuditSearch(e.target.value);
                    setAuditPage(1);
                  }}
                  placeholder={t('Search actor, entity, action…', 'Rechercher acteur, entité…')}
                  className="h-9 w-full rounded-lg border border-border bg-surface-2 pl-9 pr-3 text-xs text-foreground outline-none focus:border-primary"
                />
              </div>
              <select
                aria-label={t('Filter by action', 'Filtrer par action')}
                value={auditAction}
                onChange={(e) => {
                  setAuditAction(e.target.value);
                  setAuditPage(1);
                }}
                className="h-9 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-foreground outline-none focus:border-primary"
              >
                <option value="all">{t('Action: All', 'Action : Toutes')}</option>
                {(auditData?.availableActions ?? []).map((act) => (
                  <option key={act} value={act}>
                    {act}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              {(auditData?.items ?? []).map((item) => {
                const active = selectedAudit?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedAudit(item)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition ${
                      active
                        ? 'border-primary bg-surface-2 ring-1 ring-primary/30'
                        : 'border-border bg-surface-2/60 hover:border-primary/40'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-info">
                          {item.action}
                        </span>
                        <span className="truncate text-xs font-bold text-foreground">
                          {item.entityType}
                          {item.entityId ? ` · ${item.entityId.slice(0, 8)}` : ''}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-[11px] text-muted">
                        {item.actorName ?? item.actorEmail ?? 'System'}
                        {item.actorOrgName ? ` (${item.actorOrgName})` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-muted">
                      {item.createdAt.slice(0, 16).replace('T', ' ')} UTC
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right JSON Diff Inspector */}
          <aside className="space-y-4 rounded-xl border border-border bg-surface p-5 lg:col-span-5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Audit Entry & JSON Diff Inspector', 'Détail & diff JSON de l’événement')}
            </h2>
            {!selectedAudit ? (
              <p className="text-xs text-muted">
                {t('Select an audit entry on the left to inspect its diff.', 'Sélectionnez une entrée.')}
              </p>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="rounded-xl border border-border bg-surface-2 p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-primary/40 bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-primary">
                      {selectedAudit.action}
                    </span>
                    <span className="tabular-nums text-muted">
                      {selectedAudit.createdAt.slice(0, 19).replace('T', ' ')} UTC
                    </span>
                  </div>
                  <p className="font-bold text-foreground">
                    {t('Entity:', 'Entité :')} {selectedAudit.entityType} ({selectedAudit.entityId ?? '—'})
                  </p>
                  <p className="text-muted">
                    {t('Actor:', 'Acteur :')}{' '}
                    {selectedAudit.actorName ?? selectedAudit.actorEmail ?? 'System'}{' '}
                    {selectedAudit.actorOrgName ? `· ${selectedAudit.actorOrgName}` : ''}
                  </p>
                </div>

                <div>
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-error">
                    {t('Before', 'Avant')}
                  </p>
                  <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-3 text-[11px] text-muted">
                    {selectedAudit.before ? JSON.stringify(selectedAudit.before, null, 2) : 'null'}
                  </pre>
                </div>

                <div>
                  <p className="mb-1 text-[11px] font-bold uppercase tracking-wider text-success">
                    {t('After', 'Après')}
                  </p>
                  <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-3 text-[11px] text-foreground">
                    {selectedAudit.after ? JSON.stringify(selectedAudit.after, null, 2) : 'null'}
                  </pre>
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* TAB 3: MARKETS & LIVE FX REFERENCE RATES */}
      {tab === 'markets' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-3 rounded-xl border border-border bg-surface p-5 lg:col-span-8">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Configured WeCA Markets (PostGIS Reference Data)', 'Marchés WeCA configurés')}
            </h2>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {(marketsFx?.markets ?? []).map((m) => (
                <div
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-2 p-3.5"
                >
                  <div>
                    <p className="text-sm font-bold text-foreground">{m.name}</p>
                    <p className="text-xs text-muted">{m.country}</p>
                  </div>
                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-info">
                    {m.listedSiteCount}/{m.siteCount} {t('sites', 'sites')}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <aside className="space-y-4 rounded-xl border border-border bg-surface p-5 lg:col-span-4">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Add WeCA Market', 'Ajouter un marché WeCA')}
            </h2>
            <form onSubmit={(e) => void handleAddMarket(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-muted">
                  {t('Market Name', 'Nom du marché')}
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={newMarketName}
                  onChange={(e) => setNewMarketName(e.target.value)}
                  placeholder="e.g. Kano Metro, Dakar Central"
                  className="mt-1 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-muted">
                  {t('Country', 'Pays')}
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={newMarketCountry}
                  onChange={(e) => setNewMarketCountry(e.target.value)}
                  placeholder="Nigeria, Ghana, Senegal…"
                  className="mt-1 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>
              <button
                type="submit"
                disabled={addingMarket}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover disabled:opacity-50"
              >
                {addingMarket ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" />
                )}
                {t('Register Market', 'Ajouter le marché')}
              </button>
            </form>
          </aside>
        </div>
      )}

      {/* TAB 4: AI CONTROLS & TOKEN ACCOUNTING */}
      {tab === 'ai' && (
        <div className="space-y-6" data-testid="gov-ai-usage-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold text-foreground">
                {t('Platform AI Token Accounting & Estimated Spend', 'Comptabilité des jetons IA et coût estimé')}
              </h2>
              <p className="text-xs text-muted">
                {t(
                  'Content-free token ledger across Brief Planner, Text Assistant, and Live Voice Co-Plan.',
                  'Registre de jetons sans contenu pour le Planificateur, l’Assistant texte et Co-Plan vocal.',
                )}
              </p>
            </div>
            <div className="flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 p-1">
              {([7, 30, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setAiWindowDays(d)}
                  className={`rounded-md px-3 py-1 text-xs font-bold transition ${
                    aiWindowDays === d
                      ? 'bg-primary text-white'
                      : 'text-muted hover:text-foreground'
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-border bg-surface p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Estimated AI Cost', 'Coût IA estimé')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                ${(aiUsage?.totals.estimatedCostUsd ?? 0).toFixed(4)}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {t(`Last ${aiWindowDays} days (USD)`, `${aiWindowDays} derniers jours (USD)`)}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Total Tokens', 'Jetons totaux')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {(aiUsage?.totals.totalTokens ?? 0).toLocaleString()}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {(aiUsage?.totals.eventCount ?? 0).toLocaleString()} {t('AI turns recorded', 'appels IA')}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Audio Tokens (In / Out)', 'Jetons audio (E / S)')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {(aiUsage?.totals.inputAudioTokens ?? 0).toLocaleString()} /{' '}
                {(aiUsage?.totals.outputAudioTokens ?? 0).toLocaleString()}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {aiUsage?.totals.voiceSessionCount ?? 0} {t('live voice sessions', 'sessions vocales')}
              </p>
            </div>
            <div className="rounded-xl border border-border bg-surface p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Text Tokens (In / Out)', 'Jetons texte (E / S)')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {(aiUsage?.totals.inputTextTokens ?? 0).toLocaleString()} /{' '}
                {(aiUsage?.totals.outputTextTokens ?? 0).toLocaleString()}
              </p>
              <p className="mt-0.5 text-xs text-muted">
                {(aiUsage?.totals.cachedInputTextTokens ?? 0).toLocaleString()} {t('cached', 'en cache')}
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <section className="space-y-3 rounded-xl border border-border bg-surface p-5 lg:col-span-5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Usage by AI Feature', 'Utilisation par fonctionnalité IA')}
              </h3>
              {(aiUsage?.byFeature.length ?? 0) === 0 ? (
                <p className="text-xs text-muted">
                  {t('No AI token events recorded in this window yet.', 'Aucun jeton IA enregistré sur cette période.')}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {aiUsage!.byFeature.map((f) => (
                    <div
                      key={f.feature}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-3.5"
                    >
                      <div>
                        <p className="text-sm font-extrabold text-foreground">
                          {f.feature === 'live_voice'
                            ? t('Live Voice Co-Plan', 'Co-Plan vocal live')
                            : f.feature === 'text_assistant'
                              ? t('Text Planning Assistant', 'Assistant de planification')
                              : t('Brief / Plan Optimizer', 'Optimiseur de brief')}
                        </p>
                        <p className="text-xs text-muted">
                          {f.eventCount} {t('turns', 'tours')} · {f.totalTokens.toLocaleString()}{' '}
                          {t('tokens', 'jetons')}
                        </p>
                      </div>
                      <span className="text-sm font-extrabold tabular-nums text-primary">
                        ${f.estimatedCostUsd.toFixed(4)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="space-y-3 rounded-xl border border-border bg-surface p-5 lg:col-span-7">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Per-Account Token Usage & Voice Policy', 'Jetons par compte et politique vocale')}
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border text-[11px] uppercase text-muted">
                      <th className="py-2 pr-3 font-bold">{t('Organization', 'Organisation')}</th>
                      <th className="py-2 pr-3 font-bold">{t('Live Voice', 'Vocal')}</th>
                      <th className="py-2 pr-3 font-bold text-right">{t('Tokens', 'Jetons')}</th>
                      <th className="py-2 font-bold text-right">{t('Est. USD', 'USD est.')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {(aiUsage?.byOrganization ?? []).map((row) => (
                      <tr key={row.organizationId}>
                        <td className="py-2.5 pr-3">
                          <span className="font-bold text-foreground">{row.organizationName}</span>
                          <span className="ml-2 text-[11px] text-muted">
                            ({orgTypeLabel(row.organizationType, fr)})
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                              row.liveVoiceEnabled
                                ? 'border-success/40 bg-success/15 text-success'
                                : 'border-border bg-surface-2 text-muted'
                            }`}
                          >
                            {row.liveVoiceEnabled
                              ? `${t('ON', 'ON')} · ${row.liveVoiceMaxSessionMinutes}m`
                              : t('OFF', 'OFF')}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-right font-semibold tabular-nums text-foreground">
                          {row.totalTokens.toLocaleString()}
                        </td>
                        <td className="py-2.5 text-right font-extrabold tabular-nums text-foreground">
                          ${row.estimatedCostUsd.toFixed(4)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
