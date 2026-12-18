import { ExchangeRatesController } from './exchange-rates.controller';
import { ExchangeRatesService } from './exchange-rates.service';
import { InventoryImportController } from './import/import.controller';
import { InventoryImportService } from './import/import.service';
import { ImportAdmissionGuard } from './import/import-admission';
import { ImportAiMapperService } from './import/import-ai-mapper.service';
import { MarketsController } from './markets.controller';
import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { StorageService } from '../common/storage.service';
import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { LocationVerificationService } from './location/location-verification.service';
import {
  InventoryMediaController,
  InventoryMediaAdmissionGuard,
} from './inventory-media.controller';
import { InventoryMediaService } from './inventory-media.service';
import { GeographicContextController } from '../enrichment/geographic-context.controller';
import { GeographicContextService } from '../enrichment/geographic-context.service';

@Module({
  imports: [NotificationsModule],
  controllers: [
    InventoryImportController,
    InventoryController,
    InventoryMediaController,
    ExchangeRatesController,
    MarketsController,
    GeographicContextController,
  ],
  providers: [
    InventoryImportService,
    ImportAiMapperService,
    ImportAdmissionGuard,
    InventoryService,
    ExchangeRatesService,
    StorageService,
    GeographicContextService,
    LocationVerificationService,
    InventoryMediaService,
    InventoryMediaAdmissionGuard,
  ],
  exports: [InventoryService, ExchangeRatesService, GeographicContextService],
})
export class InventoryModule {}
