import { Module } from '@nestjs/common';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { CommonModule } from '../common/common.module';
import { StorageService } from '../common/storage.service';
import { ReportingController } from './reporting.controller';
import { ReportingService } from './reporting.service';

@Module({
  imports: [CommonModule, CapabilitiesModule],
  controllers: [ReportingController],
  providers: [ReportingService, StorageService],
  exports: [ReportingService],
})
export class ReportingModule {}
