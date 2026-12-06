import { asRecord, asText, type Json, parseJsonLine } from "./json";

/** A JSON-RPC identifier. */
export type JsonRpcId = string | number;

/** A JSON-RPC error payload. */
export type JsonRpcError = {
  code: number;
  message: string;
  data?: unknown;
};

/** A request the agent sends to this client, which must be answered. */
export type AcpRequestHandler = (method: string, params: Json, id: JsonRpcId) => Promise<unknown>;

/** A notification the agent sends to this client. */
export type AcpNotificationHandler = (method: string, params: Json) => void;

/** The client half of an ACP connection. */
export type AcpClient = {
  /** Feeds one line of stdout into the protocol. */
  handleLine: (line: string) => void;
  /** Sends a request and resolves with its result. */
  request: (method: string, params?: Json) => Promise<Json>;
  /** Sends a notification, which has no response. */
  notify: (method: string, params?: Json) => void;
  /** Replaces the handler for requests from the agent. */
  onRequest: (handler: AcpRequestHandler) => void;
  /** Replaces the handler for notifications from the agent. */
  onNotification: (handler: AcpNotificationHandler) => void;
  /** Rejects every pending request, such as when the process exits. */
  rejectAll: (reason: string) => void;
};

/** An ACP request failed. */
export class AcpError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(error: JsonRpcError) {
    super(error.message);
    this.name = "AcpError";
    this.code = error.code;
    this.data = error.data;
  }
}

/**
 * Creates an ACP client over a line writer.
 *
 * The writer is the Rust session's stdin. Requests are correlated by JSON-RPC
 * id; requests the agent sends (permissions and questions) are handed to the
 * registered handler and their result is written back as the response.
 *
 * @param write - Writes one newline-terminated JSON message to the agent.
 * @returns The client.
 */
export function createAcpClient(write: (line: string) => void): AcpClient {
  let nextId = 1;
  const pending = new Map<
    JsonRpcId,
    { resolve: (value: Json) => void; reject: (error: Error) => void }
  >();
  let onRequest: AcpRequestHandler = async (method) => {
    throw new Error(`unsupported request: ${method}`);
  };
  let onNotification: AcpNotificationHandler = () => undefined;

  const send = (message: Json): void => {
    write(JSON.stringify({ jsonrpc: "2.0", ...message }));
  };

  const respond = (id: JsonRpcId, result: unknown): void => {
    send({ id, result });
  };

  const respondError = (id: JsonRpcId, method: string, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    send({ id, error: { code: -32603, message: `${method}: ${message}` } });
  };

  const handleLine = (line: string): void => {
    const message = parseJsonLine(line);
    if (!message) return;

    const id = message.id as JsonRpcId | undefined;
    const method = asText(message.method);

    if (method.length > 0 && id !== undefined) {
      void Promise.resolve(onRequest(method, asRecord(message.params) ?? {}, id))
        .then((result) => respond(id, result))
        .catch((error: unknown) => respondError(id, method, error));
      return;
    }

    if (method.length > 0) {
      onNotification(method, asRecord(message.params) ?? {});
      return;
    }

    if (id === undefined) return;
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);

    if (message.error !== undefined) {
      const error = asRecord(message.error);
      waiter.reject(
        new AcpError({
          code: typeof error?.code === "number" ? error.code : -32603,
          message: asText(error?.message) || "ACP request failed",
          data: error?.data,
        }),
      );
      return;
    }

    waiter.resolve(asRecord(message.result) ?? {});
  };

  const request = (method: string, params: Json = {}): Promise<Json> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });

  const notify = (method: string, params: Json = {}): void => {
    send({ method, params });
  };

  return {
    handleLine,
    request,
    notify,
    onRequest: (handler) => {
      onRequest = handler;
    },
    onNotification: (handler) => {
      onNotification = handler;
    },
    rejectAll: (reason) => {
      for (const waiter of pending.values()) waiter.reject(new Error(reason));
      pending.clear();
    },
  };
}
