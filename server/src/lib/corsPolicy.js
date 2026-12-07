export function isAllowedOrigin(origin, configuredOrigins, isProduction) {
  return !origin || configuredOrigins.includes(origin) ||
    (!isProduction && (configuredOrigins.length === 0 || configuredOrigins.includes('*')));
}
