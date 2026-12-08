import { Injectable, Logger } from '@nestjs/common';
import type {
  AiUsageFeature,
  PlatformAiUsageSummaryResponse,
} from '@abonten/contracts/platform-admin';
import type { EntityManager } from 'typeorm';
import { DatabaseService } from './database.service';

export interface ParsedTokenUsage {
  inputTextTokens: number;
  cachedInputTextTokens: number;
  outputTextTokens: number;
  inputAudioTokens: number;
  cachedInputAudioTokens: number;
  outputAudioTokens: number;
  totalTokens: number;
}

export interface RecordAiUsageInput {
  organizationId: string;
  userId?: string | null;
  feature: AiUsageFeature;
  model: string;
  requestId?: string | null;
  sessionId?: string | null;
  providerResponseId?: string | null;
  usage: ParsedTokenUsage;
  durationSeconds?: number | null;
  activeSeconds?: number | null;
  standbySeconds?: number | null;
  status?: 'succeeded' | 'failed';
}

interface ModelRateCardUsdPerMillion {
  inputText: number;
  cachedInputText: number;
  outputText: number;
  inputAudio: number;
  cachedInputAudio: number;
  outputAudio: number;
}

function clampNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.min(50_000_000, Math.round(value));
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Parse token usage from either OpenAI Responses API (`/v1/responses`)
 * or OpenAI Realtime API (`response.done` `response.usage`).
 */
export function parseOpenAiUsage(raw: unknown): ParsedTokenUsage {
  const u = asObj(raw);
  if (!u) {
    return {
      inputTextTokens: 0,
      cachedInputTextTokens: 0,
      outputTextTokens: 0,
      inputAudioTokens: 0,
      cachedInputAudioTokens: 0,
      outputAudioTokens: 0,
      totalTokens: 0,
    };
  }

  // Realtime API uses input_token_details / output_token_details;
  // Responses API uses input_tokens_details / output_tokens_details.
  const inDetails = asObj(u.input_token_details) ?? asObj(u.input_tokens_details);
  const outDetails = asObj(u.output_token_details) ?? asObj(u.output_tokens_details);
  const cachedDetails = asObj(inDetails?.cached_tokens_details);

  const rawInputTotal = clampNonNegInt(u.input_tokens ?? u.prompt_tokens);
  const rawOutputTotal = clampNonNegInt(u.output_tokens ?? u.completion_tokens);

  const inputAudio = clampNonNegInt(inDetails?.audio_tokens);
  const outputAudio = clampNonNegInt(outDetails?.audio_tokens);

  const cachedAudio = clampNonNegInt(cachedDetails?.audio_tokens);
  const cachedTextExplicit = clampNonNegInt(cachedDetails?.text_tokens);
  const cachedTotal = clampNonNegInt(inDetails?.cached_tokens);
  const cachedInputAudio = Math.min(inputAudio, cachedAudio);
  const cachedInputText =
    cachedTextExplicit > 0
      ? cachedTextExplicit
      : Math.max(0, cachedTotal - cachedInputAudio);

  const inputTextExplicit = clampNonNegInt(inDetails?.text_tokens);
  const outputTextExplicit = clampNonNegInt(outDetails?.text_tokens);

  const inputText =
    inputTextExplicit > 0 || inputAudio > 0
      ? inputTextExplicit
      : rawInputTotal;
  const outputText =
    outputTextExplicit > 0 || outputAudio > 0
      ? outputTextExplicit
      : rawOutputTotal;

  const computedTotal = inputText + outputText + inputAudio + outputAudio;
  const totalTokens = Math.max(computedTotal, clampNonNegInt(u.total_tokens));

  return {
    inputTextTokens: inputText,
    cachedInputTextTokens: Math.min(inputText, cachedInputText),
    outputTextTokens: outputText,
    inputAudioTokens: inputAudio,
    cachedInputAudioTokens: cachedInputAudio,
    outputAudioTokens: outputAudio,
    totalTokens,
  };
}

export function rateCardForModel(model: string): ModelRateCardUsdPerMillion {
  const m = model.toLowerCase();
  if (m.includes('realtime') && m.includes('mini')) {
    return {
      inputText: 0.6,
      cachedInputText: 0.06,
      outputText: 2.4,
      inputAudio: 10.0,
      cachedInputAudio: 0.3,
      outputAudio: 20.0,
    };
  }
  if (m.includes('realtime')) {
    return {
      inputText: 4.0,
      cachedInputText: 0.4,
      outputText: 24.0,
      inputAudio: 32.0,
      cachedInputAudio: 0.4,
      outputAudio: 64.0,
    };
  }
  if (m.includes('mini') || m.includes('nano')) {
    return {
      inputText: 0.4,
      cachedInputText: 0.04,
      outputText: 1.6,
      inputAudio: 10.0,
      cachedInputAudio: 0.3,
      outputAudio: 20.0,
    };
  }
  // Flagship text reasoning/planning models (e.g. gpt-6-luna / gpt-5 / gpt-4o)
  return {
    inputText: 2.5,
    cachedInputText: 0.25,
    outputText: 10.0,
    inputAudio: 32.0,
    cachedInputAudio: 0.4,
    outputAudio: 64.0,
  };
}

export function estimateUsageCostUsd(
  model: string,
  usage: ParsedTokenUsage,
  duration?: { durationSeconds?: number | null; activeSeconds?: number | null; standbySeconds?: number | null },
): number {
  const m = model.toLowerCase();
  // OpenAI GPT-Live (`gpt-live-1` / `gpt-live-1.1`) bills by WebRTC duration:
  // $0.05/min active + $0.02/min standby (billed per second).
  if (m.startsWith('gpt-live') && !m.includes('transcribe')) {
    const activeSec = Math.max(0, Number(duration?.activeSeconds ?? 0) || 0);
    const standbySec = Math.max(0, Number(duration?.standbySeconds ?? 0) || 0);
    const totalSec = Math.max(0, Number(duration?.durationSeconds ?? 0) || 0);
    const effectiveActive = activeSec > 0 || standbySec > 0 ? activeSec : totalSec;
    const cost = (effectiveActive * 0.05 + standbySec * 0.02) / 60;
    return Math.round(cost * 1_000_000) / 1_000_000;
  }

  const rates = rateCardForModel(model);
  const uncachedTextIn = Math.max(0, usage.inputTextTokens - usage.cachedInputTextTokens);
  const uncachedAudioIn = Math.max(0, usage.inputAudioTokens - usage.cachedInputAudioTokens);

  const cost =
    (uncachedTextIn * rates.inputText +
      usage.cachedInputTextTokens * rates.cachedInputText +
      usage.outputTextTokens * rates.outputText +
      uncachedAudioIn * rates.inputAudio +
      usage.cachedInputAudioTokens * rates.cachedInputAudio +
      usage.outputAudioTokens * rates.outputAudio) /
    1_000_000;

  return Math.round(cost * 1_000_000) / 1_000_000;
}

@Injectable()
export class AiUsageService {
  private readonly logger = new Logger(AiUsageService.name);

  constructor(private readonly db: DatabaseService) {}

  /**
   * Append one content-free token/duration usage record.
   * Never throws into caller flows so accounting outages cannot break planning UX.
   */
  async recordUsage(input: RecordAiUsageInput): Promise<void> {
    if (!input.organizationId) return;
    const duration =
      typeof input.durationSeconds === 'number' &&
      Number.isFinite(input.durationSeconds) &&
      input.durationSeconds >= 0
        ? Math.min(86_400, Math.round(input.durationSeconds))
        : null;
    const costUsd = estimateUsageCostUsd(input.model, input.usage, {
      durationSeconds: duration,
      activeSeconds: input.activeSeconds,
      standbySeconds: input.standbySeconds,
    });

    try {
      await this.db.transaction((manager) =>
        manager.query(
          `INSERT INTO ai_usage_events (
          organization_id,
          user_id,
          feature,
          model,
          request_id,
          session_id,
          provider_response_id,
          input_text_tokens,
          cached_input_text_tokens,
          output_text_tokens,
          input_audio_tokens,
          cached_input_audio_tokens,
          output_audio_tokens,
          total_tokens,
          estimated_cost_usd,
          duration_seconds,
          status
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, $14, $15, $16, $17
        )
        ON CONFLICT (session_id, provider_response_id)
          WHERE session_id IS NOT NULL AND provider_response_id IS NOT NULL
          DO NOTHING`,
          [
            input.organizationId,
            input.userId ?? null,
            input.feature,
            input.model.slice(0, 80),
            input.requestId?.slice(0, 120) ?? null,
            input.sessionId?.slice(0, 120) ?? null,
            input.providerResponseId?.slice(0, 120) ?? null,
            input.usage.inputTextTokens,
            input.usage.cachedInputTextTokens,
            input.usage.outputTextTokens,
            input.usage.inputAudioTokens,
            input.usage.cachedInputAudioTokens,
            input.usage.outputAudioTokens,
            input.usage.totalTokens,
            costUsd,
            duration,
            input.status ?? 'succeeded',
          ],
        ),
      );
    } catch (err) {
      this.logger.warn(
        `Could not persist AI token usage (${input.feature}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getPlatformSummary(
    manager: EntityManager,
    windowDays = 30,
  ): Promise<PlatformAiUsageSummaryResponse> {
    const days = Math.min(365, Math.max(1, Math.round(windowDays)));
    const [totalsRow] = await manager.query<
      Array<{
        event_count: string;
        voice_session_count: string;
        input_text_tokens: string;
        cached_input_text_tokens: string;
        output_text_tokens: string;
        input_audio_tokens: string;
        cached_input_audio_tokens: string;
        output_audio_tokens: string;
        total_tokens: string;
        estimated_cost_usd: string;
      }>
    >(
      `SELECT
         COUNT(*)::text AS event_count,
         COUNT(DISTINCT session_id) FILTER (WHERE feature = 'live_voice' AND session_id IS NOT NULL)::text AS voice_session_count,
         COALESCE(SUM(input_text_tokens), 0)::text AS input_text_tokens,
         COALESCE(SUM(cached_input_text_tokens), 0)::text AS cached_input_text_tokens,
         COALESCE(SUM(output_text_tokens), 0)::text AS output_text_tokens,
         COALESCE(SUM(input_audio_tokens), 0)::text AS input_audio_tokens,
         COALESCE(SUM(cached_input_audio_tokens), 0)::text AS cached_input_audio_tokens,
         COALESCE(SUM(output_audio_tokens), 0)::text AS output_audio_tokens,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
       FROM ai_usage_events
       WHERE created_at >= NOW() - ($1::int || ' days')::interval`,
      [days],
    );

    const byFeatureRows = await manager.query<
      Array<{
        feature: string;
        event_count: string;
        input_text_tokens: string;
        output_text_tokens: string;
        input_audio_tokens: string;
        output_audio_tokens: string;
        total_tokens: string;
        estimated_cost_usd: string;
      }>
    >(
      `SELECT
         feature,
         COUNT(*)::text AS event_count,
         COALESCE(SUM(input_text_tokens), 0)::text AS input_text_tokens,
         COALESCE(SUM(output_text_tokens), 0)::text AS output_text_tokens,
         COALESCE(SUM(input_audio_tokens), 0)::text AS input_audio_tokens,
         COALESCE(SUM(output_audio_tokens), 0)::text AS output_audio_tokens,
         COALESCE(SUM(total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(estimated_cost_usd), 0)::text AS estimated_cost_usd
       FROM ai_usage_events
       WHERE created_at >= NOW() - ($1::int || ' days')::interval
       GROUP BY feature
       ORDER BY COALESCE(SUM(estimated_cost_usd), 0) DESC`,
      [days],
    );

    const byOrgRows = await manager.query<
      Array<{
        organization_id: string;
        organization_name: string;
        organization_type: string;
        live_voice_enabled: boolean;
        live_voice_max_session_minutes: number;
        event_count: string;
        voice_session_count: string;
        total_tokens: string;
        input_audio_tokens: string;
        output_audio_tokens: string;
        estimated_cost_usd: string;
        last_activity_at: Date | string | null;
      }>
    >(
      `SELECT
         o.id::text AS organization_id,
         o.name AS organization_name,
         o.type AS organization_type,
         o.live_voice_enabled,
         o.live_voice_max_session_minutes,
         COUNT(e.id)::text AS event_count,
         COUNT(DISTINCT e.session_id) FILTER (WHERE e.feature = 'live_voice' AND e.session_id IS NOT NULL)::text AS voice_session_count,
         COALESCE(SUM(e.total_tokens), 0)::text AS total_tokens,
         COALESCE(SUM(e.input_audio_tokens), 0)::text AS input_audio_tokens,
         COALESCE(SUM(e.output_audio_tokens), 0)::text AS output_audio_tokens,
         COALESCE(SUM(e.estimated_cost_usd), 0)::text AS estimated_cost_usd,
         MAX(e.created_at) AS last_activity_at
       FROM organizations o
       LEFT JOIN ai_usage_events e
         ON e.organization_id::text = o.id::text
        AND e.created_at >= NOW() - ($1::int || ' days')::interval
       GROUP BY o.id, o.name, o.type, o.live_voice_enabled, o.live_voice_max_session_minutes
       ORDER BY COALESCE(SUM(e.estimated_cost_usd), 0) DESC, o.name ASC`,
      [days],
    );

    const recentRows = await manager.query<
      Array<{
        id: string;
        organization_id: string;
        organization_name: string | null;
        user_id: string | null;
        feature: string;
        model: string;
        total_tokens: number;
        input_text_tokens: number;
        output_text_tokens: number;
        input_audio_tokens: number;
        output_audio_tokens: number;
        estimated_cost_usd: string | number;
        duration_seconds: number | null;
        status: string;
        created_at: Date | string;
      }>
    >(
      `SELECT
         e.id::text AS id,
         e.organization_id::text AS organization_id,
         o.name AS organization_name,
         e.user_id::text AS user_id,
         e.feature,
         e.model,
         e.total_tokens,
         e.input_text_tokens,
         e.output_text_tokens,
         e.input_audio_tokens,
         e.output_audio_tokens,
         e.estimated_cost_usd,
         e.duration_seconds,
         e.status,
         e.created_at
       FROM ai_usage_events e
       LEFT JOIN organizations o ON o.id::text = e.organization_id::text
       WHERE e.created_at >= NOW() - ($1::int || ' days')::interval
       ORDER BY e.created_at DESC
       LIMIT 40`,
      [days],
    );

    return {
      windowDays: days,
      generatedAt: new Date().toISOString(),
      totals: {
        eventCount: Number(totalsRow?.event_count ?? 0),
        voiceSessionCount: Number(totalsRow?.voice_session_count ?? 0),
        inputTextTokens: Number(totalsRow?.input_text_tokens ?? 0),
        cachedInputTextTokens: Number(totalsRow?.cached_input_text_tokens ?? 0),
        outputTextTokens: Number(totalsRow?.output_text_tokens ?? 0),
        inputAudioTokens: Number(totalsRow?.input_audio_tokens ?? 0),
        cachedInputAudioTokens: Number(totalsRow?.cached_input_audio_tokens ?? 0),
        outputAudioTokens: Number(totalsRow?.output_audio_tokens ?? 0),
        totalTokens: Number(totalsRow?.total_tokens ?? 0),
        estimatedCostUsd: Number(Number(totalsRow?.estimated_cost_usd ?? 0).toFixed(6)),
      },
      byFeature: byFeatureRows.map((r) => ({
        feature: r.feature,
        eventCount: Number(r.event_count),
        inputTextTokens: Number(r.input_text_tokens),
        outputTextTokens: Number(r.output_text_tokens),
        inputAudioTokens: Number(r.input_audio_tokens),
        outputAudioTokens: Number(r.output_audio_tokens),
        totalTokens: Number(r.total_tokens),
        estimatedCostUsd: Number(Number(r.estimated_cost_usd).toFixed(6)),
      })),
      byOrganization: byOrgRows.map((r) => ({
        organizationId: r.organization_id,
        organizationName: r.organization_name,
        organizationType: r.organization_type,
        liveVoiceEnabled: Boolean(r.live_voice_enabled),
        liveVoiceMaxSessionMinutes: Number(r.live_voice_max_session_minutes ?? 15),
        eventCount: Number(r.event_count),
        voiceSessionCount: Number(r.voice_session_count),
        totalTokens: Number(r.total_tokens),
        inputAudioTokens: Number(r.input_audio_tokens),
        outputAudioTokens: Number(r.output_audio_tokens),
        estimatedCostUsd: Number(Number(r.estimated_cost_usd).toFixed(6)),
        lastActivityAt: r.last_activity_at ? new Date(r.last_activity_at).toISOString() : null,
      })),
      recentEvents: recentRows.map((r) => ({
        id: r.id,
        organizationId: r.organization_id,
        organizationName: r.organization_name,
        userId: r.user_id,
        feature: r.feature,
        model: r.model,
        totalTokens: Number(r.total_tokens),
        inputTextTokens: Number(r.input_text_tokens),
        outputTextTokens: Number(r.output_text_tokens),
        inputAudioTokens: Number(r.input_audio_tokens),
        outputAudioTokens: Number(r.output_audio_tokens),
        estimatedCostUsd: Number(Number(r.estimated_cost_usd).toFixed(6)),
        durationSeconds: r.duration_seconds !== null ? Number(r.duration_seconds) : null,
        status: r.status,
        createdAt: new Date(r.created_at).toISOString(),
      })),
    };
  }
}
