import { Global, Module } from '@nestjs/common';
import { AutomationWorkerService } from './automation-worker.service';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Global()
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, AutomationWorkerService],
  exports: [NotificationsService, AutomationWorkerService],
})
export class NotificationsModule {}
