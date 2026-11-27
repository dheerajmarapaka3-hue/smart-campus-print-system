import { AppError } from '../../middleware/errorHandler.js';

export type OrderStatus =
  | 'pending_review'
  | 'rejected'
  | 'awaiting_payment'
  | 'payment_processing'
  | 'paid_queued'
  | 'printing'
  | 'ready_for_pickup'
  | 'completed'
  | 'cancelled'
  | 'refund_pending'
  | 'refunded';

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_review: ['awaiting_payment', 'rejected', 'cancelled'],
  rejected: [],
  awaiting_payment: ['payment_processing', 'cancelled'],
  payment_processing: ['paid_queued', 'awaiting_payment'],
  paid_queued: ['printing', 'refund_pending'],
  printing: ['ready_for_pickup', 'refund_pending'],
  ready_for_pickup: ['completed', 'refund_pending'],
  completed: ['ready_for_pickup'], // Only permitted via logged accidental-click Undo within short time window
  cancelled: [],
  refund_pending: ['refunded'],
  refunded: [],
};

export function assertValidTransition(from: OrderStatus, to: OrderStatus): void {
  const allowed = ALLOWED_TRANSITIONS[from] ?? [];
  if (!allowed.includes(to)) {
    throw new AppError(
      409,
      `Invalid order status change from "${from}" to "${to}".`,
      'INVALID_STATUS_TRANSITION'
    );
  }
}

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending_review: 'Pending Shop Review',
  rejected: 'Rejected',
  awaiting_payment: 'Accepted — Awaiting Payment',
  payment_processing: 'Verifying Payment',
  paid_queued: 'Paid — In Print Queue',
  printing: 'Printing in Progress',
  ready_for_pickup: 'Ready for Pickup',
  completed: 'Completed',
  cancelled: 'Cancelled',
  refund_pending: 'Refund Pending',
  refunded: 'Refunded',
};

