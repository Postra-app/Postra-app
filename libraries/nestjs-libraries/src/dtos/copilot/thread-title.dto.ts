import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength } from 'class-validator';

// A name the customer gives a chat, to find it again in the list. Trimmed;
// blank is refused rather than stored as an empty title.
export class ThreadTitleDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  title: string;
}
