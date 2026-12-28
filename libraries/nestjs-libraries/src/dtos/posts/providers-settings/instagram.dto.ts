import { Type } from 'class-transformer';
import { JSONSchema } from 'class-validator-jsonschema';
import {
  IsArray,
  IsBoolean,
  IsDefined,
  IsIn,
  IsString,
  ValidateNested,
  IsOptional,
} from 'class-validator';

export class Collaborators {
  @IsDefined()
  @IsString()
  label: string;
}
export class InstagramDto {
  @IsIn(['post', 'story'])
  @IsDefined()
  post_type: 'post' | 'story';

  @IsOptional()
  @JSONSchema({
    description:
      'Shares the reel only with people who do not follow the account. Set it only when the user asks for a Trial Reel. Instagram does not offer Trial Reels to every account: when scheduling is refused for that reason, ask the user whether to publish it as a regular Reel, and never switch it without asking',
  })
  is_trial_reel?: boolean;

  @IsIn(['MANUAL', 'SS_PERFORMANCE'])
  @IsOptional()
  graduation_strategy?: 'MANUAL' | 'SS_PERFORMANCE';

  @Type(() => Collaborators)
  @ValidateNested({ each: true })
  @IsArray()
  @IsOptional()
  collaborators: Collaborators[];

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Adds the "AI info" label to the post, reel, carousel or story. If the content was made with AI, ask the user whether to label it and set this only when they say yes. Postra never adds it by itself',
  })
  made_with_ai?: boolean;

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Adds the "Paid partnership" label. Only for Instagram channels connected through Facebook (instagram, not instagram-standalone). Branded content must be turned on in the Instagram account',
  })
  paid_partnership?: boolean;
}
