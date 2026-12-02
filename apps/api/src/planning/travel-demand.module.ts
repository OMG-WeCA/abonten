import { Module } from '@nestjs/common';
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

@Module({
  imports: [InventoryModule, MarketplaceModule, PlanningModule],
  controllers: [
    PlanningStudyController,
    PlanningCampaignController,
    TravelDemandController,
    PlanningAgentController,
  ],
  providers: [
    PlanningStudyService,
    PlanningBudgetSplitService,
    MapboxDirectionsProvider,
    TravelDemandService,
    PlanningAgentService,
    PlanningAgentTools,
    PlanningAgentProvider,
  ],
})
export class TravelDemandModule {}
