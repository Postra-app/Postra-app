import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

export class SearchPostsDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  // Without NUL, which the database refuses in text.
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/\0/g, '').trim() : value
  )
  keywords: string;

  // Where the previous page stopped, as the answer before gave it.
  @IsOptional()
  @IsNumber()
  @Min(0)
  // Past any real number of rows, and within what the database can skip.
  @Max(1_000_000_000)
  @Transform(({ value }) => parseInt(value, 10))
  cursor?: number = 0;

  @IsOptional()
  @IsString()
  customer?: string;

  // Channel ids, comma-separated, as in GetPostsListDto.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @Transform(({ value }) =>
    Array.isArray(value) ? value : String(value || '').split(',').filter(Boolean)
  )
  integrations?: string[];

  @IsOptional()
  @IsDateString()
  startDate?: string;

  @IsOptional()
  @IsDateString()
  endDate?: string;
}
