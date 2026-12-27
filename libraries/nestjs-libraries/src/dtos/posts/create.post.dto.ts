import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Validate,
  ValidateIf,
  ValidateNested,
  IsInt,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';
import {
  allProviders,
  type AllProvidersSettings,
  EmptySettings,
} from '@gitroom/nestjs-libraries/dtos/posts/providers-settings/all.providers.settings';
import { ValidContent } from '@gitroom/helpers/utils/valid.images';
import { sanitizePostContent } from '@gitroom/helpers/utils/sanitize.post.content';
import { pricing } from '@gitroom/nestjs-libraries/database/prisma/subscriptions/pricing';

// The channels of the largest plan. It was a number of its own (50), and a
// plan with more channels could not have posted to all of them.
export const MAX_POSTS_PER_REQUEST = Math.max(
  ...Object.values(pricing).map((plan) => plan.channel || 0)
);

export class Integration {
  @IsDefined()
  @IsString()
  id: string;
}

export class PostContent {
  @IsDefined()
  @IsString()
  @Validate(ValidContent)
  @Transform(({ value }) => sanitizePostContent(value))
  content: string;

  @IsOptional()
  @IsString()
  id: string;

  @IsOptional()
  @IsNumber()
  delay: number;

  // Each image is fetched + sharp-decoded on publish; an unbounded array on a
  // 25mb body could queue thousands of concurrent fetch/decode ops. 20 is
  // what an Instagram carousel takes, the most of the platforms we post to.
  @IsArray()
  @ArrayMaxSize(20)
  @Type(() => MediaDto)
  @ValidateNested({ each: true })
  image: MediaDto[];
}

// The editor saves every channel of a post in one request, each with the
// type it is saved as (one kept as a draft, another scheduled), so a refusal
// on one channel leaves the others unsaved too. A post without a type of its
// own is saved as the request says.
export const saveTypeOfPost = (
  body: { type?: unknown } | undefined,
  post: { type?: unknown } | undefined
) => (typeof post?.type === 'string' ? post.type : body?.type);

class Tags {
  @IsDefined()
  @IsString()
  value: string;

  @IsDefined()
  @IsString()
  label: string;
}

export class Post {
  // Defaults to CreatePostDto.type (see saveTypeOfPost); the @ValidateIf below
  // reads it to skip settings validation for drafts. Must stay decorated or
  // ValidationPipe's whitelist strips it before the condition runs (AE7).
  @IsOptional()
  @IsIn(['draft', 'schedule', 'now', 'update'])
  type?: 'draft' | 'schedule' | 'now' | 'update';

  @IsDefined()
  @Type(() => Integration)
  @ValidateNested()
  integration: Integration;

  // One entry per part of a thread/carousel. Long threads are legitimate, so
  // the cap is high — it only exists to stop an unbounded payload.
  @IsDefined()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsArray()
  @Type(() => PostContent)
  @ValidateNested({ each: true })
  value: PostContent[];

  @IsOptional()
  @IsString()
  group: string;

  // A channel of an existing post that keeps a date of its own (a post saved
  // for several channels, edited later); the others use the request date.
  @IsOptional()
  @IsDateString()
  date?: string;

  // When the editor read this channel: a post opens with its other channels
  // read separately, and the newest of them hid an older read of another.
  // Without it the request's expectedUpdatedAt applies.
  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;

  // Tags of their own, for the same reason: the editor saves the other
  // channels of a post with the tags they have unless the tags were changed.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @Type(() => Tags)
  @ValidateNested({ each: true })
  tags?: Tags[];

  @ValidateIf((o) => o.type !== 'draft')
  @ValidateNested()
  @Type(() => EmptySettings, {
    keepDiscriminatorProperty: true,
    discriminator: {
      property: '__type',
      subTypes: allProviders(EmptySettings),
    },
  })
  settings: AllProvidersSettings;
}


export class CreatePostDto {
  @IsDefined()
  @IsIn(['draft', 'schedule', 'now', 'update'])
  type: 'draft' | 'schedule' | 'now' | 'update';

  @IsOptional()
  @IsString()
  order?: string;

  @IsDefined()
  @IsBoolean()
  shortLink: boolean;

  // Days between repeats. Below one, the workflow clamped the wait to zero
  // and each publication started the next at once, without end.
  @IsOptional()
  @IsInt()
  @Min(1)
  inter?: number;

  // Explicit opt-in to publish an already published post again; without it a
  // "now"/"schedule" save of a published post is refused.
  @IsOptional()
  @IsBoolean()
  republish?: boolean;

  // When the editor opened the post: a save after someone else changed it is
  // refused with a 409 instead of silently replacing their work. Without it
  // the last save wins, as before (API, agent).
  @IsOptional()
  @IsDateString()
  expectedUpdatedAt?: string;

  @IsDefined()
  @IsDateString()
  date: string;

  @IsArray()
  @IsDefined()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  tags: Tags[];

  // One post per selected channel: a workspace can post to all of its channels
  // at once.
  @IsDefined()
  @Type(() => Post)
  @IsArray()
  @ValidateNested({ each: true })
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_POSTS_PER_REQUEST)
  posts: Post[];
}
