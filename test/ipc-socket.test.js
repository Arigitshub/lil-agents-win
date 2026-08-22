const test = require('node:test');
const assert = require('node:assert/strict');
const {
  IpcServer,
  IpcClient,
  NDJsonParser,
  IpcErrorCodes,
  createRequest,
} = require('../src/ipc');

test('IPC Protocol - NDJsonParser Stream Framing', async (t) => {
  await t.test('parses single complete JSON line', () => {
    const parser = new NDJsonParser();
    const received = [];
    parser.on('message', (msg) => received.push(msg));

    parser.push(JSON.stringify({ hello: 'world' }) + '\n');
    assert.equal(received.length, 1);
    assert.equal(received[0].hello, 'world');
  });

  await t.test('parses split chunks across multiple packets', () => {
    const parser = new NDJsonParser();
    const received = [];
    parser.on('message', (msg) => received.push(msg));

    const line = JSON.stringify({ action: 'walk', target: 500 }) + '\n';
    parser.push(line.slice(0, 10));
    assert.equal(received.length, 0); // Not completed yet

    parser.push(line.slice(10));
    assert.equal(received.length, 1);
    assert.equal(received[0].action, 'walk');
    assert.equal(received[0].target, 500);
  });

  await t.test('parses multiple messages in a single chunk', () => {
    const parser = new NDJsonParser();
    const received = [];
    parser.on('message', (msg) => received.push(msg));

    const chunk = `${JSON.stringify({ id: 1 })}\n${JSON.stringify({ id: 2 })}\n${JSON.stringify({ id: 3 })}\n`;
    parser.push(chunk);

    assert.equal(received.length, 3);
    assert.equal(received[0].id, 1);
    assert.equal(received[1].id, 2);
    assert.equal(received[2].id, 3);
  });

  await t.test('handles and emits parse errors gracefully without crashing', () => {
    const parser = new NDJsonParser();
    let errorEv = null;
    parser.on('parse-error', (err) => { errorEv = err; });

    parser.push('INVALID_JSON_HERE\n');
    assert.notEqual(errorEv, null);
    assert.equal(errorEv.raw, 'INVALID_JSON_HERE');
  });
});

test('IPC Server & Client - Socket Communication & RPC', async (t) => {
  let server = null;
  let client = null;

  t.beforeEach(async () => {
    server = new IpcServer({ port: 0 }); // Ephemeral port
    await server.listen();
    const addr = server.getAddress();

    client = new IpcClient({ port: addr.port, host: '127.0.0.1', timeout: 2000 });
    await client.connect();
  });

  t.afterEach(async () => {
    if (client) await client.disconnect();
    if (server) await server.close();
  });

  await t.test('executes built-in ping RPC method', async () => {
    const res = await client.ping();
    assert.equal(res.pong, true);
    assert.ok(res.timestamp > 0);
  });

  await t.test('registers custom handler and processes request/response', async () => {
    server.registerHandler('custom.echo', async (params) => {
      return { echo: params.msg, receivedAt: Date.now() };
    });

    const res = await client.send('custom.echo', { msg: 'Hello Sprite!' });
    assert.equal(res.echo, 'Hello Sprite!');
  });

  await t.test('returns METHOD_NOT_FOUND error for non-existent methods', async () => {
    await assert.rejects(
      async () => {
        await client.send('non.existent.method');
      },
      (err) => {
        assert.equal(err.code, IpcErrorCodes.METHOD_NOT_FOUND);
        assert.match(err.message, /Method 'non.existent.method' not found/);
        return true;
      }
    );
  });

  await t.test('broadcasts events to connected clients', async () => {
    const secondClient = new IpcClient({ port: server.getAddress().port, host: '127.0.0.1' });
    await secondClient.connect();

    const client1Events = [];
    const client2Events = [];

    client.on('agent.alert', (data) => client1Events.push(data));
    secondClient.on('agent.alert', (data) => client2Events.push(data));

    server.broadcast('agent.alert', { text: 'Interrupt Triggered', severity: 'warning' });

    // Allow event loop cycle
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(client1Events.length, 1);
    assert.equal(client1Events[0].text, 'Interrupt Triggered');
    assert.equal(client2Events.length, 1);
    assert.equal(client2Events[0].text, 'Interrupt Triggered');

    await secondClient.disconnect();
  });

  await t.test('handles high-level client helper methods', async () => {
    // Register ambient handlers on server
    server.registerHandler('ambient.notify', async (params) => ({
      success: true,
      character: params.character,
      message: params.message,
    }));
    server.registerHandler('ambient.thought', async (params) => ({
      success: true,
      character: params.character,
      text: params.text,
      isThinking: params.isThinking,
    }));
    server.registerHandler('ambient.celebrate', async (params) => ({
      success: true,
      character: params.character,
      message: params.message,
    }));
    server.registerHandler('ambient.interrupt', async (params) => ({
      success: true,
      reason: params.reason,
      countdown: params.countdown,
    }));

    const notifyRes = await client.notify('Bruce', 'New pull request merged!');
    assert.equal(notifyRes.success, true);
    assert.equal(notifyRes.character, 'Bruce');
    assert.equal(notifyRes.message, 'New pull request merged!');

    const thoughtRes = await client.thought('Jazz', 'Compiling modules...', true);
    assert.equal(thoughtRes.success, true);
    assert.equal(thoughtRes.text, 'Compiling modules...');

    const celebRes = await client.celebrate('Bruce', 'All tests green!');
    assert.equal(celebRes.success, true);

    const intRes = await client.interrupt('90s pause before deployment', 90);
    assert.equal(intRes.success, true);
    assert.equal(intRes.countdown, 90);
  });
});
