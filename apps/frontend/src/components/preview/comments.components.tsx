'use client';

import { useUser } from '@gitroom/frontend/components/layout/user.context';
import { useToaster } from '@gitroom/react/toaster/toaster';
import { Button } from '@gitroom/frontend/components/ui/button';
import { FC, useCallback, useMemo, useState } from 'react';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import useSWR from 'swr';
import { FieldValues, SubmitHandler, useForm } from 'react-hook-form';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
export const RenderComponents: FC<{
  postId: string;
}> = (props) => {
  const { postId } = props;
  const fetch = useFetch();
  const comments = useCallback(async () => {
    return (await fetch(`/public/posts/${postId}/comments`)).json();
  }, [postId]);
  const { data, mutate, isLoading } = useSWR('comments', comments);
  const mapUsers = useMemo(() => {
    return (data?.comments || []).reduce(
      (all: any, current: any) => {
        all.users[current.userId] = all.users[current.userId] || all.counter++;
        return all;
      },
      {
        users: {},
        counter: 1,
      }
    ).users;
  }, [data]);
  const { handleSubmit, register, setValue } = useForm();
  const toaster = useToaster();
  const t = useT();
  const submit: SubmitHandler<FieldValues> = useCallback(
    async (e) => {
      // Cleared only once it is saved: a refused or lost comment used to
      // vanish with the text.
      try {
        const res = await fetch(`/posts/${postId}/comments`, {
          method: 'POST',
          body: JSON.stringify(e),
        });
        if (!res.ok) {
          throw new Error(String(res.status));
        }
        setValue('comment', '');
        mutate();
      } catch {
        toaster.show(
          t('comment_not_sent', 'The comment was not sent. Please try again.'),
          'warning'
        );
      }
    },
    [postId, mutate, toaster, t]
  );


  if (isLoading) {
    return <></>;
  }
  return (
    <>
      <div className="mb-6 flex space-x-3">
        <form className="flex-1 space-y-2" onSubmit={handleSubmit(submit)}>
          <textarea
            {...register('comment', {
              required: true,
            })}
            className="flex w-full px-3 py-2 h-[98px] text-sm ring-offset-background placeholder:text-muted-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 min-h-[80px] resize-none text-white bg-third border border-tableBorder placeholder-gray-500 focus:ring-0"
            placeholder="Add a comment..."
            defaultValue={''}
          />
          <div className="flex justify-end">
            <Button type="submit">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width={24}
                height={24}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="lucide lucide-send me-2 h-4 w-4"
              >
                <path d="m22 2-7 20-4-9-9-4Z" />
                <path d="M22 2 11 13" />
              </svg>
              {t('post', 'Post')}
            </Button>
          </div>
        </form>
      </div>
      <div className="space-y-4">
        {!!data.comments.length && (
          <h3 className="text-lg font-semibold">{t('comments', 'Comments')}</h3>
        )}
        {data.comments.map((comment: any) => (
          <div
            key={comment.id}
            className="flex space-x-3 border-t border-tableBorder py-3"
          >
            <div className="flex-1 space-y-1">
              <div className="flex items-center space-x-2">
                <h3 className="text-sm font-semibold">
                  {t('user', 'User')} {mapUsers[comment.userId]}
                </h3>
              </div>
              <p className="text-sm text-gray-300">{comment.content}</p>
            </div>
          </div>
        ))}
      </div>
    </>
  );
};
export const CommentsComponents: FC<{
  postId: string;
}> = (props) => {
  const user = useUser();
  const t = useT();

  const { postId } = props;
  const goToComments = useCallback(() => {
    window.location.href = `/auth?returnUrl=${window.location.href}`;
  }, []);
  const fetch = useFetch();
  const { data: access, isLoading } = useSWR(
    user?.id ? `can-comment-${postId}` : null,
    async () => {
      const res = await fetch(`/posts/${postId}/can-comment`);
      return res.ok ? ((await res.json()) as { canComment: boolean }) : { canComment: false };
    }
  );
  if (!user?.id) {
    return (
      <Button onClick={goToComments}>
        {t(
          'login_register_to_add_comments',
          'Log in to add comments'
        )}
      </Button>
    );
  }
  if (isLoading) {
    return <></>;
  }
  // Signed in, but not in the organisation that made the post: the server
  // refuses their comments, so there is no form to fill in for nothing.
  if (!access?.canComment) {
    return (
      <div className="text-sm text-gray-300" data-testid="comments-team-only">
        {t(
          'comments_team_only',
          'Only the team that made this post can comment here. To share feedback, reply to whoever sent you this link.'
        )}
      </div>
    );
  }
  return <RenderComponents postId={postId} />;
};
