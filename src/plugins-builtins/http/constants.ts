const BYTES_PER_KIB = 1024;
const KIB_PER_MIB = 1024;
const BYTES_PER_MIB = BYTES_PER_KIB * KIB_PER_MIB;
const HARD_MAX_MIB = 5;

export const HTTP_DEFAULT_MAX_BODY_BYTES = BYTES_PER_MIB;
export const HTTP_HARD_MAX_BODY_BYTES = HARD_MAX_MIB * BYTES_PER_MIB;
export const HTTP_DEFAULT_TIMEOUT_MS = 30_000;
export const HTTP_DEFAULT_HTTPS_PORT = 443;
export const HTTP_DEFAULT_HTTP_PORT = 80;
export const HTTP_REDIRECT_MIN = 300;
export const HTTP_CLIENT_ERROR_MIN = 400;
export const HTTP_UNAUTHORIZED = 401;
export const HTTP_FORBIDDEN = 403;
export const PREFIX_HINT = '--hint allowPathPrefixes=/api/v1';
