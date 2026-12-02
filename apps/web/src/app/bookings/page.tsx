'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { PartnerBookingsInbox } from '../../components/booking/PartnerBookingsInbox';

export default function BookingsPage() {
  return (
    <WorkspaceFrame current="bookings">
      <PartnerBookingsInbox />
    </WorkspaceFrame>
  );
}
