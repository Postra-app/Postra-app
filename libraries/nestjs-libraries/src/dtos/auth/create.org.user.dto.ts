import {
  Equals,
  IsDefined,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { NormalizeEmail } from './email.transform';
import { cleanSignupValue } from '@gitroom/helpers/utils/signup.source';
import { Provider } from '@prisma/client';

export class CreateOrgUserDto {
  // A LOCAL sign-up always has a password, and always meets the policy: any
  // non-empty providerToken used to switch the check off, and the LOCAL
  // branch ignores the token and stores the password as sent.
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  @IsDefined()
  @ValidateIf((o) => o.provider === 'LOCAL' || !o.providerToken)
  password: string;

  @IsString()
  @IsDefined()
  provider: Provider;

  @IsString()
  @IsDefined()
  @ValidateIf((o) => !o.password)
  providerToken: string;

  @NormalizeEmail()
  @IsEmail()
  @IsDefined()
  @ValidateIf((o) => o.provider === 'LOCAL' || !o.providerToken)
  email: string;

  // Optional: without it the workspace is named after the address
  // (workspaceName). One character is a name (BT, EE, O2, "3").
  @IsOptional()
  @IsString()
  @MaxLength(128)
  company?: string;

  // Explicit ToS/Privacy acceptance (UK GDPR) — must be actively ticked; a
  // passive "by registering you agree" line is not a recordable consent.
  @Equals(true, {
    message: 'You must accept the Terms of Service and Privacy Policy',
  })
  termsAccepted: boolean;

  @IsOptional()
  @IsString()
  datafast_visitor_id: string;

  // Market the signup came from (PL landing vs postra.co.uk). Tags the new
  // Organization so PL/UK can be cleanly split later. Optional; defaults to PL.
  @IsOptional()
  @IsString()
  @IsIn(['PL', 'UK'])
  region?: string;

  // The campaign the sign-up came from (utm_source, utm_medium, utm_campaign
  // of the link to the sign-up page). A value that is not a short label is
  // dropped here rather than refused: these never stop a sign-up.
  @Transform(({ value }) => cleanSignupValue(value))
  @IsOptional()
  @IsString()
  signupSource?: string;

  @Transform(({ value }) => cleanSignupValue(value))
  @IsOptional()
  @IsString()
  signupMedium?: string;

  @Transform(({ value }) => cleanSignupValue(value))
  @IsOptional()
  @IsString()
  signupCampaign?: string;

  // The code of an offer link (`?offer=` on the sign-up page). An unknown,
  // used or expired code changes nothing: the account is made as usual.
  @Transform(({ value }) => cleanSignupValue(value))
  @IsOptional()
  @IsString()
  signupOffer?: string;
}
