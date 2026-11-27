import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import { apiFetch, formatRupees } from '../../api/client';
import { StatusBadge } from '../../components/StatusBadge';
import type { OrderStatus } from '../../types';

type AdminTab = 'overview' | 'shops' | 'users' | 'orders' | 'complaints' | 'settings' | 'audit';

export function AdminDashboard() {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<Record<string, unknown> | null>(null);
  const [users, setUsers] = useState<Array<Record<string, unknown>>>([]);
  const [shopsData, setShopsData] = useState<{
    shops: Array<Record<string, unknown>>;
    campuses: Array<Record<string, unknown>>;
  }>({ shops: [], campuses: [] });
  const [orders, setOrders] = useState<Array<Record<string, unknown>>>([]);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [complaints, setComplaints] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [settingsForm, setSettingsForm] = useState({
    maxFileSizeMb: 25,
    maxFilesPerOrder: 20,
    defaultRetentionDays: 14,
    paymentExpiryHours: 24,
    allowSelfRegistration: true,
  });

  const [newShopForm, setNewShopForm] = useState({ campusId: 1, name: '', locationText: '' });
  const [newSkForm, setNewSkForm] = useState({
    shopId: 1,
    email: '',
    password: '',
    fullName: '',
    staffRole: 'staff',
  });
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [ov, us, sh, ord, pmt, cmp, cfg, aud] = await Promise.all([
        apiFetch<Record<string, unknown>>('/admin/overview'),
        apiFetch<{ users: Array<Record<string, unknown>> }>('/admin/users'),
        apiFetch<{ shops: Array<Record<string, unknown>>; campuses: Array<Record<string, unknown>> }>('/admin/shops'),
        apiFetch<{ orders: Array<Record<string, unknown>> }>('/admin/orders'),
        apiFetch<{ payments: Array<Record<string, unknown>> }>('/admin/payments'),
        apiFetch<{ complaints: Array<Record<string, unknown>> }>('/admin/complaints'),
        apiFetch<{ settings: Record<string, unknown> }>('/admin/settings'),
        apiFetch<{ logs: Array<Record<string, unknown>> }>('/admin/audit-logs'),
      ]);
      setOverview(ov);
      setUsers(us.users);
      setShopsData(sh);
      setOrders(ord.orders);
      setPayments(pmt.payments);
      setComplaints(cmp.complaints);
      setAuditLogs(aud.logs);

      if (cfg.settings) {
        setSettingsForm({
          maxFileSizeMb: Number(cfg.settings.max_file_size_mb),
          maxFilesPerOrder: Number(cfg.settings.max_files_per_order),
          defaultRetentionDays: Number(cfg.settings.default_retention_days),
          paymentExpiryHours: Number(cfg.settings.payment_expiry_hours),
          allowSelfRegistration: Number(cfg.settings.allow_self_registration) === 1,
        });
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load admin console');
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleToggleUser = async (userId: number, currentActive: number) => {
    try {
      await apiFetch(`/admin/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: currentActive !== 1, reason: 'Admin status toggle' }),
      });
      setFeedback('User account status updated.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
    }
  };

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/admin/shops', { method: 'POST', body: JSON.stringify(newShopForm) });
      setNewShopForm({ campusId: 1, name: '', locationText: '' });
      setFeedback('Shop created.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Shop creation failed');
    }
  };

  const handleCreateShopkeeper = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/admin/shopkeepers', { method: 'POST', body: JSON.stringify(newSkForm) });
      setNewSkForm({ shopId: 1, email: '', password: '', fullName: '', staffRole: 'staff' });
      setFeedback('Shopkeeper staff account created.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create shopkeeper');
    }
  };

  const handleResolveComplaint = async (id: number) => {
    const note = window.prompt('Enter resolution note:');
    if (!note || note.trim().length < 3) return;
    try {
      await apiFetch(`/admin/complaints/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'resolved', resolutionNote: note.trim() }),
      });
      setFeedback(`Complaint #${id} resolved.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Resolution failed');
    }
  };

  const handleProcessRefund = async (orderId: number) => {
    const reason = window.prompt('Admin refund reason:');
    if (!reason || reason.trim().length < 3) return;
    try {
      await apiFetch(`/payments/orders/${orderId}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setFeedback(`Refund issued for order #${orderId}.`);
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Refund failed');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/admin/settings', { method: 'PUT', body: JSON.stringify(settingsForm) });
      setFeedback('Platform settings saved.');
      await loadAll();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save settings');
    }
  };

  const revenue = overview?.revenue as { total_paid_paise?: number; paid_count?: number } | undefined;
  const openComplaints = overview?.openComplaints as { count?: number } | undefined;
  const failedPayments = overview?.failedPayments as { count?: number } | undefined;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card card-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.2rem' }}>Platform Administration & Governance</h1>
          <div style={{ fontSize: '0.83rem', color: '#475569' }}>
            Manage campuses, shops, users, payments, disputes, and audit trails. Private student files stay locked unless tied to an open complaint.
          </div>
        </div>
        <button className="btn btn-secondary btn-sm" onClick={() => void loadAll()}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {feedback && <div className="alert alert-success">{feedback}</div>}

      <div className="tabs">
        {(['overview', 'shops', 'users', 'orders', 'complaints', 'settings', 'audit'] as AdminTab[]).map((t) => (
          <button key={t} className={`tab-btn ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="grid-4">
          <div className="card card-pad">
            <div className="label">Total Registered Users</div>
            <div className="mono" style={{ fontSize: '1.6rem', fontWeight: 700 }}>{users.length}</div>
          </div>
          <div className="card card-pad">
            <div className="label">Verified Payments</div>
            <div className="mono" style={{ fontSize: '1.6rem', fontWeight: 700 }}>
              {formatRupees(revenue?.total_paid_paise ?? 0)}
            </div>
            <div style={{ fontSize: '0.78rem', color: '#64748b' }}>{revenue?.paid_count ?? 0} paid orders</div>
          </div>
          <div className="card card-pad">
            <div className="label">Failed / Pending Refunds</div>
            <div className="mono" style={{ fontSize: '1.6rem', fontWeight: 700 }}>{failedPayments?.count ?? 0}</div>
          </div>
          <div className="card card-pad">
            <div className="label">Open Complaints</div>
            <div className="mono" style={{ fontSize: '1.6rem', fontWeight: 700 }}>{openComplaints?.count ?? 0}</div>
          </div>
        </div>
      )}

      {tab === 'shops' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card card-pad">
            <h3 style={{ margin: '0 0 10px' }}>Shops</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Shop Name</th>
                    <th>Campus</th>
                    <th>Status</th>
                    <th>Staff</th>
                    <th>Total Orders</th>
                  </tr>
                </thead>
                <tbody>
                  {shopsData.shops.map((s) => (
                    <tr key={String(s.id)}>
                      <td><strong>{String(s.name)}</strong><div style={{ fontSize: '0.78rem', color: '#64748b' }}>{String(s.location_text)}</div></td>
                      <td>{String(s.campus_code)}</td>
                      <td>{String(s.operational_status)}</td>
                      <td>{String(s.staff_count)}</td>
                      <td className="mono">{String(s.total_orders)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid-2">
            <form className="card card-pad" onSubmit={handleCreateShop} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Add New Shop</h3>
              <input
                className="input"
                required
                placeholder="Shop Name"
                value={newShopForm.name}
                onChange={(e) => setNewShopForm({ ...newShopForm, name: e.target.value })}
              />
              <input
                className="input"
                required
                placeholder="Campus Location"
                value={newShopForm.locationText}
                onChange={(e) => setNewShopForm({ ...newShopForm, locationText: e.target.value })}
              />
              <button type="submit" className="btn btn-primary btn-sm">Create Shop</button>
            </form>

            <form className="card card-pad" onSubmit={handleCreateShopkeeper} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Add Shopkeeper / Counter Staff</h3>
              <select
                className="select"
                value={newSkForm.shopId}
                onChange={(e) => setNewSkForm({ ...newSkForm, shopId: Number(e.target.value) })}
              >
                {shopsData.shops.map((s) => (
                  <option key={String(s.id)} value={Number(s.id)}>
                    {String(s.name)}
                  </option>
                ))}
              </select>
              <input
                className="input"
                required
                placeholder="Full Name"
                value={newSkForm.fullName}
                onChange={(e) => setNewSkForm({ ...newSkForm, fullName: e.target.value })}
              />
              <input
                className="input"
                type="email"
                required
                placeholder="Staff Email"
                value={newSkForm.email}
                onChange={(e) => setNewSkForm({ ...newSkForm, email: e.target.value })}
              />
              <input
                className="input"
                type="password"
                required
                minLength={8}
                placeholder="Temporary Password (8+ chars)"
                value={newSkForm.password}
                onChange={(e) => setNewSkForm({ ...newSkForm, password: e.target.value })}
              />
              <button type="submit" className="btn btn-primary btn-sm">Add Shopkeeper</button>
            </form>
          </div>
        </div>
      )}

      {tab === 'users' && (
        <div className="card card-pad">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name / Email</th>
                  <th>Role</th>
                  <th>Roll / Shop</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={String(u.id)}>
                    <td>
                      <strong>{String(u.student_name ?? u.shopkeeper_name ?? u.email)}</strong>
                      <div style={{ fontSize: '0.78rem', color: '#64748b' }}>{String(u.email)}</div>
                    </td>
                    <td className="mono">{String(u.role)}</td>
                    <td className="mono">{String(u.roll_number ?? (u.shop_id ? `Shop #${u.shop_id}` : '—'))}</td>
                    <td>{Number(u.is_active) === 1 ? <span className="badge badge-green">Active</span> : <span className="badge badge-rose">Suspended</span>}</td>
                    <td>
                      {String(u.role) !== 'admin' && (
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => void handleToggleUser(Number(u.id), Number(u.is_active))}
                        >
                          {Number(u.is_active) === 1 ? 'Suspend' : 'Reactivate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'orders' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card card-pad">
            <h3 style={{ margin: '0 0 10px' }}>Recent Orders</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order #</th>
                    <th>Student</th>
                    <th>Status</th>
                    <th>Total</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={String(o.id)}>
                      <td className="mono"><strong>{String(o.order_number)}</strong></td>
                      <td>{String(o.student_name)} ({String(o.roll_number)})</td>
                      <td><StatusBadge status={String(o.status) as OrderStatus} /></td>
                      <td className="mono">{formatRupees(Number(o.final_total_paise ?? o.estimated_total_paise))}</td>
                      <td>
                        {['paid_queued', 'printing', 'refund_pending'].includes(String(o.status)) && (
                          <button className="btn btn-danger btn-sm" onClick={() => void handleProcessRefund(Number(o.id))}>
                            Issue Refund
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card card-pad">
            <h3 style={{ margin: '0 0 10px' }}>Payment Transactions</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order #</th>
                    <th>Gateway Order</th>
                    <th>Amount</th>
                    <th>Status</th>
                    <th>Sig / Hook</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.map((p) => (
                    <tr key={String(p.id)}>
                      <td className="mono">{String(p.order_number)}</td>
                      <td className="mono">{String(p.gateway_order_id)}</td>
                      <td className="mono">{formatRupees(Number(p.amount_paise))}</td>
                      <td>{String(p.status)}</td>
                      <td>{Number(p.signature_verified) === 1 ? 'Sig ' : ''}{Number(p.webhook_verified) === 1 ? 'Hook' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'complaints' && (
        <div className="card card-pad">
          {complaints.length === 0 ? (
            <div style={{ padding: 20, color: '#64748b', textAlign: 'center' }}>No complaints reported.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {complaints.map((c) => (
                <div key={String(c.id)} style={{ border: '1px solid #e2e8f0', borderRadius: 8, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div>
                      <strong>#{String(c.id)} {String(c.subject)}</strong> ({String(c.order_number)})
                      <div style={{ fontSize: '0.82rem', color: '#475569' }}>By: {String(c.raised_by_email)}</div>
                      <p style={{ margin: '6px 0' }}>{String(c.description)}</p>
                      {c.admin_resolution_note ? (
                        <div className="alert alert-success" style={{ padding: 8 }}>
                          Resolution: {String(c.admin_resolution_note)}
                        </div>
                      ) : null}
                    </div>
                    {String(c.status) !== 'resolved' && (
                      <button className="btn btn-primary btn-sm" onClick={() => void handleResolveComplaint(Number(c.id))}>
                        Resolve
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'settings' && (
        <form className="card card-pad" onSubmit={handleSaveSettings} style={{ maxWidth: 560, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Global Platform Limits</h3>
          <div className="grid-2">
            <div>
              <label className="label">Max File Size (MB)</label>
              <input
                type="number"
                className="input"
                value={settingsForm.maxFileSizeMb}
                onChange={(e) => setSettingsForm({ ...settingsForm, maxFileSizeMb: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="label">Max Files per Order</label>
              <input
                type="number"
                className="input"
                value={settingsForm.maxFilesPerOrder}
                onChange={(e) => setSettingsForm({ ...settingsForm, maxFilesPerOrder: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="label">Private File Retention (Days)</label>
              <input
                type="number"
                className="input"
                value={settingsForm.defaultRetentionDays}
                onChange={(e) => setSettingsForm({ ...settingsForm, defaultRetentionDays: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="label">Unpaid Order Expiry (Hours)</label>
              <input
                type="number"
                className="input"
                value={settingsForm.paymentExpiryHours}
                onChange={(e) => setSettingsForm({ ...settingsForm, paymentExpiryHours: Number(e.target.value) })}
              />
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.9rem' }}>
            <input
              type="checkbox"
              checked={settingsForm.allowSelfRegistration}
              onChange={(e) => setSettingsForm({ ...settingsForm, allowSelfRegistration: e.target.checked })}
            />
            Allow new student self-registration
          </label>
          <button type="submit" className="btn btn-primary btn-sm" style={{ width: 'fit-content' }}>
            Save Platform Settings
          </button>
        </form>
      )}

      {tab === 'audit' && (
        <div className="card card-pad">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={String(log.id)}>
                    <td className="mono" style={{ fontSize: '0.78rem' }}>
                      {new Date(String(log.created_at) + 'Z').toLocaleString()}
                    </td>
                    <td>{String(log.actor_email ?? log.actor_role)}</td>
                    <td className="mono">
                      <ShieldAlert size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                      {String(log.action)}
                    </td>
                    <td className="mono">{String(log.target_type)}#{String(log.target_id)}</td>
                    <td>{log.reason ? String(log.reason) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
