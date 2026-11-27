import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Copy, CreditCard, Eye, MessageSquareWarning, RefreshCw, XCircle } from 'lucide-react';
import { apiFetch, formatRupees } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { OrderTimeline } from '../../components/OrderTimeline';
import { StatusBadge } from '../../components/StatusBadge';
import { FilePreviewModal, type PreviewTarget } from '../../components/FilePreviewModal';
import type { OrderDetail } from '../../types';

export function OrderDetailPage() {
  const { orderId } = useParams();
  const { liveVersion } = useAuth();
  const navigate = useNavigate();

  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);

  // Payment modal state
  const [paySession, setPaySession] = useState<{
    gateway: 'sandbox' | 'razorpay';
    gatewayOrderId: string;
    amountPaise: number;
    publicKey: string | null;
  } | null>(null);
  const [payBusy, setPayBusy] = useState(false);

  // Complaint modal state
  const [complaintOpen, setComplaintOpen] = useState(false);
  const [complaintForm, setComplaintForm] = useState({
    category: 'other',
    subject: '',
    description: '',
  });

  const loadOrder = useCallback(async () => {
    if (!orderId) return;
    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/orders/${orderId}`);
      setOrder(res.order);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load order');
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    void loadOrder();
  }, [loadOrder, liveVersion]);

  const handleCancelOrder = async () => {
    if (!order) return;
    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/orders/${order.id}/cancel`, { method: 'POST' });
      setOrder(res.order);
      setMessage('Order cancelled.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cancel failed');
    }
  };

  const handleCloneOrder = async () => {
    if (!order) return;
    try {
      const cloned = await apiFetch<Record<string, unknown>>(`/orders/${order.id}/clone`, { method: 'POST' });
      navigate('/student/new-order', { state: { clonedDraft: cloned } });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Clone failed');
    }
  };

  const handleInitiatePayment = async () => {
    if (!order) return;
    setPayBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{
        payment: { gateway: 'sandbox' | 'razorpay'; gatewayOrderId: string; amountPaise: number; publicKey: string | null };
      }>(`/payments/orders/${order.id}/initiate`, {
        method: 'POST',
        body: JSON.stringify({ idempotencyKey: `pay_${order.id}_${Date.now()}` }),
      });
      setPaySession(res.payment);
      await loadOrder();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not initiate payment');
    } finally {
      setPayBusy(false);
    }
  };

  const handleSandboxOutcome = async (outcome: 'success' | 'fail' | 'deducted_delayed_webhook') => {
    if (!order || !paySession) return;
    setPayBusy(true);
    setError(null);
    try {
      const sim = await apiFetch<{
        outcome: string;
        gatewayOrderId?: string;
        gatewayPaymentId?: string;
        signature?: string;
        message?: string;
      }>('/payments/sandbox/complete', {
        method: 'POST',
        body: JSON.stringify({
          orderId: order.id,
          gatewayOrderId: paySession.gatewayOrderId,
          outcome,
        }),
      });

      if (sim.outcome === 'signed' && sim.gatewayOrderId && sim.gatewayPaymentId && sim.signature) {
        const verified = await apiFetch<{ order: OrderDetail }>('/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            orderId: order.id,
            gatewayOrderId: sim.gatewayOrderId,
            gatewayPaymentId: sim.gatewayPaymentId,
            signature: sim.signature,
          }),
        });
        setOrder(verified.order);
        setPaySession(null);
        setMessage('Payment verified! Your order is now in the printing queue.');
      } else if (sim.outcome === 'failed') {
        setPaySession(null);
        setError('Simulated payment failed. Order returned to Awaiting Payment so you can retry.');
        await loadOrder();
      } else if (sim.outcome === 'delayed_webhook_pending') {
        setPaySession(null);
        setMessage(sim.message ?? 'Bank debited; waiting for webhook confirmation...');
        setTimeout(() => void loadOrder(), 2000);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Payment step failed');
    } finally {
      setPayBusy(false);
    }
  };

  const handleReconcile = async () => {
    if (!order) return;
    try {
      const res = await apiFetch<{ reconciled: boolean; order: OrderDetail }>(
        `/payments/orders/${order.id}/reconcile`,
        { method: 'POST' }
      );
      setOrder(res.order);
      setMessage(res.reconciled ? 'Payment status reconciled and verified!' : 'No completed gateway payment found yet.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reconciliation check failed');
    }
  };

  const handleComplaintSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order) return;
    try {
      await apiFetch('/complaints', {
        method: 'POST',
        body: JSON.stringify({ orderId: order.id, ...complaintForm }),
      });
      setComplaintOpen(false);
      setComplaintForm({ category: 'other', subject: '', description: '' });
      setMessage('Complaint submitted to platform admin for review.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not submit complaint');
    }
  };

  if (loading) return <div className="card card-pad">Loading order details...</div>;
  if (!order) return <div className="alert alert-danger">{error ?? 'Order not found'}</div>;

  const payablePaise = order.final_total_paise ?? order.estimated_total_paise;
  const canPay = ['awaiting_payment', 'payment_processing'].includes(order.status);
  const canCancel = ['pending_review', 'awaiting_payment'].includes(order.status);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <Link to="/student" className="btn btn-ghost btn-sm">
          <ArrowLeft size={16} /> Back to Dashboard
        </Link>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => void loadOrder()}>
            <RefreshCw size={14} /> Refresh
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => void handleCloneOrder()}>
            <Copy size={14} /> Clone / Reorder
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => setComplaintOpen(true)}>
            <MessageSquareWarning size={14} /> Report Issue
          </button>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {message && <div className="alert alert-success">{message}</div>}

      {/* Header & Payment Callout */}
      <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h1 className="mono" style={{ margin: 0, fontSize: '1.35rem' }}>
                {order.order_number}
              </h1>
              <StatusBadge status={order.status} />
            </div>
            <div style={{ fontSize: '0.86rem', color: '#475569', marginTop: 4 }}>
              {order.shop_name} • {order.shop_location}
            </div>
            {order.queuePosition && (
              <div style={{ fontSize: '0.84rem', fontWeight: 600, color: '#075985', marginTop: 4 }}>
                Current FIFO Print Queue Position: #{order.queuePosition}
              </div>
            )}
          </div>

          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
              {order.final_total_paise !== null ? 'Final Confirmed Price' : 'Estimated Price'}
            </div>
            <div className="mono" style={{ fontSize: '1.5rem', fontWeight: 700 }}>
              {formatRupees(payablePaise)}
            </div>
            {order.final_total_paise !== null && order.final_total_paise !== order.estimated_total_paise && (
              <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                Initial estimate was {formatRupees(order.estimated_total_paise)}
              </div>
            )}
          </div>
        </div>

        {order.price_adjustment_note && (
          <div className="alert alert-info">
            <strong>Shopkeeper Note:</strong> {order.price_adjustment_note}
          </div>
        )}

        {order.status === 'ready_for_pickup' && (
          <div className="alert alert-success">
            <CheckCircle2 size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            <strong>Ready for Collection:</strong> Visit the Xerox shop counter and give your{' '}
            <strong>Name ({order.student_name})</strong> and{' '}
            <strong className="mono">Roll No. ({order.roll_number})</strong>. No PIN or QR code needed.
          </div>
        )}

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {canPay && (
            <button className="btn btn-primary" disabled={payBusy} onClick={() => void handleInitiatePayment()}>
              <CreditCard size={16} /> Pay {formatRupees(payablePaise)} Now
            </button>
          )}
          {order.status === 'payment_processing' && (
            <button className="btn btn-secondary" onClick={() => void handleReconcile()}>
              <RefreshCw size={15} /> Check / Sync Payment Status
            </button>
          )}
          {canCancel && (
            <button className="btn btn-danger btn-sm" onClick={() => void handleCancelOrder()}>
              <XCircle size={15} /> Cancel Order
            </button>
          )}
        </div>
      </div>

      {/* Files & Print Configurations */}
      <div className="card card-pad">
        <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Files & Print Settings ({order.files.length})</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {order.files.map((f) => (
            <div
              key={f.id}
              style={{
                border: '1px solid #e2e8f0',
                borderRadius: 8,
                padding: 12,
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 10,
              }}
            >
              <div>
                <div style={{ fontWeight: 600 }}>{f.original_filename}</div>
                <div style={{ fontSize: '0.82rem', color: '#475569', marginTop: 2 }}>
                  {f.config.color_mode.toUpperCase()} • {f.config.print_sides} • {f.config.paper_size} •{' '}
                  {f.config.copies} cop{f.config.copies > 1 ? 'ies' : 'y'} • Binding: {f.config.binding_type}
                  {f.category === 'presentation' && f.config.slides_per_sheet > 1
                    ? ` • ${f.config.slides_per_sheet} slides/sheet`
                    : ''}
                  {' • '}Pages: {f.verified_pages_or_slides ?? f.detected_pages_or_slides ?? '?'}
                </div>
                {f.config.file_notes && (
                  <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: 2 }}>Note: {f.config.file_notes}</div>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="mono" style={{ fontWeight: 700 }}>
                  {formatRupees(f.config.confirmed_item_total_paise ?? f.config.estimated_item_total_paise)}
                </span>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setPreviewTarget({
                      title: f.original_filename,
                      extension: f.file_extension,
                      category: f.category,
                      hasConvertedPdf: f.hasConvertedPdf,
                      previewData: f.previewData,
                      analysisNote: f.analysis_note,
                      filesPurged: Boolean(f.files_purged_at),
                      rawStreamPath: `/files/${f.id}/download?inline=1`,
                      convertedStreamPath: `/files/${f.id}/download?variant=converted&inline=1`,
                      downloadOriginalPath: `/files/${f.id}/download?variant=original`,
                      downloadConvertedPath: `/files/${f.id}/download?variant=converted`,
                    })
                  }
                >
                  <Eye size={14} /> Preview
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Timeline & Payments */}
      <div className="card card-pad">
        <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Live Order Lifecycle</h3>
        <OrderTimeline order={order} />
      </div>

      {order.payments.length > 0 && (
        <div className="card card-pad">
          <h3 style={{ margin: '0 0 10px', fontSize: '1.02rem' }}>Payment Records</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Gateway Order ID</th>
                  <th>Gateway</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Verified</th>
                </tr>
              </thead>
              <tbody>
                {order.payments.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.gateway_order_id}</td>
                    <td>{p.gateway.toUpperCase()}</td>
                    <td className="mono">{formatRupees(p.amount_paise)}</td>
                    <td>{p.status}</td>
                    <td>
                      {p.signature_verified === 1 || p.webhook_verified === 1
                        ? p.webhook_verified === 1
                          ? 'Webhook Verified'
                          : 'Signature Verified'
                        : p.failure_reason ?? 'Pending'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Checkout Modal */}
      {paySession && (
        <div className="modal-backdrop" onClick={() => setPaySession(null)}>
          <div className="modal-panel" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <strong>Complete Order Payment</strong>
              <button className="btn btn-ghost btn-sm" onClick={() => setPaySession(null)}>
                Close
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ textAlign: 'center', padding: '8px 0' }}>
                <div style={{ fontSize: '0.86rem', color: '#64748b' }}>Order {order.order_number}</div>
                <div className="mono" style={{ fontSize: '1.8rem', fontWeight: 700 }}>
                  {formatRupees(paySession.amountPaise)}
                </div>
                <div className="mono" style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Ref: {paySession.gatewayOrderId}
                </div>
              </div>

              {paySession.gateway === 'sandbox' ? (
                <>
                  <div className="alert alert-info">
                    <strong>Sandbox Test Mode:</strong> Simulates signed cryptographic verification & webhooks locally without real money movement.
                  </div>
                  <button
                    className="btn btn-success"
                    disabled={payBusy}
                    onClick={() => void handleSandboxOutcome('success')}
                  >
                    Simulate UPI / Card Success (Signed Verification)
                  </button>
                  <button
                    className="btn btn-secondary"
                    disabled={payBusy}
                    onClick={() => void handleSandboxOutcome('deducted_delayed_webhook')}
                  >
                    Simulate Bank Deducted + Delayed Webhook (2s)
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={payBusy}
                    onClick={() => void handleSandboxOutcome('fail')}
                  >
                    Simulate Payment Failure / Decline
                  </button>
                </>
              ) : (
                <div className="alert alert-info">
                  Razorpay gateway order created (Key: {paySession.publicKey}). Complete Razorpay checkout callback to verify.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Complaint Modal */}
      {complaintOpen && (
        <div className="modal-backdrop" onClick={() => setComplaintOpen(false)}>
          <form
            className="modal-panel"
            style={{ maxWidth: 500 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleComplaintSubmit}
          >
            <div className="modal-header">
              <strong>Report Issue on {order.order_number}</strong>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setComplaintOpen(false)}>
                Close
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label className="label">Category</label>
                <select
                  className="select"
                  value={complaintForm.category}
                  onChange={(e) => setComplaintForm({ ...complaintForm, category: e.target.value })}
                >
                  <option value="payment_issue">Payment / Deduction Issue</option>
                  <option value="print_quality">Print Quality / Missing Pages</option>
                  <option value="delay">Unexpected Delay</option>
                  <option value="refund">Refund Inquiry</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div>
                <label className="label">Subject</label>
                <input
                  className="input"
                  required
                  minLength={4}
                  value={complaintForm.subject}
                  onChange={(e) => setComplaintForm({ ...complaintForm, subject: e.target.value })}
                />
              </div>
              <div>
                <label className="label">Description</label>
                <textarea
                  className="textarea"
                  rows={4}
                  required
                  minLength={10}
                  value={complaintForm.description}
                  onChange={(e) => setComplaintForm({ ...complaintForm, description: e.target.value })}
                />
              </div>
              <button type="submit" className="btn btn-primary">
                Submit Complaint
              </button>
            </div>
          </form>
        </div>
      )}

      <FilePreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
    </div>
  );
}
