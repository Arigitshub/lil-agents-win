const { EventEmitter } = require('events');

/**
 * Standard IPC Error Codes
 */
const IpcErrorCodes = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  CHARACTER_NOT_FOUND: -32001,
  INVALID_STATE_TRANSITION: -32002,
  WINDOW_NOT_FOUND: -32003,
});

/**
 * Creates standard JSON-RPC 2.0 request payload
 */
function createRequest(id, method, params = {}) {
  return {
    jsonrpc: '2.0',
    id: id !== undefined ? id : `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    method,
    params,
  };
}

/**
 * Creates standard JSON-RPC 2.0 success response
 */
function createResponse(id, result) {
  return {
    jsonrpc: '2.0',
    id,
    result: result !== undefined ? result : { success: true },
  };
}

/**
 * Creates standard JSON-RPC 2.0 error response
 */
function createErrorResponse(id, code, message, data = null) {
  return {
    jsonrpc: '2.0',
    id: id !== undefined ? id : null,
    error: {
      code,
      message,
      ...(data ? { data } : {}),
    },
  };
}

/**
 * Creates broadcast event message
 */
function createEventMessage(event, data = {}) {
  return {
    jsonrpc: '2.0',
    event,
    data,
    timestamp: Date.now(),
  };
}

/**
 * Stream parser for Newline-Delimited JSON (NDJSON)
 * Handles partial chunks, multi-message buffers, and malformed lines.
 */
class NDJsonParser extends EventEmitter {
  constructor() {
    super();
    this.buffer = '';
  }

  /**
   * Pushes incoming raw data chunk and parses complete lines
   * @param {Buffer|string} chunk
   */
  push(chunk) {
    this.buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let newlineIdx;

    while ((newlineIdx = this.buffer.indexOf('\n')) !== -1) {
      const rawLine = this.buffer.substring(0, newlineIdx).trim();
      this.buffer = this.buffer.substring(newlineIdx + 1);

      if (!rawLine) continue;

      try {
        const parsed = JSON.parse(rawLine);
        this.emit('message', parsed);
      } catch (err) {
        this.emit('parse-error', { raw: rawLine, error: err });
      }
    }
  }

  /**
   * Formats an outgoing object as an NDJSON line
   * @param {object} obj
   * @returns {string}
   */
  static serialize(obj) {
    return JSON.stringify(obj) + '\n';
  }
}

module.exports = {
  IpcErrorCodes,
  createRequest,
  createResponse,
  createErrorResponse,
  createEventMessage,
  NDJsonParser,
};
