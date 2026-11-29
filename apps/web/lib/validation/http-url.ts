import { z } from 'zod';

// zod's .url() accepts javascript:, data: and ftp: links. Every stored URL a
// user types may end up in an href, so only http(s) is allowed.
export const httpUrl = (message: string, max = 200) =>
  z
    .string()
    .trim()
    .url(message)
    .regex(/^https?:\/\//i, 'Use an address that starts with http:// or https://')
    .max(max)
    .optional()
    .or(z.literal(''));
