import type { ServerMessage } from "@roft/protocol";

export type ConnectionState =
  | "idle"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "closed";

/**
 * 极简跨端 Socket 接口。
 * 浏览器 `WebSocket`、Taro 4 / 微信 `SocketTask`、测试 `MockSocket` 都只需实现这 6 个成员。
 */
export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onOpen(handler: () => void): void;
  onMessage(handler: (data: string) => void): void;
  onClose(handler: (code: number, reason: string) => void): void;
  onError(handler: (err: unknown) => void): void;
}

export type SocketFactory = (url: string) => SocketLike;

export interface TransportOptions {
  url: string;
  getToken: () => Promise<string> | string;
  createSocket: SocketFactory;
  /** 应用层心跳周期（默认 15s，适配微信小程序弱网/切后台）。 */
  heartbeatIntervalMs?: number;
  /** 心跳超时阈值（默认 8s，超时判定假死并触发重连）。 */
  heartbeatTimeoutMs?: number;
  /** 断线重连指数退避档位（毫秒）。 */
  reconnectDelaysMs?: readonly number[];
  /** 单次请求等待 ack 的超时时间（毫秒）。 */
  ackTimeoutMs?: number;
  /** 动作发送遇瞬时断链/超时时，复用同一幂等键的重试退避档位。 */
  actionRetryDelaysMs?: readonly number[];
}

export interface TransportListener {
  onStateChange?: (state: ConnectionState) => void;
  onMessage?: (msg: ServerMessage) => void;
  onAuthError?: (reason: string) => void;
}
