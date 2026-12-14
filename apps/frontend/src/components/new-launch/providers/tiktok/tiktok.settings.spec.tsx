/**
 * @jest-environment jsdom
 */
const get = jest.fn();
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/translation/translated-label', () => ({
  TranslatedLabel: ({ label }: any) => label,
}));
jest.mock('@gitroom/frontend/components/launches/helpers/use.custom.provider.function', () => ({
  useCustomProviderFunction: () => ({ get }),
}));
jest.mock('@gitroom/frontend/components/launches/helpers/use.integration', () => ({
  useIntegration: () => ({ value: [], integration: { name: 'Shop' } }),
}));
jest.mock('@gitroom/react/helpers/use.media.directory', () => ({
  useMediaDirectory: () => ({ set: (path: string) => path }),
}));
jest.mock('@gitroom/frontend/components/new-launch/providers/high.order.provider', () => ({
  PostComment: {},
  withProvider: () => null,
}));
jest.mock('@gitroom/frontend/components/new-launch/providers/tiktok/tiktok.preview', () => ({
  TiktokPreview: () => null,
}));

import { cleanup, render, waitFor } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { TikTokSettings } from './tiktok.provider';

afterEach(cleanup);

// A draft saved with "Public to everyone" opened with "Select" in the
// visibility field: its options come from TikTok after the form is drawn.
describe('TikTok visibility of a saved draft', () => {
  let values: () => any;
  const Form = ({ saved }: { saved?: string }) => {
    const form = useForm({ values: { privacy_level: saved } as any });
    values = form.getValues;
    return (
      <FormProvider {...form}>
        <TikTokSettings />
      </FormProvider>
    );
  };
  const open = async (saved?: string) => {
    get.mockResolvedValue({ privacyOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'] });
    const { getByLabelText, findByText } = render(<Form saved={saved} />);
    await findByText('Public to everyone');
    return getByLabelText('Who can see this video?') as HTMLSelectElement;
  };

  it('shows the saved choice once the options arrive', async () => {
    const select = await open('PUBLIC_TO_EVERYONE');
    await waitFor(() => expect(select.value).toBe('PUBLIC_TO_EVERYONE'));
    expect(values().privacy_level).toBe('PUBLIC_TO_EVERYONE');
  });

  it('clears a choice TikTok no longer allows', async () => {
    const select = await open('MUTUAL_FOLLOW_FRIENDS');
    await waitFor(() => expect(values().privacy_level).toBe(''));
    expect(select.value).toBe('');
  });

  it('picks nothing for a new post', async () => {
    const select = await open();
    expect(select.value).toBe('');
  });
});
