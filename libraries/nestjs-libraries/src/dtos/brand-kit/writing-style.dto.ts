import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Up to five texts, as the Settings screen says. */
export const WRITING_STYLE_SAMPLES = 5;

export class UpdateWritingStyleDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(WRITING_STYLE_SAMPLES)
  @IsString({ each: true })
  @MaxLength(3000, { each: true })
  samples?: string[];

  /** The style Postra made, as the customer corrected it. */
  @IsOptional()
  @IsString()
  @MaxLength(1200)
  style?: string;
}

const TRY_PLATFORMS = ['facebook', 'instagram', 'linkedin', 'x', 'threads', 'bluesky', 'mastodon', 'tiktok', 'youtube', 'pinterest'];

export class TryWritingStyleDto {
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  topic: string;

  @IsOptional()
  @IsIn(TRY_PLATFORMS)
  platform?: string;
}
