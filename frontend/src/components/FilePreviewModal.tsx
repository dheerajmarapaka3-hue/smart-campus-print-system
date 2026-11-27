import { useEffect, useState } from 'react';
import { Download, FileText, X } from 'lucide-react';
import { fetchProtectedBlobUrl } from '../api/client';

export interface PreviewTarget {
  title: string;
  extension: string;
  category: string;
  hasConvertedPdf: boolean;
  previewData: Record<string, unknown>;
  analysisNote?: string | null;
  rawStreamPath: string;
  convertedStreamPath?: string;
  downloadOriginalPath?: string;
  downloadConvertedPath?: string;
  filesPurged?: boolean;
}

export function FilePreviewModal({
  target,
  onClose,
}: {
  target: PreviewTarget | null;
  onClose: () => void;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setError(null);
    setBlobUrl(null);

    if (target.filesPurged) {
      setError('Files for this completed/archived order were deleted after the privacy retention period.');
      return;
    }

    const shouldLoadBinary =
      target.category === 'pdf' ||
      target.category === 'image' ||
      (target.hasConvertedPdf && target.convertedStreamPath);

    if (!shouldLoadBinary) return;

    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);

    const pathToFetch =
      target.hasConvertedPdf && target.convertedStreamPath
        ? target.convertedStreamPath
        : target.rawStreamPath;

    fetchProtectedBlobUrl(pathToFetch)
      .then((res) => {
        createdUrl = res.url;
        if (active) setBlobUrl(res.url);
      })
      .catch((err) => {
        if (active) setError(err?.message ?? 'Could not load document preview');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [target]);

  if (!target) return null;

  const triggerDownload = async (apiPath: string, fallbackName: string) => {
    try {
      const res = await fetchProtectedBlobUrl(apiPath);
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

  const p = target.previewData ?? {};
  const showPdfFrame = (target.category === 'pdf' || target.hasConvertedPdf) && blobUrl;
  const showImage = target.category === 'image' && blobUrl;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <FileText size={18} />
            <div>
              <div style={{ fontWeight: 700, fontSize: '0.96rem' }}>{target.title}</div>
              {target.analysisNote && (
                <div style={{ fontSize: '0.8rem', color: '#475569' }}>{target.analysisNote}</div>
              )}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {target.downloadConvertedPath && target.hasConvertedPdf && !target.filesPurged && (
              <button
                className="btn btn-primary btn-sm"
                onClick={() => triggerDownload(target.downloadConvertedPath!, `${target.title}.pdf`)}
              >
                <Download size={14} /> Converted PDF
              </button>
            )}
            {target.downloadOriginalPath && !target.filesPurged && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => triggerDownload(target.downloadOriginalPath!, target.title)}
              >
                <Download size={14} /> Original
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Close preview">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {loading && <div className="alert alert-info">Loading document preview...</div>}
          {error && <div className="alert alert-warning">{error}</div>}

          {showPdfFrame && (
            <iframe
              title={target.title}
              src={blobUrl!}
              style={{ width: '100%', height: '65vh', border: '1px solid #e2e8f0', borderRadius: 8 }}
            />
          )}

          {showImage && (
            <div style={{ textAlign: 'center' }}>
              <img
                src={blobUrl!}
                alt={target.title}
                style={{ maxWidth: '100%', maxHeight: '65vh', borderRadius: 8, border: '1px solid #e2e8f0' }}
              />
            </div>
          )}

          {!showPdfFrame && !showImage && !loading && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {p.kind === 'word' && typeof p.htmlPreview === 'string' && p.htmlPreview && (
                <div
                  style={{
                    padding: 16,
                    border: '1px solid #e2e8f0',
                    borderRadius: 8,
                    background: '#ffffff',
                    maxHeight: '58vh',
                    overflowY: 'auto',
                  }}
                  dangerouslySetInnerHTML={{ __html: p.htmlPreview }}
                />
              )}

              {p.kind === 'presentation' && Array.isArray(p.slidePreviews) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {(p.slidePreviews as Array<{ slideNumber: number; text: string }>).map((sl) => (
                    <div
                      key={sl.slideNumber}
                      style={{
                        padding: 10,
                        border: '1px solid #e2e8f0',
                        borderRadius: 8,
                        background: '#f8fafc',
                      }}
                    >
                      <strong>Slide {sl.slideNumber}:</strong>{' '}
                      <span style={{ color: '#475569' }}>{sl.text}</span>
                    </div>
                  ))}
                </div>
              )}

              {p.kind === 'spreadsheet' && Array.isArray(p.previews) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {(p.previews as Array<{ name: string; rows: string[][]; rowCount: number; colCount: number }>).map(
                    (sheet) => (
                      <div key={sheet.name}>
                        <div style={{ fontWeight: 600, marginBottom: 6 }}>
                          Sheet: {sheet.name} ({sheet.rowCount} rows × {sheet.colCount} cols)
                        </div>
                        <div className="table-wrap" style={{ border: '1px solid #e2e8f0', borderRadius: 6 }}>
                          <table>
                            <tbody>
                              {sheet.rows.map((row, idx) => (
                                <tr key={idx}>
                                  {row.map((cell, cIdx) => (
                                    <td key={cIdx}>{cell}</td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )
                  )}
                </div>
              )}

              {p.kind === 'text' && typeof p.textSnippet === 'string' && (
                <pre
                  style={{
                    whiteSpace: 'pre-wrap',
                    background: '#f8fafc',
                    padding: 14,
                    borderRadius: 8,
                    border: '1px solid #e2e8f0',
                    maxHeight: '55vh',
                    overflowY: 'auto',
                    fontSize: '0.85rem',
                  }}
                >
                  {p.textSnippet}
                </pre>
              )}

              {!p.htmlPreview && !p.slidePreviews && !p.previews && !p.textSnippet && (
                <div className="alert alert-info">
                  Inline browser preview is unavailable for this format ({target.extension.toUpperCase()}). Use the{' '}
                  <strong>Download Original</strong> button above to inspect the file directly.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
