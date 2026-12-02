import { Module } from '@nestjs/common';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceService } from './marketplace.service';
import { MarketplaceLocationsService } from './marketplace-locations.service';

@Module({
  controllers: [MarketplaceController],
  providers: [MarketplaceService, MarketplaceLocationsService],
  exports: [MarketplaceService, MarketplaceLocationsService],
})
export class MarketplaceModule {}