import { Injectable } from '@nestjs/common';
import { Activity, ActivityMethod } from 'nestjs-temporal-core';
import { IntegrationService } from '@gitroom/nestjs-libraries/database/prisma/integrations/integration.service';
import { Integration } from '@prisma/client';
import { RefreshIntegrationService } from '@gitroom/nestjs-libraries/integrations/refresh.integration.service';

@Injectable()
@Activity()
export class IntegrationsActivity {
  constructor(
    private _integrationService: IntegrationService,
    private _refreshIntegrationService: RefreshIntegrationService
  ) {}

  @ActivityMethod()
  async getIntegrationsById(id: string, orgId: string) {
    return this._integrationService.getIntegrationById(orgId, id);
  }

  // Without the decorator the worker never registered it, and
  // refreshTokenWorkflow failed on every renewal before a token expired.
  @ActivityMethod()
  async refreshToken(integration: Integration) {
    return this._refreshIntegrationService.refresh(integration);
  }

  // When the channel's token runs out, or null when nothing should refresh it
  // any more: removed, waiting for its page, or waiting for a reconnect.
  @ActivityMethod()
  async getTokenExpiration(id: string, orgId: string) {
    const channel = await this.getIntegrationsById(id, orgId);
    if (
      !channel ||
      channel.deletedAt ||
      channel.inBetweenSteps ||
      channel.refreshNeeded
    ) {
      return null;
    }
    return { expiresAt: channel.tokenExpiration };
  }

  // Reads the channel itself and stores the new token, so the workflow's
  // history holds neither the old one nor the new one.
  @ActivityMethod()
  async refreshTokenOfChannel(id: string, orgId: string) {
    const channel = await this.getIntegrationsById(id, orgId);
    return { refreshed: !!channel && !!(await this.refreshToken(channel)) };
  }
}
