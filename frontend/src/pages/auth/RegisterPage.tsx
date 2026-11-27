import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Printer } from 'lucide-react';
import { apiFetch } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import type { UserProfile } from '../../types';

export function RegisterPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [campuses, setCampuses] = useState<Array<{ id: number; code: string; name: string }>>([]);
  const [form, setForm] = useState({
    fullName: '',
    rollNumber: '',
    email: '',
    phone: '',
    department: 'CSE',
    yearOfStudy: '3rd Year',
    campusId: 1,
    password: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<{ campuses: Array<{ id: number; code: string; name: string }> }>('/auth/campuses')
      .then((res) => {
        setCampuses(res.campuses);
        if (res.campuses[0]) setForm((f) => ({ ...f, campusId: res.campuses[0].id }));
      })
      .catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ token: string; user: UserProfile }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify(form),
      });
      loginWithToken(res.token, res.user);
      navigate('/student');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 500, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: 10,
              background: '#2563eb',
              color: '#fff',
              display: 'inline-grid',
              placeItems: 'center',
              marginBottom: 8,
            }}
          >
            <Printer size={22} />
          </div>
          <h1 style={{ margin: 0, fontSize: '1.35rem' }}>Student Registration</h1>
          <p style={{ margin: '4px 0 0', color: '#475569', fontSize: '0.88rem' }}>
            Register once with your name and roll number for fast counter pickup.
          </p>
        </div>

        <form className="card card-pad" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {error && <div className="alert alert-danger">{error}</div>}

          {campuses.length > 1 && (
            <div>
              <label className="label">Campus</label>
              <select
                className="select"
                value={form.campusId}
                onChange={(e) => setForm({ ...form, campusId: Number(e.target.value) })}
              >
                {campuses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid-2">
            <div>
              <label className="label">Full Name</label>
              <input
                className="input"
                required
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                placeholder="e.g. Aarav Reddy"
              />
            </div>
            <div>
              <label className="label">Roll Number</label>
              <input
                className="input mono"
                required
                value={form.rollNumber}
                onChange={(e) => setForm({ ...form, rollNumber: e.target.value.toUpperCase() })}
                placeholder="e.g. 23E51A0501"
              />
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="label">Email Address</label>
              <input
                className="input"
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="student@hitam.org"
              />
            </div>
            <div>
              <label className="label">Phone (Optional)</label>
              <input
                className="input"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="10-digit number"
              />
            </div>
          </div>

          <div className="grid-2">
            <div>
              <label className="label">Department</label>
              <input
                className="input"
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Year of Study</label>
              <select
                className="select"
                value={form.yearOfStudy}
                onChange={(e) => setForm({ ...form, yearOfStudy: e.target.value })}
              >
                <option>1st Year</option>
                <option>2nd Year</option>
                <option>3rd Year</option>
                <option>4th Year</option>
                <option>MBA / M.Tech</option>
              </select>
            </div>
          </div>

          <div>
            <label className="label">Password (minimum 8 characters)</label>
            <input
              className="input"
              type="password"
              required
              minLength={8}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </div>

          <button className="btn btn-primary" type="submit" disabled={submitting}>
            {submitting ? 'Creating Account...' : 'Register & Continue'}
          </button>

          <div style={{ textAlign: 'center', fontSize: '0.86rem', color: '#475569' }}>
            Already registered?{' '}
            <Link to="/login" style={{ color: '#2563eb', fontWeight: 600 }}>
              Sign In
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
