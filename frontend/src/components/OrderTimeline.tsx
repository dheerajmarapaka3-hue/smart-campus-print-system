import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import type { OrderDetail } from '../types';

const STEPS: Array<{ key: string; label: string }> = [
  { key: 'pending_review', label: 'Submitted & Review' },
  { key: 'awaiting_payment', label: 'Accepted & Pay' },
  { key: 'paid_queued', label: 'Paid Queue' },
  { key: 'printing', label: 'Printing' },
  { key: 'ready_for_pickup', label: 'Ready for Pickup' },
  { key: 'completed', label: 'Collected' },
];

export function OrderTimeline({ order }: { order: OrderDetail }) {
  const isTerminalNegative = ['rejected', 'cancelled', 'refund_pending', 'refunded'].includes(order.status);

  const normalizedStatus = order.status === 'payment_processing' ? 'awaiting_payment' : order.status;
  const activeIdx = STEPS.findIndex((s) => s.key === normalizedStatus);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {!isTerminalNegative ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))',
            gap: '8px',
          }}
        >
          {STEPS.map((step, idx) => {
            const done = activeIdx >= idx;
            return (
              <div
                key={step.key}
                style={{
                  padding: '10px',
                  borderRadius: '8px',
                  border: `1px solid ${done ? '#2563eb' : '#e2e8f0'}`,
                  background: done ? '#eff6ff' : '#f8fafc',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '7px',
                  fontSize: '0.82rem',
                  fontWeight: done ? 600 : 500,
                  color: done ? '#1e40af' : '#64748b',
                }}
              >
                {done ? <CheckCircle2 size={16} /> : <Circle size={16} />}
                <span>{step.label}</span>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="alert alert-danger" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <XCircle size={18} />
          <div>
            <strong>Order Status: {order.status.replace('_', ' ').toUpperCase()}</strong>
            {order.rejection_reason && <div style={{ marginTop: 4 }}>Reason: {order.rejection_reason}</div>}
          </div>
        </div>
      )}

      <div>
        <div className="label" style={{ marginBottom: 8 }}>
          Status History Log
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {order.history.map((h) => (
            <div
              key={h.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '8px',
                fontSize: '0.83rem',
                padding: '7px 10px',
                background: '#f8fafc',
                borderRadius: '6px',
                border: '1px solid #e2e8f0',
              }}
            >
              <div>
                <strong className="mono">{h.to_status}</strong>
                {h.note && <span style={{ color: '#475569' }}> — {h.note}</span>}
              </div>
              <span className="mono" style={{ color: '#64748b', fontSize: '0.78rem' }}>
                {new Date(h.created_at + 'Z').toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
