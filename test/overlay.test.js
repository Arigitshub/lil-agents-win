const test = require('node:test');
const assert = require('node:assert/strict');
const { DesktopOverlayManager } = require('../src/overlay');

test('DesktopOverlayManager - Display Metrics and Taskbar Geometry', async (t) => {
  await t.test('detects standard bottom taskbar geometry', () => {
    const manager = new DesktopOverlayManager();
    const display = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      scaleFactor: 1.0,
    };
    const metrics = manager.refreshDisplays(display);

    assert.equal(metrics.taskbar.position, 'bottom');
    assert.equal(metrics.taskbar.bounds.height, 40);
    assert.equal(metrics.taskbar.bounds.y, 1040);
    assert.equal(metrics.walkArea.taskbarTopY, 1040);
    assert.equal(metrics.walkArea.x, 50);
    assert.equal(metrics.walkArea.width, 1820);
  });

  await t.test('detects top taskbar geometry', () => {
    const manager = new DesktopOverlayManager();
    const display = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 48, width: 1920, height: 1032 },
      scaleFactor: 1.0,
    };
    const metrics = manager.refreshDisplays(display);

    assert.equal(metrics.taskbar.position, 'top');
    assert.equal(metrics.taskbar.bounds.height, 48);
    assert.equal(metrics.taskbar.bounds.y, 0);
  });

  await t.test('detects left and right taskbar geometries', () => {
    const manager = new DesktopOverlayManager();

    // Left taskbar
    const leftDisplay = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 60, y: 0, width: 1860, height: 1080 },
    };
    const leftMetrics = manager.refreshDisplays(leftDisplay);
    assert.equal(leftMetrics.taskbar.position, 'left');
    assert.equal(leftMetrics.taskbar.bounds.width, 60);

    // Right taskbar
    const rightDisplay = {
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1850, height: 1080 },
    };
    const rightMetrics = manager.refreshDisplays(rightDisplay);
    assert.equal(rightMetrics.taskbar.position, 'right');
    assert.equal(rightMetrics.taskbar.bounds.width, 70);
  });
});

test('DesktopOverlayManager - Positioning Calculations', async (t) => {
  const manager = new DesktopOverlayManager();
  manager.refreshDisplays({
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  });

  await t.test('calculates ground position accurately with overlap and offsets', () => {
    const spriteWidth = 84;
    const spriteHeight = 150;

    // Progress 0.0 (left edge)
    const posLeft = manager.calculateGroundPosition(0.0, spriteWidth, spriteHeight, 0, 0.15);
    assert.equal(posLeft.x, 50);
    // Y = 1040 - 150 * 0.85 = 1040 - 127.5 = 913
    assert.equal(posLeft.y, Math.round(1040 - 150 * 0.85));

    // Progress 1.0 (right edge)
    const posRight = manager.calculateGroundPosition(1.0, spriteWidth, spriteHeight, -5, 0.15);
    const expectedX = 50 + (1820 - 84);
    assert.equal(posRight.x, expectedX);
    assert.equal(posRight.y, Math.round(1040 - 150 * 0.85 - 5));
  });

  await t.test('calculates window ledge position accurately', () => {
    const windowRect = { left: 400, top: 200, width: 800, height: 600 };
    const spriteWidth = 84;
    const spriteHeight = 150;

    const ledgePos = manager.calculateLedgePosition(0.5, windowRect, spriteWidth, spriteHeight, 0);
    const expectedX = Math.round(400 + (800 - 84) * 0.5);
    const expectedY = Math.round(200 - 150 * 0.85);

    assert.equal(ledgePos.x, expectedX);
    assert.equal(ledgePos.y, expectedY);
  });

  await t.test('clamps progress to [0, 1] range', () => {
    const windowRect = { left: 100, top: 100, width: 500, height: 400 };
    const posUnder = manager.calculateLedgePosition(-0.5, windowRect, 84, 150);
    assert.equal(posUnder.x, 100);

    const posOver = manager.calculateLedgePosition(1.8, windowRect, 84, 150);
    assert.equal(posOver.x, 100 + (500 - 84));
  });
});

test('DesktopOverlayManager - BrowserWindow Options and Styles', async (t) => {
  const manager = new DesktopOverlayManager();

  await t.test('generates transparent frameless BrowserWindow options', () => {
    const { options, level } = manager.getOverlayWindowOptions({
      width: 84,
      height: 150,
      x: 100,
      y: 900,
      preloadPath: 'd:/preload.js',
      level: 'screen-saver',
      focusable: false,
    });

    assert.equal(options.width, 84);
    assert.equal(options.height, 150);
    assert.equal(options.x, 100);
    assert.equal(options.y, 900);
    assert.equal(options.transparent, true);
    assert.equal(options.frame, false);
    assert.equal(options.alwaysOnTop, true);
    assert.equal(options.skipTaskbar, true);
    assert.equal(options.focusable, false);
    assert.equal(options.webPreferences.preload, 'd:/preload.js');
    assert.equal(level, 'screen-saver');
  });

  await t.test('applies overlay styles safely on browser window mocks', () => {
    const mockWin = {
      _top: false,
      _level: '',
      _skip: false,
      _ignore: false,
      _opacity: 0,
      setAlwaysOnTop(v, l) { this._top = v; this._level = l; },
      setSkipTaskbar(v) { this._skip = v; },
      setIgnoreMouseEvents(v) { this._ignore = v; },
      setOpacity(v) { this._opacity = v; },
    };

    manager.applyOverlayWindowStyles(mockWin, {
      alwaysOnTop: true,
      level: 'pop-up-menu',
      ignoreMouse: true,
      opacity: 0.8,
    });

    assert.equal(mockWin._top, true);
    assert.equal(mockWin._level, 'pop-up-menu');
    assert.equal(mockWin._skip, true);
    assert.equal(mockWin._ignore, true);
    assert.equal(mockWin._opacity, 0.8);
  });
});
