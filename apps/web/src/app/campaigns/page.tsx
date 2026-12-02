'use client';

import { Suspense } from 'react';
import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { AgencyCampaignsHub } from '../../components/booking/AgencyCampaignsHub';

export default function CampaignsPage() {
  return (
    <WorkspaceFrame current="campaigns">
      <Suspense fallback={null}>
        <AgencyCampaignsHub />
      </Suspense>
    </WorkspaceFrame>
  );
}
