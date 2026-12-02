import { Module } from '@nestjs/common';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { CommonModule } from '../common/common.module';
import { StorageService } from '../common/storage.service';
import { PopController } from './pop.controller';
import { PopService } from './pop.service';

@Module({
  imports: [CommonModule, CapabilitiesModule],
  controllers: [PopController],
  providers: [PopService, StorageService],
  exports: [PopService],
})
export class PopModule {}
