import { IsBoolean, IsOptional } from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

export class ThreadsDto {
  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Adds the "AI info" label to the post. If the content was made with AI, ask the user whether to label it and set this only when they say yes. A video made with AI in Postra is labelled either way: Meta requires it',
  })
  made_with_ai?: boolean;
}
