import express, { Router } from 'express';
import { parseDataUrlImage, type UploadStore } from '../storage/uploadStore.js';

function decodeFileNameHeader(val: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(val) ? val[0] : val;
  if (!raw) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function createUploadsRouter(uploadStore: UploadStore): Router {
  const router = Router();

  router.post(
    '/image',
    express.raw({
      type: ['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/svg+xml'],
      limit: '16mb',
    }),
    (req, res) => {
      try {
        let bytes: Uint8Array;
        let fileName = decodeFileNameHeader(req.headers['x-file-name']);

        if (Buffer.isBuffer(req.body)) {
          bytes = new Uint8Array(req.body.buffer, req.body.byteOffset, req.body.byteLength);
        } else if (req.body && typeof req.body === 'object' && typeof (req.body as { dataUrl?: unknown }).dataUrl === 'string') {
          const bodyObj = req.body as { dataUrl: string; fileName?: unknown };
          bytes = parseDataUrlImage(bodyObj.dataUrl);
          if (!fileName && typeof bodyObj.fileName === 'string') {
            fileName = bodyObj.fileName;
          }
        } else {
          res.status(400).json({
            error: 'Expected binary image body (image/png, image/jpeg, image/gif, image/svg+xml) or JSON { dataUrl }',
          });
          return;
        }

        const saved = uploadStore.saveImage(bytes, fileName);
        res.status(201).json({
          imageId: saved.imageId,
          mimeType: saved.mimeType,
          fileName: saved.fileName,
          bytes: saved.bytes,
          url: `/api/uploads/${saved.imageId}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: msg });
      }
    }
  );

  router.get('/:imageId', (req, res) => {
    const stored = uploadStore.getImage(req.params.imageId);
    if (!stored) {
      res.status(404).json({ error: 'Uploaded image not found' });
      return;
    }
    res.setHeader('Content-Type', stored.mimeType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (stored.mimeType === 'image/svg+xml') {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    res.send(Buffer.from(stored.buffer));
  });

  return router;
}
