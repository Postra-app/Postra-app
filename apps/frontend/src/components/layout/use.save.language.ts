import { useCallback } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';

// The picked language is kept on the account too, for mails and the next
// browser. The page has already changed: a failed save costs nothing here.
export const useSaveLanguage = () => {
  const fetch = useFetch();
  return useCallback(
    (language: string) => {
      fetch('/user/language', {
        method: 'POST',
        body: JSON.stringify({ language }),
      }).catch((): undefined => undefined);
    },
    [fetch]
  );
};
