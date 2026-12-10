'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Scale,
  X,
} from 'lucide-react';
import type {
  LiveScreenState,
  PoiStrategyResponse,
  RealtimeUiAction,
} from '@abonten/contracts/poi-strategy';
import {
  createRealtimeSession,
  endRealtimeSession,
  executeRealtimeTool,
  reportRealtimeUsage,
} from '../../lib/poi-strategy-api';
import { formatMoney } from '../../lib/number-format';
import { VoicePlasmaBlob, type PlasmaVoicePhase } from './VoicePlasmaBlob';

type VoicePhase = PlasmaVoicePhase;

interface VoiceToolChip {
  id: string;
  label: string;
  status: 'running' | 'succeeded' | 'failed';
}

const CONNECT_TIMEOUT_MS = 18_000;

export function LiveVoiceCoPlanner({
  orgId,
  locale,
  contextKey,
  country,
  city,
  budget,
  currency,
  startDate,
  endDate,
  selectedFaceIds,
  studyId,
  center,
  radiusKm,
  candidates,
  objective,
  reachWeight,
  minimumOpportunities,
  coverageGoalPct,
  target,
  secondaryTarget,
  dayparts,
  humanEditRevision = 0,
  strategy,
  screenState,
  onUiAction,
  onOpenChat,
  onOpenSandbox,
  onClose,
}: {
  orgId: string;
  locale: 'en' | 'fr';
  contextKey: string;
  country: string;
  city?: string;
  budget?: number;
  currency: string;
  startDate: string;
  endDate: string;
  selectedFaceIds: string[];
  studyId?: string;
  center?: { latitude: number; longitude: number } | null;
  radiusKm?: number;
  candidates?: { siteId: string; faceId: string }[];
  objective?: 'reach' | 'frequency' | 'reach_and_frequency';
  reachWeight?: number;
  minimumOpportunities?: number;
  coverageGoalPct?: number | null;
  target?: Record<string, unknown>;
  secondaryTarget?: Record<string, unknown> | null;
  dayparts?: string[];
  humanEditRevision?: number;
  strategy: PoiStrategyResponse | null;
  screenState?: LiveScreenState;
  onUiAction: (action: RealtimeUiAction) => void;
  onOpenChat: () => void;
  onOpenSandbox: () => void;
  onClose: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [phase, setPhase] = useState<VoicePhase>('connecting');
  const [muted, setMuted] = useState(false);
  const [caption, setCaption] = useState(
    t(
      'Connecting live bidirectional voice co-planner…',
      'Connexion au co-planificateur vocal en direct…',
    ),
  );
  const [errorDetail, setErrorDetail] = useState('');
  const [toolChips, setToolChips] = useState<VoiceToolChip[]>([]);
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const inputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const activeStreamRef = useRef<MediaStream | null>(null);
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const activeDcRef = useRef<RTCDataChannel | null>(null);
  const activeProtocolRef = useRef<'live' | 'realtime'>('live');
  const lastPushedContextSigRef = useRef<string>('');
  const lastNotifiedStudyRef = useRef<string>(
    screenState?.studyState?.studyId &&
      (screenState.studyState.status === 'ready' || screenState.studyState.status === 'failed')
      ? `${screenState.studyState.studyId}:${screenState.studyState.status}`
      : '',
  );
  const prevStudyStatusRef = useRef<string>(screenState?.studyState?.status ?? 'idle');
  const prevStudyIdRef = useRef<string | null>(screenState?.studyState?.studyId ?? null);

  const planSnapshotRef = useRef({
    country,
    city,
    budget,
    currency,
    startDate,
    endDate,
    selectedFaceIds,
    studyId,
    center,
    radiusKm,
    candidates,
    objective,
    reachWeight,
    minimumOpportunities,
    coverageGoalPct,
    target,
    secondaryTarget,
    dayparts,
    humanEditRevision,
    contextKey,
    screenState,
  });
  planSnapshotRef.current = {
    country,
    city,
    budget,
    currency,
    startDate,
    endDate,
    selectedFaceIds,
    studyId,
    center,
    radiusKm,
    candidates,
    objective,
    reachWeight,
    minimumOpportunities,
    coverageGoalPct,
    target,
    secondaryTarget,
    dayparts,
    humanEditRevision,
    contextKey,
    screenState,
  };
  const onUiActionRef = useRef(onUiAction);
  onUiActionRef.current = onUiAction;

  const formatCompactScreenNote = useCallback((st?: LiveScreenState): string => {
    if (!st) return '';
    const bits: string[] = [
      `tab=${st.activeTab}${st.activeStage ? `/${st.activeStage}` : ''}`,
      `daypart=${st.daypart}`,
    ];
    if (st.viewport) {
      bits.push(
        `mapCenter=(${st.viewport.centerLat.toFixed(3)},${st.viewport.centerLng.toFixed(3)}) zoom=${st.viewport.zoom} visibleBoards=${st.viewport.visibleBoardCount}`,
      );
    }
    const hidden: string[] = [];
    if (!st.layers.unselectedBoards) hidden.push('unselectedBoards');
    if (!st.layers.recommendedBoards) hidden.push('recommendedBoards');
    if (!st.layers.pois) hidden.push('pois');
    if (!st.layers.trafficFlows) hidden.push('trafficFlows');
    if (st.layers.boardFormat && st.layers.boardFormat !== 'all') {
      bits.push(`formatFilter=${st.layers.boardFormat}`);
    }
    if (hidden.length > 0) bits.push(`hiddenLayers=${hidden.join(',')}`);
    if (st.inspectedSite) bits.push(`inspected=${st.inspectedSite.name}`);
    if (st.pinnedPlacesCount > 0) {
      bits.push(`pinnedPlaces(${st.pinnedPlacesCount})=${st.pinnedPlaceNames.slice(0, 6).join('; ')}`);
    }
    if (st.poiSummary) {
      bits.push(
        `poiStrategy=${st.poiSummary.coveredPois}/${st.poiSummary.totalPois} covered (${st.poiSummary.radiusMeters}m, ${st.poiSummary.activeScenario})`,
      );
    }
    if (st.studyState && st.studyState.status !== 'idle') {
      bits.push(
        `forecast=${st.studyState.status}${st.studyState.picksCount != null ? `(${st.studyState.picksCount} picks)` : ''}`,
      );
    }
    if (st.targetSummary) {
      const tBits = [
        st.targetSummary.sex ? `sex=${st.targetSummary.sex}` : null,
        st.targetSummary.ageBands?.length ? `ages=${st.targetSummary.ageBands.join(',')}` : null,
        st.targetSummary.secGroups?.length ? `sec=${st.targetSummary.secGroups.join(',')}` : null,
        st.targetSummary.coverageGoalPct != null ? `goal=${st.targetSummary.coverageGoalPct}%` : null,
      ].filter(Boolean);
      bits.push(`target=${tBits.length ? tBits.join(';') : st.targetSummary.description ?? 'all'}`);
    }
    return bits.join(' | ');
  }, []);

  const pushContextMessage = useCallback((text: string, triggerResponse: boolean) => {
    const dc = activeDcRef.current;
    if (!dc || dc.readyState !== 'open' || !text.trim()) return;
    const itemEventType =
      activeProtocolRef.current === 'live' ? 'response.item.create' : 'conversation.item.create';
    try {
      dc.send(
        JSON.stringify({
          type: itemEventType,
          item: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text }],
          },
        }),
      );
      if (triggerResponse) {
        dc.send(JSON.stringify({ type: 'response.create' }));
      }
    } catch {
      // ignore if channel closed mid-send
    }
  }, []);

  // Push live workspace/viewport changes silently (no unsolicited speech) so Co-Planner always sees the screen
  useEffect(() => {
    if (!screenState) return;
    const note = formatCompactScreenNote(screenState);
    if (!note || note === lastPushedContextSigRef.current) return;
    const timer = setTimeout(() => {
      if (activeDcRef.current?.readyState !== 'open') return;
      lastPushedContextSigRef.current = note;
      pushContextMessage(
        `[WORKSPACE UPDATE — silent screen state, do not reply unless asked] ${note}`,
        false,
      );
    }, 1400);
    return () => clearTimeout(timer);
  }, [screenState, formatCompactScreenNote, pushContextMessage]);

  // Push automatic [FORECAST COMPLETED] / [FORECAST FAILED] notification into Live Voice the instant an async study finishes!
  useEffect(() => {
    const st = screenState?.studyState;
    const prevStatus = prevStudyStatusRef.current;
    const prevId = prevStudyIdRef.current;
    const currStatus = st?.status ?? 'idle';
    prevStudyStatusRef.current = currStatus;
    prevStudyIdRef.current = st?.studyId ?? null;
    if (!st?.studyId) return;
    const notifyKey = `${st.studyId}:${currStatus}`;
    const transitionedFromRunning = prevStatus === 'queued' || prevStatus === 'running';
    const newlyCompletedStudy = prevId !== st.studyId && (currStatus === 'ready' || currStatus === 'failed');
    const justFinished =
      (currStatus === 'ready' || currStatus === 'failed') &&
      (transitionedFromRunning || newlyCompletedStudy) &&
      lastNotifiedStudyRef.current !== notifyKey;
    if (!justFinished) return;
    if (activeDcRef.current?.readyState !== 'open') return;
    lastNotifiedStudyRef.current = notifyKey;

    if (currStatus === 'ready') {
      const picks = st.picksCount ?? 0;
      const costStr =
        st.recommendedTotalCost != null
          ? formatMoney(st.recommendedTotalCost, currency, locale)
          : 'N/A';
      const r1 =
        st.recommendedReach1Plus != null
          ? Math.round(st.recommendedReach1Plus).toLocaleString('en-US')
          : 'N/A';
      const rN =
        st.recommendedReachNPlus != null
          ? Math.round(st.recommendedReachNPlus).toLocaleString('en-US')
          : 'N/A';
      const minOpp = minimumOpportunities ?? 4;
      const localCovBits: string[] = [];
      if (st.localCoverage1PlusPct != null) {
        localCovBits.push(`local 1+ coverage=${st.localCoverage1PlusPct.toFixed(1)}%`);
      }
      if (st.localCoverageNPlusPct != null) {
        localCovBits.push(`local ${minOpp}+ coverage=${st.localCoverageNPlusPct.toFixed(1)}%`);
      }
      if (st.corridorCeiling1PlusPct != null) {
        localCovBits.push(`corridor ceiling=${st.corridorCeiling1PlusPct.toFixed(1)}% 1+`);
      }
      if (st.frontierKneeFaces != null && st.frontierKneeSpendSavedPct != null) {
        localCovBits.push(
          `efficient knee=${st.frontierKneeFaces} faces (saves ${Math.round(st.frontierKneeSpendSavedPct)}% spend)`,
        );
      }
      const extraDiag = localCovBits.length > 0 ? ` [${localCovBits.join(', ')}]` : '';
      pushContextMessage(
        `[FORECAST COMPLETED] Study ${st.studyId} is now READY (resultStatus=${st.resultStatus ?? 'ready'}). ACS recommended ${picks} faces totaling ${costStr}, reaching ${r1} (1+) and ${rN} (${minOpp}+)${extraDiag}. Call inspect_adtm_acs_study if you want individual board AS tiers/codes, or share the headline numbers with the user now.`,
        true,
      );
    } else {
      pushContextMessage(
        `[FORECAST FAILED] Study ${st.studyId} failed: ${st.error ?? 'Unknown error'}. Briefly inform the user and suggest adjusting radius or corridor.`,
        true,
      );
    }
  }, [screenState?.studyState, currency, locale, minimumOpportunities, pushContextMessage]);

  const teardownActive = useCallback(() => {
    activeCleanupRef.current?.();
    activeCleanupRef.current = null;
  }, []);

  useEffect(() => {
    // Every connection attempt owns its own cancellation flag and resource handles
    // so rapid locale changes, unmounts, or SDP errors NEVER leak microphone tracks or Redis leases.
    let attemptCancelled = false;
    let attemptSessionId: string | null = null;
    let attemptStream: MediaStream | null = null;
    let attemptPc: RTCPeerConnection | null = null;
    let attemptDc: RTCDataChannel | null = null;
    let attemptAudioCtx: AudioContext | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let deadlineInterval: ReturnType<typeof setInterval> | null = null;
    let sessionStartedAtMs = 0;
    let attemptProtocol: 'live' | 'realtime' = 'live';
    let attemptModel = 'gpt-live-1.1';
    let attemptDelegationModel = 'gpt-6.2-sol';
    let standbyEnteredAtMs: number | null = null;
    let accumulatedStandbyMs = 0;
    const abort = new AbortController();

    // Per-attempt call tracking & response-level sequential tool coordination
    // Sequential queuing per delegationKey ensures sibling tool calls (e.g. update_campaign_brief
    // followed by run_adtm_acs_study) see the updated brief synchronously without racing!
    const handledCalls = new Set<string>();
    const pendingByResponse = new Map<string, number>();
    const completedResponses = new Set<string>();
    const delegationQueues = new Map<string, Promise<void>>();

    const cleanupAttempt = () => {
      if (attemptCancelled) return;
      attemptCancelled = true;
      abort.abort();
      if (connectTimer !== null) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (deadlineInterval !== null) {
        clearInterval(deadlineInterval);
        deadlineInterval = null;
      }
      setRemainingSeconds(null);
      inputAnalyserRef.current = null;
      outputAnalyserRef.current = null;
      try {
        attemptDc?.close();
      } catch {
        // ignore
      }
      if (activeDcRef.current === attemptDc) {
        activeDcRef.current = null;
      }
      attemptDc = null;
      try {
        attemptPc?.close();
      } catch {
        // ignore
      }
      attemptPc = null;
      if (attemptStream) {
        for (const track of attemptStream.getTracks()) track.stop();
        if (activeStreamRef.current === attemptStream) activeStreamRef.current = null;
        attemptStream = null;
      }
      if (attemptAudioCtx) {
        void attemptAudioCtx.close().catch(() => undefined);
        attemptAudioCtx = null;
      }
      if (attemptSessionId) {
        const sid = attemptSessionId;
        attemptSessionId = null;
        if (attemptProtocol === 'live' && sessionStartedAtMs > 0) {
          const now = Date.now();
          const finalStandbyMs =
            accumulatedStandbyMs +
            (standbyEnteredAtMs !== null ? Math.max(0, now - standbyEnteredAtMs) : 0);
          const totalSec = Math.max(1, Math.round((now - sessionStartedAtMs) / 1000));
          const standbySec = Math.min(totalSec, Math.round(finalStandbyMs / 1000));
          const activeSec = Math.max(0, totalSec - standbySec);
          void reportRealtimeUsage(orgId, {
            sessionId: sid,
            providerResponseId: `live-duration:${sid}`,
            model: attemptModel,
            durationSeconds: totalSec,
            activeSeconds: activeSec,
            standbySeconds: standbySec,
          }).finally(() => {
            void endRealtimeSession(orgId, sid);
          });
        } else {
          void endRealtimeSession(orgId, sid);
        }
      }
    };

    activeCleanupRef.current = cleanupAttempt;

    const failAndCleanup = (nextPhase: 'fallback' | 'error', detail: string) => {
      if (attemptCancelled) return;
      cleanupAttempt();
      setPhase(nextPhase);
      setErrorDetail(detail);
    };

    const maybeContinueResponse = (responseId: string) => {
      if (attemptCancelled) return;
      const remaining = pendingByResponse.get(responseId) ?? 0;
      if (remaining === 0 && completedResponses.has(responseId)) {
        pendingByResponse.delete(responseId);
        completedResponses.delete(responseId);
        if (attemptDc?.readyState === 'open') {
          attemptDc.send(JSON.stringify({ type: 'response.create' }));
        }
      }
    };

    const start = async () => {
      setErrorDetail('');
      setPhase('connecting');
      connectTimer = setTimeout(() => {
        failAndCleanup(
          'error',
          t(
            'Voice connection timed out. Switch to Text Co-Planner or retry.',
            'Délai de connexion vocale dépassé. Passez en mode Chat ou réessayez.',
          ),
        );
      }, CONNECT_TIMEOUT_MS);

      try {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
          failAndCleanup(
            'fallback',
            t(
              'Microphone access is unavailable in this browser context. Use Text Co-Planner with the exact same POI tools.',
              'Le microphone est indisponible dans ce navigateur. Utilisez le Co-Planificateur texte avec les mêmes outils POI.',
            ),
          );
          return;
        }

        let localStream: MediaStream;
        try {
          localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          failAndCleanup(
            'fallback',
            t(
              'Microphone permission was denied or no mic was detected. Switch to Text Co-Planner or grant mic permission and retry.',
              'Accès au microphone refusé ou aucun micro détecté. Passez en mode Chat ou autorisez le micro.',
            ),
          );
          return;
        }

        if (attemptCancelled) {
          for (const tr of localStream.getTracks()) tr.stop();
          return;
        }
        // Apply current mute state immediately BEFORE attaching to WebRTC
        for (const track of localStream.getAudioTracks()) {
          track.enabled = !mutedRef.current;
        }
        attemptStream = localStream;
        activeStreamRef.current = localStream;

        // Attach live WebAudio AnalyserNode to mic stream (feeds VoicePlasmaBlob at 60fps with zero React re-renders)
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            attemptAudioCtx = ctx;
            const src = ctx.createMediaStreamSource(localStream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 128;
            analyser.smoothingTimeConstant = 0.78;
            src.connect(analyser);
            inputAnalyserRef.current = analyser;
          }
        } catch {
          // Visual analyser is optional; never block WebRTC
        }

        const pc = new RTCPeerConnection();
        attemptPc = pc;

        pc.ontrack = (event) => {
          const remoteStream = event.streams[0];
          if (audioElRef.current && remoteStream) {
            audioElRef.current.srcObject = remoteStream;
          }
          // Attach second AnalyserNode to Co-Plan's outgoing voice so Liquid Plasma dances to AI speech too
          if (remoteStream && attemptAudioCtx && !attemptCancelled) {
            try {
              const remoteSrc = attemptAudioCtx.createMediaStreamSource(remoteStream);
              const outAnalyser = attemptAudioCtx.createAnalyser();
              outAnalyser.fftSize = 128;
              outAnalyser.smoothingTimeConstant = 0.76;
              remoteSrc.connect(outAnalyser);
              outputAnalyserRef.current = outAnalyser;
            } catch {
              // ignore if remote track cannot be tapped
            }
          }
        };

        pc.onconnectionstatechange = () => {
          if (attemptCancelled) return;
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
            failAndCleanup(
              'error',
              t(
                'Live voice connection dropped. Switch to Text Co-Planner or restart Live Voice.',
                'Connexion vocale interrompue. Passez en mode Chat ou relancez le vocal.',
              ),
            );
          }
        };

        for (const track of localStream.getAudioTracks()) {
          pc.addTrack(track, localStream);
        }

        const dc = pc.createDataChannel('oai-events');
        attemptDc = dc;

        dc.onopen = () => {
          if (attemptCancelled) return;
          activeDcRef.current = dc;
          activeProtocolRef.current = attemptProtocol;
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          setPhase('listening');
          setCaption(
            t(
              'Live and listening — try: “Pin bars & lounges in Victoria Island, hide other boards, and run an ADTM forecast.”',
              'En direct — essayez : « Épingle les bars à Victoria Island, masque le reste et lance une prévision ADTM. »',
            ),
          );
          const initialNote = formatCompactScreenNote(planSnapshotRef.current.screenState);
          if (initialNote) {
            lastPushedContextSigRef.current = initialNote;
            pushContextMessage(
              `[INITIAL WORKSPACE STATE — silent context, wait for user to speak] ${initialNote}`,
              false,
            );
          }
        };

        dc.onclose = () => {
          if (!attemptCancelled) {
            failAndCleanup(
              'error',
              t(
                'Voice channel closed. Switch to Text Co-Planner or restart Live Voice.',
                'Canal vocal fermé. Passez en mode Chat ou relancez le vocal.',
              ),
            );
          }
        };

        dc.onerror = () => {
          if (!attemptCancelled) {
            failAndCleanup(
              'error',
              t(
                'Voice channel encountered an error. Switch to Text Co-Planner or retry.',
                'Erreur du canal vocal. Passez en mode Chat ou réessayez.',
              ),
            );
          }
        };

        const dispatchToolCall = (
          callId: string,
          responseId: string,
          toolName: string,
          rawArguments: unknown,
        ) => {
          if (!callId || !toolName || handledCalls.has(callId)) return;
          handledCalls.add(callId);

          let parsedArgs: Record<string, unknown> = {};
          if (typeof rawArguments === 'string') {
            try {
              parsedArgs = JSON.parse(rawArguments || '{}') as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
          } else if (rawArguments && typeof rawArguments === 'object') {
            parsedArgs = rawArguments as Record<string, unknown>;
          }

          pendingByResponse.set(responseId, (pendingByResponse.get(responseId) ?? 0) + 1);
          setPhase('tool_running');
          setToolChips((prev) => [
            ...prev.slice(-3),
            { id: callId, label: toolName.replace(/_/g, ' '), status: 'running' },
          ]);

          const prevChain = delegationQueues.get(responseId) ?? Promise.resolve();
          const nextChain = prevChain.then(async () => {
            const sid = attemptSessionId;
            // Read snapshot RIGHT BEFORE executing this tool so sibling brief patches apply first!
            const sentSnap = { ...planSnapshotRef.current };
            let outputForModel: Record<string, unknown> = { error: 'Tool could not run.' };

            try {
              if (!sid || attemptCancelled) return;
              const result = await executeRealtimeTool(
                orgId,
                {
                  sessionId: sid,
                  callId,
                  contextKey: sentSnap.contextKey,
                  toolName,
                  arguments: parsedArgs,
                  locale,
                  currentPlan: {
                    country: sentSnap.country,
                    city: sentSnap.city,
                    budget: sentSnap.budget,
                    currency: sentSnap.currency,
                    startDate: sentSnap.startDate,
                    endDate: sentSnap.endDate,
                    selectedFaceIds: sentSnap.selectedFaceIds,
                    ...(sentSnap.studyId ? { studyId: sentSnap.studyId } : {}),
                    ...(sentSnap.center ? { center: sentSnap.center } : {}),
                    ...(sentSnap.radiusKm ? { radiusKm: sentSnap.radiusKm } : {}),
                    ...(sentSnap.candidates?.length ? { candidates: sentSnap.candidates } : {}),
                    ...(sentSnap.objective ? { objective: sentSnap.objective } : {}),
                    ...(sentSnap.reachWeight !== undefined
                      ? { reachWeight: sentSnap.reachWeight }
                      : {}),
                    ...(sentSnap.minimumOpportunities
                      ? { minimumOpportunities: sentSnap.minimumOpportunities }
                      : {}),
                    ...(sentSnap.coverageGoalPct !== undefined
                      ? { coverageGoalPct: sentSnap.coverageGoalPct }
                      : {}),
                    ...(sentSnap.target ? { target: sentSnap.target } : {}),
                    ...(sentSnap.secondaryTarget !== undefined
                      ? { secondaryTarget: sentSnap.secondaryTarget }
                      : {}),
                    ...(sentSnap.dayparts?.length ? { dayparts: sentSnap.dayparts } : {}),
                    ...(sentSnap.screenState ? { screenState: sentSnap.screenState } : {}),
                  },
                },
                abort.signal,
              );
              if (attemptCancelled) return;

              outputForModel = result.output;
              if (!result.deduplicated) {
                // Only fence destructive cart overwrites when the HUMAN edited the workspace mid-flight,
                // never when voice's own sibling brief updates mutated the draft.
                const humanChanged =
                  planSnapshotRef.current.humanEditRevision !== sentSnap.humanEditRevision;
                for (const action of result.uiActions) {
                  if (
                    (action.type === 'apply_faces_to_plan' ||
                      action.type === 'apply_acs_recommendation' ||
                      action.type === 'update_plan_faces') &&
                    humanChanged
                  ) {
                    outputForModel = {
                      ...result.output,
                      appliedToPlan: false,
                      reason:
                        'The planner edited their working plan while this call was running, so no faces were overwritten.',
                    };
                    continue;
                  }
                  // Synchronously project brief/study patches onto planSnapshotRef so the next
                  // queued sibling call in the same delegation turn sees the canonical updated state.
                  if (action.type === 'update_plan_brief') {
                    const cur = planSnapshotRef.current;
                    const parsedBudget =
                      action.budget && Number.isFinite(Number(action.budget))
                        ? Number(action.budget)
                        : cur.budget;
                    const nextTarget = action.target
                      ? {
                          ...(cur.target ?? {}),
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
                        }
                      : cur.target;
                    const nextSecondary =
                      action.secondaryTarget === null
                        ? null
                        : action.secondaryTarget
                          ? {
                              ...(cur.secondaryTarget ?? {}),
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
                            }
                          : cur.secondaryTarget;
                    planSnapshotRef.current = {
                      ...cur,
                      budget: parsedBudget,
                      currency: action.currency ?? cur.currency,
                      startDate: action.startDate ?? cur.startDate,
                      endDate: action.endDate ?? cur.endDate,
                      objective: action.objective ?? cur.objective,
                      reachWeight:
                        action.reachWeight !== undefined ? action.reachWeight : cur.reachWeight,
                      minimumOpportunities:
                        action.minimumOpportunities !== undefined
                          ? action.minimumOpportunities
                          : cur.minimumOpportunities,
                      coverageGoalPct:
                        action.coverageGoalPct !== undefined
                          ? action.coverageGoalPct
                          : cur.coverageGoalPct,
                      target: nextTarget,
                      secondaryTarget: nextSecondary,
                    };
                  } else if (action.type === 'sync_study') {
                    planSnapshotRef.current = {
                      ...planSnapshotRef.current,
                      studyId: action.studyId,
                      ...(action.center ? { center: action.center } : {}),
                      ...(action.radiusKm ? { radiusKm: action.radiusKm } : {}),
                    };
                  }
                  onUiActionRef.current(action);
                }
              }
              setToolChips((prev) =>
                prev.map((c) =>
                  c.id === callId
                    ? { ...c, label: result.label, status: result.status }
                    : c,
                ),
              );
            } catch (toolErr) {
              const errMsg =
                toolErr instanceof Error ? toolErr.message : 'Tool execution failed.';
              outputForModel = { error: errMsg };
              setToolChips((prev) =>
                prev.map((c) => (c.id === callId ? { ...c, status: 'failed' } : c)),
              );
              if (errMsg.toLowerCase().includes('lease') || errMsg.includes('404')) {
                failAndCleanup(
                  'error',
                  t(
                    'Your live voice session expired after inactivity. Restart Live Voice to continue.',
                    'Votre session vocale a expiré. Relancez le mode vocal pour continuer.',
                  ),
                );
                return;
              }
            } finally {
              if (!attemptCancelled && attemptDc?.readyState === 'open') {
                attemptDc.send(
                  JSON.stringify({
                    type:
                      attemptProtocol === 'live'
                        ? 'response.item.create'
                        : 'conversation.item.create',
                    item: {
                      type: 'function_call_output',
                      call_id: callId,
                      output: JSON.stringify(outputForModel),
                    },
                  }),
                );
              }
              const left = Math.max(0, (pendingByResponse.get(responseId) ?? 1) - 1);
              pendingByResponse.set(responseId, left);
              if (left === 0) delegationQueues.delete(responseId);
              maybeContinueResponse(responseId);
            }
          });
          delegationQueues.set(responseId, nextChain);
        };

        const exitStandbyIfActive = () => {
          if (standbyEnteredAtMs !== null) {
            accumulatedStandbyMs += Math.max(0, Date.now() - standbyEnteredAtMs);
            standbyEnteredAtMs = null;
          }
        };

        let assistantDraft = '';
        dc.onmessage = (event) => {
          if (attemptCancelled) return;
          try {
            const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
            const type = String(msg.type ?? '');

            if (type === 'session.started') {
              exitStandbyIfActive();
              setPhase('listening');
              return;
            }
            if (type === 'session.paused' || type === 'standby.entered') {
              if (standbyEnteredAtMs === null) standbyEnteredAtMs = Date.now();
              setPhase('listening');
              return;
            }
            if (type === 'session.resumed' || type === 'standby.exited') {
              exitStandbyIfActive();
              setPhase('listening');
              return;
            }
            if (type === 'session.delegation.created') {
              exitStandbyIfActive();
              assistantDraft = '';
              setPhase('thinking');
              return;
            }
            if (type === 'session.input_transcript.delta' || type === 'session.input_transcript.done') {
              exitStandbyIfActive();
              assistantDraft = '';
              setPhase('listening');
              return;
            }
            if (type === 'session.output_transcript.delta') {
              exitStandbyIfActive();
              setPhase('speaking');
              assistantDraft += String(msg.delta ?? '');
              setCaption(assistantDraft.trim());
              return;
            }
            if (type === 'session.output_transcript.done') {
              const full = String(msg.transcript ?? msg.text ?? assistantDraft).trim();
              if (full) setCaption(full);
              return;
            }

            // GPT-Live Responses Delegation envelope (`response.event` wrapping Responses API events)
            if (type === 'response.event') {
              const inner = (msg.event && typeof msg.event === 'object'
                ? msg.event
                : null) as Record<string, unknown> | null;
              const innerType = String(inner?.type ?? '');
              const respObj = inner?.response as
                | { id?: string; model?: string; usage?: Record<string, unknown> }
                | undefined;
              // Use delegation_id as the canonical correlation key across output_item.done and response.completed
              const delegationKey = String(
                msg.delegation_id ?? inner?.response_id ?? respObj?.id ?? msg.response_id ?? 'default',
              );

              if (innerType === 'response.output_item.done') {
                const item = inner?.item as Record<string, unknown> | undefined;
                if (item?.type === 'function_call') {
                  const callId = String(item.call_id ?? item.id ?? crypto.randomUUID());
                  dispatchToolCall(callId, delegationKey, String(item.name ?? ''), item.arguments);
                }
              } else if (innerType === 'response.function_call_arguments.done') {
                const callId = String(inner?.call_id ?? crypto.randomUUID());
                dispatchToolCall(callId, delegationKey, String(inner?.name ?? ''), inner?.arguments);
              } else if (innerType === 'response.completed' || innerType === 'response.done') {
                if (attemptSessionId && respObj?.id && respObj?.usage) {
                  const elapsedSec = Math.max(
                    0,
                    Math.round((Date.now() - sessionStartedAtMs) / 1000),
                  );
                  void reportRealtimeUsage(orgId, {
                    sessionId: attemptSessionId,
                    providerResponseId: String(respObj.id),
                    model: respObj.model || attemptDelegationModel,
                    usage: respObj.usage,
                    durationSeconds: elapsedSec,
                  });
                }
                if (pendingByResponse.has(delegationKey)) {
                  completedResponses.add(delegationKey);
                  maybeContinueResponse(delegationKey);
                } else {
                  setPhase('listening');
                }
              } else if (
                innerType === 'response.output_audio_transcript.delta' ||
                innerType === 'response.audio_transcript.delta'
              ) {
                exitStandbyIfActive();
                setPhase('speaking');
                assistantDraft += String(inner?.delta ?? '');
                setCaption(assistantDraft.trim());
              } else if (
                innerType === 'response.output_audio_transcript.done' ||
                innerType === 'response.audio_transcript.done'
              ) {
                const full = String(inner?.transcript ?? assistantDraft).trim();
                if (full) setCaption(full);
              } else if (!inner && typeof msg.delta === 'string') {
                exitStandbyIfActive();
                setPhase('speaking');
                assistantDraft += msg.delta;
                setCaption(assistantDraft.trim());
              }
              return;
            }

            if (
              type === 'input_audio_buffer.speech_started' ||
              type === 'user.speech.started' ||
              type === 'speech.started'
            ) {
              exitStandbyIfActive();
              assistantDraft = '';
              setPhase('listening');
            } else if (
              type === 'input_audio_buffer.speech_stopped' ||
              type === 'user.speech.stopped' ||
              type === 'speech.stopped'
            ) {
              setPhase('thinking');
            } else if (
              type === 'response.audio_transcript.delta' ||
              type === 'response.output_audio_transcript.delta' ||
              type === 'output_audio_transcript.delta' ||
              type === 'transcript.delta' ||
              type === 'audio.transcript.delta'
            ) {
              exitStandbyIfActive();
              setPhase('speaking');
              assistantDraft += String(msg.delta ?? '');
              setCaption(assistantDraft.trim());
            } else if (
              type === 'response.audio_transcript.done' ||
              type === 'response.output_audio_transcript.done' ||
              type === 'output_audio_transcript.done' ||
              type === 'transcript.done' ||
              type === 'audio.transcript.done'
            ) {
              const full = String(msg.transcript ?? msg.text ?? assistantDraft).trim();
              if (full) setCaption(full);
            } else if (type === 'response.done' || type === 'response.completed') {
              const resp = msg.response as
                | { id?: string; model?: string; usage?: Record<string, unknown> }
                | undefined;
              const respId = String(resp?.id ?? 'default');
              if (attemptSessionId && resp?.id && resp?.usage) {
                const elapsedSec = Math.max(0, Math.round((Date.now() - sessionStartedAtMs) / 1000));
                void reportRealtimeUsage(orgId, {
                  sessionId: attemptSessionId,
                  providerResponseId: String(resp.id),
                  model:
                    resp.model ||
                    (attemptProtocol === 'live' ? attemptDelegationModel : attemptModel),
                  usage: resp.usage,
                  durationSeconds: elapsedSec,
                });
              }
              if (pendingByResponse.has(respId)) {
                completedResponses.add(respId);
                maybeContinueResponse(respId);
              } else {
                setPhase('listening');
              }
            } else if (type === 'error') {
              const errObj = msg.error as { message?: string } | undefined;
              if (errObj?.message) {
                setCaption(errObj.message);
              }
            } else if (type === 'response.output_item.done') {
              const item = msg.item as Record<string, unknown> | undefined;
              if (item?.type === 'function_call') {
                const callId = String(item.call_id ?? item.id ?? crypto.randomUUID());
                const responseId = String(msg.response_id ?? 'default');
                dispatchToolCall(callId, responseId, String(item.name ?? ''), item.arguments);
              }
            } else if (type === 'response.function_call_arguments.done') {
              const callId = String(msg.call_id ?? crypto.randomUUID());
              const responseId = String(msg.response_id ?? 'default');
              dispatchToolCall(callId, responseId, String(msg.name ?? ''), msg.arguments);
            }
          } catch {
            // ignore malformed event frames
          }
        };

        // Generate browser SDP offer first so our server can establish GPT-Live (`/v1/live/sessions`) directly
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const session = await createRealtimeSession(
          orgId,
          {
            locale,
            contextKey: planSnapshotRef.current.contextKey,
            sdp: offer.sdp ?? '',
            country: planSnapshotRef.current.country,
            city: planSnapshotRef.current.city,
            budget: planSnapshotRef.current.budget,
            currency: planSnapshotRef.current.currency,
          },
          abort.signal,
        );
        if (attemptCancelled) {
          void endRealtimeSession(orgId, session.sessionId);
          return;
        }
        attemptSessionId = session.sessionId;
        attemptProtocol = session.protocol ?? (session.sdpAnswer ? 'live' : 'realtime');
        attemptModel = session.model || 'gpt-live-1.1';
        attemptDelegationModel = session.delegationModel || 'gpt-6.2-sol';
        sessionStartedAtMs = Date.now();
        const maxSec = session.maxSessionSeconds || session.leaseSeconds || 900;
        const deadlineMs = session.sessionDeadlineAt || sessionStartedAtMs + maxSec * 1000;
        setRemainingSeconds(Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000)));
        deadlineInterval = setInterval(() => {
          if (attemptCancelled) return;
          const left = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
          setRemainingSeconds(left);
          if (left <= 0) {
            const mins = Math.max(1, Math.round(maxSec / 60));
            failAndCleanup(
              'fallback',
              t(
                `Session duration limit (${mins} min) reached. Start a new voice session or continue in Text Chat.`,
                `Limite de durée (${mins} min) atteinte. Relancez une session vocale ou continuez par chat texte.`,
              ),
            );
          }
        }, 1000);

        let answerSdp = session.sdpAnswer ?? '';
        if (!answerSdp) {
          // Legacy fallback when backend is configured for `gpt-realtime*`
          const sdpRes = await fetch(session.realtimeUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.clientSecret}`,
              'Content-Type': 'application/sdp',
            },
            body: offer.sdp ?? '',
            signal: abort.signal,
          });
          if (!sdpRes.ok) {
            throw new Error(`OpenAI Realtime WebRTC handshake failed (HTTP ${sdpRes.status}).`);
          }
          answerSdp = await sdpRes.text();
        }
        if (attemptCancelled) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      } catch (err) {
        if (attemptCancelled || abort.signal.aborted) return;
        failAndCleanup(
          'error',
          err instanceof Error
            ? err.message
            : t('Could not start Live Voice Co-Planner.', 'Impossible de démarrer le mode vocal.'),
        );
      }
    };

    void start();
    const handleUnload = () => cleanupAttempt();
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      cleanupAttempt();
      if (activeCleanupRef.current === cleanupAttempt) activeCleanupRef.current = null;
    };
  }, [orgId, locale]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    if (activeStreamRef.current) {
      for (const track of activeStreamRef.current.getAudioTracks()) {
        track.enabled = !next;
      }
    }
  };

  const activeScenario =
    strategy?.scenarios.find((s) => s.id === strategy.activeScenarioId) ??
    strategy?.scenarios[0] ??
    null;

  return (
    <>
      <audio ref={audioElRef} autoPlay playsInline className="sr-only" />

      {strategy && activeScenario && (
        <div className="jarvis-strategy-hud" role="region" aria-label={t('Live strategy HUD', 'HUD Stratégie')}>
          <div className="jarvis-hud-head">
            <span className="jarvis-live-dot" aria-hidden="true" />
            <strong>{activeScenario.name}</strong>
          </div>
          <div className="jarvis-hud-metrics">
            <div>
              <small>{t('POIs Covered', 'POI couverts')}</small>
              <strong>
                {activeScenario.poisCovered}/{activeScenario.totalPois} ({activeScenario.poiCoveragePct}%)
              </strong>
            </div>
            <div>
              <small>{t('OOH Media', 'Média OOH')}</small>
              <strong>{formatMoney(activeScenario.mediaSpend, activeScenario.currency, locale)}</strong>
            </div>
            <div>
              <small>{t('Floor Gaps', 'Écarts mag.')}</small>
              <strong>{activeScenario.uncoveredGapCount}</strong>
            </div>
          </div>
          <div className="jarvis-hud-actions">
            <button type="button" onClick={onOpenSandbox}>
              <Scale size={12} aria-hidden="true" />
              <span>{t('Compare', 'Comparer')}</span>
            </button>
          </div>
        </div>
      )}

      <div
        className={`jarvis-voice-dock is-${phase}`}
        role="region"
        aria-label={t('Live Voice Co-Planner', 'Co-Planificateur vocal en direct')}
        data-testid="live-voice-dock"
      >
        <div className="jarvis-dock-main">
          <div className="coplan-plasma-slot" aria-hidden="true">
            <VoicePlasmaBlob
              phase={phase}
              muted={muted}
              size={64}
              inputAnalyserRef={inputAnalyserRef}
              outputAnalyserRef={outputAnalyserRef}
            />
          </div>

          <div className="jarvis-dock-copy">
            <div className="jarvis-dock-status-row">
              <span className="jarvis-status-pill">
                {phase === 'connecting'
                  ? t('Connecting…', 'Connexion…')
                  : phase === 'listening'
                    ? muted
                      ? t('Muted', 'Micro coupé')
                      : t('Co-Plan · Listening', 'Co-Plan · À l’écoute')
                    : phase === 'thinking'
                      ? t('Co-Plan · Reasoning…', 'Co-Plan · Réflexion…')
                      : phase === 'tool_running'
                        ? t('Updating Map & Data…', 'Mise à jour carte…')
                        : phase === 'speaking'
                          ? t('Co-Plan · Speaking', 'Co-Plan · Parle')
                          : phase === 'fallback'
                            ? t('Mic Unavailable', 'Micro indisponible')
                            : t('Voice Error', 'Erreur vocale')}
              </span>
              {remainingSeconds !== null &&
                (phase === 'listening' ||
                  phase === 'thinking' ||
                  phase === 'speaking' ||
                  phase === 'tool_running') && (
                  <span
                    className="jarvis-tool-chip"
                    data-testid="live-voice-timer"
                    title={t('Remaining session time', 'Temps restant de la session')}
                  >
                    {`${String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:${String(remainingSeconds % 60).padStart(2, '0')}`}
                  </span>
                )}
            </div>
            <p className="jarvis-caption">{errorDetail || caption}</p>
            {toolChips.length > 0 && (
              <div className="jarvis-tool-chips">
                {toolChips.map((chip) => (
                  <span key={chip.id} className={`jarvis-tool-chip is-${chip.status}`}>
                    {chip.status === 'succeeded' && <Check size={11} aria-hidden="true" />}
                    {chip.label}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="jarvis-dock-controls">
            {(phase === 'listening' || phase === 'speaking' || phase === 'thinking' || phase === 'tool_running') && (
              <button
                type="button"
                className={`jarvis-ctrl-btn${muted ? ' is-muted' : ''}`}
                onClick={toggleMute}
                aria-label={muted ? t('Unmute microphone', 'Réactiver le micro') : t('Mute microphone', 'Couper le micro')}
              >
                {muted ? <MicOff size={15} /> : <Mic size={15} />}
                <span>{muted ? t('Unmute', 'Activer') : t('Mute', 'Muet')}</span>
              </button>
            )}
            <button
              type="button"
              className="jarvis-ctrl-btn"
              onClick={() => {
                teardownActive();
                onClose();
                onOpenChat();
              }}
            >
              <MessageSquare size={15} />
              <span>{t('Text Chat', 'Chat texte')}</span>
            </button>
            <button
              type="button"
              className="jarvis-ctrl-btn is-end"
              onClick={() => {
                teardownActive();
                onClose();
              }}
              aria-label={t('End live voice session', 'Quitter le mode vocal')}
              data-testid="live-voice-end-btn"
            >
              {phase === 'fallback' || phase === 'error' ? <X size={15} /> : <PhoneOff size={15} />}
              <span>{t('End', 'Quitter')}</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
