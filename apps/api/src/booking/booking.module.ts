import { Module } from '@nestjs/common';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { CommonModule } from '../common/common.module';
import { StorageService } from '../common/storage.service';
import { InventoryModule } from '../inventory/inventory.module';
import { BookingController } from './booking.controller';
import { BookingService } from './booking.service';

@Module({
  imports: [CommonModule, CapabilitiesModule, InventoryModule],
  controllers: [BookingController],
  providers: [BookingService, StorageService],
  exports: [BookingService],
})
export class BookingModule {}
