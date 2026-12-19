export type FriendStatus = 'none' | 'pending_out' | 'pending_in' | 'accepted';

export interface AuthUserProfile {
  id: string;
  username: string;
  displayName: string;
  avatarKey?: string | null;
  statusText?: string | null;
  online: boolean;
  status?: 'online' | 'in_room' | 'chess_match' | 'watch_party' | 'german_drill' | 'offline';
  roomCode?: string | null;
  friendStatus?: FriendStatus;
}

export interface DmReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

export interface DmReplyQuote {
  id: string;
  senderUsername: string;
  kind: string;
  body: string;
}

export interface FriendsListResponse {
  friends: AuthUserProfile[];
  incoming: AuthUserProfile[];
  outgoing: AuthUserProfile[];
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
  lastKind: 'text' | 'image' | 'voice' | 'room_invite';
  lastPreview: string;
  unreadCount: number;
}

export interface DmMessage {
  id: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName?: string;
  senderAvatarKey?: string | null;
  recipientUsername?: string;
  mine: boolean;
  kind: 'text' | 'image' | 'voice' | 'room_invite';
  body: string | null;
  mediaKey: string | null;
  roomCode: string | null;
  replyTo?: DmReplyQuote | null;
  reactions?: DmReaction[];
  createdAt: number;
  readAt: number | null;
}

export interface GroupPinnedMessage {
  id: string;
  senderUsername: string;
  kind: string;
  body: string;
}

export interface GroupSummary {
  id: string;
  name: string;
  emoji: string;
  role: 'owner' | 'member';
  memberCount: number;
  pinnedMessageId: string | null;
  pinnedMessage?: GroupPinnedMessage | null;
  lastKind?: string;
  lastPreview?: string;
  lastMessageAt: number;
  unreadCount?: number;
}

export interface GroupMemberProfile extends AuthUserProfile {
  role: 'owner' | 'member';
}

export interface GroupMessage {
  id: string;
  groupId: string;
  groupName?: string;
  groupEmoji?: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName?: string;
  senderAvatarKey?: string | null;
  mine: boolean;
  kind: 'text' | 'image' | 'voice' | 'room_invite';
  body: string | null;
  mediaKey: string | null;
  roomCode: string | null;
  replyTo?: DmReplyQuote | null;
  reactions?: DmReaction[];
  createdAt: number;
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
  patch: Partial<UserMemoryData>, owner?:string
): Promise<{ memory: UserMemoryData }> {
  const res = await fetch('/api/me/memory', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({...patch, owner}),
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

export async function updateMyProfile(patch: {
  displayName?: string;
  statusText?: string | null;
  avatarKey?: string | null;
}): Promise<{ user: AuthUserProfile }> {
  const res = await fetch('/api/me/profile', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return readJsonOrThrow<{ user: AuthUserProfile }>(res);
}

export async function sendDmMessage(
  username: string,
  payload:
    | { kind: 'text'; body: string; replyToId?: string }
    | { kind: 'image'; mediaKey: string; body?: string; replyToId?: string }
    | { kind: 'voice'; mediaKey: string; replyToId?: string }
    | { kind: 'room_invite'; roomCode: string; chess?: boolean }
): Promise<{ message: DmMessage }> {
  const res = await fetch(`/api/messages/${encodeURIComponent(username)}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow<{ message: DmMessage }>(res);
}

export async function reactToDmMessage(
  username: string,
  messageId: string,
  emoji: string
): Promise<{ reactions: DmReaction[] }> {
  const res = await fetch(`/api/messages/${encodeURIComponent(username)}/react`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId, emoji }),
  });
  return readJsonOrThrow<{ reactions: DmReaction[] }>(res);
}

export async function fetchFriends(): Promise<FriendsListResponse> {
  const res = await fetch('/api/friends', {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return readJsonOrThrow<FriendsListResponse>(res);
}

export async function sendFriendRequest(username: string): Promise<{ status: FriendStatus }> {
  const res = await fetch('/api/friends/request', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  });
  return readJsonOrThrow<{ status: FriendStatus }>(res);
}

export async function respondFriendRequest(
  username: string,
  accept: boolean
): Promise<{ status: string }> {
  const res = await fetch('/api/friends/respond', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, accept }),
  });
  return readJsonOrThrow<{ status: string }>(res);
}

export async function removeFriend(username: string): Promise<{ status: string }> {
  const res = await fetch(`/api/friends/${encodeURIComponent(username)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  return readJsonOrThrow<{ status: string }>(res);
}

export async function compressImageForDm(file: File): Promise<File> {
  const maxBytes = 295 * 1024;
  const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(file).catch(() => null) : null;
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
          return new File([blob], blob.type === 'image/png' ? 'photo.png' : 'photo.webp', { type: blob.type });
        }
      }
      const pngFallback = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png')
      );
      if (pngFallback && pngFallback.size > 0 && pngFallback.size <= maxBytes) {
        return new File([pngFallback], 'photo.png', { type: 'image/png' });
      }
    }
    throw new Error('Image is still over 300 KB after compression.');
  } finally {
    bitmap.close();
  }
}

export async function compressAvatarFile(file: File): Promise<File> {
  const maxBytes = 60 * 1024;
  const bitmap = typeof createImageBitmap === 'function' ? await createImageBitmap(file).catch(() => null) : null;
  if (!bitmap) {
    if (file.size <= maxBytes) return file;
    throw new Error('Could not decode avatar image.');
  }
  try {
    const size = 160;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable.');
    const minSide = Math.min(bitmap.width, bitmap.height);
    const sx = (bitmap.width - minSide) * 0.5;
    const sy = (bitmap.height - minSide) * 0.5;
    ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
    for (const q of [0.85, 0.72, 0.58, 0.42]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/webp', q)
      );
      if (blob && blob.size > 0 && blob.size <= maxBytes) {
        return new File([blob], blob.type === 'image/png' ? 'avatar.png' : 'avatar.webp', { type: blob.type });
      }
    }
    const jpg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.72));
    if (jpg && jpg.size > 0 && jpg.size <= maxBytes) {
      return new File([jpg], 'avatar.jpg', { type: 'image/jpeg' });
    }
    throw new Error('Avatar could not be compressed under 60 KB.');
  } finally {
    bitmap.close();
  }
}

export async function uploadMediaFile(
  file: File,
  kind: 'image' | 'voice' | 'avatar' = 'image'
): Promise<string> {
  const prepared =
    kind === 'avatar'
      ? await compressAvatarFile(file)
      : kind === 'image'
        ? await compressImageForDm(file)
        : file;
  const form = new FormData();
  form.append('kind', kind);
  form.append('file', prepared, prepared.name);
  const res = await fetch('/api/messages/upload', {
    method: 'POST',
    credentials: 'same-origin',
    body: form,
  });
  const data = await readJsonOrThrow<{ mediaKey: string }>(res);
  return data.mediaKey;
}

export async function uploadDmImage(file: File): Promise<string> {
  return uploadMediaFile(file, 'image');
}

export async function fetchGroups(): Promise<GroupSummary[]> {
  const res = await fetch('/api/groups', { credentials: 'same-origin', cache: 'no-store' });
  const data = await readJsonOrThrow<{ groups: GroupSummary[] }>(res);
  return Array.isArray(data.groups) ? data.groups : [];
}

export async function createGroup(
  name: string,
  emoji: string,
  usernames: string[]
): Promise<{ group: GroupSummary }> {
  const res = await fetch('/api/groups', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, emoji, usernames }),
  });
  return readJsonOrThrow<{ group: GroupSummary }>(res);
}

export async function fetchGroupMessages(
  groupId: string
): Promise<{ group: GroupSummary; members: GroupMemberProfile[]; messages: GroupMessage[] }> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/messages?limit=50`, {
    credentials: 'same-origin',
    cache: 'no-store',
  });
  return readJsonOrThrow<{ group: GroupSummary; members: GroupMemberProfile[]; messages: GroupMessage[] }>(res);
}

export async function sendGroupMessage(
  groupId: string,
  payload:
    | { kind: 'text'; body: string; replyToId?: string }
    | { kind: 'image'; mediaKey: string; body?: string; replyToId?: string }
    | { kind: 'voice'; mediaKey: string; replyToId?: string }
    | { kind: 'room_invite'; roomCode: string }
): Promise<{ message: GroupMessage }> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/messages`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readJsonOrThrow<{ message: GroupMessage }>(res);
}

export async function reactToGroupMessage(
  groupId: string,
  messageId: string,
  emoji: string
): Promise<{ reactions: DmReaction[] }> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/react`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId, emoji }),
  });
  return readJsonOrThrow<{ reactions: DmReaction[] }>(res);
}

export async function pinGroupMessage(
  groupId: string,
  messageId: string | null
): Promise<{ pinnedMessageId: string | null; pinnedMessage: GroupPinnedMessage | null }> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/pin`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId }),
  });
  return readJsonOrThrow<{ pinnedMessageId: string | null; pinnedMessage: GroupPinnedMessage | null }>(res);
}

export async function addGroupMember(groupId: string, username: string): Promise<void> {
  const res = await fetch(`/api/groups/${encodeURIComponent(groupId)}/members`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username }),
  });
  await readJsonOrThrow<Record<string, unknown>>(res);
}

export async function removeGroupMember(groupId: string, username: string): Promise<{ deletedGroup: boolean }> {
  const res = await fetch(
    `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(username)}`,
    { method: 'DELETE', credentials: 'same-origin' }
  );
  return readJsonOrThrow<{ deletedGroup: boolean }>(res);
}

export async function sendGroupTyping(groupId: string, active: boolean): Promise<void> {
  await fetch(`/api/groups/${encodeURIComponent(groupId)}/typing`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ active }),
  }).catch(() => {});
}

export function buildHubWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/hub/ws`;
}

export function buildMediaUrl(mediaKey: string): string {
  return `/api/media/${encodeURIComponent(mediaKey)}`;
}
