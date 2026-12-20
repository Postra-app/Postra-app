import { Command, Option } from '../command.service';
import { Injectable } from '@nestjs/common';
import { MaintenanceService } from '@gitroom/nestjs-libraries/database/prisma/maintenance/maintenance.service';
import { APPLY, countFlag } from '../cli.args';

@Injectable()
export class FillVideoPosters {
  constructor(private _maintenance: MaintenanceService) {}

  @Command({
    command: 'fill-video-posters',
    describe:
      'Takes a poster frame (ffmpeg) for library videos without one, newest first, up to --limit=N (default 100). The daily housekeeping run does the same; this is for doing it now, e.g. right after the deploy that added posters. Dry-run (counts only) unless --apply.',
  })
  async run(
    @Option(countFlag('limit', 100, 'How many videos to take at most'))
    limit: number,
    @Option(APPLY) apply: boolean
  ) {
    const report = await this._maintenance.fillVideoPosters(
      limit,
      undefined,
      apply
    );
    if (!apply) {
      console.log(
        `DRY-RUN: ${report.candidates} video(s) without a poster; run again with --apply to take their frames.`
      );
      return;
    }
    console.log(JSON.stringify(report));
  }
}
