const test = require('node:test');
const assert = require('node:assert/strict');
const { SpriteState, SpriteStateMachine, ALLOWED_TRANSITIONS } = require('../src/engine');

test('SpriteStateMachine - State Transitions and History', async (t) => {
  await t.test('initializes with default state and empty history', () => {
    const fsm = new SpriteStateMachine(SpriteState.PAUSED, { initialData: { name: 'Bruce' } });
    assert.equal(fsm.getState(), SpriteState.PAUSED);
    assert.equal(fsm.getData().name, 'Bruce');
    assert.equal(fsm.history.length, 1);
    assert.equal(fsm.history[0].state, SpriteState.PAUSED);
  });

  await t.test('executes valid transitions and records history', () => {
    const fsm = new SpriteStateMachine(SpriteState.PAUSED);
    const events = [];
    fsm.on('state-changed', (ev) => events.push(ev));

    // PAUSED -> WALKING
    assert.equal(fsm.canTransitionTo(SpriteState.WALKING), true);
    assert.equal(fsm.transition(SpriteState.WALKING, { goingRight: true }), true);
    assert.equal(fsm.getState(), SpriteState.WALKING);
    assert.equal(fsm.getData().goingRight, true);

    // WALKING -> THINKING
    assert.equal(fsm.transition(SpriteState.THINKING, { query: 'summarize' }), true);
    assert.equal(fsm.getState(), SpriteState.THINKING);

    // THINKING -> CELEBRATING
    assert.equal(fsm.transition(SpriteState.CELEBRATING, { message: 'done!' }), true);
    assert.equal(fsm.getState(), SpriteState.CELEBRATING);

    // CELEBRATING -> PAUSED
    assert.equal(fsm.transition(SpriteState.PAUSED), true);
    assert.equal(fsm.getState(), SpriteState.PAUSED);

    assert.equal(events.length, 4);
    assert.equal(events[0].from, SpriteState.PAUSED);
    assert.equal(events[0].to, SpriteState.WALKING);
    assert.equal(events[3].to, SpriteState.PAUSED);
    assert.equal(fsm.history.length, 5);
  });

  await t.test('rejects illegal transitions without force', () => {
    const fsm = new SpriteStateMachine(SpriteState.IDLE);

    // IDLE cannot directly jump to CELEBRATING
    assert.equal(fsm.canTransitionTo(SpriteState.CELEBRATING), false);
    assert.equal(fsm.transition(SpriteState.CELEBRATING), false);
    assert.equal(fsm.getState(), SpriteState.IDLE);

    // Forced transition bypasses validation
    assert.equal(fsm.transition(SpriteState.CELEBRATING, {}, true), true);
    assert.equal(fsm.getState(), SpriteState.CELEBRATING);
  });

  await t.test('throws on completely invalid state string', () => {
    const fsm = new SpriteStateMachine(SpriteState.PAUSED);
    assert.throws(() => {
      fsm.transition('FLYING_TO_MARS');
    }, /Invalid target state/);
  });

  await t.test('executes enter and exit hooks during transition', () => {
    const fsm = new SpriteStateMachine(SpriteState.PAUSED);
    let enteredWalking = false;
    let exitedPaused = false;

    fsm.onExit(SpriteState.PAUSED, (target) => {
      exitedPaused = true;
      assert.equal(target, SpriteState.WALKING);
    });

    fsm.onEnter(SpriteState.WALKING, (from, data) => {
      enteredWalking = true;
      assert.equal(from, SpriteState.PAUSED);
      assert.equal(data.speed, 2.5);
    });

    fsm.transition(SpriteState.WALKING, { speed: 2.5 });
    assert.equal(enteredWalking, true);
  });

  await t.test('perching and falling state cycle', () => {
    const fsm = new SpriteStateMachine(SpriteState.WALKING);

    // Land on ledge: WALKING -> PERCHED
    assert.equal(fsm.transition(SpriteState.PERCHED, { hwnd: '123' }), true);
    assert.equal(fsm.getState(), SpriteState.PERCHED);

    // Ledge moved: PERCHED -> FALLING
    assert.equal(fsm.transition(SpriteState.FALLING), true);
    assert.equal(fsm.getState(), SpriteState.FALLING);

    // Landed on floor: FALLING -> PAUSED
    assert.equal(fsm.transition(SpriteState.PAUSED), true);
    assert.equal(fsm.getState(), SpriteState.PAUSED);
  });

  await t.test('resets state machine', () => {
    const fsm = new SpriteStateMachine(SpriteState.PAUSED);
    fsm.transition(SpriteState.WALKING);
    fsm.transition(SpriteState.THINKING);
    assert.equal(fsm.history.length, 3);

    fsm.reset(SpriteState.IDLE);
    assert.equal(fsm.getState(), SpriteState.IDLE);
    assert.equal(fsm.history.length, 1);
  });
});
