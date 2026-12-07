import { createHash, timingSafeEqual } from 'node:crypto';

export function workspaceAccessStatus(authorization, configuredToken, production) {
  if (!configuredToken && !production) return 200;
  if (typeof configuredToken !== 'string' || configuredToken.length < 32) return 503;
  const match = /^Bearer ([^\s]+)$/i.exec(authorization || '');
  if (!match || match[1].length > 4096) return 401;
  const digest = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(configuredToken)) ? 200 : 401;
}
