import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/** The post an image goes with, so its alt text is in the post's language. */
export class AltTextDto {
  @IsOptional()
  @IsString()
  @MaxLength(10000)
  text?: string;

  /** The app's language, used only when the post is too short to tell. */
  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2}(-[A-Za-z]{2})?$/)
  language?: string;
}
