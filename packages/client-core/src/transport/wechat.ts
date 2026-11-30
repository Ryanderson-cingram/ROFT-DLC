import type { SocketFactory, SocketLike } from "./types.ts";

/**
 * 兼容微信小程序 `wx.connectSocket` 与 Taro 4 `Taro.connectSocket` 的最小结构类型。
 * 不引入 `@tarojs/taro` 编译依赖，保持 `packages/client-core` 零平台绑定。
 */
export interface WechatSocketTask {
  send(opts: { data: string; fail?: (err: unknown) => void }): void;
  close(opts?: { code?: number; reason?: string }): void;
  onOpen(cb: () => void): void;
  onMessage(cb: (res: { data: string | ArrayBuffer }) => void): void;
  onClose(cb: (res: { code?: number; reason?: string }) => void): void;
  onError(cb: (err: unknown) => void): void;
}

export type WechatConnectSocket = (opts: {
  url: string;
  header?: Record<string, string>;
  protocols?: string[];
}) => WechatSocketTask | Promise<WechatSocketTask>;

/**
 * 微信小程序 / Taro 4 WebSocket 适配器。
 *
 * 用法（Taro 4）：
 * ```ts
 * import Taro from "@tarojs/taro";
 * const createSocket = createWechatSocketFactory(Taro.connectSocket);
 * ```
 */
export function createWechatSocketFactory(connectSocket: WechatConnectSocket): SocketFactory {
  return (url: string): SocketLike => {
    let task: WechatSocketTask | null = null;
    let openHandler: (() => void) | null = null;
    let messageHandler: ((data: string) => void) | null = null;
    let closeHandler: ((code: number, reason: string) => void) | null = null;
    let errorHandler: ((err: unknown) => void) | null = null;
    let closedEarly = false;
    let closeEmitted = false;
    const emitClose = (code: number, reason: string) => {
      if (closeEmitted) return;
      closeEmitted = true;
      closeHandler?.(code, reason);
    };

    const attach = (t: WechatSocketTask) => {
      task = t;
      t.onOpen(() => openHandler?.());
      t.onMessage((res) => {
        if (typeof res.data === "string") messageHandler?.(res.data);
      });
      t.onClose((res) => emitClose(res.code ?? 1006, res.reason ?? ""));
      t.onError((err) => errorHandler?.(err));
      if (closedEarly) {
        t.close({ code: 1000, reason: "closed_before_ready" });
      }
    };

    const result = connectSocket({ url });
    if (typeof (result as Promise<WechatSocketTask>).then === "function") {
      void (result as Promise<WechatSocketTask>).then(attach, (err) => {
        errorHandler?.(err);
        emitClose(1006, "connect_failed");
      });
    } else {
      attach(result as WechatSocketTask);
    }

    return {
      send: (data) => {
        if (!task) return;
        task.send({ data, fail: (err) => errorHandler?.(err) });
      },
      close: (code, reason) => {
        closedEarly = true;
        if (!task) return;
        const opts: { code?: number; reason?: string } = {};
        if (code !== undefined) opts.code = code;
        if (reason !== undefined) opts.reason = reason;
        task.close(opts);
      },
      onOpen: (handler) => {
        openHandler = handler;
      },
      onMessage: (handler) => {
        messageHandler = handler;
      },
      onClose: (handler) => {
        closeHandler = handler;
      },
      onError: (handler) => {
        errorHandler = handler;
      },
    };
  };
}
