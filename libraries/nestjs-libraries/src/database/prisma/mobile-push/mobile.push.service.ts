import { Injectable, Logger } from '@nestjs/common';
import { PrismaRepository } from '@gitroom/nestjs-libraries/database/prisma/prisma.service';
import { ioRedis } from '@gitroom/nestjs-libraries/redis/redis.service';
import { createHash } from 'crypto';

const sha256 = (value: string) =>
  createHash('sha256').update(value, 'utf8').digest('hex');

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
// Expo takes at most 100 messages per request and 1000 ids per receipts call
// (docs.expo.dev/push-notifications/sending-notifications).
const MESSAGES_PER_REQUEST = 100;
const RECEIPTS_PER_REQUEST = 1000;
// A ticket only says Expo has the message. Whether Apple and Google took it
// (wrong APNs key, FCM sender, a device gone) is in its receipt, ready about
// 15 minutes later and kept by Expo for a day.
const RECEIPT_AFTER_MS = 15 * 60_000;
const RECEIPT_KEPT_MS = 24 * 60 * 60_000;
export const PUSH_RECEIPTS_KEY = 'mobile-push:receipts';
// Expo reports it as "DeveloperError", a code its documentation does not
// list; the reason from Apple is in the message.
const BAD_DEVICE_TOKEN = /reason: BadDeviceToken\b/;
const RECEIPTS_LOCK = 'mobile-push:receipts:lock';
const EXPO_TIMEOUT_MS = 10_000;

type Ticket = { status?: string; id?: string; message?: string; details?: { error?: string } };

// An Expo message can quote the token it could not deliver to; the log keeps
// what went wrong, not who it was for.
const withoutTokens = (text: string) =>
  text
    .replace(/Expo(nent)?PushToken\[[^\]]*\]/g, '[token]')
    .replace(/\b[0-9a-f]{64}\b/gi, '[token]');

/**
 * Push notifications for the Postra Mobile app (companion).
 * Tokens are Expo push tokens; sending goes through the Expo Push API (no key needed).
 * Best-effort by design — callers must never let a push failure break their flow.
 */
/** Screens the mobile app opens from a push (`src/lib/push.ts` there). */
export type PushScreen = 'calendar' | 'media' | 'channels';

@Injectable()
export class MobilePushService {
  private readonly _logger = new Logger('MobilePush');

  constructor(private _pushToken: PrismaRepository<'mobilePushToken'>) {}

  async registerToken(
    userId: string,
    organizationId: string,
    token: string,
    platform: string,
    deviceSecret?: string
  ) {
    if (!token) {
      return undefined;
    }
    const secretHash = deviceSecret ? sha256(deviceSecret) : null;
    const model = this._pushToken.model.mobilePushToken;
    const fields = { organizationId, platform: platform || 'unknown' };

    // The token string alone is no proof of device: it leaks into logs,
    // device backups and support tickets, and letting a caller claim a token
    // registered to another account let any signed-in user push their
    // organisation's notifications onto someone else's phone. A token moves
    // to another account only with the secret its app keeps in the device's
    // keychain: the next person on a phone whose session ended without
    // signing out (expired, a 401, offline) gets the notifications, and the
    // previous account's stop going there. Without the secret, as from older
    // builds, a token owned by someone else is refused.
    //
    // Each step checks the owner in the same statement that writes, so a
    // refresh by the previous owner racing a hand-over cannot write its
    // organisation onto a token that has just moved.

    // 1. The caller's own token: refresh it.
    const own = await model.updateMany({ where: { token, userId }, data: fields });
    if (own.count) {
      if (secretHash) {
        // A token from an older build gets the secret the first time.
        await model.updateMany({
          where: { token, userId, deviceSecretHash: null },
          data: { deviceSecretHash: secretHash },
        });
      }
      return own;
    }

    // 2. Another account's token, from the same device: move it.
    if (secretHash) {
      const moved = await model.updateMany({
        where: { token, deviceSecretHash: secretHash, NOT: { userId } },
        data: { userId, ...fields },
      });
      if (moved.count) return moved;
    }

    // 3. Nobody's yet: register it. A token someone else holds is refused.
    try {
      return await model.create({
        data: { userId, token, ...fields, deviceSecretHash: secretHash },
      });
    } catch (e: any) {
      if (e?.code === 'P2002') return undefined;
      throw e;
    }
  }

  async removeToken(token: string, userId: string) {
    if (!token || !userId) {
      return;
    }
    // Scope to the caller: a user may only unregister their own device, never
    // someone else's device by knowing the token string.
    await this._pushToken.model.mobilePushToken.deleteMany({
      where: { token, userId },
    });
  }

  /**
   * Best-effort push to every device registered for an organization.
   * `screen` tells the app where a tap goes when the calendar is the wrong
   * place (a finished AI video is in Media, a channel to reconnect in
   * Channels). Older apps ignore it and open the calendar.
   */
  async notifyOrg(
    organizationId: string,
    title: string,
    body: string,
    type: 'success' | 'fail' | 'info' = 'info',
    screen?: PushScreen,
    // The post the push is about: the app opens it on a tap. Older apps
    // ignore it and open the calendar.
    postId?: string
  ) {
    // Devices of people still in the organisation: a removed, disabled or
    // suspended member's phone kept getting every publication and failure.
    const tokens = await this._pushToken.model.mobilePushToken.findMany({
      where: {
        organizationId,
        user: {
          suspendedAt: null,
          organizations: { some: { organizationId, disabled: false } },
        },
      },
      select: { token: true },
    });
    if (!tokens.length) {
      return;
    }

    const messages = tokens.map((t) => ({
      to: t.token,
      title,
      body,
      sound: 'default',
      priority: 'high',
      // The Android channel the app creates (HIGH importance, named "Postra").
      // Apps that predate it have no such channel and Android falls back to
      // Expo's default one, as before.
      channelId: 'postra-alerts',
      data: {
        type,
        ...(screen ? { screen } : {}),
        // The organisation with the post: the app opens a post only in the
        // organisation it belongs to.
        ...(postId ? { postId, orgId: organizationId } : {}),
      },
    }));

    for (let i = 0; i < messages.length; i += MESSAGES_PER_REQUEST) {
      await this.send(messages.slice(i, i + MESSAGES_PER_REQUEST));
    }
  }

  private async send(messages: { to: string }[]) {
    const res = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    });
    const json: any = await res.json().catch((): null => null);
    if (!res.ok) {
      // The whole request was refused: nothing reached any phone.
      const codes = (Array.isArray(json?.errors) ? json.errors : [])
        .map((e: any) => e?.code)
        .filter(Boolean)
        .join(', ');
      this._logger.warn(
        `Expo refused ${messages.length} push messages: HTTP ${res.status}${codes ? ` (${codes})` : ''}`
      );
      return;
    }
    const tickets: Ticket[] = Array.isArray(json?.data) ? json.data : [];
    const dead: string[] = [];
    const failed: Record<string, number> = {};
    const now = Date.now();
    const pending: (string | number)[] = [];
    tickets.forEach((ticket, i) => {
      const token = messages[i]?.to;
      if (ticket?.status === 'ok' && ticket.id && token) {
        pending.push(now, JSON.stringify({ id: ticket.id, token }));
      } else if (ticket?.status === 'error') {
        const code = ticket.details?.error || 'unknown';
        if (code === 'DeviceNotRegistered' && token) {
          dead.push(token);
        } else {
          failed[code] = (failed[code] || 0) + 1;
        }
      }
    });
    await this.forget(dead);
    this.warnFailures('push tickets', failed);
    if (pending.length) {
      // Best effort: a receipt queue that is down must not stop the next
      // batch from going out.
      try {
        await ioRedis.zadd(PUSH_RECEIPTS_KEY, ...pending);
      } catch {
        // the receipts of this batch go unread
      }
    }
  }

  /**
   * Reads the receipts of pushes sent at least 15 minutes ago: a device that
   * is gone loses its token, anything else (InvalidCredentials, a wrong FCM
   * sender, MessageTooBig) goes to the log, where it used to vanish. One
   * process at a time; called every minute.
   */
  async checkReceipts(now = Date.now()) {
    if ((await ioRedis.set(RECEIPTS_LOCK, '1', 'EX', 50, 'NX')) !== 'OK') {
      return;
    }
    try {
      await ioRedis.zremrangebyscore(PUSH_RECEIPTS_KEY, 0, now - RECEIPT_KEPT_MS);
      const due = await ioRedis.zrangebyscore(
        PUSH_RECEIPTS_KEY,
        0,
        now - RECEIPT_AFTER_MS,
        'LIMIT',
        0,
        RECEIPTS_PER_REQUEST
      );
      if (!due.length) {
        return;
      }
      const sent = due.map((raw) => JSON.parse(raw) as { id: string; token: string });
      const res = await fetch(EXPO_RECEIPTS_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: sent.map((s) => s.id) }),
        signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
      });
      if (!res.ok) {
        // Kept for the next minute.
        this._logger.warn(`Expo push receipts unavailable: HTTP ${res.status}`);
        return;
      }
      const json: any = await res.json().catch((): null => null);
      const receipts: Record<string, Ticket> = json?.data || {};
      const dead: string[] = [];
      const failed: Record<string, number> = {};
      // What Expo said, the first time per code: a code alone ("DeveloperError",
      // not in Expo's list) left nothing to go on.
      const said: Record<string, string> = {};
      // Only receipts Expo has: one not ready yet is asked for again next
      // minute, until the day Expo keeps them is over.
      const read: string[] = [];
      let badToken = 0;
      sent.forEach(({ id, token }, i) => {
        const receipt = receipts[id];
        if (!receipt) {
          return;
        }
        read.push(due[i]);
        if (receipt.status !== 'error') {
          return;
        }
        const code = receipt.details?.error || 'unknown';
        if (code === 'DeviceNotRegistered') {
          dead.push(token);
        } else if (BAD_DEVICE_TOKEN.test(receipt.message || '')) {
          // Apple: "the specified device token is invalid" or belongs to the
          // other environment (a development build). It never becomes valid;
          // the app registers a fresh token on its next start.
          dead.push(token);
          badToken++;
        } else {
          failed[code] = (failed[code] || 0) + 1;
          if (receipt.message && !said[code]) said[code] = receipt.message;
        }
      });
      await this.forget(dead);
      if (badToken) {
        this._logger.warn(
          `Expo push receipts: ${badToken} device token(s) Apple calls invalid (BadDeviceToken) were removed`
        );
      }
      this.warnFailures('push receipts', failed, said);
      if (read.length) {
        await ioRedis.zrem(PUSH_RECEIPTS_KEY, ...read);
      }
    } finally {
      await ioRedis.del(RECEIPTS_LOCK).catch((): undefined => undefined);
    }
  }

  private async forget(tokens: string[]) {
    if (tokens.length) {
      await this._pushToken.model.mobilePushToken.deleteMany({
        where: { token: { in: tokens } },
      });
    }
  }

  // Counts per error code and what Expo said, never the tokens.
  private warnFailures(
    what: string,
    failed: Record<string, number>,
    said: Record<string, string> = {}
  ) {
    const entries = Object.entries(failed);
    if (entries.length) {
      this._logger.warn(
        `Expo ${what} with errors: ${entries
          .map(([code, n]) =>
            said[code]
              ? `${code} ×${n} ("${withoutTokens(said[code]).slice(0, 300)}")`
              : `${code} ×${n}`
          )
          .join(', ')}`
      );
    }
  }
}
