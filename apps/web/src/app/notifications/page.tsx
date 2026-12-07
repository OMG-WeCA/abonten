'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { NotificationsFeed } from '../../components/notifications/NotificationsFeed';

export default function NotificationsPage() {
  return (
    <WorkspaceFrame current="notifications">
      <NotificationsFeed />
    </WorkspaceFrame>
  );
}
