// Isolated child worker for untrusted Office/image previews (SEC-003).
// Runs with --max-old-space-size=256 and a hard timeout so malformed archives can never OOM or hang the Gateway.
import { safeFilePreview } from './office-preview-safe.mjs';

process.on('message', async (msg) => {
  try {
    if (!msg || typeof msg.bytesBase64 !== 'string' || typeof msg.ext !== 'string') {
      throw Object.assign(new Error('PREVIEW_UNREADABLE'), { code: 'PREVIEW_UNREADABLE' });
    }
    const bytes = Buffer.from(msg.bytesBase64, 'base64');
    const preview = await safeFilePreview(bytes, msg.ext);
    process.send?.({ ok: true, preview });
  } catch (error) {
    const code =
      error && typeof error.code === 'string' && /^[A-Z_]{3,64}$/.test(error.code)
        ? error.code
        : 'PREVIEW_UNREADABLE';
    process.send?.({ ok: false, code });
  } finally {
    process.exit(0);
  }
});
