'use client';

import { Suspense } from 'react';
import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { AgencyCampaignsHub } from '../../components/booking/AgencyCampaignsHub';
import { ClientPlanApprovalsPanel } from '../../components/booking/ClientPlanApprovalsPanel';

export default function CampaignsPage() {
  return (
    <WorkspaceFrame current="campaigns">
      <Suspense fallback={null}>
        <ClientPlanApprovalsPanel />
        <AgencyCampaignsHub />
      </Suspense>
    </WorkspaceFrame>
  );
}
