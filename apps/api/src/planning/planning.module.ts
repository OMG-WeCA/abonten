import { Module, forwardRef } from '@nestjs/common';
import { PlanningController } from './planning.controller';
import { PlanningService } from './planning.service';
import { InventoryModule } from '../inventory/inventory.module';
import { MarketplaceModule } from '../marketplace/marketplace.module';
import { BookingModule } from '../booking/booking.module';
import { TravelDemandModule } from './travel-demand.module';
import { BriefAdmissionInterceptor } from './brief-admission.interceptor';
import { BriefExtractionService } from './brief-extraction.service';
import { OpenAiPlannerProvider } from './openai-planner.provider';
import { PlanningDraftsController } from './planning-drafts.controller';
import { PlanningDraftsService } from './planning-drafts.service';
import { PlanVersionsController } from './plan-versions.controller';
import { PlanVersionsService } from './plan-versions.service';
import { AgencyCampaignsController } from './agency-campaigns.controller';
import { AgencyCampaignsService } from './agency-campaigns.service';
import { StorageService } from '../common/storage.service';

@Module({
  imports: [
    MarketplaceModule,
    InventoryModule,
    BookingModule,
    forwardRef(() => TravelDemandModule),
  ],
  controllers: [
    PlanningController,
    PlanningDraftsController,
    PlanVersionsController,
    AgencyCampaignsController,
  ],
  providers: [
    PlanningService,
    PlanningDraftsService,
    PlanVersionsService,
    AgencyCampaignsService,
    StorageService,
    BriefExtractionService,
    BriefAdmissionInterceptor,
    OpenAiPlannerProvider,
  ],
  exports: [PlanningService, PlanningDraftsService, PlanVersionsService, OpenAiPlannerProvider],
})
export class PlanningModule {}
