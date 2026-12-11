'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Compass,
  Home,
  Layers,
  Lock,
  Map as MapIcon,
  MessageSquare,
  Mic,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Sun,
  Target,
  X,
} from 'lucide-react';
import { AccountLoading, AccountRecovery } from '../account/WorkspaceFrame';
import { useAuth, type OrganizationSummary } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import { useTheme } from '../ThemeProvider';
import { AgencyMap, type AgencyMapSite, type AgencyMapViewport } from '../agency/AgencyMap';
import { PlanningDraftDialog } from '../agency/PlanningDraftDialog';
import { PlanningReplacementDialog } from '../agency/PlanningReplacementDialog';
import { workspaceAccessState } from '../../lib/account-session-recovery';
import { hasRecoverableTabWork } from '../../lib/agency-home';
import {
  loadAgencyDraft,
  MAX_DRAFT_FACES,
  summarizeDraftBudget,
  type AgencyDraftFace,
} from '../../lib/agency-draft';
import {
  loadPlanningWorkSession,
  planningDraftSignature,
} from '../../lib/planning-work-session';
import {
  budgetBasisLabel,
  computePlanCommercialSummary,
  DEFAULT_COMMERCIAL_CONFIG,
  defaultCommercialConfigForCountry,
  formatCompassFacing,
  marketCommercialDefaults,
  resolveBillingDuration,
  type PlanCommercialLineInput,
} from '../../lib/plan-commercial';
import {
  downloadDraftCostReachChartSvg,
  downloadDraftPitchDeckPptx,
  downloadDraftScheduleXlsx,
  downloadPlanCostReachChartSvg,
  downloadPlanPitchDeckPptx,
  downloadPlanScheduleXlsx,
  getCampaignPlanStatus,
} from '../../lib/plan-versions-api';
import type { CampaignPlanStatusResponse } from '@abonten/contracts/plan-versions';
import {
  applicableFaceCurrencies,
  estimateFaceCost,
  planningCoordinate,
  planningDays,
} from '../../lib/agency-planning';
import { findMarket, marketLabel } from '../../lib/markets';
import { formatMoney, parseAmount } from '../../lib/number-format';
import { confirmUnsavedNavigation, useUnsavedNavigation } from '../../lib/unsaved-navigation';
import type {
  PlanCommercialConfig,
  PlanJourneyStage,
  PlanningModelControls,
} from '@abonten/contracts/planning-draft';
import type {
  BudgetSplitRecommendationRequest,
  PlanningLocationRef,
  PlanningObjective,
  PlanningStudyResult,
} from '@abonten/contracts/planning-study';
import type { AgencyMarketplaceFaceSummary, AgencyMarketplaceSite } from '../../lib/agency-api';
import { siteThumbUrl, type SiteDetail, type SiteFace } from '../../lib/sites-api';
import { prettyFormat } from '../sites/sites-ui';
import type { JourneyFaceFacts, JourneyLocale } from './JourneyPanels';
import {
  JourneyDayparts,
  JourneyModel,
  type CampaignRollupSummary,
  type JourneyDaypart,
  type JourneyPoint,
  type JourneyRoute,
} from './JourneyModel';
import { DEFAULT_MODEL_CONTROLS, DEFAULT_STUDY_DAYPARTS, usePlanningStudy } from './usePlanningStudy';
import { audienceLabels } from './audienceLabels';
import { STUDY_DAYPARTS } from './planningStudyBasis';
import { JourneyAlternatives } from './JourneyAlternatives';
import { JourneyBrief } from './JourneyBrief';
import { BriefCommercialSetup } from './BriefCommercialSetup';
import { MyPlansView } from './MyPlansView';
import { JourneyAssistant } from './JourneyAssistant';
import { CampaignBriefBar } from './CampaignBriefBar';
import { BoardInspector } from './BoardInspector';
import { PlanCart } from './PlanCart';
import { StrategyPanel, type StrategyConfigState } from './StrategyPanel';
import { ScenarioSandboxModal } from './ScenarioSandboxModal';
import { LiveVoiceCoPlanner } from './LiveVoiceCoPlanner';
import { useJourneyDraft } from './useJourneyDraft';
import { useJourneyBoardFacts, useJourneyInventory } from './useJourneyInventory';
import {
  downloadStrategyExport,
  evaluatePoiStrategy,
  fetchAgentStatus,
  fetchPoiCategories,
} from '../../lib/poi-strategy-api';
import type {
  LiveScreenState,
  MapLayerVisibility,
  MapPinnedPlace,
  PoiCategoryMeta,
  PoiStrategyRequest,
  PoiStrategyResponse,
  RealtimeUiAction,
  StrategyScenarioId,
} from '@abonten/contracts/poi-strategy';
import './planning-journey.css';

interface JourneyIntent {
  draftId: string | null;
  campaignId?: string | null;
  newPlan: boolean;
  view: string | null;
  focus: string | null;
}

type RailTab = 'plan' | 'inventory';
type MixLens = 'audience' | 'poi';
type CatalogFilter = 'partner' | 'all' | 'demo' | 'research';

const DEFAULT_AUDIENCE: {
  objective: PlanningObjective;
  reachWeight?: number;
  targetAudience: string;
  minimumOpportunities: string;
} = {
  objective: 'reach',
  targetAudience: '',
  minimumOpportunities: '4',
};

function coordinates(site?: { latitude: unknown; longitude: unknown } | null): JourneyPoint | null {
  const latitude = planningCoordinate(site?.latitude, 'latitude');
  const longitude = planningCoordinate(site?.longitude, 'longitude');
  return latitude !== null && longitude !== null ? { latitude, longitude } : null;
}

function studyOuterRadiusKm(radiusKm: number): number {
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return 0;
  if (radiusKm < 2) return (radiusKm * 5) / 3;
  return Math.min(18, Math.round(radiusKm * 2.5 * 10) / 10);
}

function insideLocalCorridor(point: JourneyPoint, center: JourneyPoint, radiusKm: number): boolean {
  return distanceKm(point, center) <= radiusKm;
}

function insideCatchment(point: JourneyPoint, center: JourneyPoint, radiusKm: number): boolean {
  return distanceKm(point, center) <= studyOuterRadiusKm(radiusKm);
}

function distanceKm(a: JourneyPoint, b: JourneyPoint): number {
  const dLat = (a.latitude - b.latitude) * 111.195;
  const dLng = (a.longitude - b.longitude) * 111.195 * Math.cos((((a.latitude + b.latitude) / 2) * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

/** Pick the densest partner-board cluster (by face count) so default studies center on real inventory. */
function computeDefaultCenter(boards: AgencyMarketplaceSite[]): JourneyPoint | null {
  const partnerBoards = boards
    .filter((b) => !b.isDemo && !b.isResearchReference)
    .map((b) => ({ pt: coordinates(b), faces: Number(b.faceCount) || b.faces?.length || 1 }))
    .filter((item): item is { pt: JourneyPoint; faces: number } => item.pt !== null);
  const pool = partnerBoards.length
    ? partnerBoards
    : boards
        .map((b) => ({ pt: coordinates(b), faces: Number(b.faceCount) || b.faces?.length || 1 }))
        .filter((item): item is { pt: JourneyPoint; faces: number } => item.pt !== null);
  if (!pool.length) return null;
  let bestCluster = [pool[0]];
  let bestScore = pool[0].faces;
  for (const anchor of pool) {
    const cluster = pool.filter((item) => distanceKm(anchor.pt, item.pt) <= 8);
    const score = cluster.reduce((sum, item) => sum + item.faces, 0);
    if (score > bestScore) {
      bestCluster = cluster;
      bestScore = score;
    }
  }
  return {
    latitude: bestCluster.reduce((s, item) => s + item.pt.latitude, 0) / bestCluster.length,
    longitude: bestCluster.reduce((s, item) => s + item.pt.longitude, 0) / bestCluster.length,
  };
}

function computeCorridorPresets(boards: AgencyMarketplaceSite[]): { label: string; center: JourneyPoint }[] {
  const partnerBoards = boards.filter((b) => !b.isDemo && !b.isResearchReference);
  const clusters: { names: string[]; points: JourneyPoint[] }[] = [];
  for (const b of partnerBoards) {
    const pt = coordinates(b);
    if (!pt) continue;
    const existing = clusters.find((c) => distanceKm(c.points[0], pt) <= 7);
    if (existing) {
      existing.names.push(b.name.split(' ')[0]);
      existing.points.push(pt);
    } else {
      clusters.push({ names: [b.name.split(' ')[0]], points: [pt] });
    }
  }
  if (clusters.length < 2) return [];
  return clusters.slice(0, 3).map((c) => ({
    label: [...new Set(c.names)].slice(0, 2).join(' / '),
    center: {
      latitude: c.points.reduce((s, p) => s + p.latitude, 0) / c.points.length,
      longitude: c.points.reduce((s, p) => s + p.longitude, 0) / c.points.length,
    },
  }));
}

function startingRateText(
  board: AgencyMarketplaceSite,
  locale: JourneyLocale,
  t: (en: string, fr: string) => string,
  flightDays: number | null,
): string {
  const rate = board.startingRate;
  if (!rate?.currency) return t('Rate on request', 'Tarif sur demande');
  if (flightDays && flightDays < 30 && rate.perDay && rate.perDay > 0)
    return `${formatMoney(rate.perDay, rate.currency, locale)} / ${t('day', 'jour')}`;
  if (rate.perMonth && rate.perMonth > 0)
    return `${formatMoney(rate.perMonth, rate.currency, locale)} / ${t('mo', 'mois')}`;
  if (rate.perWeek && rate.perWeek > 0)
    return `${formatMoney(rate.perWeek, rate.currency, locale)} / ${t('wk', 'sem.')}`;
  if (rate.perDay && rate.perDay > 0)
    return `${formatMoney(rate.perDay, rate.currency, locale)} / ${t('day', 'jour')}`;
  return t('Rate on request', 'Tarif sur demande');
}

function JourneyGate({ children }: { children: ReactNode }) {
  return (
    <div className="journey-gate">
      <section>{children}</section>
    </div>
  );
}

export function PlanningJourney({ intent }: { intent: JourneyIntent }) {
  const auth = useAuth();
  const { locale, setLocale } = useLocale();
  const { theme, toggle } = useTheme();
  const router = useRouter();
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const access = workspaceAccessState({
    ready: auth.ready,
    hasProfile: Boolean(auth.profile),
    hasActiveOrganization: Boolean(auth.activeOrganization),
    hasOrganizations: auth.organizations.length > 0,
    hasRecoveryError: auth.sessionRecoveryError,
  });
  useEffect(() => {
    if (access === 'sign-in') router.replace('/sign-in');
    else if (access === 'onboarding') router.replace('/onboarding');
  }, [access, router]);
  if (access === 'recovery')
    return (
      <AccountRecovery
        locale={locale}
        onRetry={auth.refreshAccount}
        onSignOut={async () => {
          await auth.signOut();
          router.replace('/sign-in');
        }}
      />
    );
  if (access !== 'ready' || !auth.activeOrganization || !auth.profile)
    return <AccountLoading locale={locale} />;
  if (
    auth.activeOrganization.type !== 'agency' ||
    !auth.capabilities.includes('MARKETPLACE_VIEW')
  ) {
    return (
      <JourneyGate>
        <h1>{locale === 'fr' ? 'Accès agence requis' : 'Agency planning access required'}</h1>
        <Link className="journey-button" href="/dashboard">
          {locale === 'fr' ? 'Retour à l’accueil' : 'Back to workspace home'}
        </Link>
      </JourneyGate>
    );
  }

  const showMyPlans =
    !intent.draftId && !intent.campaignId && !intent.newPlan && !intent.view && !intent.focus;
  if (showMyPlans) {
    const orgId = auth.activeOrganization.organizationId;
    const localTabDraft = loadAgencyDraft(auth.profile.id, orgId);
    const localTabSession = loadPlanningWorkSession(auth.profile.id, orgId);
    const hasUnsavedTabDraft = hasRecoverableTabWork(localTabDraft, localTabSession);
    return (
      <MyPlansView
        orgId={orgId}
        organizations={auth.organizations}
        switchingOrg={switchingOrg}
        onSwitchOrg={(nextOrgId) => {
          setSwitchingOrg(true);
          void auth.switchOrganization(nextOrgId).finally(() => setSwitchingOrg(false));
        }}
        locale={locale}
        onChangeLocale={(next) => void setLocale(next)}
        theme={theme}
        onToggleTheme={toggle}
        hasUnsavedTabDraft={hasUnsavedTabDraft}
        onResumeTabDraft={() => router.push('/planner?view=workspace')}
        onOpenDraft={(id) => router.push(`/planner?draft=${encodeURIComponent(id)}`)}
        onOpenCampaign={(cid) => router.push(`/planner?campaign=${encodeURIComponent(cid)}`)}
        onNewPlan={() => router.push('/planner?new=1')}
        onUploadBrief={() => router.push('/planner?new=1&focus=brief')}
      />
    );
  }

  return (
    <Workspace
      key={`${auth.profile.id}:${auth.activeOrganization.organizationId}`}
      org={auth.activeOrganization}
      userId={auth.profile.id}
      locale={locale}
      intent={intent}
    />
  );
}

function Workspace({
  org,
  userId,
  locale,
  intent,
}: {
  org: OrganizationSummary;
  userId: string;
  locale: JourneyLocale;
  intent: JourneyIntent;
}) {
  const router = useRouter();
  const auth = useAuth();
  const { theme, toggle } = useTheme();
  const language = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const orgId = org.organizationId;
  const canPlan = auth.capabilities.includes('CAMPAIGN_CREATE');

  const work = useJourneyDraft({
    orgId,
    userId,
    country: org.country,
    currency: org.defaultCurrency,
    draftId: intent.draftId,
    newPlan: intent.newPlan,
  });
  const { draft, setDraft } = work;

  const [railTab, setRailTab] = useState<RailTab>(
    intent.view === 'inventory' ? 'inventory' : 'plan',
  );
  const [planStage, setPlanStageState] = useState<PlanJourneyStage>(
    intent.campaignId || intent.view === 'review'
      ? 'hold_send'
      : intent.view === 'models' || intent.view === 'strategy'
        ? 'mix'
        : 'brief',
  );
  const [mixLens, setMixLens] = useState<MixLens>(
    intent.view === 'strategy' ? 'poi' : 'audience',
  );
  const [catalog, setCatalog] = useState<CatalogFilter>('partner');

  const commercial: PlanCommercialConfig =
    draft.commercial ?? defaultCommercialConfigForCountry(draft.country || org.country);
  const [campaignPlanStatus, setCampaignPlanStatus] =
    useState<CampaignPlanStatusResponse | null>(null);
  const hydratedCampaignSigRef = useRef<string | null>(null);

  const refreshCampaignPlanStatus = (overrideCampaignId?: string) => {
    const cid = overrideCampaignId ?? commercial.linkedCampaignId;
    if (!cid) {
      setCampaignPlanStatus(null);
      return;
    }
    void getCampaignPlanStatus(orgId, cid)
      .then((res) => setCampaignPlanStatus(res))
      .catch(() => undefined);
  };

  useEffect(() => {
    if (!intent.campaignId) return;
    const controller = new AbortController();
    void getCampaignPlanStatus(orgId, intent.campaignId, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setCampaignPlanStatus(res);
        setPlanStageState('hold_send');
        setRailTab('plan');
        // #1106 & #1108: NEVER merge opener's unrelated personal draft commercial terms
        // (avoids cross-client principal-margin / fee / exclusion contamination).
        // Hydrate strictly from the campaign's latest locked version snapshot, or clean
        // market-native defaults if no version has been locked yet.
        const freshBase = defaultCommercialConfigForCountry(res.countryCode || org.country);
        const hydratedCommercial: PlanCommercialConfig = res.latestCommercialConfig
          ? {
              ...freshBase,
              ...res.latestCommercialConfig,
              version: 1,
              linkedCampaignId: res.campaignId,
              campaignName: res.campaignName,
              ...(res.clientOrgId ? { clientOrgId: res.clientOrgId } : {}),
              ...(res.clientName ? { clientName: res.clientName } : {}),
              activeStage: 'hold_send',
            }
          : {
              ...freshBase,
              version: 1,
              linkedCampaignId: res.campaignId,
              campaignName: res.campaignName,
              ...(res.clientOrgId ? { clientOrgId: res.clientOrgId } : {}),
              ...(res.clientName ? { clientName: res.clientName } : {}),
              activeStage: 'hold_send',
            };
        // #1106, #1108, #1110, #1115: Build a 100% clean AgencyDraft strictly from the
        // campaign & its latest locked version snapshot (restoring modelControls target,
        // center/radius, daypart, LED spots, fitPreferences, targetLocations, audiencePlan)
        // — NEVER spread `...current` from the opener's prior unrelated draft.
        const ctx = res.latestDraftContext;
        setDraft((current) => {
          const hydrated: typeof current = {
            version: 1,
            country: res.countryCode || org.country || 'NG',
            currency: res.currency || org.defaultCurrency || 'NGN',
            budget: res.totalBudget != null ? String(res.totalBudget) : '',
            query: '',
            format: '',
            window: {
              startDate: res.flightStart || current.window.startDate,
              endDate: res.flightEnd || current.window.endDate,
            },
            faces: res.lines.map((l) => ({
              siteId: l.siteId,
              faceId: l.faceId,
            })),
            audiencePlan: ctx?.audiencePlan
              ? ctx.audiencePlan
              : res.latestAudience
                ? {
                    objective: 'reach',
                    targetAudience: res.latestAudience.targetDescription || '',
                    minimumOpportunities: String(res.latestAudience.targetThreshold || 4),
                  }
                : { ...DEFAULT_AUDIENCE },
            ...(ctx?.modelControls ? { modelControls: ctx.modelControls } : {}),
            ...(ctx?.fitPreferences ? { fitPreferences: ctx.fitPreferences } : {}),
            ...(ctx?.targetLocations ? { targetLocations: ctx.targetLocations } : {}),
            commercial: hydratedCommercial,
          };
          hydratedCampaignSigRef.current = planningDraftSignature(hydrated);
          return hydrated;
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [orgId, org.country, intent.campaignId]);

  useEffect(() => {
    if (!commercial.linkedCampaignId) {
      setCampaignPlanStatus(null);
      return;
    }
    const controller = new AbortController();
    void getCampaignPlanStatus(orgId, commercial.linkedCampaignId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setCampaignPlanStatus(res);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [orgId, commercial.linkedCampaignId]);

  function setCommercial(next: PlanCommercialConfig) {
    setDraft((current) => ({ ...current, commercial: next }));
  }

  function setPlanStage(next: PlanJourneyStage) {
    setPlanStageState(next);
    setRailTab('plan');
    setInspectedSiteId(null);
    setDraft((current) => ({
      ...current,
      commercial: {
        ...DEFAULT_COMMERCIAL_CONFIG,
        ...(current.commercial ?? {}),
        activeStage: next,
        version: 1,
      },
    }));
  }

  // Sync saved activeStage when opening an existing draft (without overriding explicit intent.view)
  const syncedDraftStageRef = useRef<number>(-1);
  useEffect(() => {
    if (work.status !== 'ready') return;
    if (syncedDraftStageRef.current === work.replacementVersion) return;
    syncedDraftStageRef.current = work.replacementVersion;
    if (intent.view === 'review') {
      setPlanStageState('hold_send');
    } else if (intent.view === 'models' || intent.view === 'strategy') {
      setPlanStageState('mix');
    } else if (draft.commercial?.activeStage) {
      setPlanStageState(draft.commercial.activeStage);
    } else if (draft.faces.length > 0 && !intent.newPlan && !intent.focus) {
      setPlanStageState('mix');
    } else {
      setPlanStageState('brief');
    }
  }, [work.status, work.replacementVersion, draft.commercial?.activeStage, draft.faces.length, intent.view, intent.newPlan, intent.focus]);
  const [compareOpen, setCompareOpen] = useState(intent.view === 'compare');
  const [chatOpen, setChatOpen] = useState(intent.view === 'assistant');
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [realtimeAvailable, setRealtimeAvailable] = useState(false);
  const [poiCategories, setPoiCategories] = useState<PoiCategoryMeta[]>([]);
  const [poiCategoriesLoading, setPoiCategoriesLoading] = useState(false);
  const [strategyConfig, setStrategyConfig] = useState<StrategyConfigState>({
    categories: ['supermarkets'],
    chainQuery: '',
    radiusMeters: 500,
    includeFloorReserve: true,
    activeScenario: 'poi_proximity',
    poiWeight: 0.6,
    customPins: [],
    focusCorridor: '',
  });
  const [poiStrategy, setPoiStrategy] = useState<PoiStrategyResponse | null>(null);
  const [strategyLoading, setStrategyLoading] = useState(false);
  const [strategyError, setStrategyError] = useState('');
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [exportingStrategy, setExportingStrategy] = useState<'pdf' | 'csv' | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<{
    latitude: number;
    longitude: number;
    zoom?: number;
    version: number;
  } | null>(null);
  const [pinnedPlaces, setPinnedPlaces] = useState<MapPinnedPlace[]>([]);
  const [pinnedPlacesVersion, setPinnedPlacesVersion] = useState(0);
  const [humanEditRevision, setHumanEditRevision] = useState(0);
  const [layerVisibility, setLayerVisibility] = useState<MapLayerVisibility>({
    unselectedBoards: true,
    recommendedBoards: true,
    inPlanBoards: true,
    pois: true,
    poiRings: true,
    trafficFlows: true,
    corridorRings: true,
    customPlaces: true,
    boardFormat: 'all',
    relevantOnly: false,
    focusSiteIds: null,
  });
  const [mapViewport, setMapViewport] = useState<AgencyMapViewport | null>(null);
  const autoStrategyLoadedRef = useRef<string>('');
  const strategyAbortRef = useRef<AbortController | null>(null);
  const strategyReqGenRef = useRef(0);
  const lastStrategyRequestRef = useRef<PoiStrategyRequest | null>(null);
  const [mobilePane, setMobilePane] = useState<'rail' | 'map'>('rail');
  const [inspectedSiteId, setInspectedSiteId] = useState<string | null>(null);
  const [startingOver, setStartingOver] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState<{
    message: string;
    tone?: 'info' | 'warning';
    undoMix?: { faces: AgencyDraftFace[]; studyId?: string };
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = sessionStorage.getItem('abonten.planner.flash-notice');
      if (!raw) return null;
      sessionStorage.removeItem('abonten.planner.flash-notice');
      return JSON.parse(raw) as { message: string; tone?: 'info' | 'warning' };
    } catch {
      return null;
    }
  });
  const [page, setPage] = useState(1);
  const [focusVersion, setFocusVersion] = useState(0);
  const [savingDialog, setSavingDialog] = useState(false);
  const [planName, setPlanName] = useState('');
  const [saveAsNew, setSaveAsNew] = useState(false);
  const [actionError, setActionError] = useState('');
  const [switching, setSwitching] = useState(false);
  const [thresholdEdit, setThresholdEdit] = useState<string | null>(null);
  const [activeLocationId, setActiveLocationId] = useState<string | null>(null);
  const [locationStudies, setLocationStudies] = useState<
    Record<string, { loc: PlanningLocationRef; radiusKm: number; result: PlanningStudyResult }>
  >({});
  const stageRef = useRef<HTMLElement>(null);

  const targetLocations = draft.targetLocations ?? [];
  const activeLocation = useMemo(
    () =>
      targetLocations.find((l) => l.id === activeLocationId) ?? targetLocations[0] ?? null,
    [targetLocations, activeLocationId],
  );
  const targetLocationIds = useMemo(() => targetLocations.map((l) => l.id), [targetLocations]);
  const country =
    findMarket(activeLocation?.countryCode ?? draft.country)?.code ?? draft.country;
  const market = findMarket(country);

  // Always load all boards across all selected locations (or default country) for map + candidate resolution.
  const allMarketInventory = useJourneyInventory(
    orgId,
    country,
    draft.query,
    draft.format,
    1,
    'all',
    targetLocationIds.length ? targetLocationIds : undefined,
    250,
  );
  const filteredInventory = useJourneyInventory(
    orgId,
    country,
    draft.query,
    draft.format,
    page,
    catalog,
    targetLocationIds.length ? targetLocationIds : undefined,
  );

  const facts = useJourneyBoardFacts(
    orgId,
    [...(inspectedSiteId ? [inspectedSiteId] : []), ...draft.faces.map((f) => f.siteId)],
    draft.window,
  );

  const inspectedSite = inspectedSiteId ? facts.details[inspectedSiteId]?.value : undefined;
  const inspectedStatus = inspectedSiteId
    ? facts.details[inspectedSiteId]?.error
      ? 'error'
      : inspectedSite
        ? 'ready'
        : 'loading'
    : 'loading';

  const flightDays = planningDays(draft.window);
  const audience = draft.audiencePlan ?? DEFAULT_AUDIENCE;
  const threshold = thresholdEdit ?? audience.minimumOpportunities;

  function currencyFor(site: SiteDetail, face: SiteFace, requested?: string) {
    const currencies = applicableFaceCurrencies(site, face, draft.window);
    return (
      requested ??
      (currencies.includes(draft.currency) || currencies.length !== 1
        ? draft.currency
        : currencies[0])
    );
  }

  function factsFor(ref: AgencyDraftFace): JourneyFaceFacts {
    const detail = facts.details[ref.siteId]?.value;
    const item = detail?.faces.find((candidate) => candidate.id === ref.faceId);
    const available = facts.availability(ref.siteId, ref.faceId);
    const estimate =
      detail && item
        ? estimateFaceCost(
            detail,
            item,
            draft.window,
            currencyFor(detail, item, ref.pricingCurrency),
            available,
          )
        : undefined;
    return {
      ref,
      site: detail,
      face: item,
      estimate,
      availability: available,
      error: Boolean(facts.details[ref.siteId]?.error),
      availabilityFailed: facts.availabilityFailed(ref.siteId),
    };
  }

  const shortlist = draft.faces.map(factsFor);
  const budgetAmount = parseAmount(draft.budget);
  const validBudget = budgetAmount !== null && budgetAmount > 0 && budgetAmount <= 1e12;
  const budgetSummary = summarizeDraftBudget(
    shortlist.flatMap(({ estimate, site }) =>
      estimate && !site?.isDemo && !site?.isResearchReference ? [estimate] : [],
    ),
    shortlist.flatMap(({ estimate, site, ref }) =>
      !estimate || site?.isDemo || site?.isResearchReference ? [ref] : [],
    ),
    validBudget ? { amount: budgetAmount, currency: draft.currency } : undefined,
  );

  const modelControls = draft.modelControls ?? DEFAULT_MODEL_CONTROLS;
  const defaultCenter = useMemo(() => {
    // When a specific multi-location focus is selected, center strictly on partner boards inside that location (or its centroid).
    if (activeLocation) {
      const exactAdmin =
        activeLocation.kind === 'adm2'
          ? allMarketInventory.boards.filter(
              (b) =>
                b.admin2Name &&
                b.admin2Name.toLowerCase() === activeLocation.name.toLowerCase(),
            )
          : activeLocation.kind === 'adm1'
            ? allMarketInventory.boards.filter(
                (b) =>
                  b.admin1Name &&
                  b.admin1Name.toLowerCase() === activeLocation.name.toLowerCase(),
              )
            : [];
      if (exactAdmin.length > 0) {
        return computeDefaultCenter(exactAdmin) ?? activeLocation.center;
      }
      const pad = activeLocation.kind === 'adm2' ? 0.008 : 0.04;
      const nearby = allMarketInventory.boards.filter((b) => {
        const pt = coordinates(b);
        if (!pt) return false;
        if (activeLocation.bbox) {
          const [w, s, e, n] = activeLocation.bbox;
          return (
            pt.longitude >= w - pad &&
            pt.longitude <= e + pad &&
            pt.latitude >= s - pad &&
            pt.latitude <= n + pad
          );
        }
        return distanceKm(pt, activeLocation.center) <= (activeLocation.kind === 'adm2' ? 8 : 35);
      });
      return computeDefaultCenter(nearby) ?? activeLocation.center;
    }
    return (
      computeDefaultCenter(allMarketInventory.boards) ??
      (market ? { latitude: market.center[1], longitude: market.center[0] } : null)
    );
  }, [allMarketInventory.boards, market, activeLocation]);
  const activeCenter = modelControls.center ?? defaultCenter;
  const corridorPresets = useMemo(
    () => computeCorridorPresets(allMarketInventory.boards),
    [allMarketInventory.boards],
  );

  // Resolve active location's optional split cap if user configured per-location budget splits.
  const activeLocationBudget = useMemo(() => {
    if (!activeLocation || !validBudget || !draft.budgetSplits?.length) return null;
    const split = draft.budgetSplits.find((s) => s.locationId === activeLocation.id);
    if (!split || split.mode === 'auto' || typeof split.value !== 'number') return null;
    return split.mode === 'percent' ? (budgetAmount! * split.value) / 100 : split.value;
  }, [activeLocation, validBudget, budgetAmount, draft.budgetSplits]);

  // Build candidate faces from ALL authorized in-corridor marketplace boards + shortlisted faces,
  // strictly filtered to (radiusKm * 5)/3 so out-of-corridor cart faces NEVER cause HTTP 400!
  const { candidates, omittedCandidates, profiledCandidateCount, inCorridorFaceIds } = useMemo(() => {
    if (!activeCenter) {
      return {
        candidates: [] as { siteId: string; faceId: string }[],
        omittedCandidates: 0,
        profiledCandidateCount: 0,
        inCorridorFaceIds: new Set<string>(),
      };
    }
    const radius = modelControls.radiusKm;
    const seen = new Map<
      string,
      { siteId: string; faceId: string; profiled: boolean; shortlisted: boolean; distKm: number }
    >();

    const sitePointMap = new Map<string, JourneyPoint>();
    for (const b of allMarketInventory.boards) {
      const pt = coordinates(b);
      if (pt) sitePointMap.set(b.id, pt);
    }
    for (const entry of Object.values(facts.details)) {
      if (entry.value) {
        const pt = coordinates(entry.value);
        if (pt) sitePointMap.set(entry.value.id, pt);
      }
    }

    // 1. Shortlisted faces inside corridor go first.
    for (const ref of draft.faces) {
      const pt = sitePointMap.get(ref.siteId);
      if (!pt || !insideCatchment(pt, activeCenter, radius)) continue;
      const detail = facts.details[ref.siteId]?.value;
      const detailFace = detail?.faces.find((f) => f.id === ref.faceId);
      const marketBoard = allMarketInventory.boards.find((b) => b.id === ref.siteId);
      const marketFace = marketBoard?.faces?.find((f) => f.id === ref.faceId);
      seen.set(ref.faceId, {
        siteId: ref.siteId,
        faceId: ref.faceId,
        profiled: Boolean(detailFace?.planningProfile || marketFace?.hasPlanningProfile),
        shortlisted: true,
        distKm: distanceKm(pt, activeCenter),
      });
    }

    // 2. Authorized partner boards inside the local study radius (so ACS optimizes strictly
    // across the active location's corridor while ADTM pulls commuters from the wider feeder ring!).
    for (const board of allMarketInventory.boards) {
      if (board.isDemo || board.isResearchReference) continue;
      const pt = coordinates(board);
      if (!pt || !insideLocalCorridor(pt, activeCenter, radius)) continue;
      const distKm = distanceKm(pt, activeCenter);
      for (const f of board.faces ?? []) {
        if (!f.bookable || seen.has(f.id)) continue;
        seen.set(f.id, {
          siteId: board.id,
          faceId: f.id,
          profiled: f.hasPlanningProfile,
          shortlisted: false,
          distKm,
        });
      }
    }

    const list = [...seen.values()].sort((a, b) => {
      if (a.shortlisted !== b.shortlisted) return a.shortlisted ? -1 : 1;
      if (a.profiled !== b.profiled) return a.profiled ? -1 : 1;
      return a.distKm - b.distKm;
    });
    const capped = list.slice(0, MAX_DRAFT_FACES);
    return {
      candidates: capped.map(({ siteId, faceId }) => ({ siteId, faceId })),
      omittedCandidates: Math.max(0, list.length - capped.length),
      profiledCandidateCount: capped.filter((c) => c.profiled).length,
      inCorridorFaceIds: new Set(capped.map((c) => c.faceId)),
    };
  }, [allMarketInventory.boards, facts.details, draft.faces, activeCenter, modelControls.radiusKm]);

  const outOfCorridorCount = draft.faces.filter((f) => !inCorridorFaceIds.has(f.faceId)).length;

  // Ensure every digital candidate face has an explicit default 1 spot/loop allocation so LED boards score cleanly!
  const digitalCandidateIds = useMemo(() => {
    const ids: string[] = [];
    for (const board of allMarketInventory.boards) {
      if (board.format !== 'digital_led') continue;
      for (const f of board.faces ?? []) {
        if (f.spotsPerLoop && inCorridorFaceIds.has(f.id)) ids.push(f.id);
      }
    }
    return ids.sort().join(',');
  }, [allMarketInventory.boards, inCorridorFaceIds]);

  useEffect(() => {
    const digitalIds = digitalCandidateIds ? digitalCandidateIds.split(',') : [];
    if (!digitalIds.length) return;
    setDraft((current) => {
      const controls = current.modelControls ?? DEFAULT_MODEL_CONTROLS;
      const existing = controls.digitalAllocations ?? [];
      const missing = digitalIds.filter((faceId) => !existing.some((row) => row.faceId === faceId));
      if (!missing.length) return current;
      return {
        ...current,
        modelControls: {
          ...controls,
          digitalAllocations: [
            ...existing,
            ...missing.map((faceId) => ({ faceId, advertiserSpotsPerLoop: 1 })),
          ],
        },
      };
    });
  }, [digitalCandidateIds]);

  const study = usePlanningStudy({
    orgId,
    draft,
    candidates,
    defaultCenter,
    countryCodeOverride: activeLocation?.countryCode ?? null,
    budgetOverride: activeLocationBudget,
    minimumOpportunities: threshold,
    onStudyId: (studyId) => {
      setDraft((current) => ({
        ...current,
        modelControls: { ...(current.modelControls ?? DEFAULT_MODEL_CONTROLS), studyId },
      }));
    },
  });

  // Retain completed study results per target location for multi-location disjoint roll-up & post-study split optimization.
  useEffect(() => {
    if (!activeLocation || !study.result) return;
    setLocationStudies((prev) => ({
      ...prev,
      [activeLocation.id]: {
        loc: activeLocation,
        radiusKm: modelControls.radiusKm,
        result: study.result!,
      },
    }));
  }, [activeLocation, study.result, modelControls.radiusKm]);

  const completedLocationIds = useMemo(
    () => new Set(Object.keys(locationStudies)),
    [locationStudies],
  );

  // Compute Campaign Roll-up strictly across spatially disjoint catchments (outer 5r/3 envelopes do not intersect).
  const { campaignRollup, clusterFrontiers } = useMemo(() => {
    const entries = targetLocations
      .map((loc) => locationStudies[loc.id])
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
    if (entries.length < 2) {
      return {
        campaignRollup: null as CampaignRollupSummary | null,
        clusterFrontiers: undefined as BudgetSplitRecommendationRequest['clusterFrontiers'],
      };
    }
    const overlappingPairs: [string, string][] = [];
    const disjoint: typeof entries = [];
    for (const entry of entries) {
      let overlaps = false;
      for (const kept of disjoint) {
        const minSepKm = studyOuterRadiusKm(entry.radiusKm) + studyOuterRadiusKm(kept.radiusKm);
        if (distanceKm(entry.loc.center, kept.loc.center) < minSepKm) {
          overlappingPairs.push([kept.loc.name, entry.loc.name]);
          overlaps = true;
          break;
        }
      }
      if (!overlaps) disjoint.push(entry);
    }

    const combinedBins = new Map<number, number>();
    let totalPop = 0;
    let totalOts = 0;
    let totalR1 = 0;
    let totalRN = 0;
    const nVal = Math.max(1, Number(threshold) || 4);

    for (const entry of disjoint) {
      const base =
        entry.result.audience.status !== 'unavailable'
          ? entry.result.audience.scenarios.find((s) => s.id === 'base')
          : undefined;
      if (!base) continue;
      totalPop += base.population;
      totalOts += base.modeledOtsImpressions;
      for (const bin of base.distribution) {
        combinedBins.set(bin.opportunities, (combinedBins.get(bin.opportunities) ?? 0) + bin.people);
        if (bin.opportunities >= 1) totalR1 += bin.people;
        if (bin.opportunities >= nVal) totalRN += bin.people;
      }
    }

    const frontiers: NonNullable<BudgetSplitRecommendationRequest['clusterFrontiers']> = disjoint
      .filter((e) => (e.result.composite.frontier?.length ?? 0) > 0)
      .map((e) => ({
        locationIds: [e.loc.id],
        frontier: e.result.composite.frontier!,
      }));

    return {
      campaignRollup: {
        locationCount: disjoint.length,
        disjointLocationNames: disjoint.map((e) => e.loc.name),
        overlappingPairs,
        totalPopulation: totalPop,
        reach1Plus: totalR1,
        reachNPlus: totalRN,
        modeledOts: totalOts,
        averageFrequency: totalR1 > 0 ? totalOts / totalR1 : null,
        combinedDistribution: [...combinedBins.entries()]
          .map(([opportunities, people]) => ({ opportunities, people }))
          .sort((a, b) => a.opportunities - b.opportunities),
      },
      clusterFrontiers: frontiers.length >= 2 ? frontiers : undefined,
    };
  }, [targetLocations, locationStudies, threshold]);

  const includedPeriods = (draft.planning?.strategy.dayparts ?? DEFAULT_STUDY_DAYPARTS).map(
    (period) => period.id,
  );
  const savedDaypart = modelControls.daypart ?? 'weekday_morning';
  const daypart = includedPeriods.includes(savedDaypart)
    ? savedDaypart
    : ((STUDY_DAYPARTS.find((period) => includedPeriods.includes(period.id))?.id as
        | JourneyDaypart
        | undefined) ?? savedDaypart);

  function setDaypart(value: JourneyDaypart) {
    setDraft((current) => ({
      ...current,
      modelControls: { ...(current.modelControls ?? DEFAULT_MODEL_CONTROLS), daypart: value },
    }));
  }

  const routes = useMemo<JourneyRoute[]>(() => {
    const allRoutes = study.result?.routes ?? [];
    if (!allRoutes.length) return [];
    // Use one consistent weight scale across all dayparts so peak vs off-peak volume
    // differences and directional reversals stay truthful when switching Morning / Afternoon / Evening.
    const daypartTotals = new Map<string, number>();
    for (const route of allRoutes) {
      daypartTotals.set(
        route.daypartId,
        (daypartTotals.get(route.daypartId) ?? 0) + Math.max(0, route.demandWeight),
      );
    }
    const peakDaypartTotal = Math.max(1e-9, ...daypartTotals.values());
    const records = allRoutes.filter((route) => route.daypartId === daypart);
    return records.map((route) => ({
      id: route.id,
      points: route.points,
      weightShare: route.demandWeight / peakDaypartTotal,
    }));
  }, [study.result?.routes, daypart]);

  const recommendedFaceIds = useMemo(
    () => new Set(study.result?.composite.selectedFaceIds ?? []),
    [study.result?.composite.selectedFaceIds],
  );
  const recommendedSiteIds = useMemo(() => {
    if (!study.result) return [];
    const ids = new Set<string>();
    for (const faceId of study.result.composite.selectedFaceIds) {
      const f = study.result.faces.find((x) => x.faceId === faceId);
      if (f) ids.add(f.siteId);
    }
    return [...ids];
  }, [study.result]);

  const mustHaveSiteIdSet = useMemo(
    () => new Set(commercial.mustHaveSiteIds ?? []),
    [commercial.mustHaveSiteIds],
  );

  const mustHaveSiteNames = useMemo(() => {
    const ids = commercial.mustHaveSiteIds ?? [];
    return ids.map((id) => {
      const board =
        allMarketInventory.boards.find((b) => b.id === id) ??
        facts.details[id]?.value;
      return { id, name: board?.name ?? id.slice(0, 8) };
    });
  }, [commercial.mustHaveSiteIds, allMarketInventory.boards, facts.details]);

  function toggleMustHaveSite(siteId: string) {
    const existing = commercial.mustHaveSiteIds ?? [];
    const next = existing.includes(siteId)
      ? existing.filter((id) => id !== siteId)
      : [...existing, siteId];
    setCommercial({
      ...DEFAULT_COMMERCIAL_CONFIG,
      ...commercial,
      mustHaveSiteIds: next.length ? next : undefined,
      version: 1,
    });
  }

  const planCommercialSummary = useMemo(() => {
    const days = flightDays ?? 28;
    const baseAudience =
      study.result?.audience.status !== 'unavailable'
        ? study.result?.audience.scenarios.find((s) => s.id === 'base')
        : undefined;
    const liveHoldByFace = new Map(
      (campaignPlanStatus?.lines ?? []).map((line) => [line.faceId, line]),
    );
    const lines: PlanCommercialLineInput[] = shortlist.map((item) => {
      const ov = commercial.lineOverrides?.find((o) => o.faceId === item.ref.faceId);
      const liveHold = liveHoldByFace.get(item.ref.faceId);
      const ready = item.estimate?.status === 'ready' ? item.estimate : null;
      const buyTotal = ready ? ready.amount : (liveHold?.rate ?? 0);
      const rackTotal = ready ? (ready.rackAmount ?? ready.amount) : (liveHold?.rackRate ?? buyTotal);
      const lineStart = ov?.startDate ?? liveHold?.startDate ?? draft.window.startDate;
      const lineEnd = ov?.endDate ?? liveHold?.endDate ?? draft.window.endDate;
      const billing = resolveBillingDuration(
        lineStart,
        lineEnd,
        item.site?.format ?? liveHold?.format ?? 'static',
        days,
      );
      return {
        siteId: item.ref.siteId,
        faceId: item.ref.faceId,
        siteName: item.site?.name ?? liveHold?.siteName,
        faceName: item.face?.faceLabel
          ? `Face ${item.face.faceLabel}`
          : liveHold
            ? `Face ${liveHold.faceLabel}`
            : undefined,
        vendorName: liveHold?.vendorName ?? 'Media Partner',
        market: item.site?.city ?? liveHold?.market ?? undefined,
        format: item.site?.format ?? liveHold?.format ?? undefined,
        illuminated: item.site
          ? item.site.illuminationType !== 'none' && item.site.illuminationType !== 'unlit'
          : (liveHold?.illuminated ?? null),
        dimensions: item.face
          ? `${item.face.width}×${item.face.height}${item.face.units}`
          : (liveHold?.dimensions ?? null),
        facing:
          formatCompassFacing(item.site?.orientationDeg) ?? liveHold?.facing ?? null,
        gps:
          item.site && Number.isFinite(Number(item.site.latitude)) && Number.isFinite(Number(item.site.longitude))
            ? { latitude: Number(item.site.latitude), longitude: Number(item.site.longitude) }
            : null,
        flightDays: billing.flightDays,
        billingUnit: billing.billingUnit,
        billingQuantity: billing.billingQuantity,
        rateCardTotal: rackTotal,
        agencyBuyTotal: buyTotal,
        clientMediaTotal: ov?.clientMediaTotal,
        productionCost: ov?.productionCost ?? 0,
        permitMode: ov?.permitMode ?? commercial.permitDefaultMode,
        permitCost: ov?.permitCost ?? 0,
        startDate: lineStart,
        endDate: lineEnd,
        holdStatus: liveHold?.effectiveHoldStatus,
        holdExpiresAt: liveHold?.holdExpiresAt ?? null,
        isMustHave: mustHaveSiteIdSet.has(item.ref.siteId),
        internalNote: ov?.internalNote ?? ov?.notes,
        clientNote: ov?.clientNote,
      };
    });

    return computePlanCommercialSummary({
      currency: draft.currency || 'NGN',
      countryCode: draft.country || org.country,
      budgetAmount: budgetAmount !== null && budgetAmount > 0 ? budgetAmount : null,
      budgetBasis: commercial.budgetBasis,
      commercialModel: commercial.commercialModel,
      agencyFeePct: commercial.agencyFeePct,
      vatPct: commercial.vatCustomized
        ? commercial.vatPct
        : marketCommercialDefaults(draft.country || org.country).vatPct,
      arconVettingFee: commercial.arconVettingFee,
      lines,
      audience: baseAudience
        ? {
            modeledOts: baseAudience.modeledOtsImpressions,
            reach1Plus: baseAudience.reach1Plus,
            reachNPlus: baseAudience.reachNPlus,
            targetThreshold: Number(threshold) || 4,
            avgFrequency: baseAudience.averageOtsFrequency,
          }
        : null,
    });
  }, [
    shortlist,
    flightDays,
    commercial,
    campaignPlanStatus,
    draft.currency,
    draft.country,
    draft.window.startDate,
    draft.window.endDate,
    org.country,
    budgetAmount,
    study.result,
    threshold,
    mustHaveSiteIdSet,
  ]);

  function setModelControls(next: PlanningModelControls) {
    setDraft((current) => ({
      ...current,
      modelControls: next,
      ...(current.planning
        ? {
            planning: {
              ...current.planning,
              targetGroup: { ...current.planning.targetGroup, criteria: next.target },
              strategy: {
                ...current.planning.strategy,
                geography: next.center ? { center: next.center, radiusKm: next.radiusKm } : undefined,
              },
            },
          }
        : {}),
    }));
  }

  function applyRecommendation(ids: string[]) {
    setHumanEditRevision((v) => v + 1);
    const records = study.result?.faces.filter((face) => ids.includes(face.faceId)) ?? [];
    setDraft((current) => {
      // Preserve faces selected in other target locations/corridors; only replace faces belonging to the active corridor.
      const otherCorridorFaces = current.faces.filter((f) => !inCorridorFaceIds.has(f.faceId));
      const added = records.map((face) => ({
        siteId: face.siteId,
        faceId: face.faceId,
        pricingCurrency: face.currency,
      }));
      return {
        ...current,
        faces: [...otherCorridorFaces, ...added],
      };
    });
  }

  function toggleFaceQuick(board: AgencyMarketplaceSite, face: AgencyMarketplaceFaceSummary) {
    if (!canPlan) return;
    setHumanEditRevision((v) => v + 1);
    const exists = draft.faces.some((f) => f.faceId === face.id);
    if (exists) {
      setDraft((current) => ({
        ...current,
        faces: current.faces.filter((f) => f.faceId !== face.id),
      }));
      return;
    }
    if (!face.bookable || draft.faces.length >= MAX_DRAFT_FACES) return;
    setDraft((current) => ({
      ...current,
      faces: [
        ...current.faces,
        {
          siteId: board.id,
          faceId: face.id,
          pricingCurrency: board.startingRate?.currency ?? current.currency,
        },
      ],
    }));
  }

  function toggleInspectorFace(site: SiteDetail, face: SiteFace, pricingCurrency: string) {
    if (!canPlan) return;
    setHumanEditRevision((v) => v + 1);
    const exists = draft.faces.some((f) => f.faceId === face.id);
    if (exists) {
      setDraft((current) => ({
        ...current,
        faces: current.faces.filter((f) => f.faceId !== face.id),
      }));
      return;
    }
    if (!face.bookable || draft.faces.length >= MAX_DRAFT_FACES) return;
    setDraft((current) => ({
      ...current,
      faces: [...current.faces, { siteId: site.id, faceId: face.id, pricingCurrency }],
    }));
  }

  function updateDigitalSpots(faceId: string, spots: number) {
    setModelControls({
      ...modelControls,
      digitalAllocations: [
        ...(modelControls.digitalAllocations ?? []).filter((row) => row.faceId !== faceId),
        { faceId, advertiserSpotsPerLoop: spots },
      ],
    });
  }

  function setAudience(change: Partial<typeof audience>) {
    setDraft((current) => ({
      ...current,
      audiencePlan: { ...DEFAULT_AUDIENCE, ...current.audiencePlan, ...change },
      ...(current.planning
        ? {
            planning: {
              ...current.planning,
              strategy: {
                ...current.planning.strategy,
                ...(change.objective ? { objective: change.objective } : {}),
                ...(change.reachWeight !== undefined ? { reachWeight: change.reachWeight } : {}),
                ...(change.minimumOpportunities
                  ? {
                      minimumOpportunities: Math.min(
                        Number(change.minimumOpportunities),
                        Number.MAX_SAFE_INTEGER,
                      ),
                    }
                  : {}),
              },
            },
          }
        : {}),
    }));
  }

  function setThreshold(value: string) {
    const normalized = value.trim().replace(/^0+/, '');
    if (/^[1-9][0-9]*$/.test(normalized) && normalized.length <= 1000) {
      setThresholdEdit(null);
      setAudience({ minimumOpportunities: normalized });
    } else setThresholdEdit(value);
  }

  function setMarket(value: string) {
    setDraft((current) => {
      const controls = current.modelControls ?? DEFAULT_MODEL_CONTROLS;
      const mktDefaults = marketCommercialDefaults(value);
      const curCommercial = current.commercial ?? defaultCommercialConfigForCountry(value);
      return {
        ...current,
        country: value,
        commercial: curCommercial.vatCustomized
          ? curCommercial
          : {
              ...curCommercial,
              vatPct: mktDefaults.vatPct,
              arconVettingFee: mktDefaults.showVettingByDefault ? curCommercial.arconVettingFee : 0,
              version: 1,
            },
        ...(current.planning
          ? {
              planning: {
                ...current.planning,
                strategy: { ...current.planning.strategy, geography: undefined },
              },
            }
          : {}),
        modelControls: {
          ...controls,
          center: undefined,
          studyId: undefined,
        },
        currency: !current.budget
          ? (findMarket(value)?.currency ?? current.currency)
          : current.currency,
      };
    });
    setInspectedSiteId(null);
    setPage(1);
  }

  function openSavedPlan(id: string) {
    setCompareOpen(false);
    if (id === work.meta?.recordId) void work.openLatest();
    else if (confirmUnsavedNavigation()) router.push(`/planner?draft=${encodeURIComponent(id)}`);
  }

  function openSave(asNew = false) {
    setSaveAsNew(asNew);
    if (!canPlan) return;
    if (flightDays === null) {
      setPlanStage('brief');
      setActionError(
        t('Set valid flight dates before saving.', 'Définissez des dates valides avant d’enregistrer.'),
      );
      return;
    }
    setPlanName(
      asNew
        ? `${work.meta?.name || t('Media Plan', 'Plan média')} · ${t('variant', 'variante')}`
        : (work.meta?.pendingCreate?.name ?? work.meta?.name ?? ''),
    );
    if (work.saveState !== 'conflict') work.dismissSave();
    setSavingDialog(true);
  }

  async function switchOrg(value: string) {
    if (value === orgId || !confirmUnsavedNavigation()) return;
    setSwitching(true);
    try {
      await auth.switchOrganization(value);
      router.replace('/dashboard');
    } catch {
      setActionError(t('Could not switch workspace.', 'Impossible de changer d’espace.'));
    } finally {
      setSwitching(false);
    }
  }

  const mapSites = useMemo(() => {
    const records = new Map<string, AgencyMapSite>();
    const sourceBoards =
      catalog === 'all'
        ? allMarketInventory.boards
        : catalog === 'demo'
          ? allMarketInventory.boards.filter((b) => b.isDemo)
          : catalog === 'research'
            ? allMarketInventory.boards.filter((b) => b.isResearchReference)
            : allMarketInventory.boards.filter((b) => !b.isDemo && !b.isResearchReference);
    for (const record of [
      ...sourceBoards,
      ...Object.values(facts.details).flatMap(({ value }) =>
        value &&
        (value.id === inspectedSiteId || draft.faces.some((ref) => ref.siteId === value.id)) &&
        (!country || findMarket(value.country)?.code === country)
          ? [value]
          : [],
      ),
    ]) {
      const point = coordinates(record);
      if (point)
        records.set(record.id, {
          id: record.id,
          name: record.name,
          format: record.format,
          ...point,
          isDemo: record.isDemo,
          isResearchReference: record.isResearchReference,
        });
    }
    return [...records.values()];
  }, [allMarketInventory.boards, catalog, facts.details, inspectedSiteId, country, draft.faces]);

  const shortlistSiteIds = useMemo(
    () => [...new Set(draft.faces.map((item) => item.siteId))],
    [draft.faces],
  );

  const selectedFaceIdSet = useMemo(
    () => new Set(draft.faces.map((f) => f.faceId)),
    [draft.faces],
  );

  const strategyCountry = market?.labels.en ?? draft.country ?? 'Nigeria';
  const strategyCity = activeLocation?.name || (country === 'NG' ? 'Lagos' : undefined);

  const projectStrategyScenario = (
    source: PoiStrategyResponse,
    scenarioId: StrategyScenarioId,
  ): PoiStrategyResponse => {
    const sc = source.scenarios.find((s) => s.id === scenarioId) ?? source.scenarios[0];
    if (!sc) return source;
    const faceSet = new Set(sc.selectedFaceIds);
    const faces = source.faces.map((f) => ({
      ...f,
      selectedInActiveScenario: faceSet.has(f.faceId),
    }));
    const activeFaces = faces.filter((f) => f.selectedInActiveScenario);
    const gapCount = source.pois.filter((p) => p.coverageStatus === 'no_listed_inventory').length;
    const perGapReserve =
      sc.floorActivationReserve > 0 && gapCount > 0
        ? Math.floor(sc.floorActivationReserve / gapCount)
        : 0;
    const pois = source.pois.map((poi) => {
      const covering = activeFaces.filter((f) => f.coveredPoiIds.includes(poi.id));
      const coverageStatus =
        covering.length > 0
          ? ('covered' as const)
          : poi.coverageStatus === 'no_listed_inventory'
            ? ('no_listed_inventory' as const)
            : ('unselected_or_unavailable' as const);
      return {
        ...poi,
        coverageStatus,
        coveringFaceIds: covering.map((f) => f.faceId),
        recommendedFloorReserve:
          coverageStatus === 'no_listed_inventory' ? perGapReserve : 0,
      };
    });
    return {
      ...source,
      activeScenarioId: sc.id,
      faces,
      pois,
    };
  };

  const buildPoiStrategyPayload = (
    overrides?: Partial<StrategyConfigState>,
  ): PoiStrategyRequest => {
    const cfg = { ...strategyConfig, ...(overrides ?? {}) };
    const effectiveBudget = activeLocationBudget ?? parseAmount(draft.budget);
    return {
      country: strategyCountry,
      city: strategyCity,
      categories: cfg.categories.length > 0 ? cfg.categories : ['supermarkets'],
      chainQuery: cfg.chainQuery.trim() || undefined,
      customPins: cfg.customPins.length > 0 ? cfg.customPins : undefined,
      radiusMeters: cfg.radiusMeters,
      budget: effectiveBudget && effectiveBudget > 0 ? effectiveBudget : 15_000_000,
      currency: draft.currency || 'NGN',
      startDate: draft.window.startDate,
      endDate: draft.window.endDate,
      activeScenario: cfg.activeScenario,
      poiWeight: cfg.poiWeight,
      includeFloorReserve: cfg.includeFloorReserve,
      focusCorridor: cfg.focusCorridor.trim() || undefined,
    };
  };

  async function runPoiStrategy(overrides?: Partial<StrategyConfigState>) {
    strategyAbortRef.current?.abort();
    const controller = new AbortController();
    strategyAbortRef.current = controller;
    const reqGen = ++strategyReqGenRef.current;
    const payload = buildPoiStrategyPayload(overrides);

    setStrategyLoading(true);
    setStrategyError('');
    try {
      const result = await evaluatePoiStrategy(orgId, payload, controller.signal);
      if (controller.signal.aborted || reqGen !== strategyReqGenRef.current) return;
      lastStrategyRequestRef.current = payload;
      setPoiStrategy(result);
      if (result.mapBounds) {
        setFlyToTarget((prev) => ({
          latitude: result.mapBounds!.centerLat,
          longitude: result.mapBounds!.centerLng,
          zoom: 12,
          version: (prev?.version ?? 0) + 1,
        }));
      }
    } catch (err) {
      if (controller.signal.aborted || reqGen !== strategyReqGenRef.current) return;
      setStrategyError(
        err instanceof Error
          ? err.message
          : t('Could not evaluate POI strategy.', 'Impossible d’évaluer la stratégie POI.'),
      );
    } finally {
      if (reqGen === strategyReqGenRef.current) {
        setStrategyLoading(false);
      }
    }
  }

  function applyStrategyScenario(scenarioId: StrategyScenarioId, sourceStrategy?: PoiStrategyResponse) {
    const current = sourceStrategy ?? poiStrategy;
    if (!current || !canPlan) return;
    const projected = projectStrategyScenario(current, scenarioId);
    const sc = projected.scenarios.find((s) => s.id === scenarioId);
    if (!sc || sc.selectedFaceIds.length === 0) return;
    const selectedSet = new Set(sc.selectedFaceIds);
    const nextFaces: AgencyDraftFace[] = projected.faces
      .filter((f) => selectedSet.has(f.faceId))
      .slice(0, MAX_DRAFT_FACES)
      .map((f) => ({ siteId: f.siteId, faceId: f.faceId }));
    if (nextFaces.length === 0) return;
    setHumanEditRevision((v) => v + 1);
    setDraft((prev) => ({ ...prev, faces: nextFaces }));
    setStrategyConfig((prev) => ({ ...prev, activeScenario: scenarioId }));
    setPoiStrategy(projected);
  }

  function toggleStrategyFace(siteId: string, faceId: string) {
    if (!canPlan) return;
    setHumanEditRevision((v) => v + 1);
    setDraft((prev) => {
      const exists = prev.faces.some((f) => f.faceId === faceId);
      if (exists) {
        return { ...prev, faces: prev.faces.filter((f) => f.faceId !== faceId) };
      }
      if (prev.faces.length >= MAX_DRAFT_FACES) return prev;
      return { ...prev, faces: [...prev.faces, { siteId, faceId }] };
    });
  }

  async function handleExportStrategy(format: 'pdf' | 'csv') {
    setExportingStrategy(format);
    setActionError('');
    try {
      const baseReq = lastStrategyRequestRef.current ?? buildPoiStrategyPayload();
      const exportReq: PoiStrategyRequest = {
        ...baseReq,
        activeScenario: poiStrategy?.activeScenarioId ?? baseReq.activeScenario,
      };
      await downloadStrategyExport(orgId, exportReq, format);
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : t('Could not export strategy file.', 'Impossible d’exporter le fichier.'),
      );
    } finally {
      setExportingStrategy(null);
    }
  }

  function handleRealtimeUiAction(action: RealtimeUiAction) {
    if (action.type === 'plot_poi_strategy') {
      const st = action.strategy;
      setPoiStrategy(st);
      const cats = Array.from(new Set(st.pois.map((p) => p.category)));
      const snapshotReq: PoiStrategyRequest = {
        country: st.country,
        city: st.city ?? undefined,
        categories: cats.length > 0 ? cats : ['supermarkets'],
        radiusMeters: st.radiusMeters,
        budget: st.budget,
        currency: st.currency,
        startDate: draft.window.startDate,
        endDate: draft.window.endDate,
        activeScenario: st.activeScenarioId,
        poiWeight: st.poiWeight,
        includeFloorReserve: st.includeFloorReserve,
      };
      lastStrategyRequestRef.current = snapshotReq;
      setStrategyConfig((prev) => ({
        ...prev,
        categories: cats.length > 0 ? cats : prev.categories,
        radiusMeters: st.radiusMeters,
        activeScenario: st.activeScenarioId,
        poiWeight: st.poiWeight,
        includeFloorReserve: st.includeFloorReserve,
      }));
    } else if (action.type === 'select_scenario') {
      setStrategyConfig((prev) => ({ ...prev, activeScenario: action.scenarioId }));
      setPoiStrategy((prev) => (prev ? projectStrategyScenario(prev, action.scenarioId) : prev));
    } else if (action.type === 'fly_to') {
      setFlyToTarget((prev) => ({
        latitude: action.latitude,
        longitude: action.longitude,
        zoom: action.zoom ?? 13,
        version: (prev?.version ?? 0) + 1,
      }));
    } else if (action.type === 'apply_faces_to_plan') {
      if (canPlan && action.faces.length > 0) {
        setDraft((prev) => ({
          ...prev,
          faces: action.faces.slice(0, MAX_DRAFT_FACES),
        }));
      }
    } else if (action.type === 'apply_acs_recommendation') {
      if (canPlan && action.faces.length > 0) {
        setDraft((prev) => {
          const otherCorridorFaces = prev.faces.filter((f) => !inCorridorFaceIds.has(f.faceId));
          const merged = [
            ...otherCorridorFaces,
            ...action.faces.filter((af) => !otherCorridorFaces.some((of) => of.faceId === af.faceId)),
          ].slice(0, MAX_DRAFT_FACES);
          return { ...prev, faces: merged };
        });
      }
    } else if (action.type === 'update_plan_faces') {
      if (canPlan) {
        setDraft((prev) => {
          if (action.mode === 'replace') {
            return { ...prev, faces: action.faces.slice(0, MAX_DRAFT_FACES) };
          }
          if (action.mode === 'remove') {
            const drop = new Set(action.faces.map((f) => f.faceId));
            return { ...prev, faces: prev.faces.filter((f) => !drop.has(f.faceId)) };
          }
          // add
          const existingIds = new Set(prev.faces.map((f) => f.faceId));
          const toAdd = action.faces.filter((f) => !existingIds.has(f.faceId));
          return {
            ...prev,
            faces: [...prev.faces, ...toAdd].slice(0, MAX_DRAFT_FACES),
          };
        });
      }
    } else if (action.type === 'open_tradeoff_drawer') {
      setSandboxOpen(action.open);
    } else if (action.type === 'sync_study') {
      setDraft((prev) => {
        const nextControls = {
          ...(prev.modelControls ?? DEFAULT_MODEL_CONTROLS),
          ...(action.center ? { center: action.center } : {}),
          ...(action.radiusKm ? { radiusKm: action.radiusKm } : {}),
          studyId: action.studyId,
        };
        return {
          ...prev,
          ...(action.budget && !prev.budget ? { budget: action.budget } : {}),
          modelControls: nextControls,
          ...(prev.planning && (action.center || action.radiusKm)
            ? {
                planning: {
                  ...prev.planning,
                  strategy: {
                    ...prev.planning.strategy,
                    geography: nextControls.center
                      ? { center: nextControls.center, radiusKm: nextControls.radiusKm }
                      : prev.planning.strategy.geography,
                  },
                },
              }
            : {}),
        };
      });
      if (action.openForecast) {
        setLayerVisibility((prev) => ({
          ...prev,
          recommendedBoards: true,
          trafficFlows: true,
          corridorRings: true,
        }));
        setRailCollapsed(false);
        setInspectedSiteId(null);
        setMixLens('audience');
        setPlanStage('mix');
      }
    } else if (action.type === 'set_daypart') {
      setDaypart(action.daypart);
    } else if (action.type === 'open_tab') {
      setRailCollapsed(false);
      setInspectedSiteId(null);
      if (action.tab === 'inventory') {
        setRailTab('inventory');
      } else if (action.tab === 'models') {
        setMixLens('audience');
        setPlanStage('mix');
      } else if (action.tab === 'strategy') {
        setCommercial({ ...DEFAULT_COMMERCIAL_CONFIG, ...commercial, poiFocusEnabled: true, version: 1 });
        setMixLens('poi');
        setPlanStage('mix');
      } else {
        setRailTab('plan');
        if (action.stage) {
          setPlanStage(action.stage);
        }
      }
    } else if (action.type === 'pin_places') {
      setPinnedPlaces((prev) =>
        action.mode === 'append'
          ? [...prev, ...action.places.filter((p) => !prev.some((x) => x.id === p.id))]
          : action.places,
      );
      setLayerVisibility((prev) => ({ ...prev, customPlaces: true }));
      if (action.fitMap !== false) {
        setPinnedPlacesVersion((v) => v + 1);
      }
    } else if (action.type === 'clear_pinned_places') {
      setPinnedPlaces([]);
    } else if (action.type === 'set_map_layers') {
      setLayerVisibility((prev) => {
        const next: MapLayerVisibility = {
          ...prev,
          ...action.layers,
          ...(action.focusSiteIds !== undefined ? { focusSiteIds: action.focusSiteIds } : {}),
        };
        if (typeof action.layers.relevantOnly === 'boolean') {
          next.unselectedBoards = !action.layers.relevantOnly;
        }
        return next;
      });
    } else if (action.type === 'download_plan_export') {
      const latestVer = campaignPlanStatus?.versions?.[0];
      void (async () => {
        try {
          if (latestVer) {
            if (action.format === 'pptx_pitch') {
              await downloadPlanPitchDeckPptx(latestVer.id, orgId);
            } else if (action.format === 'svg_chart') {
              await downloadPlanCostReachChartSvg(latestVer.id, orgId);
            } else {
              await downloadPlanScheduleXlsx(
                latestVer.id,
                action.format === 'xlsx_agency' ? 'agency' : 'client',
                orgId,
              );
            }
          } else if (draft.faces.length > 0) {
            const baseAud =
              study.result?.audience.status !== 'unavailable'
                ? study.result?.audience.scenarios.find((s) => s.id === 'base')
                : undefined;
            const payload = {
              campaignName:
                commercial.campaignName?.trim() || work.meta?.name || 'OOH Buying Intention',
              clientOrgId: commercial.clientOrgId ?? null,
              strategySummary:
                action.strategySummary?.trim() ||
                draft.planning?.strategy?.summary ||
                draft.planning?.brief?.summary ||
                null,
              countryCode: draft.country || 'NG',
              currency: draft.currency || 'NGN',
              flightStart: draft.window.startDate || null,
              flightEnd: draft.window.endDate || null,
              budget: parseAmount(draft.budget),
              commercial,
              audience: baseAud
                ? {
                    targetDescription: draft.audiencePlan?.targetAudience || 'Target audience',
                    modeledOts: baseAud.modeledOtsImpressions,
                    reach1Plus: baseAud.reach1Plus,
                    reachNPlus: baseAud.reachNPlus,
                    targetThreshold: Number(threshold) || 4,
                    avgFrequency: baseAud.averageOtsFrequency,
                    localCoverage1PlusPct: study.result?.composite.localCoverage1PlusPct ?? null,
                    localCoverageNPlusPct: study.result?.composite.localCoverageNPlusPct ?? null,
                    feederReach1Plus: study.result?.composite.feederReach1Plus ?? null,
                    corridorCeiling1PlusPct:
                      study.result?.composite.corridorCeiling?.localReach1PlusPct ?? null,
                    distribution: baseAud.distribution,
                    mixComparison: study.result?.composite
                      ? {
                          frontier: (study.result.composite.frontier ?? []).map((pt) => ({
                            cost: pt.cost,
                            faceCount: pt.faceIds.length,
                            reach1Plus: pt.reach1Plus,
                            reachNPlus: pt.reachNPlus ?? null,
                          })),
                          efficientMix: study.result.composite.frontierKnee
                            ? {
                                cost: study.result.composite.frontierKnee.cost,
                                faceCount: study.result.composite.frontierKnee.faceCount,
                                reach1Plus: study.result.composite.frontierKnee.reach1Plus,
                                reachNPlus: study.result.composite.frontierKnee.reachNPlus ?? null,
                                spendSavedPct: study.result.composite.frontierKnee.spendSavedPct,
                                reachCapturePct:
                                  study.result.composite.frontierKnee.objectiveCapturePct,
                              }
                            : null,
                          maxReachMix:
                            study.result.composite.totalCost > 0 &&
                            (study.result.composite.totalReach1Plus ?? 0) > 0
                              ? {
                                  cost: study.result.composite.totalCost,
                                  faceCount: study.result.composite.selectedFaceIds.length,
                                  reach1Plus: study.result.composite.totalReach1Plus ?? 0,
                                  reachNPlus: study.result.composite.totalReachNPlus ?? null,
                                }
                              : null,
                        }
                      : null,
                  }
                : null,
              faces: shortlist.map((item) => ({
                siteId: item.ref.siteId,
                faceId: item.ref.faceId,
                startDate: draft.window.startDate || null,
                endDate: draft.window.endDate || null,
                indicativeMediaCost:
                  item.estimate?.status === 'ready' ? item.estimate.amount : null,
              })),
            };
            if (action.format === 'pptx_pitch') {
              await downloadDraftPitchDeckPptx(payload, orgId);
            } else if (action.format === 'svg_chart') {
              await downloadDraftCostReachChartSvg(payload, orgId);
            } else {
              await downloadDraftScheduleXlsx(
                payload,
                action.format === 'xlsx_agency' ? 'agency' : 'client',
                orgId,
              );
            }
          }
          setWorkspaceNotice({
            tone: 'info',
            message: t(
              'Downloaded your shareable Buying Intention & Strategy deliverable.',
              'Dossier de stratégie et d’intention d’achat téléchargé.',
            ),
          });
        } catch (err) {
          setWorkspaceNotice({
            tone: 'warning',
            message:
              err instanceof Error
                ? err.message
                : t('Could not download export.', 'Impossible de télécharger le fichier.'),
          });
        }
      })();
    } else if (action.type === 'update_plan_brief') {
      if (action.minimumOpportunities !== undefined) {
        setThresholdEdit(null);
      }
      setDraft((prev) => {
        const curPlanning = prev.planning ?? {
          version: 1 as const,
          brief: { summary: '' },
          targetGroup: {
            description: prev.audiencePlan?.targetAudience ?? '',
            rationale: '',
            criteria: prev.modelControls?.target ?? {},
          },
          strategy: { summary: '', rationale: '' },
          origin: 'manual' as const,
        };

        let nextTargetGroup = curPlanning.targetGroup;
        let hasStructuredTarget = false;
        if (action.target) {
          hasStructuredTarget = true;
          const prevCriteria = curPlanning.targetGroup.criteria ?? {};
          const nextCriteria = {
            ...prevCriteria,
            ...(action.target.sex !== undefined
              ? { sex: action.target.sex ?? undefined }
              : {}),
            ...(action.target.ageBands !== undefined
              ? { ageBands: action.target.ageBands }
              : {}),
            ...(action.target.secGroups !== undefined
              ? {
                  sec:
                    action.target.secGroups.length > 0
                      ? { groups: action.target.secGroups }
                      : undefined,
                }
              : {}),
          };
          nextTargetGroup = {
            ...curPlanning.targetGroup,
            ...(action.target.description !== undefined
              ? { description: action.target.description }
              : {}),
            criteria: nextCriteria,
          };
        }

        let nextSecondaryGroup = curPlanning.secondaryTargetGroup;
        if (action.secondaryTarget === null) {
          nextSecondaryGroup = undefined;
        } else if (action.secondaryTarget) {
          const prevSecCriteria = curPlanning.secondaryTargetGroup?.criteria ?? {};
          nextSecondaryGroup = {
            description:
              action.secondaryTarget.description ??
              curPlanning.secondaryTargetGroup?.description ??
              '',
            rationale: curPlanning.secondaryTargetGroup?.rationale ?? '',
            criteria: {
              ...prevSecCriteria,
              ...(action.secondaryTarget.sex !== undefined
                ? { sex: action.secondaryTarget.sex ?? undefined }
                : {}),
              ...(action.secondaryTarget.ageBands !== undefined
                ? { ageBands: action.secondaryTarget.ageBands }
                : {}),
              ...(action.secondaryTarget.secGroups !== undefined
                ? {
                    sec:
                      action.secondaryTarget.secGroups.length > 0
                        ? { groups: action.secondaryTarget.secGroups }
                        : undefined,
                  }
                : {}),
            },
          };
        }

        const nextStrategy = {
          ...curPlanning.strategy,
          ...(action.objective ? { objective: action.objective } : {}),
          ...(action.reachWeight !== undefined ? { reachWeight: action.reachWeight } : {}),
          ...(action.minimumOpportunities !== undefined
            ? { minimumOpportunities: action.minimumOpportunities }
            : {}),
          ...(action.coverageGoalPct !== undefined
            ? { coverageGoalPct: action.coverageGoalPct }
            : {}),
        };

        const nextAudiencePlan = {
          ...DEFAULT_AUDIENCE,
          ...prev.audiencePlan,
          ...(hasStructuredTarget ? { targetAudience: '' } : {}),
          ...(action.objective ? { objective: action.objective } : {}),
          ...(action.reachWeight !== undefined ? { reachWeight: action.reachWeight } : {}),
          ...(action.minimumOpportunities !== undefined
            ? { minimumOpportunities: String(action.minimumOpportunities) }
            : {}),
        };

        return {
          ...prev,
          ...(action.budget ? { budget: action.budget } : {}),
          ...(action.currency ? { currency: action.currency } : {}),
          ...(action.startDate || action.endDate
            ? {
                window: {
                  startDate: action.startDate ?? prev.window.startDate,
                  endDate: action.endDate ?? prev.window.endDate,
                },
              }
            : {}),
          audiencePlan: nextAudiencePlan,
          planning: {
            ...curPlanning,
            targetGroup: nextTargetGroup,
            secondaryTargetGroup: nextSecondaryGroup,
            strategy: nextStrategy,
          },
          modelControls: {
            ...(prev.modelControls ?? DEFAULT_MODEL_CONTROLS),
            target: nextTargetGroup.criteria,
            secondaryTarget: nextSecondaryGroup?.criteria,
          },
        };
      });
    }
  }

  // Probe agent & OpenAI Realtime voice availability once per org (hidden by default unless enabled for org)
  useEffect(() => {
    const controller = new AbortController();
    setRealtimeAvailable(false);
    setVoiceOpen(false);
    setRailCollapsed(false);
    void fetchAgentStatus(orgId, controller.signal).then(
      (st) => setRealtimeAvailable(Boolean(st.realtimeAvailable)),
      () => setRealtimeAvailable(false),
    );
    return () => controller.abort();
  }, [orgId]);

  // Load real OSM POI categories & run default Strategy evaluation when POI lens opens in Stage 2 (Mix)
  useEffect(() => {
    if (!(railTab === 'plan' && planStage === 'mix' && mixLens === 'poi')) return;
    const controller = new AbortController();
    setPoiCategoriesLoading(true);
    void fetchPoiCategories(orgId, strategyCountry, strategyCity, controller.signal)
      .then((res) => setPoiCategories(res.categories))
      .catch(() => undefined)
      .finally(() => setPoiCategoriesLoading(false));

    const autoKey = `${orgId}:${strategyCountry}:${strategyCity ?? ''}`;
    if (autoStrategyLoadedRef.current !== autoKey && !poiStrategy && !strategyLoading) {
      autoStrategyLoadedRef.current = autoKey;
      void runPoiStrategy();
    }
    return () => controller.abort();
  }, [railTab, planStage, mixLens, orgId, strategyCountry, strategyCity]);

  const activePoiScenario =
    poiStrategy?.scenarios.find((s) => s.id === poiStrategy.activeScenarioId) ??
    poiStrategy?.scenarios[0] ??
    null;

  const briefPoiSummary = activePoiScenario
    ? t(
        `POIs · ${poiStrategy!.radiusMeters}m · ${activePoiScenario.poisCovered}/${activePoiScenario.totalPois}`,
        `POI · ${poiStrategy!.radiusMeters} m · ${activePoiScenario.poisCovered}/${activePoiScenario.totalPois}`,
      )
    : null;

  function handleToggleMapLayer(key: keyof MapLayerVisibility) {
    setLayerVisibility((prev) => {
      if (key === 'relevantOnly') {
        const nextRelevant = prev.unselectedBoards;
        return {
          ...prev,
          relevantOnly: nextRelevant,
          unselectedBoards: !nextRelevant,
          ...(!nextRelevant ? { focusSiteIds: null, boardFormat: 'all' } : {}),
        };
      }
      if (key === 'boardFormat' || key === 'focusSiteIds') return prev;
      const nextVal = !prev[key];
      return {
        ...prev,
        [key]: nextVal,
        ...(key === 'unselectedBoards'
          ? {
              relevantOnly: !nextVal,
              ...(nextVal ? { focusSiteIds: null, boardFormat: 'all' } : {}),
            }
          : {}),
      };
    });
  }

  const liveScreenState = useMemo<LiveScreenState>(() => {
    const inspectedSite = inspectedSiteId
      ? mapSites.find((s) => s.id === inspectedSiteId) ?? null
      : null;
    const jobStatus = study.job?.status;
    const studyStatus: NonNullable<LiveScreenState['studyState']>['status'] =
      jobStatus === 'queued' ||
      jobStatus === 'running' ||
      jobStatus === 'ready' ||
      jobStatus === 'failed'
        ? jobStatus
        : 'idle';
    const effectiveResult = study.result ?? study.job?.result ?? null;
    return {
      activeTab: railTab,
      activeStage: planStage,
      daypart,
      ...(mapViewport ? { viewport: mapViewport } : {}),
      layers: layerVisibility,
      inspectedSite: inspectedSite
        ? { id: inspectedSite.id, name: inspectedSite.name, format: inspectedSite.format }
        : null,
      pinnedPlacesCount: pinnedPlaces.length,
      pinnedPlaceNames: pinnedPlaces.slice(0, 10).map((p) => p.name),
      poiSummary:
        poiStrategy && activePoiScenario
          ? {
              totalPois: activePoiScenario.totalPois,
              coveredPois: activePoiScenario.poisCovered,
              radiusMeters: poiStrategy.radiusMeters,
              activeScenario: activePoiScenario.id,
              categories: Array.from(new Set(poiStrategy.pois.map((p) => p.category))),
            }
          : null,
      studyState: {
        studyId: study.job?.id ?? draft.modelControls?.studyId ?? null,
        status: studyStatus,
        resultStatus: effectiveResult?.status ?? null,
        progress: study.job?.progress ?? null,
        picksCount: effectiveResult?.composite?.selectedFaceIds?.length,
        recommendedTotalCost: effectiveResult?.composite?.totalCost,
        recommendedReach1Plus: effectiveResult?.composite?.totalReach1Plus,
        recommendedReachNPlus: effectiveResult?.composite?.totalReachNPlus,
        localCoverage1PlusPct: effectiveResult?.composite?.localCoverage1PlusPct ?? null,
        localCoverageNPlusPct: effectiveResult?.composite?.localCoverageNPlusPct ?? null,
        corridorCeiling1PlusPct: effectiveResult?.composite?.corridorCeiling?.localReach1PlusPct ?? null,
        frontierKneeFaces: effectiveResult?.composite?.frontierKnee?.faceCount ?? null,
        frontierKneeSpendSavedPct: effectiveResult?.composite?.frontierKnee?.spendSavedPct ?? null,
        targetPopulation: effectiveResult?.targeting?.population ?? null,
        error: study.job?.error?.message ?? (study.error || null),
      },
      targetSummary: (() => {
        const crit = draft.planning?.targetGroup.criteria ?? modelControls.target ?? {};
        return {
          description:
            draft.planning?.targetGroup.description ||
            audienceLabels(crit, locale).join(' · ') ||
            t('All adults', 'Tous adultes'),
          sex: crit.sex ?? null,
          ageBands: crit.ageBands ?? [],
          secGroups: crit.sec?.groups ?? [],
          coverageGoalPct: draft.planning?.strategy.coverageGoalPct ?? null,
          secondaryDescription: draft.planning?.secondaryTargetGroup?.description || null,
        };
      })(),
    };
  }, [
    railTab,
    daypart,
    mapViewport,
    layerVisibility,
    inspectedSiteId,
    mapSites,
    pinnedPlaces,
    poiStrategy,
    activePoiScenario,
    study.job,
    study.result,
    study.error,
    draft.modelControls?.studyId,
    draft.planning?.targetGroup.criteria,
    draft.planning?.targetGroup.description,
    draft.planning?.secondaryTargetGroup?.description,
    draft.planning?.strategy.coverageGoalPct,
    modelControls.target,
    locale,
  ]);

  useUnsavedNavigation(
    work.saveState === 'saving' ||
      (work.status === 'ready' && !work.tabSaved && hasRecoverableTabWork(draft, work.meta)),
    t('Leave this page with unsaved changes?', 'Quitter cette page sans enregistrer ?'),
  );

  // Hide Clear-mix Undo as soon as the planner starts building a new mix (#1150)
  useEffect(() => {
    if (workspaceNotice?.undoMix && draft.faces.length > 0) {
      setWorkspaceNotice(null);
    }
  }, [draft.faces.length, workspaceNotice?.undoMix]);

  if (work.status === 'loading') return <AccountLoading locale={locale} />;
  if (work.status === 'error')
    return (
      <JourneyGate>
        <h1>{t('This plan could not be opened', 'Impossible d’ouvrir ce plan')}</h1>
        <button type="button" className="journey-button" onClick={work.retry}>
          {t('Try again', 'Réessayer')}
        </button>
        <Link className="journey-button" href="/dashboard">
          {t('Back to dashboard', 'Retour au tableau de bord')}
        </Link>
      </JourneyGate>
    );

  const studyAreaOverlay =
    activeCenter && (study.result || (railTab === 'plan' && planStage === 'mix'))
      ? { center: activeCenter, radiusKm: modelControls.radiusKm }
      : null;

  function resetLocalWorkspaceChrome() {
    setCampaignPlanStatus(null);
    setPoiStrategy(null);
    setPinnedPlaces([]);
    setLocationStudies({});
    setInspectedSiteId(null);
    setActiveLocationId(null);
    setLayerVisibility({
      unselectedBoards: true,
      recommendedBoards: true,
      inPlanBoards: true,
      pois: true,
      poiRings: true,
      trafficFlows: true,
      corridorRings: true,
      customPlaces: true,
      boardFormat: 'all',
      relevantOnly: false,
      focusSiteIds: null,
    });
    setMixLens('audience');
    setPlanStageState('brief');
    setRailTab('plan');
  }

  /**
   * Stage 2 non-destructive 'Clear mix' (#1143, #1150): removes only the selected boards
   * and forecast link while keeping brief, client, budget, flight dates, audience targets,
   * pinned places, and POI strategy intact — with 1-click Undo restoring both boards and studyId.
   */
  function handleClearMix() {
    const prevFaces = draft.faces;
    const prevStudyId = draft.modelControls?.studyId;
    setDraft((current) => ({
      ...current,
      faces: [],
      modelControls: current.modelControls
        ? { ...current.modelControls, studyId: undefined }
        : undefined,
    }));
    setLocationStudies({});
    setInspectedSiteId(null);
    setWorkspaceNotice({
      tone: 'info',
      message: t(
        `Cleared mix${prevFaces.length > 0 ? ` (${prevFaces.length} ${prevFaces.length === 1 ? 'face' : 'faces'})` : ''} — brief, POIs, and audience kept.`,
        `Mix effacé${prevFaces.length > 0 ? ` (${prevFaces.length} faces)` : ''} — brief, POI et cible conservés.`,
      ),
      ...(prevFaces.length > 0 || prevStudyId
        ? { undoMix: { faces: prevFaces, studyId: prevStudyId } }
        : {}),
    });
  }

  /**
   * Non-destructive one-click 'Start over' (#1143):
   * - If linked to an org campaign with holds/versions, leaves it untouched and explicitly names it + hold count.
   * - Otherwise auto-saves recoverable work as a draft in My Plans before opening a clean Stage 1.
   */
  async function handleStartOver() {
    if (startingOver) return;
    setStartingOver(true);
    setWorkspaceNotice(null);
    try {
      const linkedCampaignName =
        campaignPlanStatus?.campaignName ||
        commercial.campaignName ||
        work.meta?.name ||
        t('Previous campaign', 'Campagne précédente');
      const activeHoldsCount = campaignPlanStatus
        ? campaignPlanStatus.holds.heldCount +
          campaignPlanStatus.holds.requestedCount +
          campaignPlanStatus.holds.confirmedCount
        : 0;

      if (commercial.linkedCampaignId) {
        // #1149: If the planner edited the brief/mix/terms since opening the held campaign
        // (before locking the next version), auto-save those WIP edits to My Plans first
        // so Start over never discards unversioned work.
        const currentSig = planningDraftSignature(draft);
        const hasUnsavedCampaignEdits =
          hydratedCampaignSigRef.current != null
            ? currentSig !== hydratedCampaignSigRef.current
            : hasRecoverableTabWork(draft, work.meta);
        let savedWipName: string | null = null;
        if (hasUnsavedCampaignEdits && canPlan) {
          const wipName = `${linkedCampaignName} (${t('WIP edits', 'Modifs en cours')})`;
          const saved = await work.save(wipName, !work.meta?.recordId);
          if (!saved) {
            setWorkspaceNotice({
              tone: 'warning',
              message: t(
                'Could not auto-save your edits to My Plans. Save manually before starting over.',
                'Impossible d’enregistrer automatiquement vos modifications. Enregistrez manuellement avant de recommencer.',
              ),
            });
            return;
          }
          savedWipName = wipName;
        }

        const holdMsg =
          activeHoldsCount > 0
            ? t(
                `${linkedCampaignName} keeps its ${activeHoldsCount} ${activeHoldsCount === 1 ? 'hold' : 'holds'} in My Plans.`,
                `${linkedCampaignName} conserve ses ${activeHoldsCount} options dans Mes Plans.`,
              )
            : t(
                `${linkedCampaignName} remains safely saved in My Plans.`,
                `${linkedCampaignName} reste enregistrée dans Mes Plans.`,
              );
        const notice = {
          tone: 'warning' as const,
          message: savedWipName
            ? t(
                `Saved unsaved edits as "${savedWipName}". ${holdMsg}`,
                `Modifications enregistrées sous « ${savedWipName} ». ${holdMsg}`,
              )
            : holdMsg,
        };
        hydratedCampaignSigRef.current = null;
        work.resetDraft();
        resetLocalWorkspaceChrome();
        setWorkspaceNotice(notice);
        if (intent.draftId || intent.campaignId || intent.view || intent.focus) {
          try {
            sessionStorage.setItem('abonten.planner.flash-notice', JSON.stringify(notice));
          } catch {}
          router.replace('/planner?new=1');
        }
        return;
      }

      const hasWork =
        hasRecoverableTabWork(draft, work.meta) ||
        draft.faces.length > 0 ||
        Boolean(commercial.campaignName?.trim());

      if (hasWork && canPlan) {
        const autoName =
          commercial.campaignName?.trim() ||
          work.meta?.name?.trim() ||
          `${market?.name ?? draft.country} ${t('Working Plan', 'Plan en cours')} (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
        const saved = await work.save(autoName, !work.meta?.recordId);
        if (!saved) {
          setWorkspaceNotice({
            tone: 'warning',
            message: t(
              'Could not auto-save your current work to My Plans. Save manually before starting over.',
              'Impossible d’enregistrer automatiquement votre travail. Enregistrez manuellement avant de recommencer.',
            ),
          });
          return;
        }
        const notice = {
          tone: 'info' as const,
          message: t(
            `Saved "${autoName}" to My Plans and started a clean plan.`,
            `« ${autoName} » enregistré dans Mes Plans — nouveau plan prêt.`,
          ),
        };
        work.resetDraft();
        resetLocalWorkspaceChrome();
        setWorkspaceNotice(notice);
        if (intent.draftId || intent.campaignId || intent.view || intent.focus) {
          try {
            sessionStorage.setItem('abonten.planner.flash-notice', JSON.stringify(notice));
          } catch {}
          router.replace('/planner?new=1');
        }
      } else {
        work.resetDraft();
        resetLocalWorkspaceChrome();
        if (intent.draftId || intent.campaignId || intent.view || intent.focus) {
          router.replace('/planner?new=1');
        }
      }
    } finally {
      setStartingOver(false);
    }
  }

  return (
    <main className="planning-journey buyer-workspace">
      <header className="journey-toolbar">
        <Link href="/dashboard" className="journey-logo" aria-label="Abonten">
          <span className="font-black tracking-tight">
            abonten<span className="text-primary">.</span>
          </span>
        </Link>
        <button
          type="button"
          className="journey-button"
          data-testid="back-to-my-plans-btn"
          onClick={() => {
            if (!confirmUnsavedNavigation()) return;
            router.push('/planner');
          }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{t('My Plans', 'Mes Plans')}</span>
        </button>
        <button
          type="button"
          className="journey-button"
          data-testid="start-over-plan-btn"
          disabled={startingOver}
          title={t(
            'Auto-save current work to My Plans and open a clean Stage 1',
            'Enregistrer le travail dans Mes Plans et repartir d’un plan vierge',
          )}
          onClick={() => void handleStartOver()}
        >
          <RotateCcw size={14} aria-hidden="true" />
          <span>{startingOver ? t('Saving…', 'Enregistrement…') : t('Start over', 'Recommencer')}</span>
        </button>
        <Link
          href="/campaigns"
          className="journey-button"
          aria-label={t('Campaigns & Bookings', 'Campagnes et réservations')}
        >
          <ClipboardList size={15} aria-hidden="true" />
          <span>{t('Campaigns', 'Campagnes')}</span>
        </Link>
        <label className="journey-organization">
          <span className="sr-only">{t('Active workspace', 'Espace actif')}</span>
          <select
            value={orgId}
            disabled={switching || auth.organizations.length < 2}
            onChange={(event) => void switchOrg(event.target.value)}
          >
            {auth.organizations.map((item) => (
              <option key={item.organizationId} value={item.organizationId}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className="journey-search">
          <Search size={16} />
          <span className="sr-only">
            {t('Search boards or locations', 'Rechercher un panneau ou un lieu')}
          </span>
          <input
            type="search"
            maxLength={200}
            value={draft.query}
            placeholder={t('Search boards, roads, or cities…', 'Rechercher un panneau, axe ou ville…')}
            onChange={(event) => {
              setDraft((current) => ({ ...current, query: event.target.value }));
              setPage(1);
              setInspectedSiteId(null);
              setRailTab('inventory');
            }}
          />
        </label>
        <label className="journey-language journey-button">
          <span className="sr-only">{t('Language', 'Langue')}</span>
          <select
            value={locale}
            disabled={language.saving}
            onChange={(event) => {
              void language.setLocale(event.target.value === 'fr' ? 'fr' : 'en').catch(() => {
                setActionError(t('Could not save language preference.', 'Erreur de langue.'));
              });
            }}
          >
            <option value="en">EN</option>
            <option value="fr">FR</option>
          </select>
        </label>
        {realtimeAvailable && (
          <button
            type="button"
            className={`journey-button journey-toolbar-voice${voiceOpen ? ' is-live-voice' : ''}`}
            aria-pressed={voiceOpen}
            aria-label={t('Live Voice Co-Planner', 'Co-Planificateur vocal en direct')}
            data-testid="toolbar-live-voice-btn"
            onClick={() => {
              setVoiceOpen((open) => {
                const next = !open;
                setRailCollapsed(next);
                if (next) {
                  setChatOpen(false);
                  setMobilePane('map');
                }
                return next;
              });
            }}
          >
            <Mic size={15} />
            <span>{voiceOpen ? t('Voice Live', 'Vocal actif') : t('Live Voice', 'Vocal live')}</span>
          </button>
        )}
        <button
          type="button"
          className={`journey-button journey-toolbar-assistant${chatOpen ? ' is-active-btn' : ''}`}
          aria-pressed={chatOpen}
          aria-label={t('Assistant', 'Assistant')}
          onClick={() => setChatOpen((open) => !open)}
        >
          <MessageSquare size={15} />
          <span>{t('Assistant', 'Assistant')}</span>
        </button>
        <button
          type="button"
          className="journey-icon journey-theme"
          aria-label={
            theme === 'dark'
              ? t('Switch to light mode', 'Activer le thème clair')
              : t('Switch to dark mode', 'Activer le thème sombre')
          }
          onClick={toggle}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
      </header>

      {!(railTab === 'plan' && planStage === 'brief') && (
        <CampaignBriefBar
          locale={locale}
          draft={draft}
          threshold={threshold}
          open={false}
          onToggle={() => {
            setRailCollapsed(false);
            setInspectedSiteId(null);
            setPlanStage('brief');
            setMobilePane('rail');
          }}
          poiSummary={commercial.poiFocusEnabled || poiStrategy ? briefPoiSummary : null}
          onOpenStrategy={
            commercial.poiFocusEnabled || poiStrategy
              ? () => {
                  setRailCollapsed(false);
                  setInspectedSiteId(null);
                  setMixLens('poi');
                  setPlanStage('mix');
                  setMobilePane('rail');
                }
              : undefined
          }
        />
      )}

      <section
        ref={stageRef}
        className={`buyer-stage agency-map-stage${chatOpen ? ' has-assistant' : ''}${railCollapsed ? ' is-rail-collapsed' : ''}`}
        data-mobile-pane={mobilePane}
      >
        {!railCollapsed && (
        <aside className="buyer-rail" data-map-panel="rail" aria-label={t('Buying workspace', 'Espace d’achat')}>
          {inspectedSiteId ? (
            <BoardInspector
              site={inspectedSite}
              status={inspectedStatus}
              locale={locale}
              t={t}
              window={draft.window}
              currency={draft.currency}
              shortlist={draft.faces}
              availabilityFor={facts.availability}
              studyResult={study.result}
              daypart={daypart}
              recommendedFaceIds={recommendedFaceIds}
              canPlan={canPlan}
              inCorridor={Boolean(
                inspectedSite &&
                  activeCenter &&
                  coordinates(inspectedSite) &&
                  insideCatchment(coordinates(inspectedSite)!, activeCenter, modelControls.radiusKm),
              )}
              onBack={() => setInspectedSiteId(null)}
              onToggleFace={toggleInspectorFace}
              onCenterStudy={() => {
                const pt = coordinates(inspectedSite);
                if (pt) {
                  setModelControls({ ...modelControls, center: pt });
                  setInspectedSiteId(null);
                  setMixLens('audience');
                  setPlanStage('mix');
                }
              }}
              onRunModels={() => {
                setInspectedSiteId(null);
                setMixLens('audience');
                setPlanStage('mix');
                if (study.canRun && !study.pending) void study.run();
              }}
              onRetry={() => facts.retry(inspectedSiteId)}
            />
          ) : (
            <>
              <nav className="buyer-tabs" role="tablist" aria-label={t('Workspace sections', 'Sections')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === 'plan'}
                  className={railTab === 'plan' ? 'is-active' : ''}
                  data-testid="rail-tab-plan"
                  onClick={() => setRailTab('plan')}
                >
                  <ClipboardList size={15} aria-hidden="true" />
                  <span>{t('Plan', 'Plan')}</span>
                  {draft.faces.length > 0 && <small className="is-count">{draft.faces.length}</small>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={railTab === 'inventory'}
                  className={railTab === 'inventory' ? 'is-active' : ''}
                  data-testid="rail-tab-inventory"
                  onClick={() => setRailTab('inventory')}
                >
                  <Layers size={15} aria-hidden="true" />
                  <span>{t('Inventory', 'Inventaire')}</span>
                  <small>{filteredInventory.total}</small>
                </button>
              </nav>

              {railTab === 'plan' && (
                <div
                  className="grid grid-cols-3 gap-1 border-b border-border bg-surface-2 px-3 py-2"
                  role="tablist"
                  aria-label={t('Plan stages', 'Étapes du plan')}
                  data-testid="plan-stage-stepper"
                >
                  {(
                    [
                      ['brief', '1', t('Brief', 'Brief')],
                      ['mix', '2', t('Mix', 'Mix')],
                      ['hold_send', '3', t('Hold & Send', 'Options & Envoi')],
                    ] as const
                  ).map(([stageKey, numLabel, label]) => {
                    const active = planStage === stageKey;
                    const completed =
                      (stageKey === 'brief' && (draft.faces.length > 0 || Boolean(study.result))) ||
                      (stageKey === 'mix' && draft.faces.length > 0 && planStage === 'hold_send');
                    return (
                      <button
                        key={stageKey}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`plan-stage-${stageKey}`}
                        onClick={() => setPlanStage(stageKey)}
                        className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition-colors ${
                          active
                            ? 'border-primary bg-primary/15 text-foreground'
                            : completed
                              ? 'border-success/40 bg-success/10 text-success'
                              : 'border-border bg-surface text-muted hover:text-foreground'
                        }`}
                      >
                        <span
                          className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                            active
                              ? 'bg-primary text-white'
                              : completed
                                ? 'bg-success text-white'
                                : 'bg-surface-2 text-muted'
                          }`}
                        >
                          {completed && !active ? <Check size={10} /> : numLabel}
                        </span>
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {workspaceNotice && (
                <div
                  role="status"
                  data-testid="workspace-reset-notice"
                  className={`mx-3 mt-2.5 flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-[11px] ${
                    workspaceNotice.tone === 'warning'
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : 'border-border bg-surface text-foreground'
                  }`}
                >
                  <span className="leading-snug">{workspaceNotice.message}</span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {workspaceNotice.undoMix && (
                      <button
                        type="button"
                        data-testid="undo-clear-mix-btn"
                        className="rounded border border-primary/40 bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-foreground hover:border-primary"
                        onClick={() => {
                          const restore = workspaceNotice.undoMix!;
                          setDraft((current) => ({
                            ...current,
                            faces: restore.faces,
                            ...(restore.studyId && current.modelControls
                              ? {
                                  modelControls: {
                                    ...current.modelControls,
                                    studyId: restore.studyId,
                                  },
                                }
                              : {}),
                          }));
                          setWorkspaceNotice(null);
                        }}
                      >
                        {t('Undo', 'Annuler')}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={t('Dismiss notice', 'Fermer')}
                      className="text-muted hover:text-foreground"
                      onClick={() => setWorkspaceNotice(null)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              <div className="buyer-rail-body">
                {railTab === 'plan' && planStage === 'brief' && (
                  <div className="flex flex-col gap-3 p-3" data-testid="plan-stage-brief-body">
                    <BriefCommercialSetup
                      locale={locale}
                      commercial={commercial}
                      onChange={setCommercial}
                      mustHaveSiteNames={mustHaveSiteNames}
                      onRemoveMustHave={(siteId) => toggleMustHaveSite(siteId)}
                    />
                    <JourneyBrief
                      key={work.replacementVersion}
                      orgId={orgId}
                      locale={locale}
                      draft={draft}
                      onChange={setDraft}
                      onMarket={setMarket}
                      minimumOpportunities={threshold}
                      onMinimumOpportunities={setThreshold}
                      clusterFrontiers={clusterFrontiers}
                    />
                  </div>
                )}

                {railTab === 'plan' && planStage === 'mix' && (
                  <div data-testid="plan-stage-mix-body">
                    {(commercial.poiFocusEnabled || poiStrategy) && (
                      <div
                        className="flex items-center gap-1.5 border-b border-border bg-surface-2 px-3 py-2"
                        role="tablist"
                        aria-label={t('Mix lens', 'Vue du mix')}
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mixLens === 'audience'}
                          data-testid="mix-lens-audience"
                          onClick={() => setMixLens('audience')}
                          className={`flex-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                            mixLens === 'audience'
                              ? 'border-primary bg-primary/15 text-foreground'
                              : 'border-border bg-surface text-muted hover:text-foreground'
                          }`}
                        >
                          {t('Audience Mix', 'Mix Audience')}
                        </button>
                        <button
                          type="button"
                          role="tab"
                          aria-selected={mixLens === 'poi'}
                          data-testid="mix-lens-poi"
                          onClick={() => setMixLens('poi')}
                          className={`flex-1 rounded-md border px-2.5 py-1 text-xs font-semibold ${
                            mixLens === 'poi'
                              ? 'border-primary bg-primary/15 text-foreground'
                              : 'border-border bg-surface text-muted hover:text-foreground'
                          }`}
                        >
                          {t('POI Proximity', 'Proximité POI')}
                        </button>
                      </div>
                    )}

                    {mixLens === 'poi' && (commercial.poiFocusEnabled || poiStrategy) ? (
                      <StrategyPanel
                        locale={locale}
                        country={strategyCountry}
                        city={strategyCity}
                        categories={poiCategories}
                        categoriesLoading={poiCategoriesLoading}
                        config={strategyConfig}
                        onConfigChange={(patch) => {
                          const next = { ...strategyConfig, ...patch };
                          setStrategyConfig(next);
                          if (
                            poiStrategy &&
                            patch.activeScenario &&
                            Object.keys(patch).length === 1
                          ) {
                            setPoiStrategy((prev) =>
                              prev ? projectStrategyScenario(prev, patch.activeScenario!) : prev,
                            );
                          } else if (
                            patch.radiusMeters !== undefined ||
                            patch.includeFloorReserve !== undefined ||
                            patch.categories !== undefined ||
                            patch.customPins !== undefined
                          ) {
                            void runPoiStrategy(patch);
                          }
                        }}
                        strategy={poiStrategy}
                        loading={strategyLoading}
                        error={strategyError}
                        onEvaluate={() => void runPoiStrategy()}
                        onOpenSandbox={() => setSandboxOpen(true)}
                        onApplyScenario={(scenarioId) => applyStrategyScenario(scenarioId)}
                        onExport={(fmt) => void handleExportStrategy(fmt)}
                        exporting={exportingStrategy}
                        onInspectSite={(siteId) => setInspectedSiteId(siteId)}
                        onFlyToPoi={(latitude, longitude) =>
                          setFlyToTarget((prev) => ({
                            latitude,
                            longitude,
                            zoom: 14,
                            version: (prev?.version ?? 0) + 1,
                          }))
                        }
                        onToggleFace={toggleStrategyFace}
                        selectedFaceIds={selectedFaceIdSet}
                        canPlan={canPlan}
                        realtimeAvailable={realtimeAvailable}
                        onStartVoice={() => {
                          setVoiceOpen(true);
                          setRailCollapsed(true);
                          setChatOpen(false);
                          setMobilePane('map');
                        }}
                      />
                    ) : (
                      <JourneyModel
                        locale={locale}
                        study={study}
                        candidateCount={candidates.length}
                        profiledCandidateCount={profiledCandidateCount}
                        omittedCandidates={omittedCandidates}
                        controls={modelControls}
                        onControls={setModelControls}
                        daypart={daypart}
                        objective={audience.objective}
                        reachWeight={audience.reachWeight}
                        onObjectiveChange={(nextObj, nextWeight) =>
                          setAudience({
                            objective: nextObj,
                            ...(nextWeight !== undefined ? { reachWeight: nextWeight } : {}),
                          })
                        }
                        minimumOpportunities={threshold}
                        onThresholdChange={setThreshold}
                        selectedFaceIds={draft.faces.map((f) => f.faceId)}
                        outOfCorridorCount={outOfCorridorCount}
                        budgetSummary={budgetSummary}
                        commercialSummary={planCommercialSummary}
                        currency={draft.currency}
                        corridorPresets={corridorPresets}
                        targetLocations={targetLocations}
                        activeLocationId={activeLocation?.id ?? null}
                        completedLocationIds={completedLocationIds}
                        activeLocationBudget={activeLocationBudget}
                        campaignRollup={campaignRollup}
                        onSelectLocation={(loc) => {
                          setActiveLocationId(loc.id);
                          setModelControls({ ...modelControls, center: undefined, studyId: undefined });
                        }}
                        onApplyRecommendation={applyRecommendation}
                        onInspectFace={(siteId) => setInspectedSiteId(siteId)}
                        onEditBrief={() => setPlanStage('brief')}
                      />
                    )}
                  </div>
                )}

                {railTab === 'plan' && planStage === 'hold_send' && (
                  <div data-testid="plan-stage-hold-send-body">
                    <PlanCart
                      orgId={orgId}
                      sourceDraftId={work.meta?.recordId ?? null}
                      locale={locale}
                      t={t}
                      draft={draft}
                      shortlist={shortlist}
                      budgetSummary={budgetSummary}
                      commercial={commercial}
                      commercialSummary={planCommercialSummary}
                      onCommercialChange={setCommercial}
                      campaignPlanStatus={campaignPlanStatus}
                      onRefreshCampaignStatus={refreshCampaignPlanStatus}
                      studyResult={study.result}
                      inCorridorFaceIds={inCorridorFaceIds}
                      modelControls={modelControls}
                      threshold={threshold}
                      canPlan={canPlan}
                      onSelectSite={(siteId) => setInspectedSiteId(siteId)}
                      onRemoveFace={(faceId) => {
                        setHumanEditRevision((v) => v + 1);
                        setDraft((c) => ({ ...c, faces: c.faces.filter((f) => f.faceId !== faceId) }));
                      }}
                      onUpdateDigitalSpots={updateDigitalSpots}
                      onCenterOnSite={(latitude, longitude) => {
                        setModelControls({ ...modelControls, center: { latitude, longitude } });
                        setMixLens('audience');
                        setPlanStage('mix');
                      }}
                      onSave={() => openSave(false)}
                      onSaveAlternative={() => openSave(true)}
                      onCompare={() => setCompareOpen(true)}
                    />
                  </div>
                )}

                {railTab === 'inventory' && (
                  <div className="inventory-pane">
                    <div className="catalog-chips" role="group" aria-label={t('Inventory filter', 'Filtre d’inventaire')}>
                      {(
                        [
                          ['partner', t('Partner Listed', 'Partenaires')],
                          ['all', t('All', 'Tous')],
                          ['demo', t('Demo', 'Démo')],
                          ['research', t('Research', 'Recherche')],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={catalog === key}
                          onClick={() => {
                            setCatalog(key);
                            setPage(1);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                      <select
                        aria-label={t('Format filter', 'Format')}
                        className="catalog-format-select"
                        value={draft.format}
                        onChange={(e) => {
                          setDraft((c) => ({ ...c, format: e.target.value }));
                          setPage(1);
                        }}
                      >
                        <option value="">{t('All formats', 'Tous formats')}</option>
                        <option value="static">{t('Static', 'Statique')}</option>
                        <option value="digital_led">{t('Digital LED', 'LED')}</option>
                        <option value="3d">3D</option>
                      </select>
                    </div>

                    {filteredInventory.status === 'loading' && (
                      <p role="status" className="journey-muted p-4">
                        {t('Loading boards…', 'Chargement des panneaux…')}
                      </p>
                    )}

                    {filteredInventory.status === 'error' && (
                      <div role="alert" className="journey-empty p-4">
                        <p>{t('Could not load inventory.', 'Impossible de charger l’inventaire.')}</p>
                        <button type="button" className="journey-button" onClick={filteredInventory.retry}>
                          {t('Retry', 'Réessayer')}
                        </button>
                      </div>
                    )}

                    {filteredInventory.status === 'ready' && filteredInventory.boards.length === 0 && (
                      <div className="plan-empty">
                        <p>{t('No boards match this filter.', 'Aucun panneau ne correspond.')}</p>
                        <button
                          type="button"
                          className="journey-text-button text-primary"
                          onClick={() => {
                            setCatalog('all');
                            setDraft((c) => ({ ...c, query: '', format: '' }));
                          }}
                        >
                          {t('Show all boards in market', 'Afficher tous les panneaux')}
                        </button>
                      </div>
                    )}

                    {filteredInventory.status === 'ready' && filteredInventory.boards.length > 0 && (
                      <ul className="buyer-board-list">
                        {filteredInventory.boards.map((board) => {
                          const thumb =
                            board.frontAssetId && board.frontAssetRef
                              ? siteThumbUrl({
                                  id: board.id,
                                  frontAssetId: board.frontAssetId,
                                  frontAssetRef: board.frontAssetRef,
                                })
                              : board.thumbnail && /^https?:\/\//.test(board.thumbnail)
                                ? { plain: board.thumbnail }
                                : null;
                          const studyFaces =
                            study.result?.faces.filter((f) => f.siteId === board.id) ?? [];
                          const bestPeriod = studyFaces
                            .map((f) => f.periods.find((p) => p.daypartId === daypart))
                            .filter((p): p is NonNullable<typeof p> => Boolean(p))
                            .sort((a, b) => (b.directionalDemand ?? -1) - (a.directionalDemand ?? -1))[0];
                          const isAcsPick = studyFaces.some((f) => recommendedFaceIds.has(f.faceId));
                          const faces = board.faces ?? [];
                          const digitalFace = faces.find((f) => f.pixelWidth && f.pixelHeight);

                          return (
                            <li
                              key={board.id}
                              className={`buyer-board-card${isAcsPick ? ' is-recommended' : ''}`}
                            >
                              <button
                                type="button"
                                className="buyer-board-main"
                                onClick={() => setInspectedSiteId(board.id)}
                              >
                                <div className="buyer-board-thumb">
                                  {thumb?.plain ? (
                                    <img src={thumb.plain} alt="" />
                                  ) : (
                                    <Monitor size={18} aria-hidden="true" />
                                  )}
                                </div>
                                <div className="buyer-board-info">
                                  <div className="buyer-board-title-row">
                                    <strong>{board.name}</strong>
                                    {isAcsPick && (
                                      <span className="buyer-badge is-gold">
                                        {t('ACS Pick', 'Choix ACS')}
                                      </span>
                                    )}
                                    {board.isDemo && (
                                      <span className="buyer-badge is-muted">{t('Demo', 'Démo')}</span>
                                    )}
                                    {board.isResearchReference && (
                                      <span className="buyer-badge is-muted">{t('Research', 'Recherche')}</span>
                                    )}
                                  </div>
                                  <small className="buyer-board-sub">
                                    {board.admin2Name && board.admin1Name
                                      ? `${board.admin2Name}, ${board.admin1Name}`
                                      : board.city || marketLabel(board.country, locale)}{' '}
                                    · {prettyFormat(board.format, locale)}
                                    {board.width && board.height
                                      ? ` · ${board.width}×${board.height}${board.units || 'm'}`
                                      : ''}
                                    {digitalFace
                                      ? ` · ${digitalFace.pixelWidth}×${digitalFace.pixelHeight}px`
                                      : ''}
                                  </small>
                                  <div className="buyer-board-bottom">
                                    <span className="buyer-board-rate">
                                      {startingRateText(board, locale, t, flightDays)}
                                    </span>
                                    {bestPeriod && (
                                      <span className="buyer-board-score">
                                        {bestPeriod.directionalDemand != null
                                          ? `${t('Demand', 'Dem.')} ${Math.round(bestPeriod.directionalDemand)}`
                                          : ''}
                                        {bestPeriod.viewabilityFit != null
                                          ? ` · ${t('Fit', 'Vis.')} ${Math.round(bestPeriod.viewabilityFit)}%`
                                          : ''}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </button>

                              {faces.length > 0 && (
                                <div className="buyer-face-chips">
                                  {faces.map((f) => {
                                    const inPlan = draft.faces.some((d) => d.faceId === f.id);
                                    const acsFace = recommendedFaceIds.has(f.id);
                                    return (
                                      <button
                                        key={f.id}
                                        type="button"
                                        disabled={!canPlan || (!inPlan && !f.bookable)}
                                        className={`face-chip${inPlan ? ' is-in-plan' : ''}${acsFace ? ' is-acs' : ''}`}
                                        onClick={() => toggleFaceQuick(board, f)}
                                      >
                                        {inPlan ? <Check size={11} /> : <Plus size={11} />}
                                        <span>
                                          {t('Face', 'Face')} {f.faceLabel}
                                        </span>
                                      </button>
                                    );
                                  })}
                                  <button
                                    type="button"
                                    className={`face-chip${mustHaveSiteIdSet.has(board.id) ? ' is-in-plan' : ''}`}
                                    title={t('Lock site as must-have', 'Marquer comme incontournable')}
                                    onClick={() => toggleMustHaveSite(board.id)}
                                  >
                                    <Lock size={10} aria-hidden="true" />
                                    <span>{mustHaveSiteIdSet.has(board.id) ? t('Must-Have', 'Incontournable') : t('Pin', 'Épingler')}</span>
                                  </button>
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}

                    {filteredInventory.status === 'ready' &&
                      filteredInventory.total > filteredInventory.pageSize && (
                        <nav
                          className="inventory-pagination"
                          aria-label={t('Inventory pages', 'Pagination de l’inventaire')}
                        >
                          <button
                            type="button"
                            disabled={page <= 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                          >
                            <ChevronLeft size={14} aria-hidden="true" />
                            <span>{t('Prev', 'Préc.')}</span>
                          </button>
                          <span className="inventory-pagination-meta">
                            {t(
                              `Page ${page} of ${Math.ceil(filteredInventory.total / filteredInventory.pageSize)} · ${filteredInventory.total} boards`,
                              `Page ${page} sur ${Math.ceil(filteredInventory.total / filteredInventory.pageSize)} · ${filteredInventory.total} panneaux`,
                            )}
                          </span>
                          <button
                            type="button"
                            disabled={
                              page >= Math.ceil(filteredInventory.total / filteredInventory.pageSize)
                            }
                            onClick={() =>
                              setPage((p) =>
                                Math.min(
                                  Math.ceil(filteredInventory.total / filteredInventory.pageSize),
                                  p + 1,
                                ),
                              )
                            }
                          >
                            <span>{t('Next', 'Suiv.')}</span>
                            <ChevronRight size={14} aria-hidden="true" />
                          </button>
                        </nav>
                      )}
                  </div>
                )}
              </div>

              {railTab === 'plan' && planStage === 'brief' && (
                <div className="flex items-center gap-2 border-t border-border bg-surface-2 p-3">
                  <button
                    type="button"
                    className="journey-button shrink-0"
                    disabled={!canPlan}
                    data-testid="stage1-save-draft-btn"
                    onClick={() => openSave()}
                  >
                    <Save size={14} aria-hidden="true" />
                    <span>{t('Save draft', 'Brouillon')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="stage1-next-cta"
                    className="journey-primary flex-1 flex items-center justify-center gap-2"
                    onClick={() => {
                      setMixLens('audience');
                      setPlanStage('mix');
                      if (study.canRun && !study.pending && !study.result) {
                        void study.run();
                      }
                    }}
                  >
                    <Sparkles size={15} aria-hidden="true" />
                    <span>{t('Forecast & Build Mix', 'Prévoir et construire le mix')}</span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}

              {railTab === 'plan' && planStage === 'mix' && (
                <div className="flex items-center gap-2 border-t border-border bg-surface-2 p-3">
                  <button
                    type="button"
                    data-testid="stage2-clear-mix-btn"
                    className="journey-button shrink-0"
                    disabled={draft.faces.length === 0 && !study.result}
                    title={t(
                      'Remove selected boards and forecast while keeping your brief, POIs, and audience',
                      'Effacer les panneaux et prévisions tout en conservant le brief, les POI et la cible',
                    )}
                    onClick={handleClearMix}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>{t('Clear mix', 'Vider mix')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="stage2-next-cta"
                    className="journey-primary flex-1 flex items-center justify-center gap-2"
                    onClick={() => setPlanStage('hold_send')}
                  >
                    <span>
                      {t('Continue to Hold & Send', 'Continuer vers Options & Envoi')}
                      {draft.faces.length > 0 ? ` (${draft.faces.length})` : ''}
                    </span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
              )}

              {railTab === 'inventory' && (
                <div
                  className="flex items-center justify-between gap-2 border-t border-border bg-surface-2 px-3 py-2.5"
                  data-testid="inventory-back-to-plan-bar"
                >
                  <div className="min-w-0 text-xs">
                    <div className="font-semibold text-foreground">
                      {draft.faces.length} {draft.faces.length === 1 ? t('face in plan', 'face') : t('faces in plan', 'faces')}
                      {planCommercialSummary.againstBudgetPct != null
                        ? ` · ${planCommercialSummary.againstBudgetPct}%`
                        : ''}
                    </div>
                    <div className="truncate text-[11px] text-muted">
                      {formatMoney(planCommercialSummary.againstBudgetAmount, planCommercialSummary.currency, locale)}{' '}
                      ({budgetBasisLabel(planCommercialSummary.budgetBasis)})
                    </div>
                  </div>
                  <button
                    type="button"
                    className="journey-primary shrink-0 flex items-center gap-1.5"
                    onClick={() => setRailTab('plan')}
                  >
                    <span>{t('Back to Plan', 'Retour au Plan')}</span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </>
          )}
        </aside>
        )}

        <div className="buyer-map-shell">
          {railCollapsed && (
            <button
              type="button"
              className="jarvis-expand-rail-btn"
              onClick={() => setRailCollapsed(false)}
            >
              <ChevronRight size={14} aria-hidden="true" />
              <span>{t('Show workspace', 'Afficher panneau')}</span>
            </button>
          )}
          <AgencyMap
            sites={mapSites}
            selectedId={inspectedSiteId}
            shortlistIds={shortlistSiteIds}
            recommendedIds={recommendedSiteIds}
            studyArea={studyAreaOverlay}
            pois={poiStrategy?.pois}
            poiRadiusMeters={poiStrategy?.radiusMeters ?? strategyConfig.radiusMeters}
            pinnedPlaces={pinnedPlaces}
            pinnedPlacesVersion={pinnedPlacesVersion}
            layerVisibility={layerVisibility}
            onToggleLayer={handleToggleMapLayer}
            onViewportChange={setMapViewport}
            flyToTarget={flyToTarget}
            onSelect={(siteId) => {
              setInspectedSiteId(siteId);
              setRailCollapsed(false);
              setMobilePane('rail');
            }}
            locale={locale}
            focusVersion={focusVersion}
            center={
              activeCenter
                ? [activeCenter.latitude, activeCenter.longitude]
                : market
                  ? [market.center[1], market.center[0]]
                  : undefined
            }
            routes={routes}
            showUntiled
            panelLayout={`${railTab}:${Boolean(inspectedSiteId)}:${chatOpen}:${railCollapsed}:${routes.length}`}
          />

          <div className="map-top-overlay">
            <JourneyDayparts
              compact
              locale={locale}
              daypart={daypart}
              includedPeriods={includedPeriods}
              disabled={!study.result}
              onChange={setDaypart}
            />
            {!study.result && (
              <button
                type="button"
                className="map-flow-hint"
                onClick={() => {
                  setInspectedSiteId(null);
                  setMixLens('audience');
                  setPlanStage('mix');
                  setMobilePane('rail');
                }}
              >
                <Compass size={13} aria-hidden="true" />
                {t('Run forecast to view ADTM flows', 'Lancez les prévisions pour voir les flux ADTM')}
              </button>
            )}
          </div>

          {work.saveState === 'saved' && (
            <div className="journey-save-toast" role="status">
              <Check size={16} />
              <strong>{t('Plan saved', 'Plan enregistré')}</strong>
              <button type="button" className="journey-text-button" onClick={work.dismissSave}>
                {t('Dismiss', 'Fermer')}
              </button>
            </div>
          )}

          {actionError && (
            <div className="journey-save-toast is-error" role="alert">
              <p>{actionError}</p>
              <button
                type="button"
                className="journey-text-button"
                onClick={() => setActionError('')}
              >
                {t('Dismiss', 'Fermer')}
              </button>
            </div>
          )}

          {voiceOpen && (
            <LiveVoiceCoPlanner
              orgId={orgId}
              locale={locale}
              contextKey={`planner:${orgId}:${draft.country}:${activeLocation?.id ?? ''}:${draft.window.startDate}:${draft.window.endDate}:${draft.budget}:${audience.objective}:${threshold}:${draft.planning?.strategy.coverageGoalPct ?? ''}:${JSON.stringify(draft.planning?.targetGroup.criteria ?? modelControls.target ?? {})}:${draft.faces.map((f) => f.faceId).sort().join(',')}`}
              country={strategyCountry}
              city={strategyCity}
              budget={(activeLocationBudget ?? parseAmount(draft.budget)) ?? undefined}
              currency={draft.currency || 'NGN'}
              startDate={draft.window.startDate}
              endDate={draft.window.endDate}
              selectedFaceIds={draft.faces.map((f) => f.faceId)}
              studyId={draft.modelControls?.studyId}
              center={activeCenter}
              radiusKm={modelControls.radiusKm}
              candidates={candidates}
              objective={audience.objective}
              reachWeight={audience.reachWeight}
              minimumOpportunities={Math.max(1, Number(threshold) || 4)}
              coverageGoalPct={draft.planning?.strategy.coverageGoalPct ?? null}
              target={(draft.planning?.targetGroup.criteria ?? modelControls.target ?? {}) as Record<string, unknown>}
              secondaryTarget={
                draft.planning?.secondaryTargetGroup
                  ? (draft.planning.secondaryTargetGroup.criteria as Record<string, unknown>)
                  : null
              }
              dayparts={includedPeriods}
              humanEditRevision={humanEditRevision}
              strategy={poiStrategy}
              screenState={liveScreenState}
              onUiAction={handleRealtimeUiAction}
              onOpenChat={() => {
                setVoiceOpen(false);
                setRailCollapsed(false);
                setChatOpen(true);
              }}
              onOpenSandbox={() => {
                if (poiStrategy) setSandboxOpen(true);
                else {
                  setRailCollapsed(false);
                  setCommercial({
                    ...DEFAULT_COMMERCIAL_CONFIG,
                    ...commercial,
                    poiFocusEnabled: true,
                    version: 1,
                  });
                  setMixLens('poi');
                  setPlanStage('mix');
                }
              }}
              onClose={() => {
                setVoiceOpen(false);
                setRailCollapsed(false);
              }}
            />
          )}
        </div>

        {chatOpen && (
          <aside className="buyer-assistant" data-map-panel="assistant" aria-label={t('Assistant', 'Assistant')}>
            <header className="buyer-assistant-head">
              <h2>
                <MessageSquare size={16} aria-hidden="true" />
                {t('Planning Assistant', 'Assistant de planification')}
              </h2>
              <button
                type="button"
                className="journey-icon"
                aria-label={t('Close assistant', 'Fermer l’assistant')}
                onClick={() => setChatOpen(false)}
              >
                <X size={17} />
              </button>
            </header>
            <div className="buyer-assistant-body">
              <JourneyAssistant
                orgId={orgId}
                locale={locale}
                draft={draft}
                draftName={work.meta?.name ?? ''}
                savedDraft={
                  work.meta?.recordId && work.meta.revision
                    ? { id: work.meta.recordId, revision: work.meta.revision }
                    : undefined
                }
                replacementVersion={work.replacementVersion}
                visible={chatOpen}
                savePending={work.saveState === 'saving' || Boolean(work.meta?.pendingCreate)}
                onApply={(result) => {
                  work.acceptAgent(result);
                  setThresholdEdit(null);
                  if (result.poiStrategy) {
                    setPoiStrategy(result.poiStrategy);
                    setStrategyConfig((prev) => ({
                      ...prev,
                      radiusMeters: result.poiStrategy!.radiusMeters,
                      activeScenario: result.poiStrategy!.activeScenarioId,
                    }));
                    if (result.poiStrategy.mapBounds) {
                      setFlyToTarget((prev) => ({
                        latitude: result.poiStrategy!.mapBounds!.centerLat,
                        longitude: result.poiStrategy!.mapBounds!.centerLng,
                        zoom: 12,
                        version: (prev?.version ?? 0) + 1,
                      }));
                    }
                  }
                }}
                minimumOpportunities={threshold}
                onOpenPlan={openSavedPlan}
                onEditCampaign={() => setPlanStage('brief')}
                onRecoverSave={() => openSave()}
              />
            </div>
          </aside>
        )}

        <div className="mobile-pane-switch" role="group" aria-label={t('Switch view', 'Changer de vue')}>
          <button
            type="button"
            aria-pressed={mobilePane === 'rail'}
            onClick={() => setMobilePane('rail')}
          >
            <ClipboardList size={14} />
            {railTab === 'inventory'
              ? t('Inventory', 'Inventaire')
              : planStage === 'brief'
                ? t('1. Brief', '1. Brief')
                : planStage === 'mix'
                  ? t('2. Mix', '2. Mix')
                  : t('3. Hold & Send', '3. Options & Envoi')}
          </button>
          <button
            type="button"
            aria-pressed={mobilePane === 'map'}
            onClick={() => {
              setMobilePane('map');
              setFocusVersion((v) => v + 1);
            }}
          >
            <MapIcon size={14} />
            {t('Map', 'Carte')}
          </button>
        </div>
      </section>

      {sandboxOpen && poiStrategy && (
        <ScenarioSandboxModal
          locale={locale}
          strategy={poiStrategy}
          poiWeight={strategyConfig.poiWeight}
          onPoiWeightChange={(nextWeight) => {
            setStrategyConfig((prev) => ({ ...prev, poiWeight: nextWeight }));
            void runPoiStrategy({ poiWeight: nextWeight, activeScenario: 'blended' });
          }}
          onPreviewScenario={(scenarioId) => {
            setStrategyConfig((prev) => ({ ...prev, activeScenario: scenarioId }));
            setPoiStrategy((prev) => (prev ? projectStrategyScenario(prev, scenarioId) : prev));
          }}
          onApplyScenario={(scenarioId) => applyStrategyScenario(scenarioId)}
          onExport={(fmt) => void handleExportStrategy(fmt)}
          exporting={exportingStrategy}
          canPlan={canPlan}
          onClose={() => setSandboxOpen(false)}
        />
      )}

      {compareOpen && (
        <div className="buyer-modal-backdrop" role="dialog" aria-modal="true" aria-label={t('Compare plans', 'Comparer les plans')}>
          <div className="buyer-modal buyer-modal--wide">
            <header className="buyer-modal-head">
              <h3>{t('Compare saved plans on one population', 'Comparer les plans sur une même population')}</h3>
              <button
                type="button"
                className="journey-icon"
                aria-label={t('Close comparison', 'Fermer')}
                onClick={() => setCompareOpen(false)}
              >
                <X size={18} />
              </button>
            </header>
            <div className="buyer-modal-body">
              <JourneyAlternatives
                orgId={orgId}
                locale={locale}
                draft={draft}
                currentDraftId={work.meta?.recordId}
                currentName={work.meta?.name || t('Current plan', 'Plan actuel')}
                study={study}
                onOpenPlan={openSavedPlan}
                savedVersion={work.saveState === 'saved' ? work.meta?.revision : undefined}
              />
            </div>
          </div>
        </div>
      )}

      {savingDialog && (
        <PlanningDraftDialog
          name={planName}
          onName={setPlanName}
          onSubmit={() => {
            void work.save(planName, saveAsNew).then((saved) => {
              if (saved) setSavingDialog(false);
            });
          }}
          onClose={() => setSavingDialog(false)}
          busy={work.saveState === 'saving'}
          error={
            work.saveState === 'error'
              ? t('The plan could not be saved. Try again.', 'Impossible d’enregistrer le plan.')
              : ''
          }
          conflict={work.saveState === 'conflict'}
          onSaveAsNew={() => {
            void work.save(planName, true).then((saved) => {
              if (saved) setSavingDialog(false);
            });
          }}
          onOpenLatest={() => void work.openLatest()}
          locale={locale}
          replayPending={Boolean(work.meta?.pendingCreate)}
        />
      )}

      {work.replacement && (
        <PlanningReplacementDialog
          locale={locale}
          onContinue={() => {
            work.resolveReplacement(true);
            setSavingDialog(false);
            setInspectedSiteId(null);
            setThresholdEdit(null);
            setPage(1);
          }}
          onCancel={() => work.resolveReplacement(false)}
        />
      )}
    </main>
  );
}
