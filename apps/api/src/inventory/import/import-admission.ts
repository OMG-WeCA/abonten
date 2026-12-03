import {
  CanActivate,
  ExecutionContext,
  Injectable,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { IMPORT_MAX_BYTES } from './import.service';
const MEDIA_MAX_BYTES = 50 * 1024 * 1024;
let receiving = 0;
/** Admission happens before Multer: bounded buffering, two active transfers, deadlines. */
@Injectable()
export class ImportAdmissionGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    if (receiving >= 2)
      throw new ServiceUnavailableException(
        'Import uploads are busy. Keep your file and retry shortly.',
      );
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const max = req.path.endsWith('/attachments') ? MEDIA_MAX_BYTES : IMPORT_MAX_BYTES;
    const length = req.headers['content-length'];
    if (length && (!/^\d+$/.test(length) || Number(length) > max + 32 * 1024))
      throw new PayloadTooLargeException('This import upload exceeds the file limit.');
    receiving++;
    let released = false;
    const idle = () => req.destroy();
    req.setTimeout(30_000, idle);
    const timer = setTimeout(() => req.destroy(), 120_000);
    timer.unref();
    const stopRead = () => {
      clearTimeout(timer);
      req.setTimeout(0);
      req.removeListener('timeout', idle);
    };
    const release = () => {
      if (released) return;
      released = true;
      stopRead();
      receiving--;
    };
    req.once('end', stopRead);
    req.once('aborted', release);
    res.once('finish', release);
    res.once('close', release);
    return true;
  }
}
