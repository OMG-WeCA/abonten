'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  MessageSquare,
  Mic,
  MicOff,
  PhoneOff,
  Scale,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import type {
  PoiStrategyResponse,
  RealtimeUiAction,
} from '@abonten/contracts/poi-strategy';
import {
  createRealtimeSession,
  endRealtimeSession,
  executeRealtimeTool,
} from '../../lib/poi-strategy-api';
import { formatMoney } from '../../lib/number-format';

type VoicePhase =
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'tool_running'
  | 'fallback'
  | 'error';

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
  strategy,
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
  strategy: PoiStrategyResponse | null;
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
  const [levels, setLevels] = useState<number[]>([0.2, 0.35, 0.5, 0.35, 0.25, 0.4, 0.3]);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const activeStreamRef = useRef<MediaStream | null>(null);
  const activeCleanupRef = useRef<(() => void) | null>(null);

  const planSnapshotRef = useRef({
    country,
    city,
    budget,
    currency,
    startDate,
    endDate,
    selectedFaceIds,
    contextKey,
  });
  planSnapshotRef.current = {
    country,
    city,
    budget,
    currency,
    startDate,
    endDate,
    selectedFaceIds,
    contextKey,
  };
  const onUiActionRef = useRef(onUiAction);
  onUiActionRef.current = onUiAction;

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
    let attemptRaf: number | null = null;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    const abort = new AbortController();

    // Per-attempt call tracking & response-level tool coordination (prevents duplicate sends & early response.create)
    const handledCalls = new Set<string>();
    const pendingByResponse = new Map<string, number>();
    const completedResponses = new Set<string>();

    const cleanupAttempt = () => {
      attemptCancelled = true;
      abort.abort();
      if (connectTimer !== null) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (attemptRaf !== null) {
        cancelAnimationFrame(attemptRaf);
        attemptRaf = null;
      }
      try {
        attemptDc?.close();
      } catch {
        // ignore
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
        void endRealtimeSession(orgId, sid);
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
        const session = await createRealtimeSession(
          orgId,
          {
            locale,
            contextKey: planSnapshotRef.current.contextKey,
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

        // Live WebAudio level meter for subtle reactive Voice Orb waveform
        try {
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            attemptAudioCtx = ctx;
            const src = ctx.createMediaStreamSource(localStream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 32;
            src.connect(analyser);
            const bins = new Uint8Array(analyser.frequencyBinCount);
            const tick = () => {
              if (attemptCancelled) return;
              analyser.getByteFrequencyData(bins);
              const sampled = [0, 1, 2, 3, 4, 5, 6].map((idx) =>
                Math.max(0.16, Math.min(1, (bins[idx] ?? 0) / 170)),
              );
              setLevels(sampled);
              attemptRaf = requestAnimationFrame(tick);
            };
            attemptRaf = requestAnimationFrame(tick);
          }
        } catch {
          // Visual meter is optional; never block WebRTC
        }

        const pc = new RTCPeerConnection();
        attemptPc = pc;

        pc.ontrack = (event) => {
          if (audioElRef.current && event.streams[0]) {
            audioElRef.current.srcObject = event.streams[0];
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
          if (connectTimer !== null) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          setPhase('listening');
          setCaption(
            t(
              'Live and listening — try: “Plot major supermarkets in Lagos with 500m rings and compare Shop-Lift vs City Reach.”',
              'En direct — essayez : « Affiche les grands supermarchés à Lagos avec un rayon de 500 m et compare les scénarios. »',
            ),
          );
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

        let assistantDraft = '';
        dc.onmessage = (event) => {
          if (attemptCancelled) return;
          try {
            const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
            const type = String(msg.type ?? '');

            if (type === 'input_audio_buffer.speech_started') {
              assistantDraft = '';
              setPhase('listening');
            } else if (type === 'input_audio_buffer.speech_stopped') {
              setPhase('thinking');
            } else if (
              type === 'response.audio_transcript.delta' ||
              type === 'response.output_audio_transcript.delta'
            ) {
              setPhase('speaking');
              assistantDraft += String(msg.delta ?? '');
              setCaption(assistantDraft.trim());
            } else if (
              type === 'response.audio_transcript.done' ||
              type === 'response.output_audio_transcript.done'
            ) {
              const full = String(msg.transcript ?? assistantDraft).trim();
              if (full) setCaption(full);
            } else if (type === 'response.done') {
              const resp = msg.response as { id?: string } | undefined;
              const respId = String(resp?.id ?? 'default');
              completedResponses.add(respId);
              if ((pendingByResponse.get(respId) ?? 0) === 0) {
                setPhase('listening');
              } else {
                maybeContinueResponse(respId);
              }
            } else if (type === 'error') {
              const errObj = msg.error as { message?: string } | undefined;
              if (errObj?.message) {
                setCaption(errObj.message);
              }
            } else if (type === 'response.function_call_arguments.done') {
              const callId = String(msg.call_id ?? crypto.randomUUID());
              const responseId = String(msg.response_id ?? 'default');
              if (handledCalls.has(callId)) return;
              handledCalls.add(callId);

              const toolName = String(msg.name ?? '');
              let parsedArgs: Record<string, unknown> = {};
              try {
                parsedArgs = JSON.parse(String(msg.arguments ?? '{}')) as Record<string, unknown>;
              } catch {
                parsedArgs = {};
              }

              pendingByResponse.set(responseId, (pendingByResponse.get(responseId) ?? 0) + 1);
              setPhase('tool_running');
              setToolChips((prev) => [
                ...prev.slice(-3),
                { id: callId, label: toolName.replace(/_/g, ' '), status: 'running' },
              ]);

              void (async () => {
                const sid = attemptSessionId;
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
                      },
                    },
                    abort.signal,
                  );
                  if (attemptCancelled) return;

                  outputForModel = result.output;
                  if (!result.deduplicated) {
                    const draftChanged = planSnapshotRef.current.contextKey !== sentSnap.contextKey;
                    for (const action of result.uiActions) {
                      if (action.type === 'apply_faces_to_plan' && draftChanged) {
                        outputForModel = {
                          ...result.output,
                          appliedToPlan: false,
                          reason:
                            'The planner edited their working plan while this call was running, so no faces were overwritten.',
                        };
                        continue;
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
                        type: 'conversation.item.create',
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
                  maybeContinueResponse(responseId);
                }
              })();
            }
          } catch {
            // ignore malformed event frames
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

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
        const answerSdp = await sdpRes.text();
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
          <div className={`jarvis-orb is-${phase}`} aria-hidden="true">
            {phase === 'speaking' ? (
              <Volume2 size={18} />
            ) : phase === 'tool_running' ? (
              <Sparkles size={18} />
            ) : muted ? (
              <MicOff size={18} />
            ) : (
              <Mic size={18} />
            )}
          </div>

          <div className="jarvis-dock-copy">
            <div className="jarvis-dock-status-row">
              <span className="jarvis-status-pill">
                {phase === 'connecting'
                  ? t('Connecting…', 'Connexion…')
                  : phase === 'listening'
                    ? muted
                      ? t('Muted', 'Micro coupé')
                      : t('Live · Listening', 'En direct · À l’écoute')
                    : phase === 'thinking'
                      ? t('Reasoning…', 'Réflexion…')
                      : phase === 'tool_running'
                        ? t('Updating Map & Data…', 'Mise à jour carte…')
                        : phase === 'speaking'
                          ? t('Co-Planner Speaking', 'Co-Planificateur parle')
                          : phase === 'fallback'
                            ? t('Mic Unavailable', 'Micro indisponible')
                            : t('Voice Error', 'Erreur vocale')}
              </span>
              {(phase === 'listening' || phase === 'speaking') && !muted && (
                <div className="jarvis-waveform" aria-hidden="true">
                  {levels.map((lvl, idx) => (
                    <span key={idx} style={{ transform: `scaleY(${lvl})` }} />
                  ))}
                </div>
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
