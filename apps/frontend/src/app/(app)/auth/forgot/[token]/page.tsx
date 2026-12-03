export const dynamic = 'force-dynamic';
import { ForgotReturn } from '@gitroom/frontend/components/auth/forgot-return';
import { Metadata } from 'next';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';
// `set=1` comes from the "Set a password" mail (E2E-11-543).
export async function generateMetadata(params: {
  searchParams: Promise<{ set?: string }>;
}): Promise<Metadata> {
  const set = (await params.searchParams)?.set === '1';
  return {
    title: `${isGeneralServerSide() ? 'Postra' : 'Gitroom'} ${set ? 'Set a password' : 'Forgot Password'}`,
    description: '',
  };
}
export default async function Auth(params: {
  params: Promise<{
    token: string;
  }>;
  searchParams: Promise<{
    confirmed?: string;
    set?: string;
  }>;
}) {
  return (
    <ForgotReturn
      token={(await params.params).token}
      confirmed={(await params.searchParams)?.confirmed === '1'}
      firstPassword={(await params.searchParams)?.set === '1'}
    />
  );
}
