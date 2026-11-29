import { createHash } from 'node:crypto';

export const sha256 = (x: string): string => createHash('sha256').update(x).digest('hex');
