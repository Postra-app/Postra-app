/**
 * Every route a customer can reach, named as the feature it serves.
 *
 * The feature-events interceptor looks each request up here and records the
 * use: which feature, whether it worked, with what code, how long it took. A
 * route that is not here and not in NOT_A_FEATURE fails
 * feature.catalog.spec.ts, so a new route (ours or one ported from upstream)
 * cannot ship without a name, and nothing a customer does goes unrecorded.
 *
 * Names are `<area>.<object>.<action>`, stable once shipped: the admin panel,
 * the Grafana counter and the alert rule all group by them. Renaming one
 * splits its history in two.
 *
 * Keys are `<METHOD> <path>` exactly as the controller declares them (prefix
 * and route joined, no trailing slash), which is what the interceptor builds
 * from the same decorators at runtime.
 */

export type FeatureRecord = 'all' | 'failures';

export interface RouteFeature {
  feature: string;
  /**
   * 'all': every use is recorded. 'failures': only uses that did not work.
   * Reads default to 'failures' - a page load calls several of them, and
   * their successes are counted per route by the RED histogram already; a
   * read that is itself the customer's action (a stock photo search, opening
   * analytics) says 'all'. Requests that change something default to 'all'.
   * A poll (asking every few seconds whether a clip is ready) says
   * 'failures' whatever its method.
   */
  record?: FeatureRecord;
  /**
   * One route, several features: the name gets a last part from the request,
   * e.g. POST /posts is `composer.post.schedule` or `composer.post.draft` by
   * its `type`. A value not in `values` is recorded as `other`, so the name
   * set stays closed (it is a label in Grafana).
   */
  variant?: {
    from: 'body' | 'param';
    key: string;
    values: readonly string[];
    /** Variants recorded only when they fail (the step repeats per part). */
    failuresOnly?: readonly string[];
  };
}

const f = (feature: string, extra: Omit<RouteFeature, 'feature'> = {}) => ({
  feature,
  ...extra,
});
const all = (feature: string) => f(feature, { record: 'all' });
const failures = (feature: string) => f(feature, { record: 'failures' });

export const FEATURE_ROUTES: Record<string, RouteFeature> = {
  // ── Sign up, sign in, account ──────────────────────────────────────────
  'GET /auth/can-register': f('auth.register.check'),
  'POST /auth/register': f('auth.register'),
  // Asked by the sign-up page when it is opened through an offer link: every
  // one is kept, so the admin sees how many links were opened, not only how
  // many ended in an account.
  'GET /auth/offer/:code': all('auth.register.offer'),
  'POST /auth/login': f('auth.login'),
  'POST /auth/forgot': f('auth.password.forgot'),
  'POST /auth/forgot-return': f('auth.password.reset'),
  'POST /auth/delete-account': f('account.delete.confirm'),
  'POST /auth/google/native': f('auth.login.google_native'),
  'POST /auth/apple/native': f('auth.login.apple_native'),
  'GET /auth/apple/native': f('auth.login.apple_native.offered'),
  'GET /auth/oauth-mobile-callback': f('auth.login.oauth_mobile_callback'),
  'GET /auth/oauth/:provider': f('auth.login.oauth_link'),
  'POST /auth/activate': f('auth.activate'),
  'POST /auth/activate/sign-in': f('auth.activate.sign_in'),
  'POST /auth/activate/reset': f('auth.activate.reset'),
  'POST /auth/resend-activation': f('auth.activate.resend'),
  'POST /auth/oauth/:provider/exists': f('auth.login.oauth'),
  'POST /user/refresh-token': f('auth.session.refresh'),
  'POST /user/logout': f('auth.logout'),
  'GET /user/self': f('account.self.load'),
  'GET /user/personal': f('account.personal.load'),
  'POST /user/personal': f('account.personal.save'),
  'GET /user/impersonate': f('account.impersonate.list'),
  'POST /user/impersonate': f('account.impersonate.set'),
  'POST /user/problem-report': f('support.problem_report'),
  'GET /user/sign-in-methods': f('account.sign_in_methods.load'),
  'GET /user/sign-in-methods/:provider/link': f(
    'account.sign_in_methods.link'
  ),
  'POST /user/sign-in-methods/password': f(
    'account.sign_in_methods.password'
  ),
  'POST /user/sign-in-methods/:provider': f('account.sign_in_methods.connect'),
  'DELETE /user/sign-in-methods/:id': f('account.sign_in_methods.remove'),
  'GET /user/email-notifications': f('account.email_notifications.load'),
  'POST /user/email-notifications': f('account.email_notifications.save'),
  'POST /user/timezone': f('account.timezone.save'),
  'POST /user/language': f('account.language.save'),
  'POST /user/api-key/rotate': f('developer.api_key.rotate'),
  'GET /user/subscription': f('billing.subscription.load'),
  'GET /user/invite-preview': f('team.invite.preview'),
  'POST /user/join-org': f('team.invite.join'),
  'GET /user/organizations': f('account.organizations.load'),
  'POST /user/change-org': f('account.organization.switch'),
  'POST /user/delete': f('account.delete'),
  'POST /user/push-token': f('mobile.push_token.register'),
  'DELETE /user/push-token': f('mobile.push_token.remove'),
  'GET /user/approved-apps': f('developer.approved_apps.load'),
  'DELETE /user/approved-apps/:id': f('developer.approved_apps.revoke'),

  // ── Team and settings ──────────────────────────────────────────────────
  'GET /settings/team': f('team.members.load'),
  'POST /settings/team': f('team.member.invite'),
  'DELETE /settings/team/:id': f('team.member.remove'),
  'PUT /settings/team/:id/role': f('team.member.role'),
  'POST /settings/transfer-ownership/:id': f('team.owner.transfer'),
  'GET /settings/shortlink': f('settings.shortlink.load'),
  'POST /settings/shortlink': f('settings.shortlink.save'),

  // ── Billing ────────────────────────────────────────────────────────────
  'GET /billing': f('billing.load'),
  'GET /billing/check/:id': failures('billing.checkout.check'),
  'GET /billing/check-discount': f('billing.discount.check'),
  'POST /billing/apply-discount': f('billing.discount.apply'),
  'GET /billing/finish-trial/preview': f('billing.trial.finish.preview'),
  'POST /billing/finish-trial': f('billing.trial.finish'),
  'GET /billing/trial': f('billing.trial.load'),
  'GET /billing/is-trial-finished': f('billing.trial.status'),
  'POST /billing/embedded': f('billing.checkout.embedded'),
  'POST /billing/start-trial': f('billing.trial.start'),
  'POST /billing/subscribe': f('billing.subscribe'),
  'GET /billing/invoices': all('billing.invoices.load'),
  'GET /billing/portal': all('billing.portal.open'),
  'GET /billing/apple/plans': f('billing.apple.plans'),
  'POST /billing/apple/offer': f('billing.apple.offer'),
  'POST /billing/apple/transaction': f('billing.apple.transaction'),
  'GET /billing/pending-change': f('billing.pending_change.load'),
  'GET /billing/cancel': f('billing.pending_change.load'),
  'POST /billing/cancel': f('billing.cancel'),
  'POST /billing/prorate': f('billing.prorate'),
  'POST /billing/add-subscription': f('billing.subscription.add'),
  'POST /public/modify-subscription': f('billing.subscription.modify_link'),
  // Sent by Stripe and Apple, not by the customer, but a failure here is a
  // customer's plan not starting or not ending.
  'POST /stripe': f('billing.webhook.stripe'),
  'POST /apple/notifications': f('billing.webhook.apple'),

  // ── Channels ───────────────────────────────────────────────────────────
  'GET /integrations/list': f('channels.list'),
  'GET /integrations': f('channels.list.public'),
  'GET /integrations/:id': f('channels.load'),
  'GET /integrations/customers': f('channels.customers.load'),
  'GET /integrations/social/:integration': f('channels.connect.start', {
    record: 'all',
  }),
  // Asked by the callback page on every return from a platform's sign-in
  // page: the third step of the connection funnel, so every one is kept.
  'GET /integrations/social-connect/:integration/handoff': f(
    'channels.connect.return',
    { record: 'all' }
  ),
  'POST /integrations/social-connect/:integration': f('channels.connect'),
  'POST /integrations/provider/:id/connect': f('channels.connect.page'),
  'POST /integrations/public/provider/:id/connect': f(
    'channels.connect.page.public'
  ),
  'GET /integrations/invite/:token': f('channels.invite.load'),
  'GET /integrations/invite/:token/go': f('channels.invite.follow', {
    record: 'all',
  }),
  'POST /integrations/extension-refresh': f('channels.extension.refresh'),
  'PUT /integrations/:id/group': f('channels.group.save'),
  'PUT /integrations/:id/customer-name': f('channels.customer.save'),
  'PUT /integrations/:id/custom-name': f('channels.name.save'),
  'POST /integrations/:id/settings': f('channels.settings.save'),
  'POST /integrations/:id/nickname': f('channels.nickname.save'),
  'POST /integrations/:id/time': f('channels.times.save'),
  'POST /integrations/mentions': f('composer.mentions.search'),
  'POST /integrations/function': f('channels.function'),
  'POST /integrations/disable': f('channels.disable'),
  'POST /integrations/enable': f('channels.enable'),
  'DELETE /integrations': f('channels.delete'),
  'GET /integrations/:id/tiktok-comments': f('channels.tiktok_comments.link'),
  'POST /integrations/tiktok-comments/connect': f(
    'channels.tiktok_comments.connect'
  ),
  'GET /integrations/:identifier/internal-plugs': f('plugs.internal.load'),
  'GET /integrations/plug/list': f('plugs.list'),
  'GET /integrations/:id/plugs': f('plugs.load'),
  'POST /integrations/:id/plugs': f('plugs.save'),
  'PUT /integrations/plugs/:id/activate': f('plugs.activate'),
  'GET /integrations/telegram/updates': failures('channels.telegram.updates'),
  'POST /enterprise/create-user': f('enterprise.user.create'),
  'POST /enterprise/url': f('enterprise.url'),
  'POST /enterprise/delete-channel': f('enterprise.channel.delete'),

  // ── Calendar and composer ──────────────────────────────────────────────
  'GET /posts': f('calendar.load'),
  'GET /posts/list': f('calendar.list.load'),
  'GET /posts/reviews': f('calendar.reviews.load'),
  'GET /posts/search': all('calendar.search'),
  'GET /posts/old': f('calendar.old.load'),
  'GET /posts/:id': f('composer.post.open'),
  'GET /posts/group/:group': f('composer.group.open'),
  'GET /posts/group/:group/debug-export': all('composer.group.debug_export'),
  'GET /posts/:id/missing': f('composer.post.missing_content'),
  'GET /posts/:id/statistics': all('analytics.post.statistics'),
  'GET /posts/:id/can-comment': f('composer.comment.check'),
  'POST /posts/:id/comments': f('composer.comment.create'),
  'POST /posts/:id/reviews': f('preview.review.create'),
  'GET /posts/:id/reviews': f('preview.review.status'),
  'PUT /posts/:id/reviews/:reviewId': f('preview.review.schedule_switch'),
  'DELETE /posts/:id/reviews/:reviewId': f('preview.review.turn_off'),
  'GET /posts/find-slot': f('composer.slot.find'),
  'GET /posts/find-slot/:id': f('composer.slot.find_channel'),
  'POST /posts/valid': f('composer.post.validate'),
  'POST /posts': f('composer.post', {
    variant: {
      from: 'body',
      key: 'type',
      values: ['draft', 'schedule', 'now', 'update'],
    },
  }),
  'DELETE /posts/:group': f('composer.post.delete'),
  'PUT /posts/:id/date': f('calendar.post.move'),
  'PUT /posts/:id/release-id': f('composer.post.release_id'),
  'POST /posts/should-shortlink': f('composer.shortlink.check'),
  'POST /posts/separate-posts': f('composer.ai.thread_split'),
  'POST /posts/generator': f('composer.ai.generate'),
  'POST /posts/generator/draft': f('composer.ai.generate_draft'),
  'GET /posts/facebook-links': f('composer.facebook_links.count'),
  'GET /posts/tags': f('composer.tags.load'),
  'POST /posts/tags': f('composer.tag.create'),
  'PUT /posts/tags/:id': f('composer.tag.edit'),
  'DELETE /posts/tags/:id': f('composer.tag.delete'),
  'GET /sets': f('sets.load'),
  'POST /sets': f('sets.create'),
  'PUT /sets': f('sets.update'),
  'DELETE /sets/:id': f('sets.delete'),
  'GET /signatures': f('signatures.load'),
  'GET /signatures/default': f('signatures.default.load'),
  'POST /signatures': f('signatures.create'),
  'PUT /signatures/:id': f('signatures.update'),
  'DELETE /signatures/:id': f('signatures.delete'),
  'GET /public/posts/:id': all('preview.public.open'),
  'GET /public/posts/:id/comments': f('preview.public.comments'),
  'POST /public/reviews/open': all('preview.review.open'),
  'POST /public/reviews/answer': f('preview.review.answer', {
    variant: { from: 'body', key: 'decision', values: ['approve', 'changes'] },
  }),
  'GET /public/stream': f('preview.public.stream'),

  // ── Media library and uploads ──────────────────────────────────────────
  'GET /media': f('media.library.load'),
  'GET /media/:id': f('media.open'),
  'DELETE /media/:id': f('media.delete'),
  'GET /media/storage': f('media.storage.load'),
  'POST /media/upload-server': f('media.upload.server'),
  'POST /media/upload-simple': f('media.upload.simple'),
  'POST /media/save-media': f('media.save'),
  'POST /media/information': f('media.information.save'),
  // Uppy's S3 multipart steps: create, sign each part, complete, abort.
  'POST /media/:endpoint': f('media.upload', {
    variant: {
      from: 'param',
      key: 'endpoint',
      values: [
        'create-multipart-upload',
        'prepare-upload-parts',
        'sign-part',
        'list-parts',
        'complete-multipart-upload',
        'abort-multipart-upload',
      ],
      // One call per part of the file: a long video makes dozens.
      failuresOnly: ['prepare-upload-parts', 'sign-part', 'list-parts'],
    },
  }),
  'GET /media/stock-sources': f('media.stock.sources'),
  'GET /media/pixabay-images': all('media.stock.search.pixabay_images'),
  'GET /media/pixabay-videos': all('media.stock.search.pixabay_videos'),
  'GET /media/unsplash-images': all('media.stock.search.unsplash_images'),
  'GET /media/pexels-images': all('media.stock.search.pexels_images'),
  'GET /media/pexels-videos': all('media.stock.search.pexels_videos'),
  'POST /media/pixabay-images/import': f('media.stock.import.pixabay_images'),
  'POST /media/pixabay-videos/import': f('media.stock.import.pixabay_videos'),
  'POST /media/unsplash-images/import': f(
    'media.stock.import.unsplash_images'
  ),
  'POST /media/pexels-images/import': f('media.stock.import.pexels_images'),
  'POST /media/pexels-videos/import': f('media.stock.import.pexels_videos'),

  // ── Studio ─────────────────────────────────────────────────────────────
  'POST /media/generate-image': f('studio.image.generate'),
  'POST /media/generate-image-with-prompt': f('studio.image.generate_prompt'),
  'POST /media/generate-post-design': f('studio.design.generate'),
  'POST /media/generate-carousel-design': f('studio.carousel.generate'),
  'POST /media/generate-carousel-design/stream': f('studio.carousel.generate'),
  'POST /media/refine-design': f('studio.design.refine'),
  'POST /media/search-templates': f('studio.templates.search'),
  'GET /media/my-templates': f('studio.templates.mine'),
  'PUT /media/:id/canvas': f('studio.canvas.save'),
  'PUT /media/:id/template': f('studio.template.flag'),
  'POST /media/:id/design-spec': f('studio.design_spec.save'),
  'POST /media/ai-edit': f('studio.ai.edit'),
  'POST /media/ai-edit/stream': f('studio.ai.edit'),
  'POST /media/ai-chat': f('studio.ai.chat'),
  'POST /media/:id/retouch': f('studio.photo.retouch'),
  'POST /media/remove-background': f('studio.image.remove_background'),
  'POST /media/brand-voice-check': f('studio.brand_voice.check'),
  'POST /media/:id/alt-text': f('studio.alt_text.generate'),
  'POST /media/suggest-hashtags': f('composer.ai.hashtags'),
  'POST /media/:id/auto-caption': f('studio.video.auto_caption'),
  'POST /media/:id/burn-captions': f('studio.video.burn_captions'),
  'GET /media/video-options': f('studio.video.options'),
  'GET /media/generate-video/:type/allowed': f('studio.video.allowed'),
  'POST /media/generate-video': f('studio.video.generate'),
  'POST /media/generate-video/start': f('studio.video.start'),
  'POST /media/generate-video/result': failures('studio.video.poll'),
  'POST /media/video/function': f('studio.video.function'),
  'POST /media/video-montage/start': f('studio.video.montage.start'),
  'POST /media/video-montage/result': failures('studio.video.montage.poll'),
  'GET /brand-kit': f('brand_kit.load'),
  'PUT /brand-kit': f('brand_kit.save'),
  // Settings → How you write (Plan: glos-klienta, krok 2)
  'GET /brand-kit/style': f('writing_style.load'),
  'PUT /brand-kit/style': f('writing_style.save'),
  'DELETE /brand-kit/style': f('writing_style.delete'),
  'POST /brand-kit/style/file': f('writing_style.file.upload'),
  'DELETE /brand-kit/style/file': f('writing_style.file.remove'),
  'POST /brand-kit/style/make': f('writing_style.make'),
  'POST /brand-kit/style/try': f('writing_style.try'),

  // ── AI assistant ───────────────────────────────────────────────────────
  'POST /copilot/agent': f('assistant.message'),
  'POST /copilot/autocomplete': f('assistant.autocomplete'),
  'POST /copilot/pending/:token/approve': f('assistant.action.approve'),
  'POST /copilot/pending/:token/decline': f('assistant.action.decline'),
  'GET /copilot/credits': f('assistant.credits.load'),
  'GET /copilot/list': f('assistant.threads.load'),
  'GET /copilot/:thread/list': f('assistant.thread.open'),
  'PUT /copilot/:thread/title': f('assistant.thread.rename'),
  'POST /public/agent': f('assistant.public_agent'),

  // ── Analytics, notifications, announcements ────────────────────────────
  'GET /analytics/:integration': all('analytics.channel.load'),
  'GET /analytics/post/:postId': all('analytics.post.load'),
  'GET /notifications': f('notifications.badge.load'),
  'GET /notifications/list': f('notifications.list.load'),
  'GET /announcements': f('announcements.load'),
  'GET /announcements/list': f('announcements.list.load'),

  // ── AutoPost, webhooks, third parties ──────────────────────────────────
  'GET /autopost': f('autopost.load'),
  'POST /autopost': f('autopost.create'),
  'PUT /autopost/:id': f('autopost.update'),
  'DELETE /autopost/:id': f('autopost.delete'),
  'POST /autopost/:id/active': f('autopost.activate'),
  'POST /autopost/send': f('autopost.test'),
  'GET /webhooks': f('webhooks.load'),
  'POST /webhooks': f('webhooks.create'),
  'PUT /webhooks': f('webhooks.update'),
  'DELETE /webhooks/:id': f('webhooks.delete'),
  'GET /webhooks/:id/secret': f('webhooks.secret.reveal'),
  'POST /webhooks/:id/secret': f('webhooks.secret.rotate'),
  'POST /webhooks/send': f('webhooks.test'),
  'GET /third-party/list': f('third_party.list'),
  'GET /third-party': f('third_party.saved.load'),
  'POST /third-party/:identifier': f('third_party.connect'),
  'DELETE /third-party/:id': f('third_party.delete'),
  'POST /third-party/:id/submit': f('third_party.generate'),
  'POST /third-party/function/:id/:functionName': f('third_party.function'),
  'POST /third-party/:id/import': f('third_party.import'),

  // ── Developers: OAuth apps, sign-in for assistants ─────────────────────
  'GET /user/oauth-app': f('developer.oauth_app.load'),
  'POST /user/oauth-app': f('developer.oauth_app.create'),
  'PUT /user/oauth-app': f('developer.oauth_app.update'),
  'DELETE /user/oauth-app': f('developer.oauth_app.delete'),
  'POST /user/oauth-app/rotate-secret': f('developer.oauth_app.rotate_secret'),
  'POST /oauth/register': f('oauth.client.register'),
  'GET /oauth/authorize': f('oauth.authorize.load'),
  'POST /oauth/authorize': f('oauth.authorize.decide'),
  'POST /oauth/token': f('oauth.token'),

  // ── Public API (/public/v1, API key) ───────────────────────────────────
  'POST /public/v1/upload': f('api.media.upload'),
  'POST /public/v1/upload-from-url': f('api.media.upload_from_url'),
  'GET /public/v1/media': f('api.media.list'),
  'GET /public/v1/find-slot/:id': f('api.slot.find'),
  'GET /public/v1/posts': f('api.posts.list'),
  'POST /public/v1/posts': f('api.posts.create'),
  'DELETE /public/v1/posts/:id': f('api.posts.delete'),
  'DELETE /public/v1/posts/group/:group': f('api.posts.delete_group'),
  'PUT /public/v1/posts/:id/status': f('api.posts.status'),
  'PUT /public/v1/posts/:id/release-id': f('api.posts.release_id'),
  'GET /public/v1/posts/:id/missing': f('api.posts.missing_content'),
  'GET /public/v1/is-connected': f('api.connected'),
  'GET /public/v1/integrations': f('api.channels.list'),
  // Opens an attempt to connect a channel, like the app's own route: kept
  // on every use, or the connection funnel would never see it start.
  'GET /public/v1/social/:integration': f('api.channels.connect.start', {
    record: 'all',
  }),
  'DELETE /public/v1/integrations/:id': f('api.channels.delete'),
  'GET /public/v1/integration-settings/:id': f('api.channels.settings'),
  'POST /public/v1/integration-trigger/:id': f('api.channels.trigger'),
  'GET /public/v1/notifications': f('api.notifications.list'),
  'POST /public/v1/generate-video': f('api.video.generate'),
  'POST /public/v1/generate-video/start': f('api.video.start'),
  'GET /public/v1/generate-video/:id': failures('api.video.poll'),
  'POST /public/v1/video/function': f('api.video.function'),
  'GET /public/v1/analytics/:integration': all('api.analytics.channel'),
  'GET /public/v1/analytics/post/:postId': all('api.analytics.post'),
};

/**
 * Routes that are not a customer's use of a feature, each with why. Only
 * whole prefixes or exact keys; the spec fails on a stale entry too.
 */
export const NOT_A_FEATURE: Record<string, string> = {
  '/admin': 'our own panel; its actions are in AuditLog',
  '/two-factor': 'second factor of our own admin panel',
  'POST /announcements': 'written by us in the admin panel',
  'DELETE /announcements/:id': 'written by us in the admin panel',
  'GET /': 'root answer, no feature behind it',
  'POST /telemetry/events':
    'carries the browser features below; each is recorded by its own name',
  '/monitor': 'health checks of the load balancer and the status page',
  '/static-store':
    'a script or style of another build, asked for by nginx for an open tab',
  'POST /public/csp-report': 'a browser report about our own page policy',
};

/**
 * Steps that end in the browser or never reach our API: recorded by the
 * frontend through POST /telemetry/events. The endpoint refuses any other
 * name, so a browser cannot invent labels.
 */
export const BROWSER_FEATURES = [
  // Studio: the design rendered in the browser and added to the post or
  // the library (one image, or every slide of a carousel), or downloaded.
  'studio.export.image',
  'studio.export.carousel',
  'studio.download',
  // The rest of Studio's work in the browser. `studio.tool.open` says which
  // tool came up and `studio.start` which action began (both in the code);
  // the action's own name then says how it ended. A start without an end is
  // a tab closed, or out of memory, in the middle of the work.
  'studio.tool.open',
  'studio.start',
  'studio.save',
  'studio.design.open',
  'studio.icon.add',
  'studio.ai.draw',
  'studio.template.apply',
  'studio.template.remove',
  'studio.brand_kit.load',
  'studio.brand_kit.save',
  'studio.brand_kit.logo',
  'studio.brand_kit.colours',
  'studio.image.add',
  'studio.image.replace',
  'studio.image.crop',
  'studio.image.cut_out',
  'studio.stock.search',
  'studio.stock.add',
  'studio.formats.render',
  'studio.formats.download',
  'studio.formats.add',
  'studio.photo.load',
  'studio.photo.edit',
  'studio.video.load',
  'studio.video.convert',
  'studio.video.trim',
  'studio.video.formats',
  'studio.video.slideshow',
  'studio.video.text',
  'studio.video.transcribe',
  'studio.video.captions',
  'studio.video.join',
  'studio.video.save',
  // A file going straight to storage, outside our API (Uppy's S3 parts).
  'media.upload.browser',
  // Speaking to the assistant instead of typing. The browser recognises the
  // speech, so our API sees none of it; the code is the browser's own.
  'assistant.voice',
  // A screen fell over (the route error boundary); the code names the page.
  'page.crash',
  // A request that got no answer from our API: no network, a timeout, or an
  // answer from something in front of it (the load balancer, the firewall).
  // The server never saw it, so only the browser can say. The code is
  // `<reason>:<METHOD>:<route>`.
  'client.request.unanswered',
  // An error message was put in front of the customer (the warning toast, or
  // an alert inside the page). The code is the page it was shown on and our
  // own name of the message: a reason (`_launches.instagram.empty`) or the
  // key of its text and the request refused just before
  // (`_studio.ai_generate_failed.after_http_500_POST`); never the text.
  'ui.error.shown',
  // A message that something worked, named the same way.
  'ui.message.shown',
  // The app's "Page not found" was rendered; the code is the address asked
  // for, with ids replaced.
  'page.not_found',
  // "Add channel" was opened: the first step of the connection funnel, in
  // the browser and in the phone app. Somebody who opens it and picks no
  // platform never reaches our API.
  'channels.add.open',
  // Inside another app's browser, where platforms ask for a password, the
  // person took the offer to move to the phone's own browser; the code says
  // how (`open_chrome`, `copy_link`).
  'channels.add.browser',
  // Which screens somebody looked at, in order: the timeline of a session.
  // `page.view` when a screen comes up (also when the tab is looked at
  // again), `page.left` when the tab is hidden or closed, with how long the
  // last screen was up. The code is the screen's address with ids replaced
  // (`_launches`, `_p_:x`): never a query, a title or anything on the screen.
  // Nothing of the screen itself is recorded: no clicks, no text, no video.
  'page.view',
  'page.left',
] as const;

/**
 * Steps that end in the phone app, reported by the app itself through the
 * same endpoint (it also reports the shared names above: a request that got
 * no answer, an error shown, a screen that fell over, a screen not found).
 * The server sees none of these: a purchase is between the phone and the
 * store, a native sign-in between the phone and the platform's SDK.
 */
export const MOBILE_FEATURES = [
  // The store's purchase sheet: bought, closed by the customer, or refused.
  'mobile.purchase',
  // Native sign-in sheets, before our API is asked anything.
  'mobile.sign_in.google',
  'mobile.sign_in.apple',
  // Facebook's SDK sheet when connecting a Facebook or Instagram channel.
  'mobile.connect.facebook_sdk',
  // The system's question about notifications: allowed or declined.
  'mobile.push.permission',
  // A photo or video going from the phone to storage.
  'mobile.upload',
] as const;

export type MobileFeature = (typeof MOBILE_FEATURES)[number];

/** Every name POST /telemetry/events accepts, from a browser or the app. */
export const CLIENT_FEATURES: readonly string[] = [
  ...BROWSER_FEATURES,
  ...MOBILE_FEATURES,
];

/** Browser features that are only ever reported when something went wrong. */
export const BROWSER_FAILURES_ONLY: readonly BrowserFeature[] = [
  'page.crash',
  'client.request.unanswered',
  'ui.error.shown',
  'page.not_found',
  // The API records the use of these; the browser adds what broke on the way.
  'studio.ai.draw',
  'studio.design.open',
  'studio.icon.add',
  'studio.template.remove',
  'studio.brand_kit.load',
  'studio.brand_kit.save',
  'studio.stock.search',
  'studio.photo.load',
  'studio.photo.edit',
  'studio.video.transcribe',
  'studio.video.join',
];

export type BrowserFeature = (typeof BROWSER_FEATURES)[number];

/**
 * Features recorded outside a request: by the workers (publishing), by jobs
 * that finish after the request answered (AI video), by assistant tools.
 */
export const BACKGROUND_FEATURES = [
  // A post (or a comment of its thread) went out or did not; its duration
  // is how late it went after the time it was due.
  'publish.post',
  'publish.comment',
  // An AI clip the server made after the request had answered.
  'studio.video.job',
  // A video put together from library clips after the request had answered.
  'studio.video.montage',
] as const;

/** The prefix of every tool the assistant and MCP clients call. */
export const ASSISTANT_TOOL_PREFIX = 'assistant.tool.';

export const routeKey = (method: string, path: string) =>
  `${method.toUpperCase()} ${normalisePath(path)}`;

export const normalisePath = (path: string) =>
  ('/' + path).replace(/\/+/g, '/').replace(/\/$/, '') || '/';

export const isNotAFeature = (key: string) => {
  const path = key.slice(key.indexOf(' ') + 1);
  return Object.keys(NOT_A_FEATURE).some((entry) =>
    entry.startsWith('/')
      ? path === entry || path.startsWith(entry + '/')
      : entry === key
  );
};

/**
 * The feature a request serves: the catalog name with its variant, or, for
 * a route the catalog does not know yet (the spec should have caught it),
 * a name built from the route so the use is still recorded.
 */
export const featureOfRequest = (
  key: string,
  req: { body?: unknown; params?: unknown }
): { feature: string; record: FeatureRecord } | undefined => {
  if (isNotAFeature(key)) return undefined;
  const entry = FEATURE_ROUTES[key];
  const method = key.slice(0, key.indexOf(' '));
  const defaultRecord: FeatureRecord = method === 'GET' ? 'failures' : 'all';
  if (!entry) {
    return { feature: `route.unnamed`, record: defaultRecord };
  }
  let feature = entry.feature;
  let record = entry.record ?? defaultRecord;
  if (entry.variant) {
    const source = (
      entry.variant.from === 'body' ? req.body : req.params
    ) as Record<string, unknown> | undefined;
    const raw = source?.[entry.variant.key] as string;
    const known = entry.variant.values.includes(raw);
    feature += '.' + (known ? raw : 'other');
    if (known && entry.variant.failuresOnly?.includes(raw)) {
      record = 'failures';
    }
  }
  return { feature, record };
};

/**
 * The features recorded only when they fail (reads, polls, upload steps):
 * for them no success in a period says nothing, while a feature recorded on
 * every use with no success did not work at all. A name some routes record
 * fully is not in the set.
 */
export const failuresOnlyFeatures = (): Set<string> => {
  const records = new Map<string, Set<FeatureRecord>>();
  const note = (feature: string, record: FeatureRecord) => {
    if (!records.has(feature)) records.set(feature, new Set());
    records.get(feature)!.add(record);
  };
  for (const [key, entry] of Object.entries(FEATURE_ROUTES)) {
    const method = key.slice(0, key.indexOf(' '));
    const record = entry.record ?? (method === 'GET' ? 'failures' : 'all');
    if (!entry.variant) {
      note(entry.feature, record);
      continue;
    }
    for (const value of entry.variant.values) {
      note(
        `${entry.feature}.${value}`,
        entry.variant.failuresOnly?.includes(value) ? 'failures' : record
      );
    }
    note(`${entry.feature}.other`, record);
  }
  return new Set([
    ...[...records].filter(([, r]) => !r.has('all')).map(([feature]) => feature),
    ...BROWSER_FAILURES_ONLY,
  ]);
};

