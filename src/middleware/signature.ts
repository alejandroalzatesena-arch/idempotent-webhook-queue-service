import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { config } from '../config';
import { logger } from '../logger';

export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  try {
    const aBuf = Buffer.from(a, 'hex');
    const bBuf = Buffer.from(b, 'hex');
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

export function verifyWebhookSignature(
  req: RawBodyRequest,
  res: Response,
  next: NextFunction
): void {
  const signatureHeader = req.header('x-signature');
  const traceId = (req as any).traceId as string | undefined;

  if (!signatureHeader) {
    logger.warn({ msg: 'signature_missing', traceId, path: req.path });
    res.status(401).json({ error: 'Missing X-Signature header' });
    return;
  }

  const rawBody = req.rawBody;
  if (!rawBody) {
    logger.error({ msg: 'raw_body_missing', traceId, path: req.path });
    res.status(500).json({ error: 'Server misconfiguration: raw body unavailable' });
    return;
  }

  const expected = crypto
    .createHmac('sha256', config.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const provided = signatureHeader.startsWith('sha256=')
    ? signatureHeader.slice('sha256='.length)
    : signatureHeader;

  if (!timingSafeEqualHex(expected, provided)) {
    logger.warn({ msg: 'signature_invalid', traceId, path: req.path });
    res.status(401).json({ error: 'Invalid signature' });
    return;
  }

  next();
}
