import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type { UserProfile } from '../../types';

export function LoginPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [demoEnabled, setDemoEnabled] = useState(false);

  useEffect(() => {
    apiFetch<{ demoAccountsEnabled?: boolean }>('/health')
      .then((res) => {
        setDemoEnabled(Boolean(res.demoAccountsEnabled));
      })
      .catch(() => {
        setDemoEnabled(false);
      });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      loginWithToken(res.token, res.user);
      if (res.user.role === 'shopkeeper') navigate('/shopkeeper');
      else if (res.user.role === 'admin') navigate('/admin');
      else navigate('/student');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  const quickFill = (demoEmail: string) => {
    setEmail(demoEmail);
    setPassword('Password123!');
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 440, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 12,
              background: '#2563eb',
              color: '#fff',
              display: 'inline-grid',
              placeItems: 'center',
              marginBottom: 10,
            }}
          >
            <Printer size={24} />
          </div>
          <h1 style={{ margin: 0, fontSize: '1.45rem' }}>HITAM Smart Campus Print</h1>
          <p style={{ margin: '6px 0 0', color: '#475569', fontSize: '0.92rem' }}>
            Upload documents anywhere, review prices upfront (₹3/page, ₹40/binding), pay after shop approval, and collect without queues.
          </p>
        </div>

        <form className="card card-pad" onSubmit={handleLogin} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {error && <div className="alert alert-danger">{error}</div>}

          <div>
            <label className="label" htmlFor="login-email">
              Email Address
            </label>
            <input
              id="login-email"
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@hitam.org"
            />
          </div>

          <div>
            <label className="label" htmlFor="login-password">
              Password
            </label>
            <input
              id="login-password"
              className="input"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
            />
          </div>

          <button className="btn btn-primary" type="submit" disabled={submitting} style={{ width: '100%' }}>
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>

          <div style={{ textAlign: 'center', fontSize: '0.88rem', color: '#475569' }}>
            New student at HITAM?{' '}
            <Link to="/register" style={{ color: '#2563eb', fontWeight: 600 }}>
              Create Student Account
            </Link>
          </div>
        </form>

        {demoEnabled && (
          <div className="card card-pad" style={{ fontSize: '0.82rem', background: '#f8fafc' }}>
            <div style={{ fontWeight: 600, marginBottom: 8, color: '#334155' }}>
              Development Quick Fill (Disabled Automatically in Production):
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => quickFill('student@hitam.org')}>
                Student (Aarav)
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => quickFill('student2@hitam.org')}>
                Student 2 (Sneha)
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => quickFill('shop@hitam.org')}>
                Shopkeeper Counter
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => quickFill('admin@hitam.org')}>
                Platform Admin
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
