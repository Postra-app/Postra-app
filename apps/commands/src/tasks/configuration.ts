import { Command } from '../command.service';
import { Injectable } from '@nestjs/common';
import { ConfigurationChecker } from '@gitroom/helpers/configuration/configuration.checker';

@Injectable()
export class ConfigurationTask {
  @Command({
    command: 'config:check',
    describe: 'Checks your configuration (.env) file for issues.',
  })
  create() {
    const checker = new ConfigurationChecker();
    checker.readEnvFromProcess();
    checker.check();

    if (checker.hasIssues()) {
      for (const issue of checker.getIssues()) {
        console.warn('Configuration issue:', issue);
      }

      console.error(
        'Configuration check complete, issues: ',
        checker.getIssuesCount()
      );
    } else {
      console.log('Configuration check complete, no issues found.');
    }

    // No "press Ctrl+C": main.ts exits the process once the command returns.
    return true;
  }
}
