import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  BadRequestException,
  Controller,
  Module,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { AddressInfo } from 'node:net';
import { importUpload } from './import.controller';
import { safeImportWorkbookName } from './import.service';

@Controller('import-upload')
class MultipartProbe {
  @Post()
  @UseInterceptors(importUpload(128))
  upload(@UploadedFile() file: Express.Multer.File) {
    if (!safeImportWorkbookName(file.originalname))
      throw new BadRequestException('Unsafe filename');
    return { name: file.originalname, bytes: file.buffer.length };
  }
}
@Module({ controllers: [MultipartProbe] })
class ProbeModule {}

test('actual multipart boundaries accept exactly one file and reject additional parts or oversized files', async () => {
  const app = await NestFactory.create(ProbeModule, { logger: false });
  try {
    await app.listen(0, '127.0.0.1');
    const port = (app.getHttpServer().address() as AddressInfo).port;
    const url = `http://127.0.0.1:${port}/import-upload`;
    const payload = (bytes: number) => {
      const form = new FormData();
      form.append(
        'file',
        new Blob([Buffer.alloc(bytes)], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        'template.xlsx',
      );
      return form;
    };
    const valid = await fetch(url, { method: 'POST', body: payload(12) });
    assert.equal(valid.status, 201);
    assert.deepEqual(await valid.json(), { name: 'template.xlsx', bytes: 12 });
    for (const name of ['../template.xlsx', '..\\template.xlsx']) {
      const unsafe = new FormData();
      unsafe.append('file', new Blob(['x']), name);
      assert.equal((await fetch(url, { method: 'POST', body: unsafe })).status, 400);
    }
    const second = payload(12);
    second.append('file', new Blob(['x']), 'second.xlsx');
    assert.equal((await fetch(url, { method: 'POST', body: second })).status, 400);
    const field = payload(12);
    field.append('untrusted', 'extra');
    assert.equal((await fetch(url, { method: 'POST', body: field })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', body: payload(129) })).status, 413);
  } finally {
    await app.close();
  }
});
