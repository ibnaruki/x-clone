import { useState, type FormEvent } from 'react';
import { supabase } from './lib/supabase';
import { useAuth } from './lib/useAuth';
import { ChatPage } from './ChatPage';

export function App() {
  const { session, loading } = useAuth();
  if (loading) return <div className="center">読み込み中…</div>;
  return session ? <ChatPage userId={session.user.id} /> : <AuthPage />;
}

function AuthPage() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res =
      mode === 'signin'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    setBusy(false);
    if (res.error) setMsg(res.error.message);
    else if (mode === 'signup' && !res.data.session) setMsg('確認メールを送信しました。リンクから認証してください。');
  };

  return (
    <div className="center">
      <form className="card" onSubmit={submit}>
        <h1>AI英会話</h1>
        <p className="muted">24時間いつでも、AI相手に話して練習。間違いはその場で添削。</p>
        <input type="email" placeholder="メールアドレス" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input type="password" placeholder="パスワード（6文字以上）" minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} required />
        {msg && <div className="notice">{msg}</div>}
        <button className="primary" disabled={busy}>{busy ? '処理中…' : mode === 'signin' ? 'ログイン' : '無料で始める'}</button>
        <button type="button" className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
          {mode === 'signin' ? 'アカウント作成はこちら' : 'ログインはこちら'}
        </button>
      </form>
    </div>
  );
}
