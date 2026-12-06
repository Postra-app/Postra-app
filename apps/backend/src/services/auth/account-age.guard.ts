import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { UsersService } from '@gitroom/nestjs-libraries/database/prisma/users/users.service';
import {
  aiCooldownMessage,
  aiHourApplies,
} from '@gitroom/nestjs-libraries/services/ai.cooldown';


@Injectable()
export class AccountAgeGuard implements CanActivate {
  constructor(private readonly _usersService: UsersService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const userId = request.user?.id;
    if (!userId) return false;

    // The hour is for an organisation with no plan; a trial, paid, comped or
    // lifetime plan goes straight through (ai.cooldown.ts).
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
