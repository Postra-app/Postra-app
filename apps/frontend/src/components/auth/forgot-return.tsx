'use client';
import { useForm, SubmitHandler, FormProvider } from 'react-hook-form';
import { useFetch } from '@gitroom/helpers/utils/custom.fetch';
import { isFetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import Link from 'next/link';
import { Button } from '@gitroom/frontend/components/ui/button';
import { Input } from '@gitroom/react/form/input';
import { useMemo, useState } from 'react';
import { classValidatorResolver } from '@hookform/resolvers/class-validator';
import { ForgotReturnPasswordDto } from '@gitroom/nestjs-libraries/dtos/auth/forgot-return.password.dto';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
type Inputs = {
  password: string;
  repeatPassword: string;
  token: string;
};
// `confirmed`: sent here by the activation link, opened somewhere other than
// the browser the sign-up was made in. `firstPassword`: sent here by the
// "Set a password" mail from Settings, for an account made with Google or
// Apple (E2E-11-543). Same form, said as what it is.
export function ForgotReturn({
  token,
  confirmed,
  firstPassword,
}: {
  token: string;
  confirmed?: boolean;
  firstPassword?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const t = useT();
  const [state, setState] = useState(false);
  const resolver = useMemo(() => {
    return classValidatorResolver(ForgotReturnPasswordDto);
  }, []);
  const form = useForm<Inputs>({
    resolver,
    mode: 'onChange',
    defaultValues: {
      token,
    },
  });
  const fetchData = useFetch();
  const onSubmit: SubmitHandler<Inputs> = async (data) => {
    setLoading(true);
    try {
      const response = await fetchData('/auth/forgot-return', {
        method: 'POST',
        body: JSON.stringify({
          ...data,
        }),
      });
      const json = await response.json().catch(() => ({} as any));
      if (!response.ok || !json.reset) {
        // A 400 carries the reason (e.g. too short) — show it instead
        // of misreporting every failure as an expired link.
        form.setError('password', {
          type: 'manual',
          message:
            json.message ||
            t(
              'password_reset_link_expired',
              'Your password reset link has expired. Please try again.'
            ),
        });
        return false;
      }
      setState(true);
    } catch (e) {
      // customFetch rejects on a globally handled status. Without this
      // catch a 429 (the endpoint's own limit, 5 per 15 min) left the
      // button spinning forever; name the limit instead of blaming the link.
      form.setError('password', {
        type: 'manual',
        message:
          isFetchHandledError(e) && e.status === 429
            ? t(
                'forgot_too_many_attempts',
                'Too many attempts - please wait a few minutes and try again.'
              )
            : t(
                'password_reset_failed',
                'Could not change the password. Please try again.'
              ),
      });
    } finally {
      setLoading(false);
    }
  };
  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <div>
          <h1 className="mb-4 cursor-pointer text-start text-[40px] font-[700] tracking-[-0.04em] text-white">
            {confirmed
              ? t('activated_choose_password_title', 'Choose your password')
              : firstPassword
                ? t('set_password_title', 'Set a password')
                : t('forgot_password_1', 'Forgot Password')}
          </h1>
          <p className="mb-6 text-[15px] text-textColor/58">
            {confirmed
              ? t(
                  'activated_choose_password_subtitle',
                  'Your email address is confirmed. Choose a password to finish setting up your account.'
                )
              : firstPassword
                ? t(
                    'set_password_subtitle',
                    'Choose a password so you can also sign in with your email address.'
                  )
                : t(
                  'forgot_return_subtitle',
                  'Choose a new password to get back into your workspace.'
                )}
          </p>
        </div>
        {!state ? (
          <>
            <div className="space-y-4 text-textColor">
              <Input
                label="New Password"
                translationKey="label_new_password"
                {...form.register('password')}
                autoComplete="new-password"
                type="password"
                placeholder={t('label_password', 'Password')}
              />
              <Input
                label="Repeat Password"
                translationKey="label_repeat_password"
                {...form.register('repeatPassword')}
                autoComplete="new-password"
                type="password"
                placeholder={t('label_repeat_password', 'Repeat Password')}
              />
            </div>
            <div className="text-center mt-6">
              <div className="w-full flex">
                <Button
                  type="submit"
                  className="flex-1 rounded-[12px] !h-[52px]"
                  loading={loading}
                >
                  {confirmed
                    ? t('activated_save_password', 'Save password')
                    : t('change_password', 'Change Password')}
                </Button>
              </div>
              <p className="mt-4 text-sm text-textColor/66">
                <Link
                  href="/auth/login"
                  className="underline underline-offset-4 cursor-pointer hover:text-[#38bdf8]"
                >
                  {t('go_back_to_login', 'Go back to login')}
                </Link>
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="mt-6 rounded-[16px] border border-white/8 bg-white/[0.03] p-[16px] text-start text-textColor/78">
              {confirmed
                ? t(
                    'activated_password_saved',
                    'Your password is saved. You can now log in.'
                  )
                : t(
                    'we_successfully_reset_your_password_you_can_now_login_with_your',
                    'We successfully reset your password. You can now log in with your new password.'
                  )}
            </div>
            <p className="mt-4 text-sm text-textColor/66">
              <Link
                href="/auth/login"
                className="underline underline-offset-4 cursor-pointer hover:text-[#38bdf8]"
              >
                {t('go_back_to_login', 'Go back to login')}
              </Link>
            </p>
          </>
        )}
      </form>
    </FormProvider>
  );
}
