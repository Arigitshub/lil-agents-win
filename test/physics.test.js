const test = require('node:test');
const assert = require('node:assert/strict');
const {
  calculateKinematicProgress,
  SpritePhysicsBody,
  SpriteCharacter,
  SpriteState,
} = require('../src/engine');

test('Kinematics - Piecewise Movement Curve Evaluation', async (t) => {
  const accel = 3.0, fullSpeed = 3.75, decel = 7.5, stop = 8.25;

  await t.test('returns 0.0 before acceleration start', () => {
    assert.equal(calculateKinematicProgress(0.0, accel, fullSpeed, decel, stop), 0.0);
    assert.equal(calculateKinematicProgress(2.5, accel, fullSpeed, decel, stop), 0.0);
    assert.equal(calculateKinematicProgress(3.0, accel, fullSpeed, decel, stop), 0.0);
  });

  await t.test('returns 1.0 at and after motion stop', () => {
    assert.equal(calculateKinematicProgress(8.25, accel, fullSpeed, decel, stop), 1.0);
    assert.equal(calculateKinematicProgress(10.0, accel, fullSpeed, decel, stop), 1.0);
    assert.equal(calculateKinematicProgress(15.0, accel, fullSpeed, decel, stop), 1.0);
  });

  await t.test('evaluates smooth monotonically increasing curve', () => {
    let prev = 0.0;
    for (let tSec = 0; tSec <= 10.0; tSec += 0.25) {
      const current = calculateKinematicProgress(tSec, accel, fullSpeed, decel, stop);
      assert.ok(current >= prev, `Kinematic progress must be monotonic at t=${tSec}`);
      assert.ok(current >= 0.0 && current <= 1.0, `Progress must be in [0, 1] range at t=${tSec}`);
      prev = current;
    }
  });
});

test('Physics Body - Gravity and Surface Collision', async (t) => {
  await t.test('falls under gravity and lands on ground taskbar', () => {
    const body = new SpritePhysicsBody({ x: 200, y: 500, gravity: 1000 });
    const groundY = 900;

    body.startFall();
    assert.equal(body.isGrounded, false);
    assert.equal(body.currentSurface, 'air');

    // Simulate 0.1s steps
    let res = null;
    for (let i = 0; i < 20; i++) {
      res = body.integrateFall(0.1, groundY);
      if (res.landed) break;
    }

    assert.equal(res.landed, true);
    assert.equal(res.surface, 'ground');
    assert.equal(body.y, groundY);
    assert.equal(body.vy, 0);
    assert.equal(body.isGrounded, true);
  });

  await t.test('falls and lands onto a window ledge', () => {
    const body = new SpritePhysicsBody({ x: 300, y: 100, width: 84, height: 150, gravity: 1000 });
    const groundY = 900;
    const ledge = { left: 200, right: 800, top: 400, width: 600 };

    body.startFall();

    let landedOnLedge = false;
    for (let i = 0; i < 15; i++) {
      const res = body.integrateFall(0.05, groundY, ledge);
      if (res.landed && res.surface === 'ledge') {
        landedOnLedge = true;
        break;
      }
    }

    assert.equal(landedOnLedge, true);
    assert.equal(body.currentSurface, 'ledge');
    assert.equal(body.isGrounded, true);
    assert.equal(body.activeLedge.top, 400);
  });

  await t.test('detects when character walks off ledge', () => {
    const body = new SpritePhysicsBody({ x: 300, y: 300, width: 84, height: 150 });
    const ledge = { left: 200, right: 600, width: 400 };

    // Within ledge
    assert.equal(body.isOffLedge(ledge), false);

    // Walked off right (x = 650 > 600)
    body.x = 650;
    assert.equal(body.isOffLedge(ledge), true);

    // Walked off left (x + width = 100 + 84 = 184 < 200)
    body.x = 100;
    assert.equal(body.isOffLedge(ledge), true);
  });
});

test('SpriteCharacter - Full Entity State & Tick Lifecycle', async (t) => {
  await t.test('manages character lifecycle, ambient bubbles, and ledge updates', () => {
    const char = new SpriteCharacter('Bruce', 'walk-bruce.webm', { displayHeight: 150 });
    assert.equal(char.name, 'Bruce');
    assert.equal(char.state, SpriteState.PAUSED);

    // Status snapshot
    const status = char.getStatus();
    assert.equal(status.name, 'Bruce');
    assert.equal(status.state, SpriteState.PAUSED);
    assert.equal(status.isBusy, false);

    // Thinking state
    char.setThinking(true, 'Analyzing code...');
    assert.equal(char.state, SpriteState.THINKING);
    assert.equal(char.isBusy, true);
    assert.equal(char.thoughtText, 'Analyzing code...');

    // Celebration state
    char.celebrate('Task completed!');
    assert.equal(char.state, SpriteState.CELEBRATING);
    assert.equal(char.isBusy, false);

    // Perching on ledge
    const mockLedge = { hwnd: '99', title: 'VSCode', left: 200, right: 800, top: 300, width: 600, isValid: true };
    char.perchOnLedge(mockLedge);
    assert.equal(char.state, SpriteState.PERCHED);
    assert.equal(char.currentLedge.hwnd, '99');

    // Update frame on ledge
    const walkArea = { x: 50, width: 1820, taskbarTopY: 1040 };
    char.updateFrame(walkArea, mockLedge);
    assert.equal(char.physics.currentSurface, 'ledge');

    // Ledge disappears -> falls
    char.updateFrame(walkArea, null);
    assert.equal(char.state, SpriteState.FALLING);
  });
});
