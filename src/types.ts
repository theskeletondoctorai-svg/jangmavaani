export type ConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'peer-left'
  | 'offline';

export type VideoQuality = 'light' | 'balanced' | 'clear';

export interface RecentRoom {
  code: string;
  lastJoined: number;
  peersHint?: number;
}

export interface RoomMember {
  peerId: string;
  slot: number;
  name: string;
  mic: boolean;
  cam: boolean;
  screen: boolean;
  ready: boolean;
  volume: number;
  localMuted?: boolean;
  rttMs: number | null;
  lastPongAt: number;
  firstPingAt: number;
  pc: RTCPeerConnection | null;
  dc: RTCDataChannel | null;
  stream: MediaStream | null;
  analyser: AnalyserNode | null;
  audioSource: MediaStreamAudioSourceNode | null;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  lastIceRestartAt: number;
  lastDataRate: number[];
  pendingCandidates?: RTCIceCandidateInit[];
}

export type ActivityKind = 'poll' | 'riddle' | 'prompt';

export interface RoomActivity {
  id: string;
  ownerPeerId: string;
  ownerName: string;
  kind: ActivityKind;
  question: string;
  options: string[];
  index: number;
  revealed: boolean;
  revision: number;
  votes: Map<string, number>;
  myVote?: number;
}

export interface ChatQuote {
  name: string;
  text: string;
}

export interface ChatMessage {
  id: string;
  senderName: string;
  text: string;
  mine: boolean;
  ownerPeerId: string;
  quote?: ChatQuote | null;
  image?: string;
  audioUrl?: string;
  reactions: Map<string, string>;
  expectedPeers: Set<string>;
  acks: Set<string>;
  wsDelivery?: 'saved' | 'relayed';
  timestamp: number;
}
