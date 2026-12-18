import {
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { FileInterceptor } from '@nestjs/platform-express';
import { Organization } from '@prisma/client';
import { GetOrgFromRequest } from '@gitroom/nestjs-libraries/user/org.from.request';
import { BrandKitService } from '@gitroom/nestjs-libraries/database/prisma/brand-kit/brand-kit.service';
import { UpdateBrandKitDto } from '@gitroom/nestjs-libraries/dtos/brand-kit/brand-kit.dto';
import {
  TryWritingStyleDto,
  UpdateWritingStyleDto,
} from '@gitroom/nestjs-libraries/dtos/brand-kit/writing-style.dto';
import {
  readStyleFile,
  STYLE_FILE_MAX_BYTES,
} from '@gitroom/nestjs-libraries/database/prisma/brand-kit/style-file';
import { StudioAiService } from '@gitroom/nestjs-libraries/studio/studio-ai.service';
import { OpenaiService } from '@gitroom/nestjs-libraries/openai/openai.service';
import { PostsService } from '@gitroom/nestjs-libraries/database/prisma/posts/posts.service';
import { CheckPolicies } from '@gitroom/backend/services/auth/permissions/permissions.ability';
import {
  AuthorizationActions,
  Sections,
} from '@gitroom/nestjs-libraries/services/auth/permission.exception.class';
import { AccountAgeGuard } from '@gitroom/backend/services/auth/account-age.guard';
import { TrialAiDailyGuard } from '@gitroom/backend/services/auth/trial-ai-daily.guard';

@ApiTags('Brand Kit')
@Controller('/brand-kit')
export class BrandKitController {
  constructor(
    private _brandKitService: BrandKitService,
    private _studioAi: StudioAiService,
    private _openAi: OpenaiService,
    private _postsService: PostsService
  ) {}

  @Get('/')
  get(@GetOrgFromRequest() org: Organization) {
    return this._brandKitService.get(org.id);
  }

  @Put('/')
  upsert(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UpdateBrandKitDto
  ) {
    return this._brandKitService.upsert(org.id, body);
  }

  // "How you write" in Settings: one style per workspace, which every AI
  // that writes copy follows (writing-rules.ts writingStyleBlock).
  @Get('/style')
  getStyle(@GetOrgFromRequest() org: Organization) {
    return this._brandKitService.getWritingStyle(org.id);
  }

  @Put('/style')
  updateStyle(
    @GetOrgFromRequest() org: Organization,
    @Body() body: UpdateWritingStyleDto
  ) {
    return this._brandKitService.updateWritingStyle(org.id, body);
  }

  @Delete('/style')
  deleteStyle(@GetOrgFromRequest() org: Organization) {
    return this._brandKitService.deleteWritingStyle(org.id);
  }

  @Post('/style/file')
  @Throttle({ default: { ttl: 300000, limit: 20 } })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: STYLE_FILE_MAX_BYTES, files: 1 } })
  )
  async uploadStyleFile(
    @GetOrgFromRequest() org: Organization,
    @UploadedFile('file') file: Express.Multer.File
  ) {
    return this._brandKitService.setWritingStyleFile(org.id, await readStyleFile(file));
  }

  @Delete('/style/file')
  deleteStyleFile(@GetOrgFromRequest() org: Organization) {
    return this._brandKitService.setWritingStyleFile(org.id, null);
  }

  // "Show me my style" and "Make it again".
  @Post('/style/make')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 10 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  async makeStyle(@GetOrgFromRequest() org: Organization) {
    // "Postra also looks at the last 5 posts you made here."
    const [material, posts] = await Promise.all([
      this._brandKitService.getWritingStyleMaterial(org.id),
      this._postsService.getOwnPosts(org.id),
    ]);
    const { style } = await this._studioAi.makeWritingStyle({ ...material, posts }, org.id);
    return this._brandKitService.updateWritingStyle(org.id, { style });
  }

  // "See the difference": the same post written without the style and with it.
  @Post('/style/try')
  @CheckPolicies([AuthorizationActions.Create, Sections.AI])
  @Throttle({ default: { ttl: 300000, limit: 10 } })
  @UseGuards(AccountAgeGuard, TrialAiDailyGuard)
  async tryStyle(
    @GetOrgFromRequest() org: Organization,
    @Body() body: TryWritingStyleDto
  ) {
    const kit = await this._brandKitService.getNormalized(org.id);
    const platform = body.platform || 'facebook';
    const [without, withStyle] = await Promise.all([
      this._openAi.generateCaption(body.topic, platform, kit ? { ...kit, style: null } : undefined, undefined, org.id),
      this._openAi.generateCaption(body.topic, platform, kit ?? undefined, undefined, org.id),
    ]);
    return { without, with: withStyle };
  }
}
