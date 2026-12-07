import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CapabilitiesModule } from '../capabilities/capabilities.module';
import { CommonModule } from '../common/common.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { PlatformAdminController } from './platform-admin.controller';
import { PlatformAdminService } from './platform-admin.service';
import { PlatformControlPlaneController } from './platform-control-plane.controller';
import { PlatformControlPlaneService } from './platform-control-plane.service';

@Module({
  imports: [CommonModule, CapabilitiesModule, AuthModule, NotificationsModule],
  controllers: [PlatformAdminController, PlatformControlPlaneController],
  providers: [PlatformAdminService, PlatformControlPlaneService, ExchangeRatesService],
  exports: [PlatformAdminService, PlatformControlPlaneService],
})
export class PlatformAdminModule {}
