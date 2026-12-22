export const dynamic = 'force-dynamic';

import { AdminFeaturesComponent } from '@gitroom/frontend/components/admin/admin-features.component';
import { AdminFirstSessionsComponent } from '@gitroom/frontend/components/admin/admin-first-sessions.component';
import { AdminConnectFunnelComponent } from '@gitroom/frontend/components/admin/admin-connect-funnel.component';
import { Metadata } from 'next';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';

export const metadata: Metadata = {
  title: `${isGeneralServerSide() ? 'Postra' : 'Gitroom'} Admin Features`,
  description: '',
};

export default async function Page() {
  return (
    <div className="bg-transparent flex-1 flex-col flex p-[20px] gap-[32px]">
      <AdminConnectFunnelComponent />
      <AdminFirstSessionsComponent />
      <AdminFeaturesComponent />
    </div>
  );
}
