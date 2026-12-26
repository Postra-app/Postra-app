'use client';

import { useCallback } from 'react';
import useSWR from 'swr';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import type { SignupOffer } from '@gitroom/frontend/components/auth/signup.offer.text';

// undefined while the question is out; null when there is no code, or the
// code is unknown, used or past its last day. The sign-up itself does not
// need the answer: the server decides what the code is worth when the
// account is made.
export const useSignupOffer = (code?: string) => {
  const fetch = useFetch();
  const load = useCallback(
    async (path: string): Promise<SignupOffer | null> => {
      const response = await fetch(path);
      return response.ok ? (await response.json())?.offer ?? null : null;
    },
    [fetch]
  );
  const { data, error } = useSWR<SignupOffer | null>(
    code ? `/auth/offer/${encodeURIComponent(code)}` : null,
    load,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );
  if (!code || error) return null;
  return data;
};
