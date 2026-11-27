import React, { useCallback, useEffect, useState } from 'react';
import {
  BellRing,
  Check,
  CheckCircle2,
  Download,
  Eye,
  Lock,
  Megaphone,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Settings,
  Undo2,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { apiFetch, fetchProtectedBlobUrl, formatRupees } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { ShopStatusBadge, StatusBadge } from '../../components/StatusBadge';
import { FilePreviewModal, type PreviewTarget } from '../../components/FilePreviewModal';
import type { Announcement, OrderDetail, OrderSummary, PricingRule, Shop, ShopService } from '../../types';

type ShopTab =
  | 'incoming'
  | 'awaiting_payment'
  | 'print_queue'
  | 'pickup'
  | 'history'
  | 'services';

function playOrderChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.setValueAtTime(988, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // Browser autoplay restriction ignored
  }
}

export function ShopkeeperDashboard() {
  const { user, liveVersion, lastEventType } = useAuth();
  const [tab, setTab] = useState<ShopTab>('incoming');
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [shop, setShop] = useState<Shop | null>(null);
  const [services, setServices] = useState<ShopService[]>([]);
  const [pricingRules, setPricingRules] = useState<PricingRule[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [hasPlaceholderRates, setHasPlaceholderRates] = useState(false);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<OrderDetail | null>(null);
  const [search, setSearch] = useState('');

  const [finalPriceRupees, setFinalPriceRupees] = useState('');
  const [priceNote, setPriceNote] = useState('');
  const [verifiedPagesMap, setVerifiedPagesMap] = useState<Record<number, string>>({});
  const [rejectReason, setRejectReason] = useState('');
  const [rejectMode, setRejectMode] = useState(false);

  const [announcementModal, setAnnouncementModal] = useState(false);
  const [annForm, setAnnForm] = useState({ title: '', message: '', severity: 'warning' });
  const [newServiceForm, setNewServiceForm] = useState({ category: 'paper_size', optionKey: '', displayName: '' });
  const [editingPriceMap, setEditingPriceMap] = useState<Record<number, string>>({});
  const [reasonDrafts, setReasonDrafts] = useState<Record<number, string>>({});

  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShopCatalog = useCallback(async () => {
    if (!user?.shopId) return;
    try {
      const cat = await apiFetch<{
        shop: Shop;
        services: ShopService[];
        pricingRules: PricingRule[];
        announcements: Announcement[];
        hasPlaceholderRates: boolean;
      }>(`/shops/${user.shopId}/catalog`);
      setShop(cat.shop);
      setServices(cat.services);
      setPricingRules(cat.pricingRules);
      setAnnouncements(cat.announcements);
      setHasPlaceholderRates(cat.hasPlaceholderRates);

      const priceDrafts: Record<number, string> = {};
      for (const r of cat.pricingRules) {
        priceDrafts[r.id] = (r.unit_price_paise / 100).toFixed(2);
      }
      setEditingPriceMap(priceDrafts);

      const svcReasons: Record<number, string> = {};
      for (const s of cat.services) {
        svcReasons[s.id] = s.unavailable_reason ?? '';
      }
      setReasonDrafts(svcReasons);
    } catch {
      // ignore
    }
  }, [user?.shopId]);

  const loadOrders = useCallback(async () => {
    try {
      const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await apiFetch<{ orders: OrderSummary[] }>(`/shopkeeper/orders${qs}`);
      setOrders(res.orders);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not fetch orders');
    }
  }, [search]);

  const loadSingleOrder = useCallback(async (id: number) => {
    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/shopkeeper/orders/${id}`);
      setSelectedOrder(res.order);
      setFinalPriceRupees(((res.order.final_total_paise ?? res.order.estimated_total_paise) / 100).toFixed(2));
      setPriceNote(res.order.price_adjustment_note ?? '');
      const pagesMap: Record<number, string> = {};
      for (const f of res.order.files) {
        pagesMap[f.id] = String(f.verified_pages_or_slides ?? f.detected_pages_or_slides ?? 1);
      }
      setVerifiedPagesMap(pagesMap);
      setRejectMode(false);
      setRejectReason('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to open order');
    }
  }, []);

  useEffect(() => {
    void loadShopCatalog();
    void loadOrders();
  }, [loadShopCatalog, loadOrders, liveVersion]);

  useEffect(() => {
    if (soundEnabled && lastEventType === 'shop_order_event') {
      playOrderChime();
    }
  }, [liveVersion, lastEventType, soundEnabled]);

  useEffect(() => {
    if (selectedOrderId) {
      void loadSingleOrder(selectedOrderId);
    }
  }, [selectedOrderId, loadSingleOrder, liveVersion]);

  const filteredOrders = orders.filter((o) => {
    if (tab === 'incoming') return o.status === 'pending_review';
    if (tab === 'awaiting_payment') return ['awaiting_payment', 'payment_processing'].includes(o.status);
    if (tab === 'print_queue') return ['paid_queued', 'printing'].includes(o.status);
    if (tab === 'pickup') return o.status === 'ready_for_pickup';
    if (tab === 'history') return ['completed', 'rejected', 'cancelled', 'refund_pending', 'refunded'].includes(o.status);
    return false;
  });

  const counts = {
    incoming: orders.filter((o) => o.status === 'pending_review').length,
    awaiting_payment: orders.filter((o) => ['awaiting_payment', 'payment_processing'].includes(o.status)).length,
    print_queue: orders.filter((o) => ['paid_queued', 'printing'].includes(o.status)).length,
    pickup: orders.filter((o) => o.status === 'ready_for_pickup').length,
  };

  const handleSelectOrder = async (orderId: number) => {
    setSelectedOrderId(orderId);
    setFeedback(null);
    setError(null);
    await apiFetch(`/shopkeeper/orders/${orderId}/lock`, { method: 'POST' }).catch(() => {});
  };

  const handleAcceptOrder = async () => {
    if (!selectedOrder) return;
    setError(null);
    setFeedback(null);
    const paise = Math.round((Number(finalPriceRupees) || 0) * 100);
    const fileUpdates = selectedOrder.files.map((f) => ({
      orderFileId: f.id,
      verifiedPagesOrSlides: Math.max(1, Number(verifiedPagesMap[f.id]) || 1),
    }));

    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/shopkeeper/orders/${selectedOrder.id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'accept',
          finalTotalPaise: paise,
          priceAdjustmentNote: priceNote.trim() || undefined,
          fileUpdates,
        }),
      });
      setSelectedOrder(res.order);
      setFeedback(`Accepted ${res.order.order_number} and notified student to pay ${formatRupees(paise)}.`);
      await loadOrders();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Accept failed');
    }
  };

  const handleRejectOrder = async () => {
    if (!selectedOrder) return;
    setError(null);
    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/shopkeeper/orders/${selectedOrder.id}/review`, {
        method: 'POST',
        body: JSON.stringify({
          decision: 'reject',
          rejectionReason: rejectReason,
        }),
      });
      setSelectedOrder(res.order);
      setFeedback(`Order ${res.order.order_number} rejected.`);
      await loadOrders();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Reject failed');
    }
  };

  const handleTransition = async (
    nextStatus: 'printing' | 'ready_for_pickup' | 'completed' | 'refund_pending',
    undoCompletion = false
  ) => {
    if (!selectedOrder) return;
    if (nextStatus === 'completed') {
      const ok = window.confirm(
        `Confirm handover to ${selectedOrder.student_name} (${selectedOrder.roll_number ?? 'No Roll'}) for ${selectedOrder.order_number}?`
      );
      if (!ok) return;
    }

    setError(null);
    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/shopkeeper/orders/${selectedOrder.id}/status`, {
        method: 'POST',
        body: JSON.stringify({
          status: nextStatus,
          undoCompletion,
          note: undoCompletion ? 'Undid accidental completion click' : undefined,
        }),
      });
      setSelectedOrder(res.order);
      setFeedback(`Updated ${res.order.order_number} to ${nextStatus.replace(/_/g, ' ')}.`);
      await loadOrders();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    }
  };

  const handleRefundPaidOrder = async () => {
    if (!selectedOrder) return;
    const reason = window.prompt('Enter reason for post-payment refund (e.g. Printer failure):');
    if (!reason || reason.trim().length < 3) return;

    try {
      const res = await apiFetch<{ order: OrderDetail }>(`/payments/orders/${selectedOrder.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({ reason: reason.trim() }),
      });
      setSelectedOrder(res.order);
      setFeedback(`Refund completed for ${res.order.order_number}.`);
      await loadOrders();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Refund failed');
    }
  };

  const handleDownloadFile = async (orderFileId: number, variant: 'original' | 'converted', fallbackName: string) => {
    try {
      const res = await fetchProtectedBlobUrl(`/files/${orderFileId}/download?variant=${variant}`);
      const a = document.createElement('a');
      a.href = res.url;
      a.download = res.filename ?? fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(res.url), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Download failed');
    }
  };

  const handleOperationalStatus = async (operationalStatus: 'accepting' | 'paused' | 'closed') => {
    try {
      await apiFetch('/shopkeeper/shop/status', {
        method: 'PUT',
        body: JSON.stringify({ operationalStatus }),
      });
      await loadShopCatalog();
      setFeedback(`Shop status switched to ${operationalStatus.toUpperCase()}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update shop status');
    }
  };

  const handleToggleService = async (svc: ShopService) => {
    const newAvail = svc.is_available !== 1;
    try {
      await apiFetch(`/shopkeeper/shop/services/${svc.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          isAvailable: newAvail,
          unavailableReason: newAvail ? null : reasonDrafts[svc.id] || 'Temporarily unavailable',
        }),
      });
      await loadShopCatalog();
      setFeedback(`${svc.display_name} marked ${newAvail ? 'AVAILABLE' : 'UNAVAILABLE'}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update service');
    }
  };

  const handleSavePrice = async (rule: PricingRule) => {
    const rupees = Number(editingPriceMap[rule.id]);
    if (Number.isNaN(rupees) || rupees < 0) {
      setError('Enter a valid non-negative price');
      return;
    }
    try {
      await apiFetch(`/shopkeeper/shop/pricing/${rule.id}`, {
        method: 'PUT',
        body: JSON.stringify({ unitPricePaise: Math.round(rupees * 100) }),
      });
      await loadShopCatalog();
      setFeedback(`Updated rate for "${rule.description}" to ₹${rupees.toFixed(2)}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not update price');
    }
  };

  const handleAddService = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/shopkeeper/shop/services', {
        method: 'POST',
        body: JSON.stringify(newServiceForm),
      });
      setNewServiceForm({ category: 'paper_size', optionKey: '', displayName: '' });
      await loadShopCatalog();
      setFeedback('Added new shop service option.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not add service');
    }
  };

  const handlePublishAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/shopkeeper/shop/announcements', {
        method: 'POST',
        body: JSON.stringify(annForm),
      });
      setAnnouncementModal(false);
      setAnnForm({ title: '', message: '', severity: 'warning' });
      await loadShopCatalog();
      setFeedback('Announcement published to all students.');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not publish announcement');
    }
  };

  const handleDeleteAnnouncement = async (id: number) => {
    await apiFetch(`/shopkeeper/shop/announcements/${id}`, { method: 'DELETE' });
    await loadShopCatalog();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Operational Control Header */}
      <div className="card card-pad" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: '1.2rem' }}>{shop?.name ?? 'Shopkeeper Operations'}</h1>
            {shop && <ShopStatusBadge status={shop.operational_status} />}
          </div>
          <div style={{ fontSize: '0.82rem', color: '#475569', marginTop: 4 }}>
            Paid Queue: {counts.print_queue} order(s) • Waiting Pickup: {counts.pickup}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'inline-flex', border: '1px solid #cbd5e1', borderRadius: 8, overflow: 'hidden' }}>
            {(['accepting', 'paused', 'closed'] as const).map((st) => (
              <button
                key={st}
                type="button"
                className="btn btn-sm"
                style={{
                  borderRadius: 0,
                  background: shop?.operational_status === st ? '#0f172a' : '#fff',
                  color: shop?.operational_status === st ? '#fff' : '#334155',
                }}
                onClick={() => void handleOperationalStatus(st)}
              >
                {st === 'accepting' ? 'Open' : st === 'paused' ? 'Pause' : 'Close'}
              </button>
            ))}
          </div>

          <button className="btn btn-secondary btn-sm" onClick={() => setAnnouncementModal(true)}>
            <Megaphone size={15} /> Announce
          </button>

          <button
            className="btn btn-secondary btn-sm"
            onClick={() => setSoundEnabled((s) => !s)}
            title="Toggle order sound chime"
          >
            {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
          </button>

          <button
            className="btn btn-secondary btn-sm"
            onClick={() => {
              void loadShopCatalog();
              void loadOrders();
            }}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {announcements.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {announcements.map((a) => (
            <div
              key={a.id}
              className="alert alert-warning"
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px' }}
            >
              <span>
                <strong>{a.title}:</strong> {a.message}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void handleDeleteAnnouncement(a.id)}
              >
                Clear
              </button>
            </div>
          ))}
        </div>
      )}

      {error && <div className="alert alert-danger">{error}</div>}
      {feedback && <div className="alert alert-success">{feedback}</div>}

      {/* Navigation Tabs */}
      <div className="tabs">
        <button className={`tab-btn ${tab === 'incoming' ? 'active' : ''}`} onClick={() => setTab('incoming')}>
          <BellRing size={15} /> Incoming Review <span className="badge badge-amber">{counts.incoming}</span>
        </button>
        <button
          className={`tab-btn ${tab === 'awaiting_payment' ? 'active' : ''}`}
          onClick={() => setTab('awaiting_payment')}
        >
          Awaiting Payment <span className="badge badge-indigo">{counts.awaiting_payment}</span>
        </button>
        <button className={`tab-btn ${tab === 'print_queue' ? 'active' : ''}`} onClick={() => setTab('print_queue')}>
          <Printer size={15} /> Print Queue (FIFO) <span className="badge badge-cyan">{counts.print_queue}</span>
        </button>
        <button className={`tab-btn ${tab === 'pickup' ? 'active' : ''}`} onClick={() => setTab('pickup')}>
          <CheckCircle2 size={15} /> Ready for Pickup <span className="badge badge-green">{counts.pickup}</span>
        </button>
        <button className={`tab-btn ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
          History
        </button>
        <button className={`tab-btn ${tab === 'services' ? 'active' : ''}`} onClick={() => setTab('services')}>
          <Settings size={15} /> Services & Pricing
        </button>
      </div>

      {/* Main Content */}
      {tab === 'services' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {hasPlaceholderRates ? (
            <div className="alert alert-warning">
              <strong>Custom Adjustable Rates Present:</strong> Review and save any remaining placeholder rules below.
            </div>
          ) : (
            <div className="alert alert-info">
              <strong>Standard Shop Rates Active:</strong> Default pricing is ₹3.00 per printed page (single/double-sided) and ₹40.00 per binding. You can adjust individual rules below anytime.
            </div>
          )}

          <div className="card card-pad">
            <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Live Service Availability Controls</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {services.map((svc) => (
                <div
                  key={svc.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                    padding: 10,
                    border: '1px solid #e2e8f0',
                    borderRadius: 8,
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600 }}>
                      {svc.display_name}{' '}
                      <span className="mono" style={{ fontSize: '0.76rem', color: '#64748b' }}>
                        ({svc.category} / {svc.option_key})
                      </span>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      className="input"
                      style={{ width: 220, padding: '6px 10px', fontSize: '0.82rem' }}
                      placeholder="Reason if turning OFF (e.g. Out of ink)"
                      value={reasonDrafts[svc.id] ?? ''}
                      onChange={(e) => setReasonDrafts({ ...reasonDrafts, [svc.id]: e.target.value })}
                    />
                    <button
                      type="button"
                      className={`btn btn-sm ${svc.is_available === 1 ? 'btn-success' : 'btn-danger'}`}
                      onClick={() => void handleToggleService(svc)}
                    >
                      {svc.is_available === 1 ? 'ON — Available' : 'OFF — Disabled'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={handleAddService} className="grid-4" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid #e2e8f0' }}>
              <select
                className="select"
                value={newServiceForm.category}
                onChange={(e) => setNewServiceForm({ ...newServiceForm, category: e.target.value })}
              >
                <option value="paper_size">Paper Size</option>
                <option value="binding">Binding Type</option>
                <option value="special">Special Service</option>
              </select>
              <input
                className="input mono"
                required
                placeholder="Key (e.g. Bond)"
                value={newServiceForm.optionKey}
                onChange={(e) => setNewServiceForm({ ...newServiceForm, optionKey: e.target.value })}
              />
              <input
                className="input"
                required
                placeholder="Display Name (e.g. Bond Paper)"
                value={newServiceForm.displayName}
                onChange={(e) => setNewServiceForm({ ...newServiceForm, displayName: e.target.value })}
              />
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={14} /> Add Service Option
              </button>
            </form>
          </div>

          <div className="card card-pad">
            <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Shop Pricing Table (₹ INR)</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Rule Description</th>
                    <th>Status</th>
                    <th>Rate (₹)</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pricingRules.map((rule) => (
                    <tr key={rule.id}>
                      <td>{rule.description}</td>
                      <td>
                        {rule.is_placeholder === 1 ? (
                          <span className="badge badge-amber">Placeholder</span>
                        ) : (
                          <span className="badge badge-green">Confirmed</span>
                        )}
                      </td>
                      <td>
                        <input
                          type="number"
                          step="0.25"
                          min="0"
                          className="input mono"
                          style={{ width: 110, padding: '5px 8px' }}
                          value={editingPriceMap[rule.id] ?? ''}
                          onChange={(e) => setEditingPriceMap({ ...editingPriceMap, [rule.id]: e.target.value })}
                        />
                      </td>
                      <td>
                        <button className="btn btn-primary btn-sm" onClick={() => void handleSavePrice(rule)}>
                          Save Rate
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="workbench-split">
          {/* Left Queue Column */}
          <div className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: 10, top: 11, color: '#64748b' }} />
              <input
                className="input"
                style={{ paddingLeft: 32 }}
                placeholder="Search Name, Roll No, or Order #"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {filteredOrders.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#64748b', fontSize: '0.88rem' }}>
                No orders in this queue.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: '72vh', overflowY: 'auto' }}>
                {filteredOrders.map((o) => {
                  const isSelected = o.id === selectedOrderId;
                  return (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => void handleSelectOrder(o.id)}
                      style={{
                        textAlign: 'left',
                        padding: 12,
                        borderRadius: 8,
                        border: `1.5px solid ${isSelected ? '#2563eb' : '#e2e8f0'}`,
                        background: isSelected ? '#eff6ff' : '#ffffff',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span className="mono" style={{ fontWeight: 700 }}>
                          {o.order_number}
                        </span>
                        <StatusBadge status={o.status} />
                      </div>
                      <div style={{ fontWeight: 600, marginTop: 4 }}>
                        {o.student_name}{' '}
                        <span className="mono" style={{ fontSize: '0.8rem', color: '#475569' }}>
                          ({o.roll_number})
                        </span>
                      </div>
                      <div style={{ fontSize: '0.79rem', color: '#475569', marginTop: 3 }}>
                        {o.file_count} file(s) • {o.total_pages} pg •{' '}
                        <strong className="mono">{formatRupees(o.final_total_paise ?? o.estimated_total_paise)}</strong>
                      </div>
                      {o.deadline_note && (
                        <div style={{ fontSize: '0.75rem', color: '#92400e', marginTop: 2 }}>
                          Note: {o.deadline_note}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Detail & Action Pane */}
          <div className="card card-pad">
            {!selectedOrder ? (
              <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>
                Select an order from the left queue to inspect files, adjust prices, print, or complete pickup.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <h2 className="mono" style={{ margin: 0 }}>
                        {selectedOrder.order_number}
                      </h2>
                      <StatusBadge status={selectedOrder.status} />
                      {selectedOrder.locked_by_user_id && selectedOrder.locked_by_user_id !== user?.id && (
                        <span className="badge badge-amber">
                          <Lock size={12} /> Opened by another staff
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.92rem', marginTop: 4 }}>
                      <strong>{selectedOrder.student_name}</strong> • Roll:{' '}
                      <span className="mono">{selectedOrder.roll_number}</span>
                      {selectedOrder.student_phone ? ` • ${selectedOrder.student_phone}` : ''}
                    </div>
                    {selectedOrder.student_notes && (
                      <div className="alert alert-info" style={{ marginTop: 8, padding: '8px 12px' }}>
                        <strong>Student Instructions:</strong> {selectedOrder.student_notes}
                      </div>
                    )}
                    {selectedOrder.deadline_note && (
                      <div style={{ fontSize: '0.82rem', color: '#92400e', marginTop: 4 }}>
                        Requested Timing: {selectedOrder.deadline_note}
                      </div>
                    )}
                  </div>

                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Student Estimated</div>
                    <div className="mono" style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                      {formatRupees(selectedOrder.estimated_total_paise)}
                    </div>
                    {selectedOrder.final_total_paise !== null && (
                      <div style={{ fontSize: '0.85rem', fontWeight: 700, color: '#059669' }}>
                        Confirmed: {formatRupees(selectedOrder.final_total_paise)}
                      </div>
                    )}
                  </div>
                </div>

                {/* Files List with Quick Preview & Auto-Named Downloads */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {selectedOrder.files.map((f) => (
                    <div
                      key={f.id}
                      style={{
                        border: '1px solid #cbd5e1',
                        borderRadius: 8,
                        padding: 12,
                        background: '#f8fafc',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                        <div>
                          <div style={{ fontWeight: 700 }}>{f.original_filename}</div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                            <span className={`badge ${f.config.color_mode === 'color' ? 'badge-rose' : 'badge-slate'}`}>
                              {f.config.color_mode.toUpperCase()}
                            </span>
                            <span className="badge badge-indigo">{f.config.print_sides.toUpperCase()}</span>
                            <span className="badge badge-cyan">{f.config.copies} COPIES</span>
                            <span className="badge badge-slate">{f.config.paper_size}</span>
                            {f.config.binding_type !== 'none' && (
                              <span className="badge badge-amber">BIND: {f.config.binding_type.toUpperCase()}</span>
                            )}
                            {f.config.slides_per_sheet > 1 && (
                              <span className="badge badge-violet">{f.config.slides_per_sheet} SLIDES/SHEET</span>
                            )}
                            {f.config.page_range !== 'all' && (
                              <span className="badge badge-amber">PAGES: {f.config.page_range}</span>
                            )}
                          </div>
                          {f.analysis_note && (
                            <div style={{ fontSize: '0.78rem', color: '#475569', marginTop: 6 }}>{f.analysis_note}</div>
                          )}
                          {f.config.file_notes && (
                            <div style={{ fontSize: '0.8rem', color: '#1e40af', marginTop: 4 }}>
                              Note: {f.config.file_notes}
                            </div>
                          )}
                        </div>

                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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
                          {f.hasConvertedPdf && !f.files_purged_at && (
                            <button
                              className="btn btn-primary btn-sm"
                              onClick={() => void handleDownloadFile(f.id, 'converted', `${f.original_filename}.pdf`)}
                            >
                              <Download size={14} /> PDF
                            </button>
                          )}
                          {!f.files_purged_at && (
                            <button
                              className="btn btn-secondary btn-sm"
                              onClick={() => void handleDownloadFile(f.id, 'original', f.original_filename)}
                            >
                              <Download size={14} /> Original
                            </button>
                          )}
                        </div>
                      </div>

                      {selectedOrder.status === 'pending_review' && (
                        <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>Verified Pages/Slides:</span>
                          <input
                            type="number"
                            min={1}
                            className="input mono"
                            style={{ width: 90, padding: '4px 8px' }}
                            value={verifiedPagesMap[f.id] ?? ''}
                            onChange={(e) => setVerifiedPagesMap({ ...verifiedPagesMap, [f.id]: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Review Actions for pending_review */}
                {selectedOrder.status === 'pending_review' && (
                  <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div className="grid-2">
                      <div>
                        <label className="label">Final Confirmed Price (₹)</label>
                        <input
                          type="number"
                          step="0.50"
                          min="0"
                          className="input mono"
                          value={finalPriceRupees}
                          onChange={(e) => setFinalPriceRupees(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="label">Note to Student (Optional / Required if price changed)</label>
                        <input
                          className="input"
                          value={priceNote}
                          onChange={(e) => setPriceNote(e.target.value)}
                          placeholder="e.g. Word file converted to 14 pages instead of 12"
                        />
                      </div>
                    </div>

                    {!rejectMode ? (
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <button className="btn btn-success" onClick={() => void handleAcceptOrder()}>
                          <Check size={16} /> Accept & Request Payment
                        </button>
                        <button className="btn btn-danger" onClick={() => setRejectMode(true)}>
                          <XCircle size={16} /> Reject Order
                        </button>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, background: '#fff1f2', padding: 12, borderRadius: 8 }}>
                        <label className="label">Mandatory Rejection Reason (Shown to Student)</label>
                        <input
                          className="input"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          placeholder="e.g. Excel sheets split improperly; please export to PDF and resubmit"
                        />
                        <div style={{ display: 'flex', gap: 8 }}>
                          <button className="btn btn-danger btn-sm" onClick={() => void handleRejectOrder()}>
                            Confirm Reject
                          </button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setRejectMode(false)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Print Queue & Pickup Actions */}
                {selectedOrder.status === 'paid_queued' && (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button className="btn btn-primary" onClick={() => void handleTransition('printing')}>
                      <Printer size={16} /> Start Printing
                    </button>
                    <button className="btn btn-danger btn-sm" onClick={() => void handleRefundPaidOrder()}>
                      Cannot Fulfill — Refund Order
                    </button>
                  </div>
                )}

                {selectedOrder.status === 'printing' && (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    <button className="btn btn-success" onClick={() => void handleTransition('ready_for_pickup')}>
                      <CheckCircle2 size={16} /> Mark Ready for Pickup
                    </button>
                    <button className="btn btn-danger btn-sm" onClick={() => void handleRefundPaidOrder()}>
                      Hardware Failure — Refund
                    </button>
                  </div>
                )}

                {selectedOrder.status === 'ready_for_pickup' && (
                  <div className="alert alert-success" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <div>
                      Verify verbally: <strong>{selectedOrder.student_name}</strong> ({selectedOrder.roll_number}) — No PIN/OTP/QR needed.
                    </div>
                    <button className="btn btn-success" onClick={() => void handleTransition('completed')}>
                      <Check size={16} /> Mark Collected (Completed)
                    </button>
                  </div>
                )}

                {selectedOrder.status === 'completed' && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                    <span style={{ fontSize: '0.86rem', color: '#475569' }}>
                      Collected at {selectedOrder.completed_at ? new Date(selectedOrder.completed_at + 'Z').toLocaleString() : 'counter'}.
                    </span>
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleTransition('ready_for_pickup', true)}
                    >
                      <Undo2 size={14} /> Undo Accidental Completion (30-min guard)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Announcement Modal */}
      {announcementModal && (
        <div className="modal-backdrop" onClick={() => setAnnouncementModal(false)}>
          <form
            className="modal-panel"
            style={{ maxWidth: 500 }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handlePublishAnnouncement}
          >
            <div className="modal-header">
              <strong>Publish Shop Announcement</strong>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAnnouncementModal(false)}>
                Close
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setAnnForm({
                      title: 'Heavy Rush Today',
                      message: 'High submission volume. Please allow extra 1-2 hours for spiral-bound orders.',
                      severity: 'warning',
                    })
                  }
                >
                  Preset: Heavy Rush
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    setAnnForm({
                      title: 'Short Break',
                      message: 'Counter stepping out for 20 minutes. New orders paused briefly.',
                      severity: 'info',
                    })
                  }
                >
                  Preset: Short Break
                </button>
              </div>
              <div>
                <label className="label">Title</label>
                <input
                  className="input"
                  required
                  value={annForm.title}
                  onChange={(e) => setAnnForm({ ...annForm, title: e.target.value })}
                />
              </div>
              <div>
                <label className="label">Message</label>
                <textarea
                  className="textarea"
                  rows={3}
                  required
                  value={annForm.message}
                  onChange={(e) => setAnnForm({ ...annForm, message: e.target.value })}
                />
              </div>
              <div>
                <label className="label">Severity</label>
                <select
                  className="select"
                  value={annForm.severity}
                  onChange={(e) => setAnnForm({ ...annForm, severity: e.target.value })}
                >
                  <option value="info">Info</option>
                  <option value="warning">Warning</option>
                  <option value="critical">Critical</option>
                </select>
              </div>
              <button type="submit" className="btn btn-primary">
                Publish Banner
              </button>
            </div>
          </form>
        </div>
      )}

      <FilePreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
    </div>
  );
}
