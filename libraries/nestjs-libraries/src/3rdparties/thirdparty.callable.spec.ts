import 'reflect-metadata';
import { ThirdPartyManager } from '@gitroom/nestjs-libraries/3rdparties/thirdparty.manager';
import { HeygenProvider } from '@gitroom/nestjs-libraries/3rdparties/heygen/heygen.provider';
import { ReelFarmProvider } from '@gitroom/nestjs-libraries/3rdparties/reelfarm/reelfarm.provider';
import { DashboardFunction } from '@gitroom/nestjs-libraries/3rdparties/dashboard.function.decorator';

// POST /third-party/function/:id/:functionName runs a provider method by
// name with the organisation's decrypted API key as its first argument.
const manager = new ThirdPartyManager(null as never, null as never);
const callable = (instance: object) =>
  manager.listCallableFunctions(instance as never).sort();

describe('provider methods the dashboard may run by name', () => {
  it('are exactly the ones the dashboard uses', () => {
    expect(callable(new HeygenProvider(null as never))).toEqual([
      'avatars',
      'generateVoice',
      'voices',
    ]);
    expect(callable(new (ReelFarmProvider as any)())).toEqual(['listMedia']);
  });

  it('leave a new, unmarked method unreachable', () => {
    class Example {
      @DashboardFunction()
      async list() {
        return [];
      }
      async rotateKey(apiKey: string) {
        return apiKey;
      }
      async sendData() {
        return '';
      }
    }
    expect(callable(new Example())).toEqual(['list']);
  });

  it('never include what every object has', () => {
    const names = callable(new HeygenProvider(null as never));
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(names).not.toContain(name);
    }
  });
});
