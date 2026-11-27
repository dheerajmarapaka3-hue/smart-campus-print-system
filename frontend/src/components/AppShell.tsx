import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, LogOut, Printer } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, notifications, unreadCount, markNotificationRead, markAllNotificationsRead, logout } = useAuth();
  const [notifOpen, setNotifOpen] = useState(false);
  const navigate = useNavigate();

  const homePath =
    user?.role === 'shopkeeper' ? '/shopkeeper' : user?.role === 'admin' ? '/admin' : '/student';

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          background: '#ffffff',
          borderBottom: '1px solid #e2e8f0',
          position: 'sticky',
          top: 0,
          zIndex: 40,
        }}
      >
        <div
          className="container"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            minHeight: 60,
            gap: 12,
          }}
        >
          <Link
            to={homePath}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              textDecoration: 'none',
              color: '#0f172a',
            }}
          >
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 8,
                background: '#2563eb',
                color: '#fff',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <Printer size={18} />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.96rem', lineHeight: 1.15 }}>HITAM Campus Print</div>
              <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                {user?.role === 'shopkeeper'
                  ? user.shopName ?? 'Shopkeeper Workbench'
                  : user?.role === 'admin'
                  ? 'Platform Admin Console'
                  : 'Student Print Portal'}
              </div>
            </div>
          </Link>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, position: 'relative' }}>
            <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
              <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{user?.fullName}</span>
              <span className="mono" style={{ fontSize: '0.73rem', color: '#64748b' }}>
                {user?.rollNumber ? `${user.rollNumber}` : user?.role?.toUpperCase()}
              </span>
            </div>

            <button
              className="btn btn-secondary btn-sm"
              style={{ position: 'relative' }}
              onClick={() => setNotifOpen((o) => !o)}
              aria-label="Notifications"
            >
              <Bell size={16} />
              {unreadCount > 0 && (
                <span
                  style={{
                    background: '#e11d48',
                    color: '#fff',
                    borderRadius: 999,
                    padding: '0 5px',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                  }}
                >
                  {unreadCount}
                </span>
              )}
            </button>

            <button
              className="btn btn-ghost btn-sm"
              onClick={() => {
                logout();
                navigate('/login');
              }}
            >
              <LogOut size={16} /> <span className="hide-xs">Logout</span>
            </button>

            {notifOpen && (
              <div
                className="card"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 48,
                  width: 340,
                  maxWidth: '90vw',
                  maxHeight: 420,
                  overflowY: 'auto',
                  boxShadow: '0 10px 25px rgba(15, 23, 42, 0.14)',
                  zIndex: 55,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '10px 14px',
                    borderBottom: '1px solid #e2e8f0',
                  }}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Notifications</strong>
                  {unreadCount > 0 && (
                    <button className="btn btn-ghost btn-sm" onClick={() => void markAllNotificationsRead()}>
                      Mark all read
                    </button>
                  )}
                </div>
                {notifications.length === 0 ? (
                  <div style={{ padding: 18, fontSize: '0.85rem', color: '#64748b', textAlign: 'center' }}>
                    No notifications yet
                  </div>
                ) : (
                  <div>
                    {notifications.map((n) => (
                      <div
                        key={n.id}
                        onClick={() => {
                          void markNotificationRead(n.id);
                          setNotifOpen(false);
                          if (n.order_id && user?.role === 'student') {
                            navigate(`/student/orders/${n.order_id}`);
                          }
                        }}
                        style={{
                          padding: '10px 14px',
                          borderBottom: '1px solid #f1f5f9',
                          background: n.is_read ? '#ffffff' : '#eff6ff',
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ fontWeight: 600, fontSize: '0.84rem' }}>{n.title}</div>
                        <div style={{ fontSize: '0.8rem', color: '#475569', marginTop: 2 }}>{n.message}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="container" style={{ flex: 1, paddingTop: 20, paddingBottom: 40, width: '100%' }}>
        {children}
      </main>
    </div>
  );
}
