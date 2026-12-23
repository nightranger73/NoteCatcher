import React, { useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  FolderOpen,
  Globe,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { SUPPORTED_LOCALES, type LocaleCode } from '@notecatcher/i18n';
import type { BridgeInfo } from '../lib/vaultStorage.ts';
import { useI18n } from '../lib/i18n.tsx';

export interface SyncUiProps {
  clientId: string;
  onClientIdChange: (val: string) => void;
  isSignedIn: boolean;
  isUnlocked: boolean;
  syncStatus: string;
  lastSyncedAt: string | null;
  syncBusy: boolean;
  onSignInGoogle: () => Promise<void>;
  onSignOutGoogle: () => void;
  onUnlockOrCreateVault: (password: string) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onSyncNow: () => Promise<void>;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  bridgeInfo: BridgeInfo | null;
  onPickVaultDir: () => Promise<void>;
  sync: SyncUiProps;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  bridgeInfo,
  onPickVaultDir,
  sync,
}) => {
  const { locale, setLocale, catalog, intlTag, fmt } = useI18n();
  const t = catalog.settings;
  const [copied, setCopied] = useState(false);
  const [masterPass, setMasterPass] = useState('');
  const [oldPass, setOldPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!open) return null;

  const copyToken = async () => {
    if (!bridgeInfo) return;
    await navigator.clipboard.writeText(bridgeInfo.token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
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
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800">
          <h2 className="text-base font-semibold text-white">{t.title}</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-800 text-slate-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-6 text-sm">
          {/* Language */}
          <section className="space-y-2">
            <h3 className="font-semibold text-slate-200 flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-400" />
              {t.language}
            </h3>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <select
                value={locale}
                onChange={(e) => setLocale(e.target.value as LocaleCode)}
                className="bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded px-3 py-2 text-xs text-slate-200 outline-none sm:w-64"
              >
                {SUPPORTED_LOCALES.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.nativeName} ({item.englishName})
                  </option>
                ))}
              </select>
              <span className="text-xs text-slate-500">{t.languageHint}</span>
            </div>
          </section>

          {/* Local Vault */}
          <section className="space-y-2 border-t border-slate-800 pt-5">
            <h3 className="font-semibold text-slate-200 flex items-center gap-2">
              <FolderOpen className="w-4 h-4 text-amber-400" />
              {t.vaultSection}
            </h3>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-slate-950 border border-slate-800 rounded px-3 py-2 text-xs text-slate-300 truncate">
                {bridgeInfo?.vaultDir ?? t.loading}
              </code>
              <button
                onClick={() => void onPickVaultDir()}
                className="px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white shrink-0"
              >
                {t.changeFolder}
              </button>
            </div>
          </section>

          {/* Local Browser Extension Bridge */}
          <section className="space-y-2 border-t border-slate-800 pt-5">
            <h3 className="font-semibold text-slate-200 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-sky-400" />
              {t.bridgeSection}
            </h3>
            <p className="text-xs text-slate-400">
              {t.bridgeDesc}{' '}
              <code className="text-sky-300">http://127.0.0.1:{bridgeInfo?.port ?? 41923}</code>.
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 bg-slate-950 border border-slate-800 rounded px-3 py-2 text-xs text-emerald-300 truncate">
                {bridgeInfo?.token ?? '---'}
              </code>
              <button
                onClick={() => void copyToken()}
                className="flex items-center gap-1.5 px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? t.copied : t.copyToken}
              </button>
            </div>
          </section>

          {/* Google Drive E2EE Sync */}
          <section className="space-y-3 border-t border-slate-800 pt-5">
            <h3 className="font-semibold text-slate-200 flex items-center gap-2">
              <Cloud className="w-4 h-4 text-indigo-400" />
              {t.gdriveSection}
            </h3>

            <div className="space-y-1.5">
              <label className="text-xs text-slate-400">{t.clientIdLabel}</label>
              <input
                type="text"
                value={sync.clientId}
                onChange={(e) => sync.onClientIdChange(e.target.value)}
                placeholder="1234567890-xxxx.apps.googleusercontent.com"
                className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 rounded px-3 py-2 text-xs text-slate-200 outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!sync.isSignedIn ? (
                <button
                  disabled={!sync.clientId.trim() || sync.syncBusy}
                  onClick={() => void sync.onSignInGoogle()}
                  className="px-3.5 py-2 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-medium text-white"
                >
                  {t.signInGoogle}
                </button>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1 rounded-full">
                    <ShieldCheck className="w-3.5 h-3.5" /> {t.connected}
                  </span>
                  <button
                    disabled={!sync.isUnlocked || sync.syncBusy}
                    onClick={() => void sync.onSyncNow()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs text-white"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${sync.syncBusy ? 'animate-spin' : ''}`} />
                    {t.syncNow}
                  </button>
                  <button
                    onClick={sync.onSignOutGoogle}
                    className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-slate-300"
                  >
                    {t.disconnect}
                  </button>
                </>
              )}
            </div>

            {sync.isSignedIn && !sync.isUnlocked && (
              <form onSubmit={handleUnlock} className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-amber-300">
                  <Lock className="w-3.5 h-3.5" />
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
                    className="flex-1 bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white outline-none"
                  />
                  <button
                    type="submit"
                    disabled={sync.syncBusy}
                    className="px-3.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
                  >
                    {t.unlockOrCreate}
                  </button>
                </div>
              </form>
            )}

            {sync.isSignedIn && sync.isUnlocked && (
              <form onSubmit={handleRotate} className="p-3 rounded-lg bg-slate-950 border border-slate-800 space-y-2">
                <div className="text-xs font-medium text-slate-300">{t.changePassTitle}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="password"
                    required
                    value={oldPass}
                    onChange={(e) => setOldPass(e.target.value)}
                    placeholder={t.currentPassPlaceholder}
                    className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white outline-none"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPass}
                    onChange={(e) => setNewPass(e.target.value)}
                    placeholder={t.newPassPlaceholder}
                    className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs text-white outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={sync.syncBusy}
                  className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs text-white"
                >
                  {t.updatePass}
                </button>
              </form>
            )}

            <div className="text-xs text-slate-400 flex items-center justify-between">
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
              <div className="text-xs text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 rounded px-3 py-2">
                {feedback}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
