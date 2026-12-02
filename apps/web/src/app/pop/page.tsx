'use client';

import { WorkspaceFrame } from '../../components/account/WorkspaceFrame';
import { PartnerPopCapture } from '../../components/pop/PartnerPopCapture';

export default function PopPage() {
  return (
    <WorkspaceFrame current="pop">
      <PartnerPopCapture />
    </WorkspaceFrame>
  );
}
