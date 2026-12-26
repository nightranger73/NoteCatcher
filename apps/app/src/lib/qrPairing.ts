import QRCode from 'qrcode';
import jsQR from 'jsqr';

/**
 * Generates a crisp high-contrast PNG data URL for a QR code encoding the pairing URI.
 */
export async function generatePairingQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    width: 280,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Failed to load image'));
    };
    img.src = objectUrl;
  });
}

/**
 * Decodes a QR code from a camera photo or gallery image file on Android/desktop.
 * Tries native BarcodeDetector first, then jsQR at multiple scales and center crops.
 */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return null;

  // 1. Native BarcodeDetector when available on Chromium/Android WebView
  const BarcodeDetectorCtor = (
    globalThis as unknown as {
      BarcodeDetector?: new (opts?: { formats?: string[] }) => {
        detect: (src: ImageBitmapSource) => Promise<{ rawValue?: string }[]>;
      };
    }
  ).BarcodeDetector;
  if (BarcodeDetectorCtor) {
    try {
      const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
      const results = await detector.detect(img);
      const found = results.find((r) => Boolean(r.rawValue))?.rawValue?.trim();
      if (found) return found;
    } catch {
      // Fall back to jsQR below
    }
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const tryDecodeRegion = (
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    maxDim: number,
  ): string | null => {
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    const decoded = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
    return decoded?.data ? decoded.data.trim() : null;
  };

  // 2. Full-frame passes at normalized resolutions
  for (const maxDim of [1000, 640, 1600]) {
    const res = tryDecodeRegion(0, 0, srcW, srcH, maxDim);
    if (res) return res;
  }

  // 3. Center-crop passes (for photos where the PC screen QR occupies the middle of the frame)
  for (const cropRatio of [0.6, 0.4]) {
    const cw = Math.round(srcW * cropRatio);
    const ch = Math.round(srcH * cropRatio);
    const cx = Math.round((srcW - cw) / 2);
    const cy = Math.round((srcH - ch) / 2);
    const res = tryDecodeRegion(cx, cy, cw, ch, 1000);
    if (res) return res;
  }

  return null;
}
