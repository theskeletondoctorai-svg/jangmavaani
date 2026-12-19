export interface PushStatus {
  supported: boolean;
  serverEnabled: boolean;
  subscribed: boolean;
  iosNeedsPwa: boolean;
}

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const clean = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function isIosNonStandalone(): boolean {
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  return isIos && !standalone;
}

export async function getPushStatus(): Promise<PushStatus> {
  const iosNeedsPwa = isIosNonStandalone();
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  let serverEnabled = false;
  try {
    const res = await fetch('/api/push/public-key', { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { enabled?: boolean };
      serverEnabled = data.enabled === true;
    }
  } catch {
    serverEnabled = false;
  }

  if (!supported) {
    return { supported: false, serverEnabled, subscribed: false, iosNeedsPwa };
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    return { supported: true, serverEnabled, subscribed: Boolean(sub), iosNeedsPwa };
  } catch {
    return { supported: true, serverEnabled, subscribed: false, iosNeedsPwa };
  }
}

export async function enableWebPush(): Promise<{ ok: boolean; message: string }> {
  if (isIosNonStandalone()) {
    return {
      ok: false,
      message: 'On iPhone/iPad, tap Share → Add to Home Screen first to enable Push Pings.',
    };
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { ok: false, message: 'Push notifications are not supported on this browser.' };
  }

  const keyRes = await fetch('/api/push/public-key', { cache: 'no-store' });
  if (!keyRes.ok) return { ok: false, message: 'Could not reach push key endpoint.' };
  const keyData = (await keyRes.json()) as { enabled?: boolean; publicKey?: string | null };
  if (!keyData.enabled || !keyData.publicKey) {
    return { ok: false, message: 'Server VAPID keys are not configured yet.' };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, message: 'Notification permission was denied.' };
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: base64UrlToUint8Array(keyData.publicKey) as BufferSource,
    });
  }

  const res = await fetch('/api/push/subscribe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sub.toJSON()),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    return { ok: false, message: err.error || 'Failed to save push subscription.' };
  }
  return { ok: true, message: 'Lock-Screen Push Pings enabled!' };
}

export async function disableWebPush(): Promise<{ ok: boolean; message: string }> {
  if (!('serviceWorker' in navigator)) return { ok: true, message: 'Push disabled.' };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  const endpoint = sub?.endpoint ?? '';
  if (sub) {
    await sub.unsubscribe().catch(() => {});
  }
  await fetch('/api/push/unsubscribe', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint }),
  }).catch(() => {});
  return { ok: true, message: 'Lock-Screen Push Pings turned off.' };
}
