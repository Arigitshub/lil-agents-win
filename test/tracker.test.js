const test = require('node:test');
const assert = require('node:assert/strict');
const { Win32WindowTracker } = require('../src/tracker');

test('Win32WindowTracker - Window Info Sanitization and Ledge Extraction', async (t) => {
  await t.test('sanitizes valid window descriptor', () => {
    const tracker = new Win32WindowTracker();
    const raw = {
      hwnd: 1234567,
      title: 'Visual Studio Code',
      left: 100,
      top: 50,
      right: 1200,
      bottom: 850,
      isMinimized: false,
      isMaximized: true,
      isVisible: true,
      processName: 'Code',
      pid: 9876,
    };

    const sanitized = tracker._sanitizeWindowInfo(raw);
    assert.equal(sanitized.hwnd, '1234567');
    assert.equal(sanitized.title, 'Visual Studio Code');
    assert.equal(sanitized.width, 1100);
    assert.equal(sanitized.height, 800);
    assert.equal(sanitized.isMinimized, false);
    assert.equal(sanitized.isMaximized, true);
    assert.equal(sanitized.processName, 'Code');
    assert.equal(sanitized.pid, 9876);
  });

  await t.test('handles missing or malformed fields safely', () => {
    const tracker = new Win32WindowTracker();
    assert.equal(tracker._sanitizeWindowInfo(null), null);
    assert.equal(tracker._sanitizeWindowInfo({ error: 'no_window' }), null);

    const partial = tracker._sanitizeWindowInfo({ hwnd: 555, width: 400, height: 300 });
    assert.equal(partial.hwnd, '555');
    assert.equal(partial.width, 400);
    assert.equal(partial.height, 300);
    assert.equal(partial.right, 400);
    assert.equal(partial.bottom, 300);
  });

  await t.test('extracts valid perchable ledge and filters invalid windows', () => {
    const tracker = new Win32WindowTracker();

    // Normal window
    const validWin = {
      hwnd: '101',
      title: 'Chrome',
      left: 200,
      top: 100,
      right: 1000,
      bottom: 700,
      width: 800,
      height: 600,
      isMinimized: false,
      isVisible: true,
    };
    const ledge = tracker.getPerchableLedge(validWin);
    assert.notEqual(ledge, null);
    assert.equal(ledge.left, 200);
    assert.equal(ledge.right, 1000);
    assert.equal(ledge.top, 100);
    assert.equal(ledge.width, 800);
    assert.equal(ledge.isValid, true);

    // Minimized window -> no ledge
    const minWin = { ...validWin, isMinimized: true };
    assert.equal(tracker.getPerchableLedge(minWin), null);

    // Invisible window -> no ledge
    const invisWin = { ...validWin, isVisible: false };
    assert.equal(tracker.getPerchableLedge(invisWin), null);

    // Tiny window (e.g. 20x20 tray popup) -> no ledge
    const tinyWin = { ...validWin, width: 30, height: 30 };
    assert.equal(tracker.getPerchableLedge(tinyWin), null);
  });

  await t.test('tests isPointOnLedge collision detection', () => {
    const tracker = new Win32WindowTracker();
    const ledge = { left: 100, right: 900, top: 200, width: 800, isValid: true };

    // Point exactly on top ledge
    assert.equal(tracker.isPointOnLedge(500, 200, ledge), true);

    // Point within vertical tolerance (+/- 15px)
    assert.equal(tracker.isPointOnLedge(300, 210, ledge, 15), true);
    assert.equal(tracker.isPointOnLedge(300, 190, ledge, 15), true);

    // Point outside vertical tolerance
    assert.equal(tracker.isPointOnLedge(300, 250, ledge, 15), false);

    // Point outside horizontal bounds
    assert.equal(tracker.isPointOnLedge(50, 200, ledge), false);
    assert.equal(tracker.isPointOnLedge(950, 200, ledge), false);

    // Null or invalid ledge
    assert.equal(tracker.isPointOnLedge(500, 200, null), false);
    assert.equal(tracker.isPointOnLedge(500, 200, { isValid: false }), false);
  });
});

test('Win32WindowTracker - Event Emissions on Window Transitions', async (t) => {
  await t.test('detects foreground window change', () => {
    let mockCurrent = null;
    const tracker = new Win32WindowTracker({ customProvider: () => mockCurrent });

    const events = [];
    tracker.on('foreground-changed', (ev) => events.push(ev));

    // First window appears
    mockCurrent = { hwnd: '1', title: 'Editor', left: 0, top: 0, width: 800, height: 600, isMinimized: false, isVisible: true };
    tracker.checkForeground();

    assert.equal(events.length, 1);
    assert.equal(events[0].current.hwnd, '1');
    assert.equal(events[0].previous, null);

    // Switch to another window
    mockCurrent = { hwnd: '2', title: 'Browser', left: 100, top: 50, width: 1000, height: 700, isMinimized: false, isVisible: true };
    tracker.checkForeground();

    assert.equal(events.length, 2);
    assert.equal(events[1].current.hwnd, '2');
    assert.equal(events[1].previous.hwnd, '1');
  });

  await t.test('detects window minimization and restoration', () => {
    let mockCurrent = { hwnd: '1', title: 'Editor', left: 0, top: 0, width: 800, height: 600, isMinimized: false, isVisible: true };
    const tracker = new Win32WindowTracker({ customProvider: () => mockCurrent });

    let minimizedEv = null;
    let restoredEv = null;
    tracker.on('window-minimized', (ev) => { minimizedEv = ev; });
    tracker.on('window-restored', (ev) => { restoredEv = ev; });

    tracker.checkForeground(); // initialize

    // Minimize window
    mockCurrent = { ...mockCurrent, isMinimized: true };
    tracker.checkForeground();
    assert.notEqual(minimizedEv, null);
    assert.equal(minimizedEv.hwnd, '1');

    // Restore window
    mockCurrent = { ...mockCurrent, isMinimized: false };
    tracker.checkForeground();
    assert.notEqual(restoredEv, null);
    assert.equal(restoredEv.hwnd, '1');
  });

  await t.test('detects window movement and resize', () => {
    let mockCurrent = { hwnd: '1', title: 'Editor', left: 100, top: 100, width: 800, height: 600, isMinimized: false, isVisible: true };
    const tracker = new Win32WindowTracker({ customProvider: () => mockCurrent });

    const movedEvents = [];
    const resizedEvents = [];
    tracker.on('window-moved', (ev) => movedEvents.push(ev));
    tracker.on('window-resized', (ev) => resizedEvents.push(ev));

    tracker.checkForeground(); // initialize

    // Move window (same size)
    mockCurrent = { ...mockCurrent, left: 150, top: 120 };
    tracker.checkForeground();
    assert.equal(movedEvents.length, 1);
    assert.equal(movedEvents[0].current.left, 150);

    // Resize window (same position)
    mockCurrent = { ...mockCurrent, width: 900, height: 650 };
    tracker.checkForeground();
    assert.equal(resizedEvents.length, 1);
    assert.equal(resizedEvents[0].current.width, 900);
  });

  await t.test('starts and stops polling timer cleanly', async () => {
    let callCount = 0;
    const tracker = new Win32WindowTracker({
      pollInterval: 20,
      customProvider: () => {
        callCount++;
        return { hwnd: '1', left: 0, top: 0, width: 500, height: 400, isMinimized: false, isVisible: true };
      },
    });

    tracker.start();
    assert.equal(tracker.isPolling, true);

    await new Promise((r) => setTimeout(r, 60));
    assert.ok(callCount >= 2);

    tracker.stop();
    assert.equal(tracker.isPolling, false);
    const countAfterStop = callCount;

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(callCount, countAfterStop);
  });
});
