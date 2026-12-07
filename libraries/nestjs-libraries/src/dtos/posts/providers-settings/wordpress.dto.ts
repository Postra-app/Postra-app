import {
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MediaDto } from '@gitroom/nestjs-libraries/dtos/media/media.dto';
import { Type } from 'class-transformer';

export class WordpressDto {
  @IsString()
  @MinLength(2)
  @IsDefined()
  title: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => MediaDto)
  main_image?: MediaDto;

  // The post type's REST base (posts, pages, a custom type): the provider
  // puts it in the address it posts to, so a value like "settings" or
  // "posts/42" would reach another route of the connected site.
  @IsString()
  @IsDefined()
  @Matches(/^[\w-]+$/, {
    message: 'Post type must be one of the post types of the connected site',
  })
  type: string;
}
