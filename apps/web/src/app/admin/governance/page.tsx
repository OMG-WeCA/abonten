'use client';

import { Suspense } from 'react';
import { WorkspaceFrame } from '../../../components/account/WorkspaceFrame';
import { PlatformGovernanceHub } from '../../../components/admin/PlatformGovernanceHub';

export default function AdminGovernancePage() {
  return (
    <WorkspaceFrame current="admin_governance">
      <Suspense fallback={null}>
        <PlatformGovernanceHub />
      </Suspense>
    </WorkspaceFrame>
  );
}
