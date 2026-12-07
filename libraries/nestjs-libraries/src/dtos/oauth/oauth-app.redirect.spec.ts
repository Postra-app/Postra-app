import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { HttpException } from '@nestjs/common';
import { CreateOAuthAppDto } from '@gitroom/nestjs-libraries/dtos/oauth/create-oauth-app.dto';
import { UpdateOAuthAppDto } from '@gitroom/nestjs-libraries/dtos/oauth/update-oauth-app.dto';
import { OAuthService } from '@gitroom/nestjs-libraries/database/prisma/oauth/oauth.service';

// An organisation admin saves an OAuth app with a redirect address, and the
// consent screen sends whoever approves or denies there. "javascript:443/…"
// passed the old check (upstream e8e01dfa4).
const XSS = 'javascript:443/alert(document.domain)//';

describe('the redirect address of an OAuth app', () => {
  it.each([CreateOAuthAppDto, UpdateOAuthAppDto])('%p takes a web address only', async (Dto) => {
    const base = { name: 'App' };
    for (const ok of ['https://example.com/cb', 'http://localhost:3000/cb']) {
      expect(await validate(plainToInstance(Dto, { ...base, redirectUrl: ok }))).toHaveLength(0);
    }
    for (const bad of [XSS, 'data:text/html,x', 'example.com/cb', 'ftp://example.com/cb']) {
      const errors = await validate(plainToInstance(Dto, { ...base, redirectUrl: bad }));
      expect(errors.map((e) => e.property)).toContain('redirectUrl');
    }
  });

  it('an app saved before the rule is refused on use, not sent to the browser', () => {
    const service = Object.create(OAuthService.prototype) as OAuthService;
    expect(() => service.redirectTarget({ dynamic: false, redirectUrl: XSS })).toThrow(HttpException);
    expect(service.redirectTarget({ dynamic: false, redirectUrl: 'https://example.com/cb' })).toBe(
      'https://example.com/cb'
    );
  });
});
