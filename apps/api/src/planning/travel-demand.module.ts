import { Module, forwardRef } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { MarketplaceModule } from '../marketplace/marketplace.module';
import { PlanningModule } from './planning.module';
import { PlanningCampaignController, PlanningStudyController } from './planning-study.controller';
import { PlanningStudyService } from './planning-study.service';
import { PlanningBudgetSplitService } from './planning-budget-split.service';
import { MapboxDirectionsProvider } from './mapbox-directions.provider';
import { TravelDemandController } from './travel-demand.controller';
import { TravelDemandService } from './travel-demand.service';
import { PlanningAgentController } from './planning-agent.controller';
import { PlanningAgentService } from './planning-agent.service';
import { PlanningAgentTools } from './planning-agent.tools';
import { PlanningAgentProvider } from './planning-agent.provider';
import { PoiStrategyController } from './poi-strategy.controller';
import { PoiStrategyService } from './poi-strategy.service';
import { PlanningRealtimeService } from './planning-realtime.service';

@Module({
  imports: [InventoryModule, MarketplaceModule, forwardRef(() => PlanningModule)],
  controllers: [
    PlanningStudyController,
    PlanningCampaignController,
    TravelDemandController,
    PlanningAgentController,
    PoiStrategyController,
  ],
  providers: [
    PlanningStudyService,
    PlanningBudgetSplitService,
    MapboxDirectionsProvider,
    TravelDemandService,
    PoiStrategyService,
    PlanningRealtimeService,
    PlanningAgentService,
    PlanningAgentTools,
    PlanningAgentProvider,
  ],
  exports: [PlanningStudyService],
})
export class TravelDemandModule {}
