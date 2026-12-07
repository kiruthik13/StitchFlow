import { Controller, Get, Header, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import * as crypto from 'crypto';
import { Request, Response } from 'express';
import { Public } from '../../common/decorators/auth.decorators';
import { loadEnv } from '../../config/env.config';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const FRAGMENT_FORWARD_SCRIPT =
  "(function(){var l=document.getElementById('sf-open');if(!l)return;var h=window.location.hash||'';if(h&&l.href.indexOf('#')===-1){l.href=l.href+h;}})();";
const FRAGMENT_SCRIPT_HASH = crypto.createHash('sha256').update(FRAGMENT_FORWARD_SCRIPT, 'utf8').digest('base64');

@ApiExcludeController()
@Controller()
export class AppLinksController {
  @Public()
  @Get('.well-known/assetlinks.json')
  @Header('Content-Type', 'application/json; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=300')
  assetLinks() {
    const env = loadEnv();
    if (env.androidSha256Fingerprints.length === 0) {
      return [];
    }
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: env.androidPackageName,
          sha256_cert_fingerprints: env.androidSha256Fingerprints,
        },
      },
    ];
  }

  @Public()
  @Get('auth/callback')
  authCallbackFallback(@Req() req: Request, @Res() res: Response) {
    return this.renderFallbackHtml(req, res, 'callback');
  }

  @Public()
  @Get('auth/reset-password')
  resetPasswordFallback(@Req() req: Request, @Res() res: Response) {
    return this.renderFallbackHtml(req, res, 'reset-password');
  }

  @Public()
  @Get('auth/invite')
  inviteFallback(@Req() req: Request, @Query('invite') _invite: string | undefined, @Res() res: Response) {
    return this.renderFallbackHtml(req, res, 'invite');
  }

  private renderFallbackHtml(req: Request, res: Response, kind: 'callback' | 'reset-password' | 'invite') {
    const queryIndex = req.originalUrl.indexOf('?');
    const rawQuery = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    const deepLinkPath = kind === 'invite' ? `register${rawQuery}` : `auth/${kind}${rawQuery}`;
    const appDeepLink = `stitchflow://${deepLinkPath}`;

    const title =
      kind === 'invite'
        ? 'Open Employee Invitation in StitchFlow'
        : kind === 'reset-password'
          ? 'Open Password Setup in StitchFlow'
          : 'Continue Authentication in StitchFlow';

    const description =
      kind === 'invite'
        ? 'Your StitchFlow employee invitation is ready. Tap the button below to open it in the StitchFlow Android app.'
        : 'Tap the button below to open this secure verification link in the StitchFlow Android app. If StitchFlow is not installed on this device, install the signed StitchFlow APK from your factory administrator first, then tap the link again.';

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${FRAGMENT_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'`,
    );

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#F4F6F9;color:#182233;margin:0;padding:24px;display:flex;align-items:center;justify-content:center;min-height:100vh}
    .card{max-width:440px;width:100%;background:#FFFFFF;border:1px solid #DCE1E8;border-radius:14px;padding:28px;box-sizing:border-box}
    h1{font-size:20px;margin:0 0 10px;color:#182233}
    p{font-size:14px;line-height:1.55;color:#596579;margin:0 0 20px}
    .btn{display:block;text-align:center;background:#4469B1;color:#FFFFFF;text-decoration:none;font-weight:600;font-size:15px;padding:14px 18px;border-radius:10px}
    .note{margin-top:16px;font-size:12px;color:#596579;background:#EDF1F7;padding:12px;border-radius:8px}
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(description)}</p>
    <a id="sf-open" class="btn" href="${escapeHtml(appDeepLink)}">Open StitchFlow App</a>
    <div class="note">
      If the app does not open automatically, verify that the StitchFlow Android app is installed on this device and try again from your email.
    </div>
  </main>
  <script>${FRAGMENT_FORWARD_SCRIPT}</script>
</body>
</html>`;

    return res.status(200).send(html);
  }
}
