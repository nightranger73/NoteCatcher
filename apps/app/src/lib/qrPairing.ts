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
 * Tries multiple downscaled resolutions so high-megapixel phone/tablet photos decode reliably.
 */
export async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const img = await loadImageFromFile(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) return null;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const maxDims = [1000, 640, 1600, Math.max(srcW, srcH)];
  const tried = new Set<string>();

  for (const maxDim of maxDims) {
    const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    const key = `${w}x${h}`;
    if (tried.has(key)) continue;
    tried.add(key);

    canvas.width = w;
    canvas.height = h;
    ctx.drawImage(img, 0, 0, w, h);
    const imageData = ctx.getImageData(0, 0, w, h);
    const decoded = jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (decoded?.data) {
      return decoded.data.trim();
    }
  }

  return null;
}
