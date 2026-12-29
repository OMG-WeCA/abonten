'use client';

import { displayUiText } from '../../lib/display-ui-text';

import {
  Activity,
  BarChart3,
  Briefcase,
  Building2,
  CalendarCheck2,
  Camera,
  ChevronDown,
  CircleUserRound,
  FileSearch,
  Landmark as LandmarkIcon,
  LayoutGrid,
  LogOut,
  Map,
  RefreshCw,
  Settings2,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { getAccountCopy, type AccountLocale } from '../../lib/account-locale';
import { getSitesCopy } from '../../lib/sites-locale';
import { canSeeSitesArea } from '../../lib/sites-access';
import { workspaceAccessState } from '../../lib/account-session-recovery';
import { confirmUnsavedNavigation } from '../../lib/unsaved-navigation';
import { useAuth } from '../auth/AuthProvider';
import { LanguageSwitcher, useLocale } from '../LocaleProvider';
import { useTheme } from '../ThemeProvider';
import { AgencyWorkspaceHeader } from '../agency/AgencyWorkspaceHeader';
import { NotificationBell } from '../notifications/NotificationBell';

export function WorkspaceFrame({
  children,
  current,
}: {
  children: ReactNode;
  current:
    | 'dashboard'
    | 'settings'
    | 'sites'
    | 'review'
    | 'admin_inventory'
    | 'admin_governance'
    | 'admin_invitations'
    | 'campaigns'
    | 'bookings'
    | 'pop'
    | 'monitoring'
    | 'reports'
    | 'notifications';
}) {
  const router = useRouter();
  const {
    activeOrganization,
    avatarUrl,
    capabilities,
    organizations,
    profile,
    ready,
    refreshAccount,
    sessionRecoveryError,
    signOut,
    switchOrganization,
  } = useAuth();
  const { locale } = useLocale();
  const { theme } = useTheme();
  const copy = getAccountCopy(locale);
  const sitesCopy = getSitesCopy(locale);
  // The server only lets media-partner organizations manage billboard sites
  // (assertMediaPartnerOrg) — the nav mirrors that rule, not just capabilities.
  const canSeeSites = canSeeSitesArea({
    capabilities,
    orgType: activeOrganization?.type,
  });
  const canReview = capabilities.includes('PLATFORM_ADMIN');
  const canManageTeam =
    activeOrganization?.type !== 'platform' && capabilities.includes('MEMBERSHIP_MANAGE');
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  const accessState = workspaceAccessState({
    ready,
    hasProfile: Boolean(profile),
    hasActiveOrganization: Boolean(activeOrganization),
    hasOrganizations: organizations.length > 0,
    hasRecoveryError: sessionRecoveryError,
  });

  useEffect(() => {
    if (accessState === 'sign-in') router.replace('/sign-in');
    else if (accessState === 'onboarding') router.replace('/onboarding');
  }, [accessState, router]);

  if (accessState === 'recovery') {
    return (
      <AccountRecovery
        locale={locale}
        onRetry={refreshAccount}
        onSignOut={async () => {
          await signOut();
          router.replace('/sign-in');
        }}
      />
    );
  }
  if (accessState !== 'ready' || !profile || !activeOrganization) {
    return <AccountLoading locale={locale} />;
  }

  const switchTo = async (organizationId: string) => {
    if (organizationId === activeOrganization.organizationId || !confirmUnsavedNavigation()) return;
    setSwitchError('');
    setSwitching(true);
    try {
      await switchOrganization(organizationId);
      router.replace('/dashboard');
    } catch {
      setSwitchError(copy.workspace.switchError);
    } finally {
      setSwitching(false);
    }
  };

  const agencyDashboard =
    activeOrganization.type === 'agency' &&
    (current === 'dashboard' ||
      current === 'campaigns' ||
      current === 'monitoring' ||
      current === 'reports' ||
      current === 'notifications');
  const canSeeReports =
    capabilities.includes('REPORT_VIEW') ||
    capabilities.includes('REPORT_EXPORT') ||
    capabilities.includes('REPORT_MANAGE') ||
    capabilities.includes('PLATFORM_ADMIN') ||
    (activeOrganization.type === 'brand' && capabilities.includes('CAMPAIGN_VIEW')) ||
    (activeOrganization.type === 'media_partner' && capabilities.includes('INVENTORY_VIEW'));
  const canSeePartnerBookings =
    activeOrganization.type === 'media_partner' &&
    (capabilities.includes('BOOKING_VIEW') || capabilities.includes('BOOKING_APPROVE'));
  const canSeePartnerPop =
    activeOrganization.type === 'media_partner' &&
    (capabilities.includes('POP_CAPTURE') || capabilities.includes('POP_VIEW'));
  const canSeeMonitoring =
    (activeOrganization.type === 'brand' &&
      (capabilities.includes('MONITORING_VIEW') || capabilities.includes('CAMPAIGN_VIEW'))) ||
    (activeOrganization.type === 'media_partner' &&
      (capabilities.includes('POP_VIEW') ||
        capabilities.includes('POP_CAPTURE') ||
        capabilities.includes('BOOKING_VIEW'))) ||
    (activeOrganization.type === 'agency' &&
      (capabilities.includes('MONITORING_VIEW') || capabilities.includes('CAMPAIGN_VIEW')));

  return (
    <div className="min-h-screen bg-background text-foreground">
      {agencyDashboard ? (
        <AgencyWorkspaceHeader
          switching={switching}
          onSwitch={switchTo}
          current={
            current === 'campaigns'
              ? 'campaigns'
              : current === 'monitoring'
                ? 'monitoring'
                : current === 'reports'
                  ? 'reports'
                  : current === 'notifications'
                    ? 'notifications'
                    : 'dashboard'
          }
        />
      ) : (
        <header className="sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur-xl">
          <div className="mx-auto flex min-h-16 max-w-7xl flex-wrap items-center gap-2 px-4 py-2 sm:px-6 lg:flex-nowrap">
            <button
              type="button"
              onClick={() => {
                if (confirmUnsavedNavigation()) router.push('/dashboard');
              }}
              className="flex shrink-0 items-center gap-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              aria-label={copy.workspace.dashboard}
            >
              <img
                src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}${
                  theme === 'light'
                    ? '/images/abonten-logo-horizontal.svg'
                    : '/images/abonten-logo-horizontal-dark.svg'
                }`}
                alt="Abonten"
                className="hidden h-7 w-auto sm:block"
              />
              <img
                src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/images/abonten-mark.svg`}
                alt="Abonten"
                className="block h-7 w-7 sm:hidden"
              />
            </button>

            {canReview && activeOrganization.type === 'platform' && organizations.length === 1 ? (
              <div className="order-3 flex min-w-0 shrink-0 basis-full items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-surface px-2.5 py-1 text-xs font-bold text-muted sm:order-none sm:basis-auto">
                <ShieldCheck aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span>{locale === 'fr' ? 'Admin' : 'Platform Admin'}</span>
              </div>
            ) : (
              <label className="relative order-3 min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-auto sm:max-w-xs">
                <span className="sr-only">{copy.workspace.activeOrganization}</span>
                <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <select
                  value={activeOrganization.organizationId}
                  disabled={switching || organizations.length < 2}
                  onChange={(event) => void switchTo(event.target.value)}
                  className="h-10 w-full appearance-none rounded-lg border border-border bg-surface-2 py-2 pl-9 pr-8 text-sm font-semibold text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25 disabled:cursor-default disabled:opacity-100"
                >
                  {organizations.map((organization) => (
                    <option key={organization.organizationId} value={organization.organizationId}>
                      {organization.name}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              </label>
            )}

            <nav
              className="ml-auto flex shrink-0 items-center gap-1 [&>button]:min-h-11 [&>button]:min-w-11"
              aria-label={copy.workspace.navigation}
            >
              <button
                type="button"
                onClick={() => {
                  if (confirmUnsavedNavigation()) router.push('/dashboard');
                }}
                aria-label={copy.workspace.home}
                className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                  current === 'dashboard'
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted hover:bg-surface hover:text-foreground'
                }`}
              >
                <LayoutGrid className="h-4 w-4" />
                <span className="hidden sm:inline">{copy.workspace.home}</span>
              </button>
              {activeOrganization.type === 'agency' &&
                capabilities.includes('MARKETPLACE_VIEW') && (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/planner');
                    }}
                    aria-label={locale === 'fr' ? 'Ouvrir le planificateur' : 'Open planner'}
                    className="flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold text-muted transition hover:bg-surface hover:text-foreground sm:px-3"
                  >
                    <Map className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Planifier' : 'Planner'}
                    </span>
                  </button>
                )}
              {activeOrganization.type === 'agency' &&
                capabilities.includes('CAMPAIGN_VIEW') &&
                capabilities.includes('BOOKING_VIEW') && (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/campaigns');
                    }}
                    aria-label={locale === 'fr' ? 'Campagnes' : 'Campaigns'}
                    className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                      current === 'campaigns'
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    <Briefcase className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Campagnes' : 'Campaigns'}
                    </span>
                  </button>
                )}
              {canSeeSites && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/sites');
                  }}
                  aria-label={sitesCopy.nav.sites}
                  className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                    current === 'sites'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted hover:bg-surface hover:text-foreground'
                  }`}
                >
                  <LandmarkIcon className="h-4 w-4" />
                  <span className="hidden sm:inline">{sitesCopy.nav.sites}</span>
                </button>
              )}
              {canSeePartnerBookings && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/bookings');
                  }}
                  aria-label={locale === 'fr' ? 'Réservations' : 'Bookings'}
                  className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                    current === 'bookings'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted hover:bg-surface hover:text-foreground'
                  }`}
                >
                  <CalendarCheck2 className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {locale === 'fr' ? 'Réservations' : 'Bookings'}
                  </span>
                </button>
              )}
              {canSeePartnerPop && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/pop');
                  }}
                  aria-label={locale === 'fr' ? 'POP terrain' : 'Field POP'}
                  className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                    current === 'pop'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted hover:bg-surface hover:text-foreground'
                  }`}
                >
                  <Camera className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {locale === 'fr' ? 'POP terrain' : 'Field POP'}
                  </span>
                </button>
              )}
              {canSeeMonitoring && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/monitoring');
                  }}
                  aria-label={locale === 'fr' ? 'Suivi live' : 'Monitoring'}
                  className={`flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-semibold transition sm:px-3 ${
                    current === 'monitoring'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted hover:bg-surface hover:text-foreground'
                  }`}
                >
                  <Activity className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {locale === 'fr' ? 'Suivi live' : 'Monitoring'}
                  </span>
                </button>
              )}
              {canReview && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/admin/inventory');
                    }}
                    className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                      current === 'admin_inventory'
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    <LandmarkIcon className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Panneaux' : 'Billboards'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/admin/review');
                    }}
                    className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                      current === 'review'
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Validation' : 'Review'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/admin/governance');
                    }}
                    className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                      current === 'admin_governance'
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    <FileSearch className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Gouvernance' : 'Governance'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (confirmUnsavedNavigation()) router.push('/admin/invitations');
                    }}
                    className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                      current === 'admin_invitations'
                        ? 'bg-primary/10 text-primary'
                        : 'text-muted hover:bg-surface hover:text-foreground'
                    }`}
                  >
                    <UserPlus className="h-4 w-4" />
                    <span className="hidden sm:inline">
                      {locale === 'fr' ? 'Invitations' : 'Invitations'}
                    </span>
                  </button>
                </>
              )}
              {canSeeReports && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/reports');
                  }}
                  aria-label={locale === 'fr' ? 'Rapports' : 'Reports'}
                  className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                    current === 'reports'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted hover:bg-surface hover:text-foreground'
                  }`}
                >
                  <BarChart3 className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {locale === 'fr' ? 'Rapports' : 'Reports'}
                  </span>
                </button>
              )}
              {canManageTeam && (
                <button
                  type="button"
                  onClick={() => {
                    if (confirmUnsavedNavigation()) router.push('/settings?tab=team');
                  }}
                  aria-label={locale === 'fr' ? 'Équipe' : 'Team'}
                  title={locale === 'fr' ? 'Équipe' : 'Team'}
                  className="flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold text-muted transition hover:bg-surface hover:text-foreground"
                >
                  <Users className="h-4 w-4" />
                  <span className="hidden sm:inline">{locale === 'fr' ? 'Équipe' : 'Team'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (confirmUnsavedNavigation()) router.push('/settings');
                }}
                aria-label={copy.workspace.settings}
                title={copy.workspace.settings}
                className={`flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold transition ${
                  current === 'settings'
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted hover:bg-surface hover:text-foreground'
                }`}
              >
                <Settings2 className="h-4 w-4" />
                <span className={canReview ? 'hidden 2xl:inline' : 'hidden sm:inline'}>
                  {copy.workspace.settings}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirmUnsavedNavigation())
                    void signOut().then(() => router.replace('/sign-in'));
                }}
                aria-label={copy.workspace.signOut}
                title={copy.workspace.signOut}
                className="ml-0.5 flex min-h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-semibold text-muted transition hover:bg-surface hover:text-foreground"
              >
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" className="h-5 w-5 rounded-full object-cover" />
                ) : (
                  <CircleUserRound className="h-4 w-4" />
                )}
                <span className={canReview ? 'hidden 2xl:inline' : 'hidden lg:inline'}>
                  {copy.workspace.signOut}
                </span>
                <LogOut className="hidden h-4 w-4 lg:block" />
              </button>
            </nav>
            <NotificationBell />
            <LanguageSwitcher />
          </div>
        </header>
      )}
      {switchError && (
        <p
          role="alert"
          className="mx-auto mt-4 max-w-7xl px-4 text-sm font-medium text-error sm:px-6"
        >
          {displayUiText(switchError, locale)}
        </p>
      )}
      <main
        className={
          agencyDashboard
            ? 'agency-workspace-main'
            : `mx-auto max-w-7xl px-4 sm:px-6 ${current === 'dashboard' ? 'py-4 lg:py-6' : 'py-8 lg:py-10'}`
        }
      >
        {children}
      </main>
    </div>
  );
}

export function AccountRecovery({
  locale,
  onRetry,
  onSignOut,
}: {
  locale?: AccountLocale;
  onRetry: () => Promise<void>;
  onSignOut: () => Promise<void>;
}) {
  const copy = getAccountCopy(locale);
  const [pendingAction, setPendingAction] = useState<'retry' | 'sign-out' | null>(null);

  const run = async (action: 'retry' | 'sign-out') => {
    setPendingAction(action);
    try {
      await (action === 'retry' ? onRetry() : onSignOut());
    } finally {
      setPendingAction(null);
    }
  };

  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 py-12 text-foreground">
      <section className="w-full max-w-md" aria-labelledby="account-recovery-heading">
        <span className="mb-8 flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-base font-black text-white shadow-lg shadow-primary/20">
          A
        </span>
        <h1
          id="account-recovery-heading"
          className="max-w-sm text-3xl font-extrabold tracking-tight sm:text-4xl"
        >
          {copy.workspace.recoveryHeading}
        </h1>
        <p className="mt-4 max-w-sm text-base leading-7 text-muted">
          {copy.workspace.recoveryDetail}
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-4">
          <button
            type="button"
            disabled={pendingAction !== null}
            onClick={() => void run('retry')}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-white transition hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-wait disabled:opacity-70"
          >
            <RefreshCw className={`h-4 w-4 ${pendingAction === 'retry' ? 'animate-spin' : ''}`} />
            {pendingAction === 'retry' ? copy.workspace.retrying : copy.workspace.retry}
          </button>
          <button
            type="button"
            disabled={pendingAction !== null}
            onClick={() => void run('sign-out')}
            className="min-h-11 rounded-lg px-2 text-sm font-semibold text-muted transition hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-wait disabled:opacity-70"
          >
            {copy.workspace.signOut}
          </button>
        </div>
      </section>
    </div>
  );
}

export function AccountLoading({ locale }: { locale?: AccountLocale } = {}) {
  const copy = getAccountCopy(locale);
  return (
    <div className="grid min-h-screen place-items-center bg-background px-6 text-center">
      <div>
        <div className="mx-auto mb-4 h-9 w-9 animate-pulse rounded-xl bg-primary/30" />
        <p className="text-sm font-medium text-muted">{copy.workspace.loading}</p>
      </div>
    </div>
  );
}
