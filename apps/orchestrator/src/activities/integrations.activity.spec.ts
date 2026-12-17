jest.mock('@gitroom/nestjs-libraries/database/prisma/integrations/integration.service', () => ({
  IntegrationService: class {},
}));
jest.mock('@gitroom/nestjs-libraries/integrations/refresh.integration.service', () => ({
  RefreshIntegrationService: class {},
}));

import 'reflect-metadata';
import { IntegrationsActivity } from './integrations.activity';

// What these return is written to Temporal's history.
const channel = { id: 'i1', token: 'plain-token', refreshToken: 'plain-refresh', tokenExpiration: new Date(0) };
const activity = (row: unknown, refresh: unknown = false) => {
  const refreshed = jest.fn().mockResolvedValue(refresh);
  return {
    refreshed,
    it: new IntegrationsActivity(
      { getIntegrationById: jest.fn().mockResolvedValue(row) } as any,
      { refresh: refreshed } as any
    ),
  };
};

it('says when the token runs out, and nothing about the token', async () => {
  expect(await activity(channel).it.getTokenExpiration('i1', 'o1')).toEqual({ expiresAt: new Date(0) });
});

it.each([
  ['removed', null],
  ['deleted', { ...channel, deletedAt: new Date() }],
  ['waiting for its page', { ...channel, inBetweenSteps: true }],
  ['waiting for a reconnect', { ...channel, refreshNeeded: true }],
])('a channel %s has nothing to refresh', async (_name, row) => {
  expect(await activity(row).it.getTokenExpiration('i1', 'o1')).toBeNull();
});

it('refreshes the channel as stored now and hands back no token', async () => {
  const { it: activities, refreshed } = activity(channel, { accessToken: 'new' });
  expect(await activities.refreshTokenOfChannel('i1', 'o1')).toEqual({ refreshed: true });
  expect(refreshed).toHaveBeenCalledWith(channel);
});

it('a channel removed meanwhile is not refreshed', async () => {
  const { it: activities, refreshed } = activity(null);
  expect(await activities.refreshTokenOfChannel('i1', 'o1')).toEqual({ refreshed: false });
  expect(refreshed).not.toHaveBeenCalled();
});
