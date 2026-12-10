import { useState } from 'react';
import { Check, Cloud, Copy, ExternalLink, Lock, User, X } from 'lucide-react';
import { firebaseProjectId } from '../lib/firebase';

interface AuthHelpModalProps {
  isOpen: boolean;
  reason: 'connect' | 'unauthorized-domain';
  currentHost: string;
  isSigningIn: boolean;
  onSignInGoogle: () => void;
  onCustomAuthenticated: (token: string, username: string) => void;
  onClose: () => void;
}

export function AuthHelpModal({
  isOpen,
  reason,
  currentHost,
  isSigningIn,
  onSignInGoogle,
  onCustomAuthenticated,
  onClose,
}: AuthHelpModalProps) {
  const [copiedHost, setCopiedHost] = useState(false);
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [customLoading, setCustomLoading] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  if (!isOpen) return null;

  const firebaseAuthSettingsUrl = `https://console.firebase.google.com/project/${firebaseProjectId}/authentication/settings`;

  const handleCopyHost = async () => {
    try {
      await navigator.clipboard.writeText(currentHost);
      setCopiedHost(true);
      setTimeout(() => setCopiedHost(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  };

  const handleCustomLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setCustomLoading(true);
    setCustomError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      const data = (await res.json()) as { token?: string; username?: string; error?: string };
      if (!res.ok || !data.token) {
        setCustomError(data.error || 'Usuário ou senha inválidos.');
        return;
      }
      onCustomAuthenticated(data.token, data.username || username.trim());
      onClose();
    } catch {
      setCustomError('Falha ao conectar com o servidor.');
    } finally {
      setCustomLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-xl max-w-md w-full p-6 border border-slate-200 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Cloud className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">
              {reason === 'unauthorized-domain'
                ? 'Liberar domínio da Vercel no Firebase'
                : 'Sincronizar com o Firebase'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {reason === 'unauthorized-domain' ? (
          <div className="space-y-4">
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              O endereço abaixo ainda não está liberado para login Google neste projeto Firebase.
              Autorize uma única vez para acessar suas provas do AI Studio direto aqui:
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center justify-between gap-2">
              <span className="text-xs font-mono font-bold text-slate-900 truncate">
                {currentHost}
              </span>
              <button
                type="button"
                onClick={handleCopyHost}
                className="px-2.5 py-1.5 rounded-md bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-700 flex items-center gap-1 shrink-0"
              >
                {copiedHost ? (
                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedHost ? 'Copiado' : 'Copiar'}</span>
              </button>
            </div>

            <ol className="text-xs text-slate-600 space-y-1.5 list-decimal pl-4 leading-relaxed">
              <li>Clique no botão abaixo para abrir as configurações do Firebase.</li>
              <li>
                Vá em <strong>Authorized domains</strong> (Domínios autorizados) →{' '}
                <strong>Add domain</strong>.
              </li>
              <li>Cole o endereço copiado acima, salve e clique em tentar novamente.</li>
            </ol>

            <div className="flex flex-col gap-2 pt-1">
              <a
                href={firebaseAuthSettingsUrl}
                target="_blank"
                rel="noreferrer"
                className="w-full py-2.5 px-4 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <span>Abrir Configurações do Firebase</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>

              <button
                type="button"
                disabled={isSigningIn}
                onClick={onSignInGoogle}
                className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
              >
                {isSigningIn ? 'Conectando...' : 'Já adicionei — Tentar Google novamente'}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Entre com sua conta Google para salvar suas provas no Firebase e acessá-las no AI
              Studio, na Vercel e no celular, além de liberar a correção pela câmera.
            </p>

            <button
              type="button"
              disabled={isSigningIn}
              onClick={onSignInGoogle}
              className="w-full py-3 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
            >
              <Cloud className="w-4 h-4" />
              <span>{isSigningIn ? 'Conectando...' : 'Entrar com Google (Sincronizar Firebase)'}</span>
            </button>
          </div>
        )}

        <div className="border-t border-slate-100 pt-3">
          {!showCustomForm ? (
            <button
              type="button"
              onClick={() => setShowCustomForm(true)}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 underline underline-offset-2"
            >
              Usar login local do servidor (sem sincronização Firebase)
            </button>
          ) : (
            <form onSubmit={handleCustomLogin} className="space-y-3 pt-1">
              <p className="text-xs text-slate-500">
                Libera apenas a câmera neste servidor (não sincroniza provas do Firebase).
              </p>
              {customError && <p className="text-xs text-rose-700">{customError}</p>}
              <div className="relative">
                <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Usuário"
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <div className="relative">
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Senha"
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 text-xs outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
              <button
                type="submit"
                disabled={customLoading}
                className="w-full py-2 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
              >
                {customLoading ? 'Validando...' : 'Entrar com usuário e senha'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
