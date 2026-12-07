import { createHash, timingSafeEqual } from 'node:crypto';

export function resolveWorkspaceOwner(authorization, registry, production) {
  if (!registry && !production) return {status: 200, ownerId: null};
  let entries;
  try {
    const parsed = JSON.parse(registry);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('invalid registry');
    entries = Object.entries(parsed);
    if (!entries.length || entries.some(([id, hash]) => !/^[a-f0-9]{24}$/.test(id) || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) || new Set(entries.map(([,hash])=>hash)).size !== entries.length) throw Error('invalid registry');
  } catch { return {status: 503, ownerId: null}; }
  const match = /^Bearer ([^\s]+)$/i.exec(authorization || '');
  if (!match || match[1].length < 32 || match[1].length > 4096) return {status: 401, ownerId: null};
  const digest = createHash('sha256').update(match[1]).digest();
  let ownerId = null;
  for (const [id, hash] of entries) if (timingSafeEqual(digest, Buffer.from(hash,'hex'))) ownerId = id;
  return {status: ownerId ? 200 : 401, ownerId};
}
export function ownerFilter(ownerId) {
  return {userId: ownerId ?? null};
}

export function createOwnerGuard(isValidId, sessionExists) {
  return async function requireSessionOwner(req, res, next) {
    try {
      if (!isValidId(req.params.id)) return res.status(400).json({error: 'Invalid session id'});
      if (!await sessionExists({_id: req.params.id, ...ownerFilter(req.workspaceOwnerId)})) return res.status(404).json({error: 'Session not found'});
      next();
    } catch (error) { next(error); }
  };
}
