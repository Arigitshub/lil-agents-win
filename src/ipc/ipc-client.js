const net = require('net');
const { EventEmitter } = require('events');
const { createRequest, NDJsonParser } = require('./ipc-protocol');

/**
 * Local IPC Socket Client SDK
 * Enables ambient assistant daemons, intent sentinels, and external scripts
 * to trigger notifications, animations, and monitor Lil Agents desktop sprites.
 */
class IpcClient extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.port=42424] - TCP port
   * @param {string} [options.host='127.0.0.1'] - TCP host
   * @param {string} [options.pipePath] - Windows Named Pipe path
   * @param {number} [options.timeout=5000] - Request timeout in ms
   */
  constructor(options = {}) {
    super();
    this.port = options.port !== undefined ? options.port : 42424;
    this.host = options.host || '127.0.0.1';
    this.pipePath = options.pipePath || null;
    this.timeout = options.timeout || 5000;
    this.socket = null;
    this.parser = new NDJsonParser();
    this.pendingRequests = new Map();
    this.isConnected = false;
    this.reqCounter = 0;

    this._setupParser();
  }

  _setupParser() {
    this.parser.on('message', (msg) => {
      // 1. Check if it is a response to a pending request
      if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
        const { resolve, reject, timer } = this.pendingRequests.get(msg.id);
        clearTimeout(timer);
        this.pendingRequests.delete(msg.id);

        if (msg.error) {
          const err = new Error(msg.error.message);
          err.code = msg.error.code;
          err.data = msg.error.data;
          reject(err);
        } else {
          resolve(msg.result);
        }
        return;
      }

      // 2. Check if it is an event broadcast
      if (msg.event) {
        this.emit(msg.event, msg.data, msg.timestamp);
        this.emit('event', { event: msg.event, data: msg.data, timestamp: msg.timestamp });
      }
    });

    this.parser.on('parse-error', (err) => {
      this.emit('error', err);
    });
  }

  /**
   * Connects to the IPC server
   * @returns {Promise<void>}
   */
  connect() {
    return new Promise((resolve, reject) => {
      if (this.isConnected) return resolve();

      const connectOpts = this.pipePath && process.platform === 'win32'
        ? { path: this.pipePath }
        : { port: this.port, host: this.host };

      this.socket = net.connect(connectOpts, () => {
        this.isConnected = true;
        this.emit('connected');
        resolve();
      });

      this.socket.on('data', (chunk) => {
        this.parser.push(chunk);
      });

      this.socket.on('error', (err) => {
        if (!this.isConnected) {
          reject(err);
        }
        this.emit('error', err);
      });

      this.socket.on('close', () => {
        this.isConnected = false;
        this._rejectAllPending(new Error('IPC socket connection closed'));
        this.emit('disconnected');
      });
    });
  }

  _rejectAllPending(err) {
    for (const [id, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pendingRequests.clear();
  }

  /**
   * Sends an RPC request and waits for response
   * @param {string} method
   * @param {object} [params={}]
   * @returns {Promise<any>}
   */
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.isConnected || !this.socket || this.socket.destroyed) {
        return reject(new Error('Cannot send request: IPC client not connected'));
      }

      const id = ++this.reqCounter;
      const req = createRequest(id, method, params);

      const timer = setTimeout(() => {
        if (this.pendingRequests.has(id)) {
          this.pendingRequests.delete(id);
          reject(new Error(`IPC Request timeout after ${this.timeout}ms for method '${method}'`));
        }
      }, this.timeout);

      this.pendingRequests.set(id, { resolve, reject, timer });

      try {
        this.socket.write(NDJsonParser.serialize(req));
      } catch (err) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        reject(err);
      }
    });
  }

  // ── High-Level Convenience Methods ──────────────────────────────────────────

  ping() {
    return this.send('engine.ping');
  }

  notify(character, message, mood = 'happy', durationMs = 4000) {
    return this.send('ambient.notify', { character, message, mood, durationMs });
  }

  thought(character, text, isThinking = true) {
    return this.send('ambient.thought', { character, text, isThinking });
  }

  celebrate(character, message = 'done!') {
    return this.send('ambient.celebrate', { character, message });
  }

  interrupt(reason = '90s cognitive pause', countdown = 90) {
    return this.send('ambient.interrupt', { reason, countdown });
  }

  move(character, { x, y, progress }) {
    return this.send('sprite.move', { character, x, y, progress });
  }

  setState(character, state, data = {}) {
    return this.send('sprite.set_state', { character, state, data });
  }

  perch(character, hwnd = null) {
    return this.send('sprite.perch', { character, hwnd });
  }

  getStatus(character = null) {
    return this.send('sprite.get_status', { character });
  }

  getForegroundWindow() {
    return this.send('window.get_foreground');
  }

  listCharacters() {
    return this.send('engine.list_characters');
  }

  setTheme(theme) {
    return this.send('engine.set_theme', { theme });
  }

  setProvider(character, provider) {
    return this.send('engine.set_provider', { character, provider });
  }

  /**
   * Disconnects the client socket
   * @returns {Promise<void>}
   */
  disconnect() {
    return new Promise((resolve) => {
      if (!this.socket || !this.isConnected) {
        this.isConnected = false;
        return resolve();
      }

      this.socket.end(() => {
        this.isConnected = false;
        resolve();
      });
    });
  }
}

module.exports = {
  IpcClient,
};
