export interface AuthUserProfile {
  id: string;
  username: string;
  displayName: string;
  online: boolean;
  status?: 'online' | 'in_room' | 'offline';
}

export interface UserMemoryData {
  german: Record<string, unknown>;
  chess: Record<string, unknown>;
  preferences: Record<string, unknown>;
}

export interface MeResponse {
  user: AuthUserProfile | null;
  memory: UserMemoryData | null;
}

export interface DmThreadSummary {
  conversationId: string;
  lastMessageAt: number;
  peer: AuthUserProfile;
  lastKind: 'text' | 'image' | 'room_invite';
  lastPreview: string;
  unreadCount: number;
}

export interface DmMessage {
  id: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName?: string;
  recipientUsername?: string;
  mine: boolean;
  kind: 'text' | 'image' | 'room_invite';
  body: string | null;
  mediaKey: string | null;
  roomCode: string | null;
  createdAt: number;
  readAt: number | null;
}

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status}).`);
  }
  return data;
}

export async function fetchMe(): Promise<MeResponse> {
  const res = await fetch('/api/me', {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return readJsonOrThrow<MeResponse>(res);
}

export async function registerAccount(
  username: string,
  displayName: string,
  password: string
): Promise<MeResponse> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, displayName, password }),
  });
  return readJsonOrThrow<MeResponse>(res);
}

export async function loginAccount(
  username: string,
  password: string
): Promise<MeResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return readJsonOrThrow<MeResponse>(res);
}

export async function logoutAccount(): Promise<void> {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
  });
  await readJsonOrThrow<{ ok: boolean }>(res);
}

export async function saveUserMemory(
  patch: Partial<UserMemoryData>
): Promise<{ memory: UserMemoryData }> {
  const res = await fetch('/api/me/memory', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return readJsonOrThrow<{ memory: UserMemoryData }>(res);
}

export async function searchUsers(query: string): Promise<AuthUserProfile[]> {
  const res = await fetch(`/api/users/search?q=${encodeURIComponent(query)}`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await readJsonOrThrow<{ users: AuthUserProfile[] }>(res);
  return Array.isArray(data.users) ? data.users : [];
}

export async function fetchThreads(): Promise<DmThreadSummary[]> {
  const res = await fetch('/api/messages/threads', {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await readJsonOrThrow<{ threads: DmThreadSummary[] }>(res);
  return Array.isArray(data.threads) ? data.threads : [];
}

export async function fetchMessages(
  username: string,
  before?: number
): Promise<{ peer: AuthUserProfile; messages: DmMessage[] }> {
  const qs = before ? `?limit=50&before=${encodeURIComponent(String(before))}` : '?limit=50';
  const res = await fetch(`/api/messages/${encodeURIComponent(username)}${qs}`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return readJsonOrThrow<{ peer: AuthUserProfile; messages: DmMessage[] }>(res);
}

export async function sendDmMessage(
  username: string,
  payload:
    | { kind: 'text'; body: string }
    | { kind: 'image'; mediaKey: string; body?: string }
    | { kind: 'room_invite'; roomCode: string }
): Promise<{ message: DmMessage }> {
  const res = await fetch(`/api/messages/${encodeURIComponent(username)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow<{ message: DmMessage }>(res);
}

export async function compressImageForDm(file: File): Promise<File> {
  const maxBytes = 295 * 1024;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    if (file.size <= maxBytes) return file;
    throw new Error('Could not decode image file under 300 KB.');
  }
  try {
    for (const maxDim of [1080, 820, 600, 420]) {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.drawImage(bitmap, 0, 0, width, height);

      for (const q of [0.82, 0.68, 0.52, 0.38]) {
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/webp', q)
        );
        if (blob && blob.size > 0 && blob.size <= maxBytes) {
          return new File([blob], 'photo.webp', { type: 'image/webp' });
        }
      }
      const jpgFallback = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.56)
      );
      if (jpgFallback && jpgFallback.size > 0 && jpgFallback.size <= maxBytes) {
        return new File([jpgFallback], 'photo.jpg', { type: 'image/jpeg' });
      }
    }
    throw new Error('Image is still over 300 KB after compression.');
  } finally {
    bitmap.close();
  }
}

export async function uploadDmImage(file: File): Promise<string> {
  const prepared = await compressImageForDm(file);
  const form = new FormData();
  form.append('file', prepared, prepared.name);
  const res = await fetch('/api/messages/upload', {
    method: 'POST',
    credentials: 'same-origin',
    body: form,
  });
  const data = await readJsonOrThrow<{ mediaKey: string }>(res);
  return data.mediaKey;
}

export function buildHubWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/hub/ws`;
}

export function buildMediaUrl(mediaKey: string): string {
  return `/api/media/${encodeURIComponent(mediaKey)}`;
}
