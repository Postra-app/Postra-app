import { IsBoolean, IsIn, IsOptional, ValidateIf, IsUrl } from 'class-validator';
import { JSONSchema } from 'class-validator-jsonschema';

export class FacebookDto {
  // Without a description the MCP's AI never fills it, so a link in the text
  // got no preview card (upstream 10bb71da6).
  @JSONSchema({
    description:
      'Link to attach as a preview card (image, title, domain), used only for text posts without media. A URL inside the content alone shows as plain text with no card',
  })
  @IsOptional()
  @ValidateIf(p => p.url)
  @IsUrl()
  url?: string;

  @IsIn(['post', 'story'])
  @IsOptional()
  post_type?: 'post' | 'story';

  @IsOptional()
  @IsBoolean()
  @JSONSchema({
    description:
      'Adds the "AI info" label to the post or story. If the content was made with AI, ask the user whether to label it and set this only when they say yes. A video made with AI in Postra is labelled either way: Meta requires it',
  })
  made_with_ai?: boolean;
}
