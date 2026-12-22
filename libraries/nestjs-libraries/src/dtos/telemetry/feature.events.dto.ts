import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CLIENT_FEATURES } from '@gitroom/nestjs-libraries/feature-events/feature.catalog';

export class BrowserFeatureEventDto {
  // Only names the catalog lists: a browser or the app cannot invent labels.
  @IsIn(CLIENT_FEATURES as string[])
  feature: string;

  @IsIn(['ok', 'rejected', 'failed'])
  outcome: 'ok' | 'rejected' | 'failed';

  // A code, never a message.
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{1,120}$/)
  code?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3_600_000)
  durationMs?: number;

  // How long before this request the event happened: events that are not
  // worth a request of their own (a screen coming up) wait for the next one.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3_600_000)
  agoMs?: number;
}

export class FeatureEventsDto {
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => BrowserFeatureEventDto)
  events: BrowserFeatureEventDto[];
}
