import {
  extractArticleFromDocument,
  extractFullPageFromDocument,
  extractHtmlFragment,
  normalizeDocumentImages,
  type ExtractedClip,
} from '@notecatcher/clipper-core';
import { bytesToBase64 } from '@notecatcher/crypto';

let pickerActive = false;

/**
 * Creates a cloned Document with every live <img>'s resolved `currentSrc` copied into
 * `data-nc-current-src` so Readability and Turndown preserve lazy/picture/srcset images.
 */
function cloneDocumentWithLiveImages(): Document {
  const liveImgs = Array.from(document.querySelectorAll('img'));
  const clone = document.cloneNode(true) as Document;
  const clonedImgs = Array.from(clone.querySelectorAll('img'));

  for (let i = 0; i < liveImgs.length && i < clonedImgs.length; i++) {
    const live = liveImgs[i]!;
    const target = clonedImgs[i]!;
    const currentSrc = live.currentSrc || live.src;
    if (currentSrc && !currentSrc.startsWith('data:image/svg+xml')) {
      target.setAttribute('data-nc-current-src', currentSrc);
    }
  }
  return clone;
}

function snapshotLiveImagesOnElement(el: Element): HTMLElement {
  const liveImgs = Array.from(el.querySelectorAll('img'));
  const clone = el.cloneNode(true) as HTMLElement;
  const clonedImgs = Array.from(clone.querySelectorAll('img'));

  for (let i = 0; i < liveImgs.length && i < clonedImgs.length; i++) {
    const live = liveImgs[i]!;
    const target = clonedImgs[i]!;
    const currentSrc = live.currentSrc || live.src;
    if (currentSrc && !currentSrc.startsWith('data:image/svg+xml')) {
      target.setAttribute('data-nc-current-src', currentSrc);
    }
  }
  normalizeDocumentImages(clone, window.location.href);
  return clone;
}

function extractCurrentSelection(): ExtractedClip | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const container = document.createElement('div');
  for (let i = 0; i < selection.rangeCount; i++) {
    container.appendChild(selection.getRangeAt(i).cloneContents());
  }
  if (!container.innerHTML.trim()) return null;
  normalizeDocumentImages(container, window.location.href);
  return extractHtmlFragment(container.innerHTML, document.title || 'Selection', window.location.href);
}

async function fetchImageInsideTab(
  url: string,
): Promise<{ ok: boolean; base64?: string; mimeType?: string }> {
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) return { ok: false };
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > 10 * 1024 * 1024) return { ok: false };
    const mimeType = res.headers.get('content-type')?.split(';')[0]?.trim() || '';
    return {
      ok: true,
      base64: bytesToBase64(new Uint8Array(buf)),
      mimeType,
    };
  } catch {
    return { ok: false };
  }
}

function startVisualElementPicker(bannerText: string, onPicked: (clip: ExtractedClip) => void) {
  if (pickerActive) return;
  pickerActive = true;

  const overlay = document.createElement('div');
  overlay.id = '__notecatcher_picker_overlay__';
  overlay.style.cssText =
    'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #6366f1;background:rgba(99,102,241,0.16);border-radius:4px;transition:all 60ms ease;';

  const banner = document.createElement('div');
  banner.style.cssText =
    'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#f8fafc;border:1px solid #6366f1;padding:8px 14px;border-radius:8px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,0.45);';
  banner.textContent = bannerText;

  document.documentElement.appendChild(overlay);
  document.documentElement.appendChild(banner);

  let currentEl: Element | null = null;

  const cleanup = () => {
    pickerActive = false;
    overlay.remove();
    banner.remove();
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };

  const onMove = (e: MouseEvent) => {
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target === overlay || target === banner) return;
    currentEl = target;
    const rect = target.getBoundingClientRect();
    overlay.style.top = `${rect.top}px`;
    overlay.style.left = `${rect.left}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
  };

  const onClick = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const chosen = currentEl;
    cleanup();
    if (!chosen) return;
    const normalized = snapshotLiveImagesOnElement(chosen);
    const clip = extractHtmlFragment(
      normalized.outerHTML,
      document.title || 'Page Selection',
      window.location.href,
    );
    onPicked(clip);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cleanup();
    }
  };

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKeyDown, true);
}

export default defineContentScript({
  matches: ['<all_urls>'],
  main() {
    browser.runtime.onMessage.addListener((rawMessage: unknown) => {
      if (!rawMessage || typeof rawMessage !== 'object') return;
      const message = rawMessage as {
        type?: string;
        mode?: string;
        bannerText?: string;
        url?: string;
      };

      if (message.type === 'EXTRACT_CLIP') {
        try {
          if (message.mode === 'article') {
            const prepared = cloneDocumentWithLiveImages();
            return Promise.resolve({
              ok: true,
              clip: extractArticleFromDocument(prepared, window.location.href),
            });
          }
          if (message.mode === 'full-page') {
            const prepared = cloneDocumentWithLiveImages();
            return Promise.resolve({
              ok: true,
              clip: extractFullPageFromDocument(prepared, window.location.href),
            });
          }
          if (message.mode === 'selection') {
            const sel = extractCurrentSelection();
            if (!sel) {
              return Promise.resolve({
                ok: false,
                errorCode: 'NO_SELECTION',
                error: 'No text is currently selected on this page.',
              });
            }
            return Promise.resolve({ ok: true, clip: sel });
          }
        } catch (err) {
          return Promise.resolve({
            ok: false,
            error: err instanceof Error ? err.message : 'Failed to extract page content',
          });
        }
      }

      if (message.type === 'FETCH_IMAGE_IN_TAB' && message.url) {
        return fetchImageInsideTab(message.url);
      }

      if (message.type === 'START_VISUAL_PICKER') {
        const bannerText =
          message.bannerText ||
          'NoteCatcher: click any block on the page to capture it (ESC to cancel)';
        startVisualElementPicker(bannerText, (clip) => {
          void browser.storage.local.set({ pendingVisualClip: clip });
          void browser.runtime.sendMessage({ type: 'VISUAL_CLIP_READY', clip });
        });
        return Promise.resolve({ ok: true });
      }
    });
  },
});
