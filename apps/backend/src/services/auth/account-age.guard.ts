import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import { aiCooldownMessage } from '@gitroom/nestjs-libraries/services/ai.cooldown';

// An organisation on a paid, comped or lifetime plan skips the hour; a trial
// or no plan waits. Also what /user/self tells the app.
export const aiHourApplies = (org: any): boolean =>
  !(org?.subscription && !org.subscription.deletedAt && !org.isTrailing);

@Injectable()
export class AccountAgeGuard implements CanActivate {
  constructor(private readonly _usersService: UsersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user?.id;
    if (!userId) return false;

    // The hour stops a fresh signup from spending AI before anyone has paid.
    // An organization on a paid, comped or lifetime plan already has; only a
    // trial still waits.
    if (!aiHourApplies(request.org)) {
      return true;
    }

    const user = await this._usersService.getUserById(userId);
    if (!user) return false;

    const refusal = aiCooldownMessage(user.createdAt);
    if (refusal) {
      throw new HttpException(refusal, HttpStatus.FORBIDDEN);
    }

    return true;
  }
}
