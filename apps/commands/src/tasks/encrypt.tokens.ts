import { Command, Option } from '../command.service';
import { Injectable } from '@nestjs/common';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { APPLY } from '../cli.args';

@Injectable()
export class EncryptTokens {
  constructor(private _integrationService: IntegrationService) {}
  @Command({
    command: 'encrypt-tokens',
    describe:
      'One-off: encrypt at rest any integration tokens still stored as plaintext. Idempotent - a value already carrying the enc:: marker is returned unchanged. Dry-run unless --apply.',
  })
  async encrypt(@Option(APPLY) apply: boolean) {
    const result = await this._integrationService.backfillTokenEncryption(
      apply
    );

    console.log(
      `[encrypt-tokens] ${apply ? 'APPLY' : 'DRY-RUN'} - ${result.updated}/${
        result.total
      } integrations ${apply ? 'encrypted' : 'would be encrypted'}.`
    );

    if (!apply) {
      console.log(
        '[encrypt-tokens] DRY-RUN only - nothing written. Re-run with --apply to persist.'
      );
    }

    return true;
  }
}
