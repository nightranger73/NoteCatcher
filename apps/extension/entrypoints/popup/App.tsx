import React, { useEffect, useState } from 'react';
import type { ExtractedClip } from '@notecatcher/clipper-core';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  formatMessage,
  getEnglishCatalog,
  loadLocaleCatalog,
  type LocaleCode,
  type TranslationCatalog,
} from '@notecatcher/i18n';
import type { ExtensionSettings } from '../background.ts';

type CaptureMode = 'article' | 'full-page' | 'selection';

const DEFAULT_SETTINGS: ExtensionSettings = {
  locale: DEFAULT_LOCALE,
  bridgePort: 41923,
  bridgeToken: '',
  deliveryMode: 'auto',
  cloudProvider: 'webdav',
  webdavUrl: '',
  webdavUsername: '',
  webdavPassword: '',
  githubRepo: '',
  githubBranch: 'main',
  githubToken: '',
  googleClientId: '',
  masterPassword: '',
};

export function App() {
  const [catalog, setCatalog] = useState<TranslationCatalog>(getEnglishCatalog);
  const [tab, setTab] = useState<'clip' | 'settings'>('clip');
  const [mode, setMode] = useState<CaptureMode>('article');
  const [clip, setClip] = useState<ExtractedClip | null>(null);
  const [title, setTitle] = useState('');
  const [markdown, setMarkdown] = useState('');
  const [tags, setTags] = useState('web-clip');
  const [parentId, setParentId] = useState('');
  const [folders, setFolders] = useState<{ id: string; label: string }[]>([]);
  const [desktopAlive, setDesktopAlive] = useState(false);
  const [gdriveConnected, setGdriveConnected] = useState(false);
  const [cloudReady, setCloudReady] = useState(false);
  const [redirectUri, setRedirectUri] = useState('');
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ type: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const t = catalog.extension;
  const tSettings = catalog.settings;

  useEffect(() => {
    let cancelled = false;
    document.documentElement.lang = settings.locale;
    void loadLocaleCatalog(settings.locale).then((loaded) => {
      if (!cancelled) setCatalog(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [settings.locale]);

  const extractFromActiveTab = async (targetMode: CaptureMode, currentCatalog = catalog) => {
    const extT = currentCatalog.extension;
    setMode(targetMode);
    setStatus(null);
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) return;

    try {
      const res = (await browser.tabs.sendMessage(activeTab.id, {
        type: 'EXTRACT_CLIP',
        mode: targetMode,
      })) as { ok: boolean; clip?: ExtractedClip; errorCode?: string; error?: string };
      if (res?.ok && res.clip) {
        setClip(res.clip);
        setTitle(res.clip.title);
        setMarkdown(res.clip.markdown);
      } else {
        const msg =
          res?.errorCode === 'NO_SELECTION'
            ? extT.errNoSelection
            : res?.error || extT.errExtract;
        setStatus({ type: 'err', text: msg });
      }
    } catch {
      setStatus({ type: 'err', text: extT.errReloadTab });
    }
  };

  useEffect(() => {
    void (async () => {
      const stored = await browser.storage.local.get(['settings', 'pendingVisualClip']);
      const mergedSettings = {
        ...DEFAULT_SETTINGS,
        ...(stored.settings as Partial<ExtensionSettings> | undefined),
      };
      setSettings(mergedSettings);
      const loadedCat = await loadLocaleCatalog(mergedSettings.locale);
      setCatalog(loadedCat);

      const folderRes = (await browser.runtime.sendMessage({ type: 'GET_FOLDERS' })) as {
        ok: boolean;
        folders?: { id: string; label: string }[];
        desktopAlive?: boolean;
        gdriveConnected?: boolean;
        cloudReady?: boolean;
        redirectUri?: string;
      };
      if (folderRes?.ok) {
        setFolders(folderRes.folders ?? []);
        setDesktopAlive(Boolean(folderRes.desktopAlive));
        setGdriveConnected(Boolean(folderRes.gdriveConnected));
        setCloudReady(Boolean(folderRes.cloudReady));
        setRedirectUri(folderRes.redirectUri ?? '');
      }

      if (stored.pendingVisualClip) {
        const visual = stored.pendingVisualClip as ExtractedClip;
        setClip(visual);
        setTitle(visual.title);
        setMarkdown(visual.markdown);
        await browser.storage.local.remove('pendingVisualClip');
      } else {
        await extractFromActiveTab('article', loadedCat);
      }
    })();
  }, []);

  const handleStartVisualPicker = async () => {
    const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!activeTab?.id) return;
    await browser.tabs.sendMessage(activeTab.id, {
      type: 'START_VISUAL_PICKER',
      bannerText: t.pickerBanner,
    });
    window.close();
  };

  const handleSaveClip = async () => {
    if (!clip) return;
    setBusy(true);
    setStatus({ type: 'info', text: t.statusSaving });
    try {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      const res = (await browser.runtime.sendMessage({
        type: 'SAVE_CLIP',
        payload: {
          title: title.trim() || clip.title,
          markdown,
          imageUrls: clip.imageUrls,
          sourceUrl: clip.sourceUrl,
          parentId: parentId || null,
          tabId: activeTab?.id,
          tags: tags
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean),
        },
      })) as { ok: boolean; target?: string; imageCount?: number; error?: string };

      if (res?.ok) {
        const dest = res.target === 'desktop' ? t.destDesktop : t.destCloud;
        setStatus({
          type: 'ok',
          text: formatMessage(t.statusSaved, { target: dest, count: res.imageCount ?? 0 }),
        });
      } else {
        setStatus({ type: 'err', text: res?.error || t.errSave });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await browser.storage.local.set({ settings });
    setStatus({ type: 'ok', text: t.statusSettingsSaved });
    const folderRes = (await browser.runtime.sendMessage({ type: 'GET_FOLDERS' })) as {
      ok: boolean;
      folders?: { id: string; label: string }[];
      desktopAlive?: boolean;
      cloudReady?: boolean;
    };
    if (folderRes?.ok) {
      setFolders(folderRes.folders ?? []);
      setDesktopAlive(Boolean(folderRes.desktopAlive));
      setCloudReady(Boolean(folderRes.cloudReady));
    }
  };

  const handleGoogleSignIn = async () => {
    await browser.storage.local.set({ settings });
    setBusy(true);
    try {
      const res = (await browser.runtime.sendMessage({ type: 'GDRIVE_SIGN_IN' })) as {
        ok: boolean;
        error?: string;
      };
      if (res?.ok) {
        setGdriveConnected(true);
        setStatus({ type: 'ok', text: t.statusGoogleConnected });
      } else {
        setStatus({ type: 'err', text: res?.error || t.errGoogleLogin });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <header className="nc-header">
        <div className="nc-brand">
          <div className="nc-logo">N</div>
          <span>{t.brandTitle}</span>
        </div>
        <button
          className="nc-btn"
          onClick={() => {
            setStatus(null);
            setTab((cur) => (cur === 'clip' ? 'settings' : 'clip'));
          }}
        >
          {tab === 'clip' ? t.settingsBtn : t.backBtn}
        </button>
      </header>

      {tab === 'clip' ? (
        <div className="nc-body">
          <div className="nc-pills">
            <span className="nc-pill">
              {t.desktopLabel}: {desktopAlive ? `🟢 ${t.desktopActive}` : `⚪ ${t.desktopClosed}`}
            </span>
            <span className="nc-pill">
              {t.cloudLabel}: {cloudReady ? `🔒 ${t.driveReady}` : `⚪ ${t.driveDisconnected}`}
            </span>
            {clip && (
              <span className="nc-pill">
                🖼 {formatMessage(t.imagesCount, { count: clip.imageUrls.length })}
              </span>
            )}
          </div>

          <div className="nc-modes">
            <button
              className={`nc-btn ${mode === 'article' ? 'active' : ''}`}
              onClick={() => void extractFromActiveTab('article')}
            >
              {t.modeArticle}
            </button>
            <button
              className={`nc-btn ${mode === 'full-page' ? 'active' : ''}`}
              onClick={() => void extractFromActiveTab('full-page')}
            >
              {t.modeFullPage}
            </button>
            <button
              className={`nc-btn ${mode === 'selection' ? 'active' : ''}`}
              onClick={() => void extractFromActiveTab('selection')}
            >
              {t.modeSelection}
            </button>
            <button className="nc-btn" onClick={() => void handleStartVisualPicker()}>
              {t.modeVisualPicker}
            </button>
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.noteTitleLabel}</label>
            <input
              className="nc-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.noteTitlePlaceholder}
            />
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.destFolderLabel}</label>
            <select
              className="nc-select"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
            >
              <option value="">{t.vaultRoot}</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.tagsLabel}</label>
            <input
              className="nc-input"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
            />
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.markdownPreviewLabel}</label>
            <textarea
              className="nc-textarea"
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
            />
          </div>

          {status && <div className={`nc-status ${status.type}`}>{status.text}</div>}

          <button
            className="nc-btn primary"
            disabled={busy || !markdown.trim()}
            onClick={() => void handleSaveClip()}
          >
            {busy ? t.savingClipBtn : t.saveClipBtn}
          </button>
        </div>
      ) : (
        <form className="nc-body" onSubmit={handleSaveSettings}>
          <div className="nc-field">
            <label className="nc-label">{tSettings.language}</label>
            <select
              className="nc-select"
              value={settings.locale}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  locale: e.target.value as LocaleCode,
                })
              }
            >
              {SUPPORTED_LOCALES.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.nativeName} ({item.englishName})
                </option>
              ))}
            </select>
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.deliveryModeLabel}</label>
            <select
              className="nc-select"
              value={settings.deliveryMode}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  deliveryMode: e.target.value as ExtensionSettings['deliveryMode'],
                })
              }
            >
              <option value="auto">{t.deliveryAuto}</option>
              <option value="local">{t.deliveryLocal}</option>
              <option value="cloud">{t.deliveryCloud}</option>
            </select>
          </div>

          <div className="nc-field">
            <label className="nc-label">{t.bridgeTokenLabel}</label>
            <input
              className="nc-input"
              value={settings.bridgeToken}
              onChange={(e) => setSettings({ ...settings, bridgeToken: e.target.value })}
              placeholder={t.bridgeTokenPlaceholder}
            />
          </div>

          <div className="nc-field">
            <label className="nc-label">{tSettings.syncSection}</label>
            <select
              className="nc-select"
              value={settings.cloudProvider}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  cloudProvider: e.target.value as ExtensionSettings['cloudProvider'],
                })
              }
            >
              <option value="webdav">{tSettings.providerWebdav}</option>
              <option value="github">{tSettings.providerGithub}</option>
              <option value="gdrive">{tSettings.providerGdrive}</option>
            </select>
          </div>

          {settings.cloudProvider === 'webdav' && (
            <>
              <div className="nc-field">
                <label className="nc-label">{tSettings.webdavUrlLabel}</label>
                <input
                  className="nc-input"
                  value={settings.webdavUrl}
                  onChange={(e) => setSettings({ ...settings, webdavUrl: e.target.value })}
                  placeholder="https://cloud.example.com/remote.php/dav/files/user"
                />
              </div>
              <div className="nc-field">
                <label className="nc-label">{tSettings.webdavUserLabel}</label>
                <input
                  className="nc-input"
                  value={settings.webdavUsername}
                  onChange={(e) => setSettings({ ...settings, webdavUsername: e.target.value })}
                />
              </div>
              <div className="nc-field">
                <label className="nc-label">{tSettings.webdavPassLabel}</label>
                <input
                  type="password"
                  className="nc-input"
                  value={settings.webdavPassword}
                  onChange={(e) => setSettings({ ...settings, webdavPassword: e.target.value })}
                />
              </div>
            </>
          )}

          {settings.cloudProvider === 'github' && (
            <>
              <div className="nc-field">
                <label className="nc-label">{tSettings.githubRepoLabel}</label>
                <input
                  className="nc-input"
                  value={settings.githubRepo}
                  onChange={(e) => setSettings({ ...settings, githubRepo: e.target.value })}
                  placeholder="username/notecatcher-vault"
                />
              </div>
              <div className="nc-field">
                <label className="nc-label">{tSettings.githubTokenLabel}</label>
                <input
                  type="password"
                  className="nc-input"
                  value={settings.githubToken}
                  onChange={(e) => setSettings({ ...settings, githubToken: e.target.value })}
                  placeholder="github_pat_..."
                />
              </div>
            </>
          )}

          {settings.cloudProvider === 'gdrive' && (
            <>
              <div className="nc-field">
                <label className="nc-label">{t.googleClientIdLabel}</label>
                <input
                  className="nc-input"
                  value={settings.googleClientId}
                  onChange={(e) => setSettings({ ...settings, googleClientId: e.target.value })}
                  placeholder="xxxx.apps.googleusercontent.com"
                />
                {redirectUri && (
                  <span className="nc-label">
                    {formatMessage(t.redirectUriLabel, { uri: redirectUri })}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="nc-btn"
                disabled={busy || !settings.googleClientId}
                onClick={() => void handleGoogleSignIn()}
              >
                {gdriveConnected ? t.googleReconnectBtn : t.googleSignInBtn}
              </button>
            </>
          )}

          <div className="nc-field">
            <label className="nc-label">{t.masterPassLabel}</label>
            <input
              type="password"
              className="nc-input"
              value={settings.masterPassword}
              onChange={(e) => setSettings({ ...settings, masterPassword: e.target.value })}
              placeholder={t.masterPassPlaceholder}
            />
          </div>

          {status && <div className={`nc-status ${status.type}`}>{status.text}</div>}

          <button type="submit" className="nc-btn primary">
            {t.saveSettingsBtn}
          </button>
        </form>
      )}
    </div>
  );
}
