'use client';

import { Suspense } from 'react';
import { WorkspaceFrame } from '../../../components/account/WorkspaceFrame';
import { GlobalBillboardsExplorer } from '../../../components/admin/GlobalBillboardsExplorer';

export default function AdminInventoryPage() {
  return (
    <WorkspaceFrame current="admin_inventory">
      <Suspense fallback={null}>
        <GlobalBillboardsExplorer />
      </Suspense>
    </WorkspaceFrame>
  );
}
