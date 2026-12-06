import { Button } from '@gitroom/frontend/components/ui/button';
import { deleteDialog } from '@gitroom/react/helpers/delete.dialog';
import { FC, useCallback } from 'react';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import { AiLockBadge, useAiGate } from '@gitroom/frontend/components/ai/use-ai-unlock';
export const SeparatePost: FC<{
  posts: string[];
  len: number;
  merge: (posts: string[]) => void;
  changeLoading: (loading: boolean) => void;
}> = (props) => {
  const { len, posts } = props;
  const t = useT();
  const fetch = useFetch();

  const aiLocked = useAiGate();

  const notReversible = useCallback(async () => {
    if (aiLocked()) return;
    if (
      await deleteDialog(
        'Are you sure you want to separate all posts? This action is not reversible.',
        'Yes'
      )
    ) {
      props.changeLoading(true);
      const merge = props.posts.join('\n');
      // A refusal (shown once by the shared fetch) or a failure used to leave
      // the composer loading for good.
      try {
        const { posts } = await (
          await fetch('/posts/separate-posts', {
            method: 'POST',
            body: JSON.stringify({
              content: merge,
              len: props.len,
            }),
          })
        ).json();
        props.merge(posts);
      } catch (err) {
        if (!isFetchHandledError(err)) throw err;
      } finally {
        props.changeLoading(false);
      }
    }
  }, [len, posts, aiLocked]);

  return (
    <Button className="h-[30px]! text-sm! bg-red-800!" onClick={notReversible}>
      {t('separate_post', 'Separate post to multiple posts')}
      <AiLockBadge className="ms-1" />
    </Button>
  );
};
