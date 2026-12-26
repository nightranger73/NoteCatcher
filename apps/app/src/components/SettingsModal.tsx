import React, { useRef, useState } from 'react';
import {
  Camera,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X,
} from 'lucide-react';
import { SUPPORTED_LOCALES, type LocaleCode } from '@notecatcher/i18n';
import type { BridgeInfo } from '../lib/vaultStorage.ts';
import { useI18n } from '../lib/i18n.tsx';
import { decodeQrFromImageFile, generatePairingQrDataUrl } from '../lib/qrPairing.ts';

export interface DesktopPrefs {
  supported: boolean;
  minimizeToTray: boolean;
  autostart: boolean;
  startMinimized: boolean;
}

export interface SyncUiProps {
  hasBuiltInAppKey: boolean;
  customAppKey: string;
  effectiveAppKey: string;
  onCustomAppKeyChange: (val: string) => void;
  isAuthorized: boolean;
  isAwaitingCode: boolean;
  pendingAuthUrl: string | null;
  isUnlocked: boolean;
  syncStatus: string;
  lastSyncedAt: string | null;
  syncBusy: boolean;
  onBeginDropboxAuth: () => Promise<void>;
  onCompleteDropboxAuth: (code: string) => Promise<void>;
  onExportPairingToken: () => string;
  onExportPairingQrUri: () => string;
  onImportPairingToken: (token: string) => Promise<void>;
  onDisconnect: () => void;
  onUnlockOrCreateVault: (password: string) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  bridgeInfo: BridgeInfo | null;
  onPickVaultDir: () => Promise<void>;
  desktopPrefs: DesktopPrefs;
  onUpdateDesktopPrefs: (patch: Partial<DesktopPrefs>) => Promise<void>;
  sync: SyncUiProps;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  bridgeInfo,
  onPickVaultDir,
  desktopPrefs,
  onUpdateDesktopPrefs,
  sync,
}) => {
  const { locale, setLocale, catalog, intlTag, fmt } = useI18n();
  const t = catalog.settings;
  const [copied, setCopied] = useState(false);
  const [copiedAuthUrl, setCopiedAuthUrl] = useState(false);
  const [copiedPairToken, setCopiedPairToken] = useState(false);
  const [showQrCode, setShowQrCode] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [scanningQr, setScanningQr] = useState(false);
  const [showImportPair, setShowImportPair] = useState(false);
  const [pairTokenInput, setPairTokenInput] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [masterPass, setMasterPass] = useState('');
  const [oldPass, setOldPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [showAdvancedKey, setShowAdvancedKey] = useState(!sync.hasBuiltInAppKey);
  const [feedback, setFeedback] = useState<string | null>(null);
  const qrFileInputRef = useRef<HTMLInputElement | null>(null);

  if (!open) return null;

  const copyToken = async () => {
    if (!bridgeInfo) return;
    await navigator.clipboard.writeText(bridgeInfo.token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const copyAuthUrl = async () => {
    if (!sync.pendingAuthUrl) return;
    await navigator.clipboard.writeText(sync.pendingAuthUrl);
    setCopiedAuthUrl(true);
    setTimeout(() => setCopiedAuthUrl(false), 1800);
  };

  const togglePairingQr = async () => {
    setFeedback(null);
    if (showQrCode) {
      setShowQrCode(false);
      return;
    }
    try {
      const uri = sync.onExportPairingQrUri();
      const dataUrl = await generatePairingQrDataUrl(uri);
      setQrDataUrl(dataUrl);
      setShowQrCode(true);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.dropboxAuthError);
    }
  };

  const handleQrFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFeedback(t.scanningQr);
    setScanningQr(true);
    try {
      const decoded = await decodeQrFromImageFile(file);
      if (!decoded) {
        setFeedback(t.qrDecodeError);
        return;
      }
      await sync.onImportPairingToken(decoded);
      setShowImportPair(false);
      setFeedback(t.dropboxAuthorizedMsg);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.dropboxAuthError);
    } finally {
      setScanningQr(false);
    }
  };

  const copyPairingToken = async () => {
    setFeedback(null);
    try {
      const token = sync.onExportPairingToken();
      await navigator.clipboard.writeText(token);
      setCopiedPairToken(true);
      setFeedback(t.pairTokenCopied);
      setTimeout(() => setCopiedPairToken(false), 2200);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.dropboxAuthError);
    }
  };

  const handleImportPairingToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await sync.onImportPairingToken(pairTokenInput);
      setPairTokenInput('');
      setShowImportPair(false);
      setFeedback(t.dropboxAuthorizedMsg);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.dropboxAuthError);
    }
  };

  const handleCompleteCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await sync.onCompleteDropboxAuth(authCode);
      setAuthCode('');
      setFeedback(t.dropboxAuthorizedMsg);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.dropboxAuthError);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await sync.onUnlockOrCreateVault(masterPass);
      setMasterPass('');
      setFeedback(t.vaultUnlockedMsg);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.unlockError);
    }
  };

  const handleRotate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await sync.onChangePassword(oldPass, newPass);
      setOldPass('');
      setNewPass('');
      setFeedback(t.passUpdatedMsg);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : t.changePassError);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <h2 className="text-lg font-semibold text-white">{t.title}</h2>
          <button onClick={onClose} className="p-1.5 rounded hover:bg-slate-800 text-slate-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 text-base">
          {/* Language */}
          <section className="space-y-2.5">
            <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-400" />
              {t.language}
            </h3>
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <select
                value={locale}
                onChange={(e) => setLocale(e.target.value as LocaleCode)}
                className="bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded-md px-3.5 py-2.5 text-sm text-slate-200 outline-none sm:w-72"
              >
                {SUPPORTED_LOCALES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.nativeName} ({item.englishName})
                  </option>
                ))}
              </select>
              <span className="text-sm text-slate-400">{t.languageHint}</span>
            </div>
          </section>

          {/* Desktop System Tray & Autostart */}
          {desktopPrefs.supported && (
            <section className="space-y-3 border-t border-slate-800 pt-5">
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Monitor className="w-4 h-4 text-violet-400" />
                {t.desktopSection}
              </h3>
              <div className="space-y-2.5 bg-slate-950 border border-slate-800 rounded-lg p-3.5">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-sm text-slate-200">{t.minimizeToTrayLabel}</span>
                  <input
                    type="checkbox"
                    checked={desktopPrefs.minimizeToTray}
                    onChange={(e) => void onUpdateDesktopPrefs({ minimizeToTray: e.target.checked })}
                    className="w-4 h-4 accent-indigo-500 rounded cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-sm text-slate-200">{t.autostartLabel}</span>
                  <input
                    type="checkbox"
                    checked={desktopPrefs.autostart}
                    onChange={(e) => void onUpdateDesktopPrefs({ autostart: e.target.checked })}
                    className="w-4 h-4 accent-indigo-500 rounded cursor-pointer"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-sm text-slate-200">{t.startMinimizedLabel}</span>
                  <input
                    type="checkbox"
                    checked={desktopPrefs.startMinimized}
                    onChange={(e) => void onUpdateDesktopPrefs({ startMinimized: e.target.checked })}
                    className="w-4 h-4 accent-indigo-500 rounded cursor-pointer"
                  />
                </label>
              </div>
            </section>
          )}

          {/* Local Vault */}
          <section className="space-y-2.5 border-t border-slate-800 pt-5">
            <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-amber-400" />
              {t.vaultSection}
            </h3>
            <div className="flex items-center gap-2.5">
              <code className="flex-1 bg-slate-950 border border-slate-800 rounded-md px-3.5 py-2.5 text-sm text-slate-300 truncate">
                {bridgeInfo?.vaultDir ?? t.loading}
              </code>
              <button
                onClick={() => void onPickVaultDir()}
                className="px-3.5 py-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-white shrink-0"
              >
                {t.changeFolder}
              </button>
            </div>
          </section>

          {/* Local Browser Extension Bridge */}
          <section className="space-y-2.5 border-t border-slate-800 pt-5">
            <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-sky-400" />
              {t.bridgeSection}
            </h3>
            <p className="text-sm text-slate-400">
              {t.bridgeDesc}{' '}
              <code className="text-sky-300">http://127.0.0.1:{bridgeInfo?.port ?? 41923}</code>.
            </p>
            <div className="flex items-center gap-2.5">
              <code className="flex-1 bg-slate-950 border border-slate-800 rounded-md px-3.5 py-2.5 text-sm text-emerald-300 truncate">
                {bridgeInfo?.token ?? '---'}
              </code>
              <button
                onClick={() => void copyToken()}
                className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-white shrink-0"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                {copied ? t.copied : t.copyToken}
              </button>
            </div>
          </section>

          {/* Dropbox Encrypted Sync */}
          <section className="space-y-3 border-t border-slate-800 pt-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Cloud className="w-4 h-4 text-indigo-400" />
                {t.syncSection}
              </h3>
              {sync.hasBuiltInAppKey && (
                <button
                  type="button"
                  onClick={() => setShowAdvancedKey((v) => !v)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  {t.customAppKeyToggle}
                </button>
              )}
            </div>
            <p className="text-sm text-slate-400">{t.dropboxHint}</p>

            {showAdvancedKey && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-sm text-slate-300">{t.dropboxAppKeyLabel}</label>
                  <a
                    href="https://www.dropbox.com/developers/apps/create"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300"
                  >
                    Dropbox Console <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
                <input
                  type="text"
                  value={sync.customAppKey}
                  onChange={(e) => sync.onCustomAppKeyChange(e.target.value)}
                  placeholder="xxxxxxxxxxxxxxx"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded-md px-3.5 py-2.5 text-sm text-slate-200 outline-none"
                />
              </div>
            )}

            {!sync.isAuthorized ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    disabled={!sync.effectiveAppKey || sync.syncBusy || scanningQr}
                    onClick={() => {
                      setFeedback(null);
                      void sync.onBeginDropboxAuth();
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm font-medium text-white"
                  >
                    <ExternalLink className="w-4 h-4" />
                    {t.connectDropboxBtn}
                  </button>
                  <button
                    type="button"
                    disabled={sync.syncBusy || scanningQr}
                    onClick={() => qrFileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium text-white"
                  >
                    <Camera className="w-4 h-4" />
                    {scanningQr ? t.scanningQr : t.scanQrBtn}
                  </button>
                  <input
                    ref={qrFileInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => void handleQrFileSelected(e)}
                    className="hidden"
                  />
                  {sync.isAwaitingCode && sync.pendingAuthUrl && (
                    <button
                      type="button"
                      onClick={() => void copyAuthUrl()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-slate-200"
                    >
                      {copiedAuthUrl ? (
                        <Check className="w-4 h-4 text-emerald-400" />
                      ) : (
                        <Copy className="w-4 h-4" />
                      )}
                      {copiedAuthUrl ? t.copied : t.copyAuthUrlBtn}
                    </button>
                  )}
                </div>

                {sync.isAwaitingCode && (
                  <form
                    onSubmit={handleCompleteCode}
                    className="p-3.5 rounded-lg bg-slate-950 border border-indigo-500/40 space-y-2.5"
                  >
                    <p className="text-sm text-indigo-200">{t.pasteCodePrompt}</p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        required
                        value={authCode}
                        onChange={(e) => setAuthCode(e.target.value)}
                        placeholder={t.pasteCodePlaceholder}
                        className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3.5 py-2 text-sm text-white outline-none"
                      />
                      <button
                        type="submit"
                        disabled={sync.syncBusy || !authCode.trim()}
                        className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-medium text-white"
                      >
                        {t.confirmCodeBtn}
                      </button>
                    </div>
                  </form>
                )}

                <div>
                  <button
                    type="button"
                    onClick={() => setShowImportPair((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-sm text-sky-400 hover:text-sky-300"
                  >
                    <Smartphone className="w-4 h-4" />
                    {t.importPairToggle}
                  </button>
                  {showImportPair && (
                    <form
                      onSubmit={handleImportPairingToken}
                      className="mt-2.5 p-3.5 rounded-lg bg-slate-950 border border-sky-500/30 space-y-2.5"
                    >
                      <div className="flex gap-2">
                        <input
                          type="text"
                          required
                          value={pairTokenInput}
                          onChange={(e) => setPairTokenInput(e.target.value)}
                          placeholder={t.importPairPlaceholder}
                          className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3.5 py-2 text-sm text-white outline-none"
                        />
                        <button
                          type="submit"
                          disabled={sync.syncBusy || !pairTokenInput.trim()}
                          className="px-4 py-2 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium text-white shrink-0"
                        >
                          {t.importPairBtn}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="inline-flex items-center gap-1.5 text-sm text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-3 py-1.5 rounded-full">
                    <ShieldCheck className="w-4 h-4" /> {t.dropboxConnected}
                  </span>
                  {sync.isUnlocked && (
                    <button
                      disabled={sync.syncBusy}
                      onClick={() => void sync.onSyncNow()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-sm text-white"
                    >
                      <RefreshCw className={`w-4 h-4 ${sync.syncBusy ? 'animate-spin' : ''}`} />
                      {t.syncNow}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void togglePairingQr()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-sky-300"
                  >
                    <QrCode className="w-4 h-4" />
                    {showQrCode ? t.hideQrBtn : t.showQrBtn}
                  </button>
                  <button
                    onClick={() => {
                      setShowQrCode(false);
                      setQrDataUrl(null);
                      sync.onDisconnect();
                    }}
                    className="px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-slate-300"
                  >
                    {t.disconnect}
                  </button>
                </div>

                {showQrCode && qrDataUrl && (
                  <div className="p-4 rounded-lg bg-slate-950 border border-sky-500/40 flex flex-col sm:flex-row items-center gap-4">
                    <img
                      src={qrDataUrl}
                      alt="NoteCatcher Pairing QR"
                      className="w-56 h-56 rounded-lg bg-white p-2 shrink-0 shadow-lg"
                    />
                    <div className="space-y-3 text-center sm:text-left">
                      <p className="text-sm text-slate-200 leading-relaxed">{t.qrPairHint}</p>
                      <button
                        type="button"
                        onClick={() => void copyPairingToken()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-slate-200"
                      >
                        {copiedPairToken ? (
                          <Check className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                        {copiedPairToken ? t.copied : t.copyPairTokenBtn}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {sync.isAuthorized && !sync.isUnlocked && (
              <form onSubmit={handleUnlock} className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-300">
                  <Lock className="w-4 h-4" />
                  {t.unlockPrompt}
                </div>
                <div className="flex gap-2">
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={masterPass}
                    onChange={(e) => setMasterPass(e.target.value)}
                    placeholder={t.masterPassPlaceholder}
                    className="flex-1 bg-slate-900 border border-slate-700 rounded-md px-3.5 py-2 text-sm text-white outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sync.syncBusy}
                    className="px-4 py-2 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-sm font-medium text-white"
                  >
                    {t.unlockOrCreate}
                  </button>
                </div>
              </form>
            )}

            {sync.isAuthorized && sync.isUnlocked && (
              <form onSubmit={handleRotate} className="p-3.5 rounded-lg bg-slate-950 border border-slate-800 space-y-2.5">
                <div className="text-sm font-medium text-slate-200">{t.changePassTitle}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <input
                    type="password"
                    required
                    value={oldPass}
                    onChange={(e) => setOldPass(e.target.value)}
                    placeholder={t.currentPassPlaceholder}
                    className="bg-slate-900 border border-slate-700 rounded-md px-3.5 py-2 text-sm text-white outline-none"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder={t.newPassPlaceholder}
                    className="bg-slate-900 border border-slate-700 rounded-md px-3.5 py-2 text-sm text-white outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={sync.syncBusy}
                  className="px-3.5 py-2 rounded-md bg-slate-800 hover:bg-slate-700 text-sm text-white"
                >
                  {t.updatePass}
                </button>
              </form>
            )}

            <div className="text-sm text-slate-400 flex items-center justify-between">
              <span>{fmt(t.statusLabel, { status: sync.syncStatus })}</span>
              {sync.lastSyncedAt && (
                <span>
                  {fmt(t.lastSyncLabel, {
                    time: new Date(sync.lastSyncedAt).toLocaleTimeString(intlTag),
                  })}
                </span>
              )}
            </div>
            {feedback && (
              <div className="text-sm text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 rounded-md px-3.5 py-2.5">
                {feedback}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
