import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Copy,
  Eye,
  FilePlus2,
  Megaphone,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiFetch, formatRupees, uploadFileWithProgress } from '../../api/client';
import { useAuth } from '../../context/AuthContext';
import { FilePreviewModal, type PreviewTarget } from '../../components/FilePreviewModal';
import { ShopStatusBadge } from '../../components/StatusBadge';
import type { Announcement, PricingRule, PrintConfigInput, Shop, ShopService, StagedUpload } from '../../types';

interface UploadQueueEntry {
  localId: string;
  file?: File;
  filename: string;
  progress: number;
  status: 'uploading' | 'ready' | 'error';
  error?: string;
  upload?: StagedUpload;
  config?: PrintConfigInput;
}

export function NewOrderPage() {
  const { liveVersion } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const clonedDraft = (location.state as { clonedDraft?: Record<string, unknown> } | null)?.clonedDraft;

  const [shops, setShops] = useState<Shop[]>([]);
  const [selectedShopId, setSelectedShopId] = useState<number | null>(null);
  const [shop, setShop] = useState<Shop | null>(null);
  const [services, setServices] = useState<ShopService[]>([]);
  const [pricingRules, setPricingRules] = useState<PricingRule[]>([]);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [hasPlaceholderRates, setHasPlaceholderRates] = useState(false);

  const [entries, setEntries] = useState<UploadQueueEntry[]>([]);
  const [studentNotes, setStudentNotes] = useState('');
  const [deadlineNote, setDeadlineNote] = useState('');
  const [estimate, setEstimate] = useState<{
    estimatedTotalPaise: number;
    totalPrintedPages: number;
    totalBindings: number;
    breakdown: Array<{ stagedUploadId: number; itemTotalPaise: number; breakdownText: string }>;
  } | null>(null);

  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cloneWarnings, setCloneWarnings] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey] = useState(() => `ord_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

  // Load shops once
  useEffect(() => {
    apiFetch<{ shops: Shop[] }>('/shops')
      .then((res) => {
        setShops(res.shops);
        if (clonedDraft?.shopId) {
          setSelectedShopId(Number(clonedDraft.shopId));
        } else if (res.shops[0]) {
          setSelectedShopId(res.shops[0].id);
        }
      })
      .catch((err) => setSubmitError(err?.message ?? 'Could not load shops'));
  }, []);

  // Load live catalog whenever shop or live SSE changes
  useEffect(() => {
    if (!selectedShopId) return;
    apiFetch<{
      shop: Shop;
      services: ShopService[];
      pricingRules: PricingRule[];
      announcements: Announcement[];
      hasPlaceholderRates: boolean;
    }>(`/shops/${selectedShopId}/catalog`)
      .then((cat) => {
        setShop(cat.shop);
        setServices(cat.services);
        setPricingRules(cat.pricingRules);
        setAnnouncements(cat.announcements);
        setHasPlaceholderRates(cat.hasPlaceholderRates);
      })
      .catch(() => {});
  }, [selectedShopId, liveVersion]);

  const firstAvailable = (category: ShopService['category'], fallback: string) => {
    const match = services.find((s) => s.category === category && s.is_available === 1);
    return match ? match.option_key : fallback;
  };

  const makeDefaultConfig = (upload: StagedUpload): PrintConfigInput => ({
    stagedUploadId: upload.id,
    colorMode: firstAvailable('color_mode', 'bw'),
    printSides: upload.category === 'image' ? 'single' : firstAvailable('print_sides', 'single'),
    copies: 1,
    paperSize: firstAvailable('paper_size', 'A4'),
    pageRange: 'all',
    bindingType: 'none',
    slidesPerSheet: 1,
    photoOption: 'standard',
    fileNotes: '',
  });

  // Load cloned draft items if navigated from Clone / Reorder
  useEffect(() => {
    if (!clonedDraft) return;
    setStudentNotes(String(clonedDraft.studentNotes ?? ''));
    setCloneWarnings((clonedDraft.warnings as string[]) ?? []);
    const items = (clonedDraft.clonedItems as Array<{ upload: StagedUpload; config: PrintConfigInput }>) ?? [];
    setEntries(
      items.map((item, idx) => ({
        localId: `cloned_${idx}_${item.upload.id}`,
        filename: item.upload.originalFilename,
        progress: 100,
        status: 'ready',
        upload: item.upload,
        config: {
          ...item.config,
          stagedUploadId: item.upload.id,
        },
      }))
    );
  }, [clonedDraft]);

  const readyEntries = useMemo(
    () => entries.filter((e) => e.status === 'ready' && e.upload && e.config),
    [entries]
  );

  // Recalculate authoritative server estimate when configs or shop pricing update
  useEffect(() => {
    if (!selectedShopId || readyEntries.length === 0) {
      setEstimate(null);
      return;
    }

    const timer = setTimeout(() => {
      apiFetch<{
        estimatedTotalPaise: number;
        totalPrintedPages: number;
        totalBindings: number;
        breakdown: Array<{ stagedUploadId: number; itemTotalPaise: number; breakdownText: string }>;
      }>('/orders/estimate', {
        method: 'POST',
        body: JSON.stringify({
          shopId: selectedShopId,
          items: readyEntries.map((e) => e.config),
        }),
      })
        .then(setEstimate)
        .catch(() => {});
    }, 150);

    return () => clearTimeout(timer);
  }, [selectedShopId, readyEntries, pricingRules]);

  const startSingleUpload = async (localId: string, file: File) => {
    setEntries((prev) =>
      prev.map((e) => (e.localId === localId ? { ...e, status: 'uploading', progress: 0, error: undefined } : e))
    );

    try {
      const res = await uploadFileWithProgress<{ upload: StagedUpload }>(file, (pct) => {
        setEntries((prev) => prev.map((e) => (e.localId === localId ? { ...e, progress: pct } : e)));
      });

      setEntries((prev) =>
        prev.map((e) =>
          e.localId === localId
            ? {
                ...e,
                status: 'ready',
                progress: 100,
                upload: res.upload,
                config: makeDefaultConfig(res.upload),
              }
            : e
        )
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Upload failed';
      setEntries((prev) =>
        prev.map((e) => (e.localId === localId ? { ...e, status: 'error', error: msg } : e))
      );
    }
  };

  const handleFilePick = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const newEntries: UploadQueueEntry[] = files.map((file, idx) => ({
      localId: `up_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      file,
      filename: file.name,
      progress: 0,
      status: 'uploading',
    }));
    setEntries((prev) => [...prev, ...newEntries]);
    for (const entry of newEntries) {
      if (entry.file) void startSingleUpload(entry.localId, entry.file);
    }
  };

  const removeEntry = async (entry: UploadQueueEntry) => {
    setEntries((prev) => prev.filter((e) => e.localId !== entry.localId));
    if (entry.upload) {
      await apiFetch(`/uploads/${entry.upload.id}`, { method: 'DELETE' }).catch(() => {});
    }
  };

  const updateConfig = (localId: string, patch: Partial<PrintConfigInput>) => {
    setEntries((prev) =>
      prev.map((e) => (e.localId === localId && e.config ? { ...e, config: { ...e.config, ...patch } } : e))
    );
  };

  const applyFirstImageConfigToAllImages = () => {
    const firstImg = readyEntries.find((e) => e.upload?.category === 'image');
    if (!firstImg?.config) return;
    const tpl = firstImg.config;
    setEntries((prev) =>
      prev.map((e) =>
        e.upload?.category === 'image' && e.config
          ? {
              ...e,
              config: {
                ...e.config,
                colorMode: tpl.colorMode,
                paperSize: tpl.paperSize,
                copies: tpl.copies,
                photoOption: tpl.photoOption,
              },
            }
          : e
      )
    );
  };

  const handleSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedShopId || readyEntries.length === 0) return;
    setSubmitError(null);
    setSubmitting(true);

    try {
      const res = await apiFetch<{ order: { id: number } }>('/orders', {
        method: 'POST',
        body: JSON.stringify({
          shopId: selectedShopId,
          idempotencyKey,
          studentNotes: studentNotes || undefined,
          deadlineNote: deadlineNote || undefined,
          items: readyEntries.map((item) => item.config),
        }),
      });
      navigate(`/student/orders/${res.order.id}`);
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Order submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  const servicesByCat = (cat: ShopService['category']) => services.filter((s) => s.category === cat);
  const imageCount = readyEntries.filter((e) => e.upload?.category === 'image').length;
  const shopBlocked =
    shop &&
    (shop.operational_status === 'paused' ||
      (shop.operational_status === 'closed' && shop.allow_orders_when_closed !== 1));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <Link to="/student" className="btn btn-ghost btn-sm">
          <ArrowLeft size={16} /> Back to Dashboard
        </Link>
        {shop && <ShopStatusBadge status={shop.operational_status} />}
      </div>

      {shops.length > 1 && (
        <div className="card card-pad">
          <label className="label">Select Campus Print Shop</label>
          <select
            className="select"
            value={selectedShopId ?? ''}
            onChange={(e) => setSelectedShopId(Number(e.target.value))}
          >
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} — {s.location_text} ({s.operational_status.toUpperCase()})
              </option>
            ))}
          </select>
        </div>
      )}

      {shopBlocked && (
        <div className="alert alert-danger">
          <strong>
            {shop?.operational_status === 'paused'
              ? 'Orders Temporarily Paused:'
              : 'Shop Currently Closed:'}
          </strong>{' '}
          {shop?.operational_status === 'paused'
            ? 'The shopkeeper paused new order submissions temporarily due to queue load. Please wait and check back shortly.'
            : `Shop hours: ${shop?.opening_hours_text}. Orders are disabled until opening.`}
        </div>
      )}

      {announcements.map((a) => (
        <div key={a.id} className="alert alert-warning" style={{ display: 'flex', gap: 8 }}>
          <Megaphone size={17} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>{a.title}:</strong> {a.message}
          </div>
        </div>
      ))}

      {cloneWarnings.length > 0 && (
        <div className="alert alert-warning">
          <strong>Reorder Notes:</strong>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            {cloneWarnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="alert alert-info">
        <strong>Standard Campus Rates:</strong> ₹3.00 per printed page (single or double-sided) • Optional Binding: ₹40.00 per bound document.{' '}
        {hasPlaceholderRates ? 'Some custom options are still marked adjustable. ' : ''}
        Final order price is confirmed by the shopkeeper before payment.
      </div>

      {/* Zone 1: Multi-File Upload */}
      <div className="card card-pad">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>1. Upload Documents</h2>
            <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: '#475569' }}>
              Supports PDF, Word (DOC/DOCX), PowerPoint (PPT/PPTX), Excel/CSV, TXT/RTF, and Photos (JPG/PNG/WEBP). Tip: Export Word/Excel as PDF for 100% locked layout.
            </p>
          </div>
          <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
            <Upload size={16} /> Add Files
            <input
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                handleFilePick(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {entries.length === 0 ? (
          <label
            style={{
              marginTop: 14,
              border: '2px dashed #cbd5e1',
              borderRadius: 10,
              padding: 32,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              color: '#475569',
              cursor: 'pointer',
              background: '#f8fafc',
            }}
          >
            <FilePlus2 size={32} color="#2563eb" />
            <strong>Tap to select one or multiple files</strong>
            <span style={{ fontSize: '0.82rem' }}>Each file gets its own independent print settings</span>
            <input
              type="file"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                handleFilePick(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 14 }}>
            {entries.map((entry) => (
              <div
                key={entry.localId}
                style={{
                  border: '1px solid #e2e8f0',
                  borderRadius: 8,
                  padding: 12,
                  background: entry.status === 'error' ? '#fff1f2' : '#f8fafc',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>{entry.filename}</div>
                    {entry.upload && (
                      <div style={{ fontSize: '0.8rem', color: '#475569' }}>{entry.upload.analysisNote}</div>
                    )}
                    {entry.upload?.duplicateWarning && (
                      <div style={{ fontSize: '0.78rem', color: '#92400e', marginTop: 2 }}>
                        <AlertTriangle size={12} style={{ verticalAlign: 'middle' }} /> {entry.upload.duplicateWarning}
                      </div>
                    )}
                    {entry.status === 'error' && (
                      <div style={{ fontSize: '0.82rem', color: '#9f1239', marginTop: 3 }}>{entry.error}</div>
                    )}
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    {entry.status === 'uploading' && (
                      <span className="badge badge-indigo">Uploading {entry.progress}%</span>
                    )}
                    {entry.status === 'error' && entry.file && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => void startSingleUpload(entry.localId, entry.file!)}
                      >
                        <RotateCcw size={14} /> Retry
                      </button>
                    )}
                    {entry.upload && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() =>
                          setPreviewTarget({
                            title: entry.upload!.originalFilename,
                            extension: entry.upload!.extension,
                            category: entry.upload!.category,
                            hasConvertedPdf: entry.upload!.hasConvertedPdf,
                            previewData: entry.upload!.previewData,
                            analysisNote: entry.upload!.analysisNote,
                            rawStreamPath: `/uploads/${entry.upload!.id}/preview?raw=1`,
                            convertedStreamPath: `/uploads/${entry.upload!.id}/preview?raw=1&variant=converted`,
                          })
                        }
                      >
                        <Eye size={14} /> Preview
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void removeEntry(entry)}
                      aria-label={`Remove ${entry.filename}`}
                    >
                      <Trash2 size={15} color="#e11d48" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Zone 2: Per-File Configuration */}
      {readyEntries.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>2. Configure Printing Per File</h2>
            {imageCount > 1 && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={applyFirstImageConfigToAllImages}>
                <Copy size={14} /> Apply 1st Photo Settings to All {imageCount} Photos
              </button>
            )}
          </div>

          {readyEntries.map((entry) => {
            const up = entry.upload!;
            const cfg = entry.config!;
            const itemEst = estimate?.breakdown.find((b) => b.stagedUploadId === up.id);

            return (
              <div key={entry.localId} className="card card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>{up.originalFilename}</div>
                    <div style={{ fontSize: '0.8rem', color: '#475569' }}>
                      Type: {up.category.toUpperCase()} • {up.detectedPagesOrSlides ?? '?'} {up.category === 'presentation' ? 'slide(s)' : 'page(s)'}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="mono" style={{ fontWeight: 700, color: '#1d4ed8' }}>
                      {itemEst ? formatRupees(itemEst.itemTotalPaise) : '...'}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: '#64748b' }}>{itemEst?.breakdownText}</div>
                  </div>
                </div>

                <div className="grid-2">
                  {/* Color Mode */}
                  <div>
                    <span className="label">Print Color</span>
                    <div className="option-chip-grid">
                      {servicesByCat('color_mode').map((svc) => {
                        const disabled = svc.is_available !== 1;
                        return (
                          <button
                            key={svc.id}
                            type="button"
                            disabled={disabled}
                            className={`option-chip ${cfg.colorMode === svc.option_key ? 'selected' : ''} ${
                              disabled ? 'disabled-service' : ''
                            }`}
                            onClick={() => updateConfig(entry.localId, { colorMode: svc.option_key })}
                          >
                            <div>{svc.display_name}</div>
                            {disabled && (
                              <div style={{ fontSize: '0.72rem' }}>
                                Unavailable{svc.unavailable_reason ? `: ${svc.unavailable_reason}` : ''}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Print Sides (Hide for single images unless needed) */}
                  {up.category !== 'image' && (
                    <div>
                      <span className="label">Print Sides</span>
                      <div className="option-chip-grid">
                        {servicesByCat('print_sides').map((svc) => {
                          const disabled = svc.is_available !== 1;
                          return (
                            <button
                              key={svc.id}
                              type="button"
                              disabled={disabled}
                              className={`option-chip ${cfg.printSides === svc.option_key ? 'selected' : ''} ${
                                disabled ? 'disabled-service' : ''
                              }`}
                              onClick={() => updateConfig(entry.localId, { printSides: svc.option_key })}
                            >
                              <div>{svc.display_name}</div>
                              {disabled && (
                                <div style={{ fontSize: '0.72rem' }}>
                                  Unavailable{svc.unavailable_reason ? `: ${svc.unavailable_reason}` : ''}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Paper Size */}
                  <div>
                    <span className="label">Paper Size</span>
                    <div className="option-chip-grid">
                      {servicesByCat('paper_size').map((svc) => {
                        const disabled = svc.is_available !== 1;
                        return (
                          <button
                            key={svc.id}
                            type="button"
                            disabled={disabled}
                            className={`option-chip ${cfg.paperSize === svc.option_key ? 'selected' : ''} ${
                              disabled ? 'disabled-service' : ''
                            }`}
                            onClick={() => updateConfig(entry.localId, { paperSize: svc.option_key })}
                          >
                            <div>{svc.display_name}</div>
                            {disabled && (
                              <div style={{ fontSize: '0.72rem' }}>
                                Unavailable{svc.unavailable_reason ? `: ${svc.unavailable_reason}` : ''}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Binding (Adaptive: hide for single images) */}
                  {up.category !== 'image' && (
                    <div>
                      <span className="label">Binding</span>
                      <div className="option-chip-grid">
                        {servicesByCat('binding').map((svc) => {
                          const disabled = svc.is_available !== 1;
                          return (
                            <button
                              key={svc.id}
                              type="button"
                              disabled={disabled}
                              className={`option-chip ${cfg.bindingType === svc.option_key ? 'selected' : ''} ${
                                disabled ? 'disabled-service' : ''
                              }`}
                              onClick={() => updateConfig(entry.localId, { bindingType: svc.option_key })}
                            >
                              <div>{svc.display_name}</div>
                              {disabled && (
                                <div style={{ fontSize: '0.72rem' }}>
                                  Unavailable{svc.unavailable_reason ? `: ${svc.unavailable_reason}` : ''}
                                </div>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Copies + File-Type Specific Options */}
                  <div className="grid-2">
                    <div>
                      <label className="label">Copies</label>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        className="input mono"
                        value={cfg.copies}
                        onChange={(e) =>
                          updateConfig(entry.localId, { copies: Math.max(1, Number(e.target.value) || 1) })
                        }
                      />
                    </div>

                    {up.category === 'presentation' && (
                      <div>
                        <label className="label">Slides Per Sheet</label>
                        <select
                          className="select"
                          value={cfg.slidesPerSheet}
                          onChange={(e) => updateConfig(entry.localId, { slidesPerSheet: Number(e.target.value) })}
                        >
                          <option value={1}>1 slide / page</option>
                          <option value={2}>2 slides / page</option>
                          <option value={4}>4 slides / page</option>
                          <option value={6}>6 slides / page</option>
                          <option value={9}>9 slides / page</option>
                        </select>
                      </div>
                    )}

                    {up.category === 'image' && (
                      <div>
                        <label className="label">Photo Paper Option</label>
                        <select
                          className="select"
                          value={cfg.photoOption}
                          onChange={(e) =>
                            updateConfig(entry.localId, {
                              photoOption: e.target.value as 'standard' | 'photo_paper',
                            })
                          }
                        >
                          <option value="standard">Standard Paper Fit</option>
                          <option
                            value="photo_paper"
                            disabled={
                              services.find((s) => s.category === 'special' && s.option_key === 'photo_print')
                                ?.is_available !== 1
                            }
                          >
                            Photo Paper Print
                          </option>
                        </select>
                      </div>
                    )}

                    {(up.category === 'pdf' || up.category === 'word' || up.category === 'presentation') && (
                      <div>
                        <label className="label">Page / Slide Range</label>
                        <input
                          className="input mono"
                          value={cfg.pageRange}
                          onChange={(e) => updateConfig(entry.localId, { pageRange: e.target.value })}
                          placeholder="all or 1-5, 8"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="label">Instructions for This File (Optional)</label>
                    <input
                      className="input"
                      value={cfg.fileNotes}
                      onChange={(e) => updateConfig(entry.localId, { fileNotes: e.target.value })}
                      placeholder="e.g. Leave page 1 unprinted or landscape orientation"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Zone 3: Review & Submit */}
      {readyEntries.length > 0 && (
        <form className="card card-pad" onSubmit={handleSubmitOrder} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 style={{ margin: 0, fontSize: '1.1rem' }}>3. Review Summary & Submit</h2>

          <div className="grid-2">
            <div>
              <label className="label">General Order Notes (Optional)</label>
              <input
                className="input"
                value={studentNotes}
                onChange={(e) => setStudentNotes(e.target.value)}
                placeholder="e.g. Put all files in one folder/clip together"
              />
            </div>
            <div>
              <label className="label">Class / Submission Time Note (Optional)</label>
              <input
                className="input"
                value={deadlineNote}
                onChange={(e) => setDeadlineNote(e.target.value)}
                placeholder="e.g. Lab submission at 2:00 PM"
              />
            </div>
          </div>

          {submitError && <div className="alert alert-danger">{submitError}</div>}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              paddingTop: 10,
              borderTop: '1px solid #e2e8f0',
            }}
          >
            <div>
              <div style={{ fontSize: '0.84rem', color: '#475569' }}>
                Estimated Total ({readyEntries.length} file{readyEntries.length > 1 ? 's' : ''}
                {estimate
                  ? ` • ${estimate.totalPrintedPages} printed page${estimate.totalPrintedPages > 1 ? 's' : ''}${
                      estimate.totalBindings > 0
                        ? ` + ${estimate.totalBindings} binding${estimate.totalBindings > 1 ? 's' : ''}`
                        : ''
                    }`
                  : ''}
                )
              </div>
              <div className="mono" style={{ fontSize: '1.45rem', fontWeight: 700, color: '#0f172a' }}>
                {estimate ? formatRupees(estimate.estimatedTotalPaise) : 'Calculating...'}
              </div>
              <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                No payment is charged now. You pay only after shopkeeper reviews and confirms final price.
              </div>
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting || Boolean(shopBlocked)}
              style={{ minWidth: 210 }}
            >
              {submitting ? 'Submitting Order...' : 'Submit Order for Review'}
            </button>
          </div>
        </form>
      )}

      <FilePreviewModal target={previewTarget} onClose={() => setPreviewTarget(null)} />
    </div>
  );
}
