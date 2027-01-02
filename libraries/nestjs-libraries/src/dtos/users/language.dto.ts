import { IsIn } from 'class-validator';
import { Language, LANGUAGES } from '@gitroom/helpers/market/market';

export class LanguageDto {
  @IsIn(LANGUAGES)
  language: Language;
}
