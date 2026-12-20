import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';

export interface TraceRequest extends Request {
  traceId?: string;
}

export function traceMiddleware(req: TraceRequest, res: Response, next: NextFunction): void {
  const incoming = req.header('x-trace-id');
  const traceId = incoming && incoming.trim() ? incoming.trim() : uuidv4();
  req.traceId = traceId;
  res.setHeader('x-trace-id', traceId);
  next();
}
