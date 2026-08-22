const net = require('net');
const { EventEmitter } = require('events');
const {
  IpcErrorCodes,
  createResponse,
  createErrorResponse,
  createEventMessage,
  NDJsonParser,
} = require('./ipc-protocol');

/**
 * Local IPC Socket Server
 * Provides JSON-RPC 2.0 communication over TCP socket or Windows Named Pipe
 * for ambient assistant triggers, cognitive interruptions, and sprite interaction events.
 */
class IpcServer extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.port] - TCP port (e.g. 42424, or 0 for ephemeral)
   * @param {string} [options.host='127.0.0.1'] - TCP bind address
   * @param {string} [options.pipePath] - Windows Named Pipe path (e.g. '\\\\.\\pipe\\lil-agents-ipc')
   */
  constructor(options = {}) {
    super();
    this.port = options.port !== undefined ? options.port : 42424;
    this.host = options.host || '127.0.0.1';
    this.pipePath = options.pipePath || null;
    this.server = null;
    this.clients = new Set();
    this.handlers = new Map();
    this.isRunning = false;

    this._registerDefaultPingHandler();
  }

  _registerDefaultPingHandler() {
    this.registerHandler('engine.ping', async () => ({
      pong: true,
      timestamp: Date.now(),
      uptime: process.uptime(),
    }));
  }

  /**
   * Registers a RPC method handler
   * @param {string} method - Method name (e.g. 'ambient.notify')
   * @param {Function} handler - Async function (params, clientSocket) => result
   */
  registerHandler(method, handler) {
    this.handlers.set(method, handler);
  }

  /**
   * Starts listening for client connections
   * @returns {Promise<{ port?: number, pipePath?: string }>}
   */
  listen() {
    return new Promise((resolve, reject) => {
      if (this.isRunning) {
        return resolve(this.getAddress());
      }

      this.server = net.createServer((socket) => {
        this._handleConnection(socket);
      });

      this.server.on('error', (err) => {
        this.emit('error', err);
        reject(err);
      });

      if (this.pipePath && process.platform === 'win32') {
        this.server.listen(this.pipePath, () => {
          this.isRunning = true;
          this.emit('listening', { pipePath: this.pipePath });
          resolve({ pipePath: this.pipePath });
        });
      } else {
        this.server.listen(this.port, this.host, () => {
          this.isRunning = true;
          const addr = this.server.address();
          this.port = addr.port;
          this.emit('listening', { host: this.host, port: this.port });
          resolve({ host: this.host, port: this.port });
        });
      }
    });
  }

  /**
   * Internal connection setup
   * @private
   */
  _handleConnection(socket) {
    this.clients.add(socket);
    const parser = new NDJsonParser();

    this.emit('client-connected', {
      remoteAddress: socket.remoteAddress,
      remotePort: socket.remotePort,
      totalClients: this.clients.size,
    });

    socket.on('data', (chunk) => {
      parser.push(chunk);
    });

    parser.on('message', async (msg) => {
      await this._handleMessage(socket, msg);
    });

    parser.on('parse-error', ({ raw, error }) => {
      const errResp = createErrorResponse(null, IpcErrorCodes.PARSE_ERROR, `Parse error: ${error.message}`, { raw });
      this._sendToSocket(socket, errResp);
    });

    const cleanup = () => {
      this.clients.delete(socket);
      this.emit('client-disconnected', { totalClients: this.clients.size });
    };

    socket.on('close', cleanup);
    socket.on('error', (err) => {
      this.emit('client-error', { error: err });
      cleanup();
    });
  }

  /**
   * Processes a single JSON-RPC message
   * @private
   */
  async _handleMessage(socket, msg) {
    if (!msg || typeof msg !== 'object') {
      this._sendToSocket(socket, createErrorResponse(null, IpcErrorCodes.INVALID_REQUEST, 'Invalid request object'));
      return;
    }

    const { id, method, params = {} } = msg;

    if (!method || typeof method !== 'string') {
      this._sendToSocket(socket, createErrorResponse(id, IpcErrorCodes.INVALID_REQUEST, 'Missing method in request'));
      return;
    }

    const handler = this.handlers.get(method);
    if (!handler) {
      this._sendToSocket(
        socket,
        createErrorResponse(id, IpcErrorCodes.METHOD_NOT_FOUND, `Method '${method}' not found`)
      );
      return;
    }

    try {
      const result = await handler(params, socket);
      if (id !== undefined && id !== null) {
        this._sendToSocket(socket, createResponse(id, result));
      }
    } catch (err) {
      const code = err.code || IpcErrorCodes.INTERNAL_ERROR;
      const message = err.message || 'Internal handler error';
      if (id !== undefined && id !== null) {
        this._sendToSocket(socket, createErrorResponse(id, code, message, err.data || null));
      }
    }
  }

  /**
   * Sends formatted JSON to a single client socket
   * @private
   */
  _sendToSocket(socket, payload) {
    if (socket && !socket.destroyed && socket.writable) {
      try {
        socket.write(NDJsonParser.serialize(payload));
      } catch (err) {
        this.emit('error', err);
      }
    }
  }

  /**
   * Broadcasts an event to all currently connected clients
   * @param {string} eventName
   * @param {object} [eventData={}]
   */
  broadcast(eventName, eventData = {}) {
    const payload = createEventMessage(eventName, eventData);
    const serialized = NDJsonParser.serialize(payload);

    for (const client of this.clients) {
      if (client && !client.destroyed && client.writable) {
        try {
          client.write(serialized);
        } catch (err) {
          // Socket might have dropped
          this.clients.delete(client);
        }
      }
    }
  }

  /**
   * Returns current server address / port information
   */
  getAddress() {
    if (!this.server || !this.isRunning) return null;
    if (this.pipePath) return { pipePath: this.pipePath };
    return { host: this.host, port: this.port };
  }

  /**
   * Closes the IPC server and all active connections
   * @returns {Promise<void>}
   */
  close() {
    return new Promise((resolve) => {
      if (!this.server || !this.isRunning) {
        this.isRunning = false;
        return resolve();
      }

      for (const client of this.clients) {
        try {
          client.destroy();
        } catch (e) {}
      }
      this.clients.clear();

      this.server.close(() => {
        this.isRunning = false;
        this.server = null;
        this.emit('closed');
        resolve();
      });
    });
  }
}

module.exports = {
  IpcServer,
};
