'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { PartnerBookingsInbox } from '../../components/booking/PartnerBookingsInbox';
import { PartnerHoldExtensionsPanel } from '../../components/booking/PartnerHoldExtensionsPanel';

export default function BookingsPage() {
  return (
    <WorkspaceFrame current="bookings">
      <PartnerHoldExtensionsPanel />
      <PartnerBookingsInbox />
    </WorkspaceFrame>
  );
}
