import type {
  ClientToServerEvents,
  Participant,
  RoomSnapshot,
  ServerToClientEvents,
} from '../../shared/types.js';

export type TransportSelectionMode = 'auto' | 'socketio' | 'p2p' | 'p2p-local';
export type ResolvedTransportKind = 'socketio' | 'p2p' | 'p2p-local';

export interface PeerDataConnection {
  readonly peerId: string;
  readonly open: boolean;
  send: (data: unknown) => void;
  close: () => void;
  onData: (handler: (data: unknown) => void) => () => void;
  onOpen: (handler: () => void) => () => void;
  onClose: (handler: () => void) => () => void;
  onError: (handler: (err: Error) => void) => () => void;
}

export interface PeerDriverError extends Error {
  type?: string;
}

export interface PeerNode {
  readonly id: string;
  readonly destroyed: boolean;
  connect: (targetPeerId: string) => PeerDataConnection;
  onIncomingConnection: (handler: (conn: PeerDataConnection) => void) => () => void;
  onDisconnected: (handler: () => void) => () => void;
  onError: (handler: (err: PeerDriverError) => void) => () => void;
  destroy: () => void;
}

export interface PeerTransportDriver {
  readonly name: 'peerjs' | 'local';
  acquirePeer: (requestedId: string) => Promise<PeerNode>;
}

export interface P2PFileMetaMessage {
  kind: 'file:meta';
  transferId: string;
  fileId: string;
  canonicalUrl: string;
  fileName: string;
  title: string;
  mimeType: string;
  totalBytes: number;
  totalChunks: number;
  senderSocketId: string;
}

export interface P2PFileChunkMessage {
  kind: 'file:chunk';
  transferId: string;
  fileId: string;
  chunkIndex: number;
  dataBase64: string;
}

export interface P2PFileCompleteMessage {
  kind: 'file:complete';
  transferId: string;
  fileId: string;
  canonicalUrl: string;
}

export interface P2PFileRequestAllMessage {
  kind: 'file:request-all';
  requesterSocketId: string;
}

export type P2PFileProtocolMessage =
  | P2PFileMetaMessage
  | P2PFileChunkMessage
  | P2PFileCompleteMessage
  | P2PFileRequestAllMessage;

export interface P2PRpcRequestMessage {
  kind: 'rpc:request';
  reqId: string;
  fromSocketId: string;
  event: keyof ClientToServerEvents;
  args: unknown[];
}

export interface P2PRpcAckMessage {
  kind: 'rpc:ack';
  reqId: string;
  response?: unknown;
}

export interface P2PRejoinMessage {
  kind: 'room:rejoin';
  reqId: string;
  participant: Participant;
}

export interface P2PServerEventMessage {
  kind: 'server:event';
  event: keyof ServerToClientEvents;
  payload: unknown;
  replicaSnapshot?: RoomSnapshot;
}

export interface P2PReplicaSyncMessage {
  kind: 'replica:sync';
  snapshot: RoomSnapshot;
  hostSocketId: string;
}

export interface P2PHostSteppingDownMessage {
  kind: 'host:stepping-down';
  formerHostSocketId: string;
  snapshot: RoomSnapshot;
}

export type P2PWireMessage =
  | P2PRpcRequestMessage
  | P2PRpcAckMessage
  | P2PRejoinMessage
  | P2PServerEventMessage
  | P2PReplicaSyncMessage
  | P2PHostSteppingDownMessage
  | P2PFileProtocolMessage;
