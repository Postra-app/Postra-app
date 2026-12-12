import { Global, Module } from '@nestjs/common';
import { ImagesSlides } from '@gitroom/nestjs-libraries/videos/images-slides/images.slides';
import { VideoManager } from '@gitroom/nestjs-libraries/videos/video.manager';
import { Veo3 } from '@gitroom/nestjs-libraries/videos/veo3/veo3';
import { VideoMontageService } from '@gitroom/nestjs-libraries/videos/montage/montage.service';
import { CaptionsService } from '@gitroom/nestjs-libraries/videos/captions/captions.service';

@Global()
@Module({
  providers: [ImagesSlides, Veo3, VideoManager, CaptionsService, VideoMontageService],
  get exports() {
    return this.providers;
  },
})
export class VideoModule {}
