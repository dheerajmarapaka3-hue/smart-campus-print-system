import type { OrderStatus } from '../types';

const STATUS_CONFIG: Record<OrderStatus, { label: string; badgeClass: string }> = {
  pending_review: { label: 'Pending Review', badgeClass: 'badge-amber' },
  rejected: { label: 'Rejected', badgeClass: 'badge-rose' },
  awaiting_payment: { label: 'Accepted — Pay Now', badgeClass: 'badge-indigo' },
  payment_processing: { label: 'Verifying Payment', badgeClass: 'badge-indigo' },
  paid_queued: { label: 'Paid — In Queue', badgeClass: 'badge-cyan' },
  printing: { label: 'Printing', badgeClass: 'badge-violet' },
  ready_for_pickup: { label: 'Ready for Pickup', badgeClass: 'badge-green' },
  completed: { label: 'Completed', badgeClass: 'badge-slate' },
  cancelled: { label: 'Cancelled', badgeClass: 'badge-rose' },
  refund_pending: { label: 'Refund Pending', badgeClass: 'badge-amber' },
  refunded: { label: 'Refunded', badgeClass: 'badge-slate' },
};

export function StatusBadge({ status }: { status: OrderStatus }) {
  const cfg = STATUS_CONFIG[status] ?? { label: status, badgeClass: 'badge-slate' };
  return <span className={`badge ${cfg.badgeClass}`}>{cfg.label}</span>;
}

export function ShopStatusBadge({ status }: { status: 'accepting' | 'paused' | 'closed' }) {
  if (status === 'accepting') return <span className="badge badge-green">● Accepting Orders</span>;
  if (status === 'paused') return <span className="badge badge-amber">⏸ Orders Temporarily Paused</span>;
  return <span className="badge badge-rose">● Shop Closed</span>;
}
