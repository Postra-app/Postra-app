'use client';

import {
  PostComment,
  withProvider,
} from '@gitroom/frontend/components/new-launch/providers/high.order.provider';
import { FC, useEffect, useState } from 'react';
import { Select } from '@gitroom/react/form/select';
import { Checkbox } from '@gitroom/react/form/checkbox';
import { useCustomProviderFunction } from '@gitroom/frontend/components/launches/helpers/use.custom.provider.function';
import { useIntegration } from '@gitroom/frontend/components/launches/helpers/use.integration';
import { useSettings } from '@gitroom/frontend/components/launches/helpers/use.values';
import { InstagramDto } from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/instagram.dto';
import { InstagramCollaboratorsTags } from '@gitroom/frontend/components/new-launch/providers/instagram/instagram.tags';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { InstagramPreview } from '@gitroom/frontend/components/new-launch/providers/instagram/instagram.preview';
const postType = [
  {
    value: 'post',
    label: 'Post / Reel',
  },
  {
    value: 'story',
    label: 'Story',
  },
];

const graduationStrategies = [
  {
    value: 'MANUAL',
    label: 'Manual',
  },
  {
    value: 'SS_PERFORMANCE',
    label: 'Auto (based on performance)',
  },
];
const InstagramCollaborators: FC<{
  values?: any;
}> = (props) => {
  const t = useT();
  const { watch, register, formState, control } = useSettings();
  const postCurrentType = watch('post_type');
  const isTrialReel = watch('is_trial_reel');
  const { integration } = useIntegration();
  // Instagram keeps Trial Reels for accounts with enough followers. A smaller
  // one sees the option greyed out, with the condition under it (a tooltip
  // would not show on a phone). Already ticked, it stays live to be unticked.
  const { get } = useCustomProviderFunction();
  const [trialOffered, setTrialOffered] = useState<boolean>();
  useEffect(() => {
    let current = true;
    setTrialOffered(undefined);
    get('trialReels')
      .then((answer) => current && setTrialOffered(answer?.offered !== false))
      .catch(() => current && setTrialOffered(true));
    return () => {
      current = false;
    };
  }, [integration?.id]);
  // Meta offers this label only on accounts connected through Facebook.
  const canLabelPartnership = integration?.identifier === 'instagram';
  return (
    <>
      <Select
        label="Post Type"
        {...register('post_type', {
          value: 'post',
        })}
      >
        <option value="">{t('select_post_type', 'Select Post Type...')}</option>
        {postType.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </Select>

      {postCurrentType !== 'story' && (
        <InstagramCollaboratorsTags
          label="Collaborators (max 3) - accounts can't be private"
          {...register('collaborators', {
            value: [],
          })}
        />
      )}

      {postCurrentType === 'post' && (
        <div className="mt-[18px] flex flex-col gap-[18px]">
          <Checkbox
            {...register('is_trial_reel', {
              value: false,
            })}
            label={t('trial_reel', 'Trial Reel (share only to non-followers first)')}
            disabled={trialOffered === false && !isTrialReel}
          />

          {trialOffered === false && !isTrialReel && (
            <div className="-mt-[10px] ps-[34px] text-[14px] opacity-70">
              {t(
                'trial_reel_condition',
                'Available on public Instagram accounts with at least 200 followers.'
              )}
            </div>
          )}

          {isTrialReel && trialOffered === false && (
            <div role="alert" className="text-[14px] text-red-400">
              {t(
                'trial_reel_not_offered',
                'Instagram offers Trial Reels only to public accounts with at least 200 followers. Untick Trial Reel to publish it as a regular Reel.'
              )}
            </div>
          )}

          {isTrialReel && (
            <Select
              label="Graduation Strategy"
              {...register('graduation_strategy', {
                value: 'MANUAL',
              })}
            >
              {graduationStrategies.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}

      <div className="mt-[18px] flex flex-col gap-[18px]">
        <Checkbox
          {...register('made_with_ai', { value: false })}
          label={t('label_made_with_ai', 'Made with AI')}
        />
        {canLabelPartnership && (
          <Checkbox
            {...register('paid_partnership', { value: false })}
            label={t('label_paid_partnership', 'Paid partnership')}
          />
        )}
      </div>
    </>
  );
};
export default withProvider<InstagramDto>({
  postComment: PostComment.COMMENT,
  minimumCharacters: [],
  SettingsComponent: InstagramCollaborators,
  CustomPreviewComponent: InstagramPreview,
  dto: InstagramDto,
  maximumCharacters: 2200,
  // Instagram comments carry no media, so the composer offers text-only ones.
  // Whether they can be published at all is decided per channel by canComment,
  // from the scopes that channel's token was actually granted.
  comments: 'no-media',
});
