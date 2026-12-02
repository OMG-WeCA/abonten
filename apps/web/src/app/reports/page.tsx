'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { ReportingHub } from '../../components/reporting/ReportingHub';

export default function ReportsPage() {
  return (
    <WorkspaceFrame current="reports">
      <ReportingHub />
    </WorkspaceFrame>
  );
}
