const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '/api';
const TOKEN_KEY = 'hitam_print_auth_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch {
    throw new ApiError(0, 'Unable to reach server. Please check your internet connection and retry.');
  }

  const contentType = response.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await response.json() : null;

  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.error ?? `Request failed (${response.status})`,
      data?.code
    );
  }

  return data as T;
}

export function uploadFileWithProgress<T>(
  file: File,
  onProgress: (percent: number) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE}/uploads`);
    const token = getStoredToken();
    if (token) {
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    }

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const parsed = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(parsed as T);
        } else {
          reject(new ApiError(xhr.status, parsed.error ?? 'Upload failed', parsed.code));
        }
      } catch {
        reject(new ApiError(xhr.status, 'Upload response could not be parsed'));
      }
    };

    xhr.onerror = () => {
      reject(new ApiError(0, 'Network disconnected during file upload. Click Retry to send again.'));
    };

    xhr.ontimeout = () => {
      reject(new ApiError(408, 'Upload timed out on slow network. Click Retry to try again.'));
    };

    const formData = new FormData();
    formData.append('file', file);
    xhr.send(formData);
  });
}

export async function fetchProtectedBlobUrl(apiPath: string): Promise<{ url: string; filename?: string }> {
  const token = getStoredToken();
  const res = await fetch(`${API_BASE}${apiPath}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let msg = 'Could not load document';
    try {
      const json = await res.json();
      msg = json.error ?? msg;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, msg);
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') ?? '';
  const match = cd.match(/filename="([^"]+)"/);
  return {
    url: URL.createObjectURL(blob),
    filename: match?.[1],
  };
}

export function createSseConnection(onEvent: (eventName: string, data: unknown) => void): () => void {
  const token = getStoredToken();
  if (!token) return () => {};

  const source = new EventSource(`${API_BASE}/events/stream?token=${encodeURIComponent(token)}`);
  const events = ['notification', 'order_updated', 'shop_order_event', 'shop_updated'];

  for (const name of events) {
    source.addEventListener(name, (ev) => {
      try {
        onEvent(name, JSON.parse((ev as MessageEvent).data));
      } catch {
        onEvent(name, {});
      }
    });
  }

  return () => {
    source.close();
  };
}

export function formatRupees(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return '—';
  return `₹${(paise / 100).toFixed(2)}`;
}
