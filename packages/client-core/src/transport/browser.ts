import type { SocketFactory, SocketLike } from "./types.ts";

interface BrowserWebSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

type BrowserWebSocketCtor = new (url: string) => BrowserWebSocketLike;

/**
 * Web 浏览器适配器：零第三方依赖，直接封装标准 `WebSocket`。
 */
export function createBrowserSocketFactory(
  WebSocketImpl?: BrowserWebSocketCtor,
): SocketFactory {
  return (url: string): SocketLike => {
    const Ctor =
      WebSocketImpl ??
      ((globalThis as unknown as { WebSocket?: BrowserWebSocketCtor }).WebSocket);
    if (!Ctor) {
      throw new Error("当前运行环境缺少标准 WebSocket，请改用平台适配器（如 createWechatSocketFactory）");
    }
    const ws = new Ctor(url);
    return {
      send: (data) => ws.send(data),
      close: (code, reason) => ws.close(code, reason),
      onOpen: (handler) => {
        ws.onopen = () => handler();
      },
      onMessage: (handler) => {
        ws.onmessage = (ev) => {
          if (typeof ev.data === "string") handler(ev.data);
        };
      },
      onClose: (handler) => {
        ws.onclose = (ev) => handler(ev.code ?? 1006, ev.reason ?? "");
      },
      onError: (handler) => {
        ws.onerror = (ev) => handler(ev);
      },
    };
  };
}
