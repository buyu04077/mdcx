import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

export type MessageType =
  | "ping"
  | "pong"
  | "connect"
  | "disconnect"
  | "notification"
  | "error"
  | "progress"
  | "status"
  | "qt_signal"
  | "custom";

export interface WebSocketMessage<T = unknown> {
  type: MessageType;
  data: T | null;
  timestamp: string;
  message_id: string;
  client_id?: string;
}

type MessageHandler<T = unknown> = (data: T, msg: WebSocketMessage<T>) => void;

class WebSocketManager {
  private static instance: WebSocketManager;

  private ws: WebSocket | null = null;
  private url: string = "";
  private reconnectTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private isConnecting: boolean = false;
  private manualClosed: boolean = false;
  private hasOpenedCurrent: boolean = false;
  private useQueryFallback: boolean = false;
  private reconnectAttempts: number = 0;

  private connectionState: boolean = false;
  private errorState: string | null = null;

  // biome-ignore lint/suspicious/noExplicitAny: 允许任何类型的 MessageHandler
  private handlers: Map<string, Set<MessageHandler<any>>> = new Map();
  private stateListeners: Set<() => void> = new Set();
  private openListeners: Set<() => void> = new Set();

  private constructor() {}

  public static getInstance(): WebSocketManager {
    if (!WebSocketManager.instance) {
      WebSocketManager.instance = new WebSocketManager();
    }
    return WebSocketManager.instance;
  }

  public connect(url: string, navigate: ReturnType<typeof useNavigate>) {
    if (this.ws || this.isConnecting) return;
    this.url = url;
    this.manualClosed = false;
    this.isConnecting = true;
    this.hasOpenedCurrent = false;

    const apiKey = (localStorage.getItem("apiKey") || "").trim();

    try {
      if (!apiKey) {
        // 免密访问模式：直接建立纯标准 WebSocket，无需自定义子协议头
        this.ws = new WebSocket(this.url);
      } else if (this.useQueryFallback) {
        const sep = this.url.includes("?") ? "&" : "?";
        this.ws = new WebSocket(`${this.url}${sep}api_key=${encodeURIComponent(apiKey)}`);
      } else {
        const b64Key = btoa(apiKey).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        this.ws = new WebSocket(this.url, ["v1.mdcx", `base64.ws.key.${b64Key}`]);
      }
    } catch {
      this.isConnecting = false;
      if (apiKey) {
        this.useQueryFallback = !this.useQueryFallback;
      }
      this.scheduleReconnect(navigate);
      return;
    }

    this.ws.onopen = this.handleOpen.bind(this);
    this.ws.onmessage = this.handleMessage.bind(this);
    this.ws.onclose = this.handleClose.bind(this, navigate);
    this.ws.onerror = this.handleError.bind(this);
  }

  public disconnect() {
    this.manualClosed = true;
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.isConnecting = false;
    this.connectionState = false;
    this.notifyStateChange();
  }

  public sendMessage(message: unknown) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  public addHandler<T>(messageType: MessageType, handler: MessageHandler<T>): () => void {
    if (!this.handlers.has(messageType)) {
      this.handlers.set(messageType, new Set());
    }
    const handlers = this.handlers.get(messageType);
    if (handlers) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) this.handlers.delete(messageType);
      };
    }
    return () => {};
  }

  public addStateListener(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  public addOpenListener(listener: () => void): () => void {
    this.openListeners.add(listener);
    return () => this.openListeners.delete(listener);
  }

  public getState() {
    return { isConnected: this.connectionState, error: this.errorState };
  }

  private handleOpen() {
    this.isConnecting = false;
    this.hasOpenedCurrent = true;
    this.reconnectAttempts = 0;
    this.connectionState = true;
    this.errorState = null;
    if (this.reconnectTimeoutId) {
      clearTimeout(this.reconnectTimeoutId);
      this.reconnectTimeoutId = null;
    }
    this.notifyStateChange();
    this.openListeners.forEach((fn) => fn());
  }

  private handleMessage(event: MessageEvent) {
    if (typeof event.data !== "string") return;
    try {
      const message: WebSocketMessage = JSON.parse(event.data);
      const handlers = this.handlers.get(message.type);
      if (handlers) {
        handlers.forEach((handler) => handler(message.data, message));
      }
    } catch {
      // 忽略畸形帧
    }
  }

  private scheduleReconnect(navigate: ReturnType<typeof useNavigate>) {
    if (this.manualClosed || this.reconnectTimeoutId) return;
    if (import.meta.env.DEV && import.meta.env.PUBLIC_DEV_ENABLE_WS === "false") return;
    const delay = Math.min(10_000, 2000 * 2 ** Math.min(this.reconnectAttempts, 2));
    this.reconnectAttempts += 1;
    this.reconnectTimeoutId = setTimeout(() => {
      this.reconnectTimeoutId = null;
      this.connect(this.url, navigate);
    }, delay);
  }

  private handleClose(navigate: ReturnType<typeof useNavigate>, event: CloseEvent) {
    this.ws = null;
    this.isConnecting = false;
    this.connectionState = false;
    this.errorState = event.reason || "WebSocket disconnected";

    // 若首次握手就未成功（常见于反代/WebView 剥离 Sec-WebSocket-Protocol），下次重连自动切换 query 鉴权
    if (!this.hasOpenedCurrent) {
      this.useQueryFallback = !this.useQueryFallback;
    }
    this.notifyStateChange();
    this.scheduleReconnect(navigate);
  }

  private handleError() {
    this.errorState = "WebSocket error";
    this.notifyStateChange();
    this.ws?.close();
  }

  private notifyStateChange() {
    this.stateListeners.forEach((listener) => listener());
  }
}

export const webSocketManager = WebSocketManager.getInstance();

export const useWebSocket = (url: string) => {
  const navigate = useNavigate();
  const [state, setState] = useState(webSocketManager.getState());
  const managerRef = useRef(webSocketManager);

  useEffect(() => {
    const handleStateChange = () => {
      setState(webSocketManager.getState());
    };
    managerRef.current.connect(url, navigate);
    const unsubscribe = managerRef.current.addStateListener(handleStateChange);
    return () => unsubscribe();
  }, [url, navigate]);

  const sendMessage = useCallback((data: unknown) => {
    managerRef.current.sendMessage(data);
  }, []);

  const addHandler = useCallback(
    <T>(messageType: MessageType, handler: MessageHandler<T>) => managerRef.current.addHandler(messageType, handler),
    [],
  );

  return { isConnected: state.isConnected, error: state.error, sendMessage, addHandler };
};
