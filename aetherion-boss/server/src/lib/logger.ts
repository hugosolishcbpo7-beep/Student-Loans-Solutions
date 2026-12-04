import pino from 'pino';
import { config } from '../config.js';

export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : 'info',
  redact: { paths: ['req.headers.cookie', 'req.headers.authorization', '*.password', '*.pin', '*.token'], censor: '[REDACTED]' },
  ...(config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty', options: { colorize: true } } } : {}),
});
