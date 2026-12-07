import express from 'express';
import mongoose from 'mongoose';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import cors from 'cors';
import { workspaceAccessStatus } from './lib/workspaceAccess.js';
import { resolveWorkspaceOwner, ownerFilter } from './lib/sessionOwner.js';
import Session from './models/Session.js';
import { isAllowedOrigin } from './lib/corsPolicy.js';
import helmet from 'helmet';
import morgan from 'morgan';
import compression from 'compression';
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';

import sessionRoutes, { bookmarksRouter } from './routes/sessions.js';
import queryRoutes from './routes/query.js';
import analyticsRoutes from './routes/analytics.js';
import exportRoutes from './routes/export.js';
import pdfRoutes from './routes/pdf.js';
import { startAnalyticsScheduler, stopAnalyticsScheduler } from './services/scheduler.js';
import logger from './lib/logger.js';
import { getLlmRequestHeaders } from './lib/llmServiceAuth.js';
import { errorHandler } from './middleware/errorHandler.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load server/.env even when the process is started from the workspace root.
const dotenvResult = dotenv.config({ path: join(__dirname, '..', '.env') });
if (process.env.NODE_ENV !== 'production' && dotenvResult.parsed) {
  // Keep local Mongo URIs stable even when stale shell variables are set.
  for (const key of ['MONGODB_URI', 'MONGODB_URI_FALLBACK']) {
    const value = dotenvResult.parsed[key];
    if (value) {
      process.env[key] = value;
    }
  }
}

const app = express();
const isProduction = process.env.NODE_ENV === 'production';
const APP_VERSION = process.env.APP_VERSION || process.env.npm_package_version || '1.0.0';
const DEFAULT_LOCAL_LLM_SERVICE_URL = 'http://127.0.0.1:8001';
const DEFAULT_RENDER_LLM_SERVICE_URL = 'https://curalink-llm.onrender.com';
const LLM_HEALTH_CACHE_TTL_MS = Math.max(1000, Number.parseInt(process.env.LLM_HEALTH_CACHE_TTL_MS || '15000', 10));
const LLM_HEALTH_TIMEOUT_MS = Math.max(1000, Number.parseInt(process.env.LLM_HEALTH_TIMEOUT_MS || '4000', 10));
const configuredOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const llmHealthCache = {
  status: null,
  expiresAt: 0,
  inFlight: null
};
let mongoLastError = null;

const mongoOptions = {
  serverSelectionTimeoutMS: Number.parseInt(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS || '5000', 10),
  connectTimeoutMS: Number.parseInt(process.env.MONGODB_CONNECT_TIMEOUT_MS || '10000', 10),
  socketTimeoutMS: Number.parseInt(process.env.MONGODB_SOCKET_TIMEOUT_MS || '30000', 10),
  maxPoolSize: Number.parseInt(process.env.MONGODB_MAX_POOL_SIZE || '20', 10),
  minPoolSize: Number.parseInt(process.env.MONGODB_MIN_POOL_SIZE || '0', 10),
  maxIdleTimeMS: Number.parseInt(process.env.MONGODB_MAX_IDLE_MS || '30000', 10)
};

app.use(helmet());
const trustProxyEnv = process.env.TRUST_PROXY;
if (trustProxyEnv !== undefined) {
  const numericTrustProxy = Number.parseInt(trustProxyEnv, 10);
  app.set('trust proxy', Number.isNaN(numericTrustProxy) ? trustProxyEnv === 'true' : numericTrustProxy);
} else {
  app.set('trust proxy', 0);
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin, configuredOrigins, isProduction)) {
        callback(null, true);
        return;
      }

      callback(null, false);
    }
  })
);
app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(
  morgan('dev', {
    skip: (req) => req.path === '/health' || req.path === '/api/health'
  })
);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => req.path === '/health'
});

const queryLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false
});

app.get('/', (req, res) => {
  return res.status(200).json({
    service: 'curalink-api',
    status: 'ok',
    version: APP_VERSION,
    timestamp: new Date().toISOString()
  });
});

app.use('/api/', apiLimiter);
app.use('/api/sessions/:id/query', queryLimiter);

// Fail fast on disconnected MongoDB instead of buffering model operations.
mongoose.set('bufferCommands', false);

function sanitizeMongoUri(uri) {
  if (uri.startsWith('mongodb://') || uri.startsWith('mongodb+srv://')) {
    const protocol = uri.startsWith('mongodb+srv://') ? 'mongodb+srv' : 'mongodb';
    const withoutProtocol = uri.replace(/^mongodb(\+srv)?:\/\//, '');
    const afterCredentials = withoutProtocol.includes('@')
      ? withoutProtocol.slice(withoutProtocol.indexOf('@') + 1)
      : withoutProtocol;
    const hostSegment = afterCredentials.split('/')[0] || '<unknown-host>';
    return `${protocol}://${hostSegment}`;
  }

  try {
    const parsed = new URL(uri);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return '<invalid-uri>';
  }
}

mongoose.connection.on('error', (err) => {
  mongoLastError = err.message;
});

mongoose.connection.on('disconnected', () => {
  mongoLastError = 'MongoDB Atlas disconnected';
});

mongoose.connection.on('connected', () => {
  mongoLastError = null;
});

async function connectMongoAtlasStrict() {
  if (mongoose.connection.readyState === 1) {
    return;
  }

  const primaryUri = String(process.env.MONGODB_URI || '').trim();
  const fallbackUri = String(process.env.MONGODB_URI_FALLBACK || '').trim();
  const candidates = [];

  if (primaryUri) {
    candidates.push({ name: 'MONGODB_URI', uri: primaryUri, requireSrv: true });
  }

  if (fallbackUri && fallbackUri !== primaryUri) {
    candidates.push({ name: 'MONGODB_URI_FALLBACK', uri: fallbackUri, requireSrv: false });
  }

  if (!candidates.length) {
    throw new Error('MONGODB_URI is required and must point to MongoDB Atlas.');
  }

  const connectionErrors = [];

  for (const candidate of candidates) {
    const { name, uri, requireSrv } = candidate;
    if (!(uri.startsWith('mongodb+srv://') || uri.startsWith('mongodb://'))) {
      connectionErrors.push(`${name}: URI must start with "mongodb+srv://" or "mongodb://".`);
      continue;
    }

    if (requireSrv && !uri.startsWith('mongodb+srv://')) {
      connectionErrors.push(`${name}: must be an Atlas SRV URI and start with "mongodb+srv://".`);
      continue;
    }

    try {
      await mongoose.connect(uri, mongoOptions);
      mongoLastError = null;
      console.log(`MongoDB Atlas connected via ${name} (${sanitizeMongoUri(uri)})`);
      return;
    } catch (err) {
      const message = err?.message || 'Unknown MongoDB connection error';
      connectionErrors.push(`${name} (${sanitizeMongoUri(uri)}): ${message}`);
      await mongoose.disconnect().catch(() => {});
    }
  }

  const reason = connectionErrors.join(' | ');
  mongoLastError = reason;
  throw new Error(`Failed to connect to MongoDB Atlas. Attempted ${candidates.length} URI(s): ${reason}`);
}

app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  const registry = process.env.WORKSPACE_USER_TOKEN_HASHES;
  const result = resolveWorkspaceOwner(req.get('Authorization'), registry, isProduction);
  const status = registry || isProduction ? result.status : workspaceAccessStatus(req.get('Authorization'), process.env.WORKSPACE_ACCESS_TOKEN, false);
  if (status !== 200) return res.status(status).json({ error: status === 503 ? 'Workspace access is not configured' : 'Workspace access denied' });
  req.workspaceOwnerId = result.ownerId ? new mongoose.Types.ObjectId(result.ownerId) : null;
  res.set('Cache-Control', 'private, no-store');
  next();
});
app.get('/api/workspace/access', (_req, res) => res.status(204).end());

app.use('/api', (req, res, next) => {
  if (req.path === '/health') {
    return next();
  }

  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Database is unavailable (Atlas disconnected). Verify MONGODB_URI connectivity and retry.'
    });
  }

  return next();
});

// Check ownership before any session-specific route (including export, PDF, query,
// bookmark, and cached insights). Never infer ownership from a caller-supplied ID.
async function requireSessionOwner(req, res, next) {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).json({error: 'Invalid session id'});
    if (!await Session.exists({_id: req.params.id, ...ownerFilter(req.workspaceOwnerId)})) return res.status(404).json({error: 'Session not found'});
    next();
  } catch (error) { next(error); }
}
app.use('/api/sessions/:id', (req, res, next) => {
  if (req.method === 'GET' && req.params.id.toLowerCase() === 'history' && /^\/search\/?$/i.test(req.path)) return next();
  return requireSessionOwner(req, res, next);
});
app.use('/api/analytics/sessions/:id', requireSessionOwner);
app.use('/api/analytics', (req, res, next) => {
  // Global aggregates contain other owners' data; disable them in scoped workspaces.
  if (req.workspaceOwnerId && !/^\/sessions\/[a-f0-9]{24}\/breakdown\/?$/i.test(req.path)) return res.status(403).json({error: 'Global analytics are unavailable in individual workspaces'});
  next();
});
app.use('/api/sessions', sessionRoutes);
app.use('/api/sessions', exportRoutes);
app.use('/api/sessions', pdfRoutes);
app.use('/api', bookmarksRouter);
app.use('/api', queryRoutes);
app.use('/api/analytics', analyticsRoutes);

app.use((err, req, res, next) => {
  if (err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File too large. Maximum size is 20MB.' });
  }

  if (err?.message === 'Only PDF files are allowed') {
    return res.status(422).json({ error: err.message });
  }

  return next(err);
});

function normalizeServiceStatus(value, fallback = 'offline') {
  const normalized = String(value || '').trim().toLowerCase();

  if (normalized === 'ok' || normalized === 'online' || normalized === 'connected') {
    return 'online';
  }

  if (normalized === 'degraded') {
    return 'degraded';
  }

  if (normalized === 'offline' || normalized === 'disconnected' || normalized === 'error') {
    return 'offline';
  }

  return fallback;
}

function resolveLlmServiceUrl() {
  const configuredUrl = String(process.env.LLM_SERVICE_URL || '').trim().replace(/\/+$/, '');
  const isLoopback = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(configuredUrl);
  return configuredUrl && !(isProduction && isLoopback)
    ? configuredUrl
    : (isProduction ? DEFAULT_RENDER_LLM_SERVICE_URL : DEFAULT_LOCAL_LLM_SERVICE_URL);
}

async function fetchLlmServiceStatus() {
  const llmServiceUrl = resolveLlmServiceUrl();

  try {
    const response = await fetch(`${llmServiceUrl}/health`, {
      headers: getLlmRequestHeaders(),
      signal: AbortSignal.timeout(LLM_HEALTH_TIMEOUT_MS)
    });

    if (!response.ok) {
      return 'offline';
    }

    const health = await response.json().catch(() => null);

    if (health?.services?.llm) {
      return normalizeServiceStatus(health.services.llm, 'degraded');
    }

    if (health?.status) {
      return normalizeServiceStatus(health.status, 'degraded');
    }

    return 'degraded';
  } catch (error) {
    return 'offline';
  }
}

async function getLlmServiceStatus() {
  const now = Date.now();

  if (llmHealthCache.status && llmHealthCache.expiresAt > now) {
    return llmHealthCache.status;
  }

  if (llmHealthCache.inFlight) {
    return llmHealthCache.inFlight;
  }

  llmHealthCache.inFlight = fetchLlmServiceStatus()
    .then((status) => {
      llmHealthCache.status = status;
      llmHealthCache.expiresAt = Date.now() + LLM_HEALTH_CACHE_TTL_MS;
      return status;
    })
    .finally(() => {
      llmHealthCache.inFlight = null;
    });

  return llmHealthCache.inFlight;
}

function buildHealthPayload(dbStatus, llmStatus) {
  const apiStatus = dbStatus === 'connected' ? 'online' : 'degraded';
  return {
    status: dbStatus === 'connected' && llmStatus === 'online' ? 'ok' : 'degraded',
    version: APP_VERSION,
    uptime_ms: Math.round(process.uptime() * 1000),
    api: apiStatus,
    llm: llmStatus,
    db: dbStatus,
    services: {
      api: apiStatus,
      llm: llmStatus,
      db: dbStatus
    },
    ...(mongoLastError ? { db_error: mongoLastError } : {}),
    timestamp: new Date().toISOString()
  };
}

async function healthHandler(req, res) {
  const dbConnected = mongoose.connection.readyState === 1;
  const dbStatus = dbConnected ? 'connected' : 'disconnected';
  const llmStatus = await getLlmServiceStatus();
  const payload = buildHealthPayload(dbStatus, llmStatus);

  if (!dbConnected) {
    return res.status(503).json(payload);
  }

  return res.status(200).json(payload);
}

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

async function shutdown() {
  stopAnalyticsScheduler();

  if (httpServer) {
    await new Promise((resolve) => {
      httpServer.close(() => resolve());
    });
    httpServer = null;
  }

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect().catch(() => {});
  }
}

process.on('SIGINT', () => {
  void shutdown().finally(() => process.exit(0));
});

process.on('SIGTERM', () => {
  void shutdown().finally(() => process.exit(0));
});

app.use(errorHandler);

const PORT = process.env.PORT || 5000;
let httpServer = null;

function isDirectExecution() {
  return Boolean(process.argv?.[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
}

export async function startServer(port = PORT) {
  if (httpServer) {
    return httpServer;
  }

  await connectMongoAtlasStrict();

  httpServer = app.listen(port, () => {
    logger.info(`Server running on port ${port}`);
    startAnalyticsScheduler();
  });

  httpServer.on('error', (err) => {
    if (err?.code === 'EADDRINUSE') {
      logger.error(`Port ${port} is already in use. Stop the existing process or set PORT.`);
      return;
    }

    logger.error(`HTTP server failed to start: ${err?.message || err}`);
  });

  return httpServer;
}

if (isDirectExecution()) {
  startServer(PORT).catch((err) => {
    console.error(`Server startup failed: ${err?.message || err}`);
    process.exit(1);
  });
}

export default app;
