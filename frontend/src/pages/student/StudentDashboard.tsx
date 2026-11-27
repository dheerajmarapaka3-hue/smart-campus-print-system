import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, CheckCircle, Clock, CreditCard, Megaphone, Plus, RefreshCw, User } from 'lucide-react';
import { apiFetch, formatRupees } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { ShopStatusBadge, StatusBadge } from '../../components/StatusBadge';
import type { Announcement, OrderSummary, Shop } from '../../types';

export function StudentDashboard() {
  const { user, liveVersion, refreshUser } = useAuth();
  const navigate = useNavigate();
  const [shops, setShops] = useState<Shop[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileForm, setProfileForm] = useState({
    fullName: user?.fullName ?? '',
    phone: user?.phone ?? '',
    department: user?.department ?? '',
    yearOfStudy: user?.yearOfStudy ?? '',
  });
  const [profileSaved, setProfileSaved] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      const [shopRes, orderRes] = await Promise.all([
        apiFetch<{ shops: Shop[] }>('/shops'),
        apiFetch<{ orders: OrderSummary[] }>('/orders'),
      ]);
      setShops(shopRes.shops);
      setOrders(orderRes.orders);
      if (shopRes.shops[0]) {
        const catRes = await apiFetch<{ announcements: Announcement[] }>(`/shops/${shopRes.shops[0].id}/catalog`);
        setAnnouncements(catRes.announcements);
      }
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard, liveVersion]);

  const handleCloneReorder = async (orderId: number) => {
    try {
      const cloned = await apiFetch<Record<string, unknown>>(`/orders/${orderId}/clone`, { method: 'POST' });
      navigate('/student/new-order', { state: { clonedDraft: cloned } });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not prepare reorder');
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileSaved(null);
    try {
      await apiFetch('/auth/profile', { method: 'PUT', body: JSON.stringify(profileForm) });
      await refreshUser();
      setProfileSaved('Profile updated');
    } catch (err: unknown) {
      setProfileSaved(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const primaryShop = shops[0];
  const awaitingPaymentOrders = orders.filter((o) => ['awaiting_payment', 'payment_processing'].includes(o.status));
  const readyOrders = orders.filter((o) => o.status === 'ready_for_pickup');
  const activeOrders = orders.filter((o) =>
    ['pending_review', 'awaiting_payment', 'payment_processing', 'paid_queued', 'printing', 'ready_for_pickup', 'refund_pending'].includes(
      o.status
    )
  );
  const pastOrders = orders.filter((o) => ['completed', 'rejected', 'cancelled', 'refunded'].includes(o.status));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {error && <div className="alert alert-danger">{error}</div>}

      {/* Top Shop Status & CTA Card */}
      <div className="card card-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 14 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{primaryShop?.name ?? 'HITAM Campus Xerox Shop'}</h2>
            {primaryShop && <ShopStatusBadge status={primaryShop.operational_status} />}
          </div>
          {primaryShop && (
            <div style={{ fontSize: '0.84rem', color: '#475569' }}>
              {primaryShop.location_text} • Hours: {primaryShop.opening_hours_text} •{' '}
              <strong>
                Queue: {primaryShop.active_queue_orders ?? 0} order(s) / {primaryShop.active_queue_pages ?? 0} pages ahead
              </strong>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-secondary btn-sm" onClick={() => setProfileOpen((v) => !v)}>
            <User size={15} /> Profile
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => void loadDashboard()}>
            <RefreshCw size={15} /> Refresh
          </button>
          <Link
            to="/student/new-order"
            className="btn btn-primary"
            style={
              primaryShop && primaryShop.operational_status === 'paused'
                ? { opacity: 0.7 }
                : undefined
            }
          >
            <Plus size={17} /> New Print Order
          </Link>
        </div>
      </div>

      {/* Announcements */}
      {announcements.map((a) => (
        <div
          key={a.id}
          className={`alert ${a.severity === 'critical' ? 'alert-danger' : a.severity === 'warning' ? 'alert-warning' : 'alert-info'}`}
          style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}
        >
          <Megaphone size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>{a.title}:</strong> {a.message}
          </div>
        </div>
      ))}

      {/* Profile Drawer */}
      {profileOpen && (
        <form className="card card-pad" onSubmit={handleSaveProfile} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Student Profile</h3>
            <span className="mono" style={{ fontSize: '0.85rem', color: '#475569' }}>
              Roll No: {user?.rollNumber}
            </span>
          </div>
          {profileSaved && <div className="alert alert-info">{profileSaved}</div>}
          <div className="grid-4">
            <div>
              <label className="label">Full Name</label>
              <input
                className="input"
                required
                value={profileForm.fullName}
                onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Phone</label>
              <input
                className="input"
                value={profileForm.phone}
                onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Department</label>
              <input
                className="input"
                value={profileForm.department}
                onChange={(e) => setProfileForm({ ...profileForm, department: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Year</label>
              <input
                className="input"
                value={profileForm.yearOfStudy}
                onChange={(e) => setProfileForm({ ...profileForm, yearOfStudy: e.target.value })}
              />
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" className="btn btn-primary btn-sm">
              Save Changes
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setProfileOpen(false)}>
              Close
            </button>
          </div>
        </form>
      )}

      {/* Priority Action Cards: Ready for Pickup + Awaiting Payment */}
      {readyOrders.length > 0 && (
        <div className="alert alert-success" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <CheckCircle size={18} /> {readyOrders.length} Order(s) Ready for Pickup!
          </div>
          <div style={{ fontSize: '0.88rem' }}>
            Visit the Xerox counter and share your <strong>Name ({user?.fullName})</strong> and{' '}
            <strong className="mono">Roll No. ({user?.rollNumber})</strong>. No PIN or QR code required.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {readyOrders.map((o) => (
              <Link key={o.id} to={`/student/orders/${o.id}`} className="btn btn-success btn-sm">
                View {o.order_number} <ArrowRight size={14} />
              </Link>
            ))}
          </div>
        </div>
      )}

      {awaitingPaymentOrders.length > 0 && (
        <div className="alert alert-info" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
            <CreditCard size={18} /> {awaitingPaymentOrders.length} Accepted Order(s) Awaiting Payment
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {awaitingPaymentOrders.map((o) => (
              <Link key={o.id} to={`/student/orders/${o.id}`} className="btn btn-primary btn-sm">
                Pay {formatRupees(o.final_total_paise ?? o.estimated_total_paise)} for {o.order_number}{' '}
                <ArrowRight size={14} />
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Active Orders */}
      <div className="card card-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Clock size={18} /> Active Orders ({activeOrders.length})
          </h3>
        </div>

        {loading ? (
          <div style={{ padding: 20, color: '#64748b' }}>Loading your orders...</div>
        ) : activeOrders.length === 0 ? (
          <div style={{ padding: 24, textAlign: 'center', color: '#64748b', background: '#f8fafc', borderRadius: 8 }}>
            No active print orders right now. Tap <strong>New Print Order</strong> to upload documents.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {activeOrders.map((o) => (
              <div
                key={o.id}
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  padding: 14,
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 12,
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {o.order_number}
                    </span>
                    <StatusBadge status={o.status} />
                  </div>
                  <div style={{ fontSize: '0.84rem', color: '#475569', marginTop: 4 }}>
                    {o.file_count} file(s) • {o.total_pages} page(s) • Submitted{' '}
                    {new Date(o.submitted_at + 'Z').toLocaleString()}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ textAlign: 'right' }}>
                    <div className="mono" style={{ fontWeight: 700 }}>
                      {formatRupees(o.final_total_paise ?? o.estimated_total_paise)}
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                      {o.final_total_paise !== null ? 'Final Confirmed' : 'Estimated'}
                    </div>
                  </div>
                  <Link to={`/student/orders/${o.id}`} className="btn btn-secondary btn-sm">
                    Track / Open
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Order History */}
      <div className="card card-pad">
        <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Order History ({pastOrders.length})</h3>
        {pastOrders.length === 0 ? (
          <div style={{ padding: 18, textAlign: 'center', color: '#64748b', background: '#f8fafc', borderRadius: 8 }}>
            Completed, cancelled, or rejected orders will appear here.
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Order #</th>
                  <th>Status</th>
                  <th>Files / Pages</th>
                  <th>Total</th>
                  <th>Submitted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pastOrders.map((o) => (
                  <tr key={o.id}>
                    <td className="mono" style={{ fontWeight: 700 }}>
                      {o.order_number}
                    </td>
                    <td>
                      <StatusBadge status={o.status} />
                      {o.rejection_reason && (
                        <div style={{ fontSize: '0.76rem', color: '#9f1239', marginTop: 3 }}>
                          <AlertCircle size={12} style={{ verticalAlign: 'middle' }} /> {o.rejection_reason}
                        </div>
                      )}
                    </td>
                    <td>
                      {o.file_count} file(s) • {o.total_pages} pg
                    </td>
                    <td className="mono">{formatRupees(o.final_total_paise ?? o.estimated_total_paise)}</td>
                    <td style={{ fontSize: '0.8rem', color: '#64748b' }}>
                      {new Date(o.submitted_at + 'Z').toLocaleDateString()}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <Link to={`/student/orders/${o.id}`} className="btn btn-secondary btn-sm">
                          Details
                        </Link>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void handleCloneReorder(o.id)}
                        >
                          Clone / Reorder
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
