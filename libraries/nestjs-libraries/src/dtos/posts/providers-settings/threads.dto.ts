import { IsBoolean, IsOptional } from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

export class ThreadsDto {
  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Adds the "AI info" label to the post. If the content was made with AI, ask the user whether to label it and set this only when they say yes. Postra never adds it by itself',
  })
  made_with_ai?: boolean;
}
