'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { LiveMonitoringHub } from '../../components/monitoring/LiveMonitoringHub';

export default function MonitoringPage() {
  return (
    <WorkspaceFrame current="monitoring">
      <LiveMonitoringHub />
    </WorkspaceFrame>
  );
}
