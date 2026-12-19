import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const REVIEW_NAME_MAX = 100;
export const REVIEW_NOTE_MAX = 1000;
// 32 random bytes in base64url are 43 characters.
const TOKEN_MAX = 64;

export class CreatePostReviewDto {
  @IsBoolean()
  scheduleOnApproval: boolean;
}

export class UpdatePostReviewDto {
  @IsBoolean()
  scheduleOnApproval: boolean;
}

export class OpenPostReviewDto {
  @IsString()
  @MaxLength(TOKEN_MAX)
  token: string;
}

export class AnswerPostReviewDto {
  @IsString()
  @MaxLength(TOKEN_MAX)
  token: string;

  // The post as the client saw it (`version` of the open answer): an answer
  // to an older version is refused, so nobody approves text they did not read.
  @IsString()
  @MaxLength(128)
  version: string;

  @IsIn(['approve', 'changes'])
  decision: 'approve' | 'changes';

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_NAME_MAX)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_NOTE_MAX)
  note?: string;
}
