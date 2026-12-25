// An offer link as the admin list gets it (GET /admin/comps → offers).
export interface OfferRow {
  id: string;
  code: string;
  tier: string;
  months: number;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  organization: { name: string } | null;
}

// The link to send: the UK sign-up page with the offer's code.
export const offerLink = (frontEndUrl: string, code: string) =>
  `${frontEndUrl}/auth/register?region=uk&offer=${code}`;

export const offerState = (
  row: Pick<OfferRow, 'consumedAt' | 'expiresAt'>,
  now = Date.now()
): 'used' | 'expired' | 'waiting' =>
  row.consumedAt
    ? 'used'
    : new Date(row.expiresAt).getTime() <= now
    ? 'expired'
    : 'waiting';
