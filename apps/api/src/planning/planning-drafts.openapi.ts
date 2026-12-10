import { planningJourneySchema, planningTargetSchema } from './planning-journey.openapi';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { PLANNING_CURRENCIES } from './planning-math';
const draftSchema: SchemaObject = {
  type: 'object',
  additionalProperties: false,
  required: ['version', 'window', 'country', 'query', 'format', 'budget', 'currency', 'faces'],
  properties: {
    planning: planningJourneySchema,
    version: { type: 'integer', enum: [1] },
    briefDerivedContext: {
      type: 'boolean',
      enum: [true],
      description:
        'Origin marker only. Brief-derived controls require fresh explicit consent before provider sharing; this marker is not consent.',
    },
    fitPreferences: {
      type: 'object',
      additionalProperties: false,
      required: ['version'],
      properties: {
        version: { type: 'integer', enum: [1] },
        targetAreas: {
          type: 'array',
          maxItems: 8,
          uniqueItems: true,
          items: { type: 'string', minLength: 1, maxLength: 80 },
        },
        targetCorridors: {
          type: 'array',
          maxItems: 8,
          uniqueItems: true,
          items: { type: 'string', minLength: 1, maxLength: 80 },
        },
        audienceTags: {
          type: 'array',
          maxItems: 8,
          uniqueItems: true,
          items: { type: 'string', minLength: 1, maxLength: 80 },
        },
        approachDirection: { type: 'string', enum: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] },
        daypart: { type: 'string', enum: ['any', 'day', 'night'] },
        goal: { type: 'string', enum: ['balanced', 'coverage', 'value'] },
      },
    },
    audiencePlan: {
      type: 'object',
      additionalProperties: false,
      required: ['objective', 'targetAudience', 'minimumOpportunities'],
      properties: {
        objective: { type: 'string', enum: ['reach', 'frequency', 'reach_and_frequency'] },
        reachWeight: { type: 'number', minimum: 0.1, maximum: 0.9 },
        targetAudience: { type: 'string', maxLength: 160 },
        minimumOpportunities: { type: 'string', pattern: '^[1-9]\\d*$', maxLength: 1000 },
      },
    },
    commercial: {
      type: 'object',
      additionalProperties: false,
      required: [
        'version',
        'budgetBasis',
        'commercialModel',
        'agencyFeePct',
        'vatPct',
        'arconVettingFee',
        'permitDefaultMode',
      ],
      properties: {
        version: { type: 'integer', enum: [1] },
        clientOrgId: { type: 'string', format: 'uuid' },
        clientName: { type: 'string', maxLength: 120 },
        campaignName: { type: 'string', maxLength: 140 },
        budgetBasis: {
          type: 'string',
          enum: ['media_only', 'media_and_production', 'gross_incl_tax'],
        },
        commercialModel: { type: 'string', enum: ['transparent_fee', 'principal_margin'] },
        agencyFeePct: { type: 'number', minimum: 0, maximum: 100 },
        vatPct: { type: 'number', minimum: 0, maximum: 100 },
        vatCustomized: { type: 'boolean' },
        arconVettingFee: { type: 'number', minimum: 0 },
        permitDefaultMode: { type: 'string', enum: ['included', 'pass_through'] },
        holdWindowHours: { type: 'integer', enum: [48, 72, 120, 168] },
        linkedCampaignId: { type: 'string', format: 'uuid' },
        poiFocusEnabled: { type: 'boolean' },
        activeStage: { type: 'string', enum: ['brief', 'mix', 'hold_send'] },
        mustHaveSiteIds: {
          type: 'array',
          maxItems: 50,
          items: { type: 'string', format: 'uuid' },
        },
        exclusions: {
          type: 'object',
          additionalProperties: false,
          properties: {
            siteIds: { type: 'array', maxItems: 100, items: { type: 'string', format: 'uuid' } },
            areas: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 80 } },
            vendorNames: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 120 } },
          },
        },
        lineOverrides: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['faceId'],
            properties: {
              faceId: { type: 'string', format: 'uuid' },
              clientMediaTotal: { type: 'number', minimum: 0 },
              productionCost: { type: 'number', minimum: 0 },
              permitMode: { type: 'string', enum: ['included', 'pass_through'] },
              permitCost: { type: 'number', minimum: 0 },
              startDate: { type: 'string', format: 'date' },
              endDate: { type: 'string', format: 'date' },
              internalNote: { type: 'string', maxLength: 200 },
              clientNote: { type: 'string', maxLength: 200 },
              notes: { type: 'string', maxLength: 200 },
            },
          },
        },
      },
    },
    modelControls: {
      type: 'object',
      additionalProperties: false,
      required: ['version', 'radiusKm', 'sampling', 'target'],
      properties: {
        version: { type: 'integer', enum: [1] },
        center: {
          type: 'object',
          additionalProperties: false,
          required: ['latitude', 'longitude'],
          properties: {
            latitude: { type: 'number', minimum: -90, maximum: 90 },
            longitude: { type: 'number', minimum: -180, maximum: 180 },
          },
        },
        radiusKm: { type: 'number', minimum: 0.5, maximum: 10 },
        digitalAllocations: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['faceId', 'advertiserSpotsPerLoop'],
            properties: {
              faceId: { type: 'string', format: 'uuid' },
              advertiserSpotsPerLoop: { type: 'integer', minimum: 1, maximum: 1000 },
            },
          },
        },
        daypart: {
          type: 'string',
          pattern: '^(weekday|weekend)_(morning|afternoon|evening|night)$',
        },
        studyId: {
          type: 'string',
          format: 'uuid',
          description:
            'Revalidated study reference only; expired or incompatible inputs require a fresh study.',
        },
        sampling: {
          type: 'object',
          additionalProperties: false,
          required: ['mode'],
          properties: {
            mode: { type: 'string', enum: ['recommended', 'custom'] },
            directedPairs: { type: 'integer', minimum: 2, maximum: 200 },
            referencePairs: { type: 'integer', minimum: 2, maximum: 200 },
          },
        },
        target: planningTargetSchema,
        secondaryTarget: planningTargetSchema,
      },
    },
    scoringVersion: {
      type: 'string',
      maxLength: 64,
      description:
        'Informational last-used method. Current scores are recalculated; no cached scores are stored.',
    },
    window: {
      type: 'object',
      additionalProperties: false,
      required: ['startDate', 'endDate'],
      properties: {
        startDate: { type: 'string', format: 'date' },
        endDate: {
          type: 'string',
          format: 'date',
          description: 'Exclusive flight end date, later than start date',
        },
      },
    },
    country: { type: 'string', maxLength: 80 },
    query: { type: 'string', maxLength: 200 },
    format: { type: 'string', maxLength: 40 },
    budget: { type: 'string', maxLength: 40 },
    currency: { type: 'string', enum: [...PLANNING_CURRENCIES] },
    faces: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['siteId', 'faceId'],
        properties: {
          siteId: { type: 'string', format: 'uuid' },
          faceId: { type: 'string', format: 'uuid' },
          pricingCurrency: { type: 'string', enum: [...PLANNING_CURRENCIES] },
        },
      },
    },
  },
};
export const savedDraftSchema: SchemaObject = {
  type: 'object',
  required: ['id', 'name', 'draft', 'revision', 'createdAt', 'updatedAt'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    name: { type: 'string', minLength: 1, maxLength: 80 },
    draft: draftSchema,
    revision: { type: 'integer', minimum: 1 },
    createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' },
  },
};
export function planningDraftWriteSchema(mode: 'create' | 'update'): SchemaObject {
  const key = mode === 'create' ? 'clientRequestId' : 'revision';
  return {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'draft', key],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 80 },
      draft: draftSchema,
      [key]:
        mode === 'create'
          ? {
              type: 'string',
              format: 'uuid',
              description: 'Stable UUIDv4 per create attempt; retain across uncertain retries',
            }
          : { type: 'integer', minimum: 1, maximum: 2147483646 },
    },
  };
}
