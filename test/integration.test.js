const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DesktopOverlayManager,
  Win32WindowTracker,
  SpriteCharacter,
  SpriteState,
  IpcServer,
  IpcClient,
} = require('../src');

test('Integration Test - End-to-End Engine, Tracker, Physics & IPC Flow', async (t) => {
  let server = null;
  let client = null;
  let overlayManager = null;
  let windowTracker = null;
  let characters = [];
  let currentMockWindow = null;

  t.beforeEach(async () => {
    overlayManager = new DesktopOverlayManager();
    overlayManager.refreshDisplays({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1.0,
    });

    windowTracker = new Win32WindowTracker({
      customProvider: () => currentMockWindow,
    });

    const bruce = new SpriteCharacter('Bruce', 'walk-bruce.webm', { startPos: 0.3 });
    const jazz = new SpriteCharacter('Jazz', 'walk-jazz.webm', { startPos: 0.7 });
    characters = [bruce, jazz];

    server = new IpcServer({ port: 0 }); // Ephemeral port

    // Register full engine RPC handlers
    server.registerHandler('ambient.notify', async (params) => {
      const { character, message } = params;
      const target = characters.find((c) => c.name.toLowerCase() === (character || '').toLowerCase());
      if (!target) throw { code: -32001, message: `Character '${character}' not found` };
      target.setThinking(true, message);
      server.broadcast('ambient.notified', { character: target.name, message });
      return { success: true, character: target.name, message };
    });

    server.registerHandler('ambient.thought', async (params) => {
      const { character, text, isThinking = true } = params;
      const target = characters.find((c) => c.name.toLowerCase() === (character || '').toLowerCase());
      if (!target) throw { code: -32001, message: `Character '${character}' not found` };
      target.setThinking(isThinking, text);
      server.broadcast('ambient.thought_updated', { character: target.name, text, isThinking });
      return { success: true, character: target.name, isThinking, text };
    });

    server.registerHandler('ambient.celebrate', async (params) => {
      const { character, message = 'done!' } = params;
      const target = characters.find((c) => c.name.toLowerCase() === (character || '').toLowerCase());
      if (!target) throw { code: -32001, message: `Character '${character}' not found` };
      target.celebrate(message);
      server.broadcast('ambient.celebrated', { character: target.name, message });
      return { success: true, character: target.name, message };
    });

    server.registerHandler('ambient.interrupt', async (params) => {
      const { reason = '90s cognitive pause', countdown = 90 } = params;
      characters.forEach((c) => {
        c.setThinking(true, `PAUSE: ${reason} (${countdown}s)`);
      });
      server.broadcast('ambient.interrupt_started', { reason, countdown });
      return { success: true, reason, countdown };
    });

    server.registerHandler('sprite.perch', async (params) => {
      const { character } = params;
      const target = characters.find((c) => c.name.toLowerCase() === (character || '').toLowerCase());
      if (!target) throw { code: -32001, message: `Character '${character}' not found` };

      const ledge = windowTracker.getPerchableLedge();
      if (!ledge) throw { code: -32003, message: 'No active window ledge' };

      target.perchOnLedge(ledge);
      server.broadcast('sprite.perched', { character: target.name, ledge });
      return { success: true, character: target.name, ledge };
    });

    server.registerHandler('sprite.get_status', async (params) => {
      const { character } = params || {};
      if (character) {
        const target = characters.find((c) => c.name.toLowerCase() === character.toLowerCase());
        if (!target) throw { code: -32001, message: `Character '${character}' not found` };
        return target.getStatus();
      }
      return characters.map((c) => c.getStatus());
    });

    server.registerHandler('window.get_foreground', async () => {
      return {
        foregroundWindow: windowTracker.getForegroundWindow(),
        perchableLedge: windowTracker.getPerchableLedge(),
      };
    });

    // Broadcast state machine changes from characters
    characters.forEach((char) => {
      char.on('state-changed', (ev) => {
        server.broadcast('sprite.state_changed', ev);
      });
    });

    await server.listen();
    client = new IpcClient({ port: server.getAddress().port, host: '127.0.0.1' });
    await client.connect();
  });

  t.afterEach(async () => {
    if (client) await client.disconnect();
    if (server) await server.close();
  });

  await t.test('executes end-to-end window perching, ledge movement, and fall physics cycle', async () => {
    const bruce = characters[0];
    const metrics = overlayManager.getGeometryMetrics();

    // 1. Initial status: on ground
    let status = await client.getStatus('Bruce');
    assert.equal(status.state, SpriteState.PAUSED);
    assert.equal(status.currentSurface, 'ground');

    // 2. Open an active IDE window
    currentMockWindow = {
      hwnd: '1001',
      title: 'VSCode - Lil Agents',
      left: 300,
      top: 150,
      right: 1100,
      bottom: 750,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true,
    };
    windowTracker.checkForeground();

    // 3. Command Bruce to perch on the window ledge
    const perchEvents = [];
    client.on('sprite.perched', (data) => perchEvents.push(data));

    const perchRes = await client.perch('Bruce');
    assert.equal(perchRes.success, true);
    assert.equal(perchRes.ledge.hwnd, '1001');

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(perchEvents.length, 1);
    assert.equal(bruce.physics.currentSurface, 'ledge');

    // 4. Tick simulation on ledge
    const ledge = windowTracker.getPerchableLedge();
    bruce.updateFrame(metrics.walkArea, ledge);
    assert.equal(bruce.physics.currentSurface, 'ledge');
    assert.equal(bruce.physics.y, Math.round(150 - bruce.displayHeight * 0.85));

    // 5. Window closes (becomes null) -> character enters free fall
    currentMockWindow = null;
    windowTracker.checkForeground();
    const lostLedge = windowTracker.getPerchableLedge();

    // Bruce ticks and discovers ledge is gone -> triggers fall
    bruce.updateFrame(metrics.walkArea, lostLedge);
    assert.equal(bruce.state, SpriteState.FALLING);
    assert.equal(bruce.physics.currentSurface, 'air');

    // 6. Simulate gravity falling ticks until landing on ground
    for (let frame = 0; frame < 120; frame++) {
      bruce.updateFrame(metrics.walkArea, null);
      if (bruce.physics.isGrounded) break;
    }

    assert.equal(bruce.physics.isGrounded, true);
    assert.equal(bruce.physics.currentSurface, 'ground');
    assert.equal(bruce.state, SpriteState.PAUSED);
  });

  await t.test('executes ambient assistant notifications and 90s cognitive interrupt flow', async () => {
    const bruce = characters[0];
    const jazz = characters[1];

    const interruptEvents = [];
    client.on('ambient.interrupt_started', (ev) => interruptEvents.push(ev));

    // 1. Ambient thought trigger
    await client.thought('Jazz', 'Reading repository graph...', true);
    assert.equal(jazz.state, SpriteState.THINKING);
    assert.equal(jazz.thoughtText, 'Reading repository graph...');

    // 2. Ambient celebrate trigger
    await client.celebrate('Jazz', 'Build passed!');
    assert.equal(jazz.state, SpriteState.CELEBRATING);

    // 3. 90-Second Cognitive Interruption (connected to intent sentinel)
    const intRes = await client.interrupt('Cognitive pause before git push --force', 90);
    assert.equal(intRes.success, true);
    assert.equal(intRes.countdown, 90);

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(interruptEvents.length, 1);
    assert.equal(interruptEvents[0].reason, 'Cognitive pause before git push --force');

    // Both characters must have received the pause alert
    assert.ok(bruce.thoughtText.includes('PAUSE: Cognitive pause'));
    assert.ok(jazz.thoughtText.includes('PAUSE: Cognitive pause'));
  });
});
