import { ThirdPartyComponent } from '@gitroom/frontend/components/third-parties/third-party.component';
import { THIRD_PARTY_PAGE_ENABLED } from '@gitroom/frontend/components/third-parties/third-party.page';

export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';
export const metadata: Metadata = {
  title: `${
    isGeneralServerSide() ? 'Postra Integrations' : 'Gitroom Integrations'
  }`,
  description: '',
};
export default async function Index() {
  // The menu hides this page with the same switch; without this the address
  // still opened it for anyone signed in.
  if (!THIRD_PARTY_PAGE_ENABLED) {
    redirect('/launches');
  }
  return <ThirdPartyComponent />;
}
