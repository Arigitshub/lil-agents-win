const { EventEmitter } = require('events');

/**
 * Enumeration of all valid Sprite States
 */
const SpriteState = Object.freeze({
  IDLE: 'IDLE',               // Stationary, terminal open or resting
  WALKING: 'WALKING',         // Moving along ground surface or perched ledge
  PAUSED: 'PAUSED',           // Standing still between walk intervals
  THINKING: 'THINKING',       // Working on task / ambient thought bubble active
  CELEBRATING: 'CELEBRATING', // Task completion celebration
  PERCHED: 'PERCHED',         // Sitting or walking on active window ledge
  FALLING: 'FALLING',         // Free-falling under gravity (lost ledge/surface)
  DRAGGED: 'DRAGGED',         // User actively dragging sprite
  SPOOKED: 'SPOOKED',         // Startled/reaction state
});

/**
 * Directed graph of legal state transitions
 */
const ALLOWED_TRANSITIONS = {
  [SpriteState.IDLE]: [
    SpriteState.WALKING,
    SpriteState.PAUSED,
    SpriteState.THINKING,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.WALKING]: [
    SpriteState.PAUSED,
    SpriteState.IDLE,
    SpriteState.THINKING,
    SpriteState.PERCHED,
    SpriteState.FALLING,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.PAUSED]: [
    SpriteState.WALKING,
    SpriteState.IDLE,
    SpriteState.THINKING,
    SpriteState.PERCHED,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
    SpriteState.FALLING,
  ],
  [SpriteState.THINKING]: [
    SpriteState.CELEBRATING,
    SpriteState.WALKING,
    SpriteState.PAUSED,
    SpriteState.IDLE,
    SpriteState.FALLING,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.CELEBRATING]: [
    SpriteState.PAUSED,
    SpriteState.WALKING,
    SpriteState.IDLE,
    SpriteState.THINKING,
    SpriteState.PERCHED,
    SpriteState.FALLING,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.PERCHED]: [
    SpriteState.WALKING,
    SpriteState.PAUSED,
    SpriteState.THINKING,
    SpriteState.CELEBRATING,
    SpriteState.FALLING,
    SpriteState.IDLE,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.FALLING]: [
    SpriteState.PAUSED,
    SpriteState.WALKING,
    SpriteState.PERCHED,
    SpriteState.DRAGGED,
    SpriteState.SPOOKED,
  ],
  [SpriteState.DRAGGED]: [
    SpriteState.FALLING,
    SpriteState.PAUSED,
    SpriteState.WALKING,
    SpriteState.PERCHED,
    SpriteState.IDLE,
  ],
  [SpriteState.SPOOKED]: [
    SpriteState.PAUSED,
    SpriteState.WALKING,
    SpriteState.FALLING,
    SpriteState.IDLE,
  ],
};

/**
 * Sprite Animation State Machine
 * Manages deterministic state lifecycle, transition validation, hooks, and histories.
 */
class SpriteStateMachine extends EventEmitter {
  /**
   * @param {string} [initialState=SpriteState.PAUSED]
   * @param {object} [options]
   */
  constructor(initialState = SpriteState.PAUSED, options = {}) {
    super();
    this.state = initialState;
    this.previousState = null;
    this.stateData = options.initialData || {};
    this.history = [{ state: initialState, timestamp: Date.now(), data: this.stateData }];
    this.maxHistory = options.maxHistory || 50;
    this.enterHooks = new Map();
    this.exitHooks = new Map();
  }

  /**
   * Current active state
   * @returns {string}
   */
  getState() {
    return this.state;
  }

  /**
   * Metadata payload associated with the current state
   * @returns {object}
   */
  getData() {
    return { ...this.stateData };
  }

  /**
   * Checks if a transition from current state to target state is legally allowed
   * @param {string} targetState
   * @returns {boolean}
   */
  canTransitionTo(targetState) {
    if (this.state === targetState) return true;
    const allowed = ALLOWED_TRANSITIONS[this.state] || [];
    return allowed.includes(targetState);
  }

  /**
   * Executes a state transition
   * @param {string} targetState - Destination state
   * @param {object} [data={}] - Context metadata payload
   * @param {boolean} [force=false] - Bypass transition validation if true
   * @returns {boolean} True if transition succeeded
   */
  transition(targetState, data = {}, force = false) {
    if (!SpriteState[targetState]) {
      throw new Error(`Invalid target state: ${targetState}`);
    }

    if (this.state === targetState) {
      // Refresh state payload without full transition cycle
      this.stateData = { ...this.stateData, ...data };
      return true;
    }

    if (!force && !this.canTransitionTo(targetState)) {
      const err = new Error(`Illegal state transition from ${this.state} to ${targetState}`);
      this.emit('transition-error', { from: this.state, to: targetState, error: err });
      return false;
    }

    const fromState = this.state;
    const oldData = this.stateData;

    // Run exit hooks
    if (this.exitHooks.has(fromState)) {
      const exitFn = this.enterHooks.get(fromState);
      try {
        exitFn?.(targetState, oldData);
      } catch (err) {
        this.emit('hook-error', { hook: 'exit', state: fromState, error: err });
      }
    }

    // Apply state change
    this.previousState = fromState;
    this.state = targetState;
    this.stateData = data;

    // Record history
    this.history.push({ state: targetState, timestamp: Date.now(), data });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }

    // Run enter hooks
    if (this.enterHooks.has(targetState)) {
      const enterFn = this.enterHooks.get(targetState);
      try {
        enterFn?.(fromState, data);
      } catch (err) {
        this.emit('hook-error', { hook: 'enter', state: targetState, error: err });
      }
    }

    // Emit event
    this.emit('state-changed', {
      from: fromState,
      to: targetState,
      data,
      timestamp: Date.now(),
    });

    return true;
  }

  /**
   * Register a callback triggered when entering a specific state
   * @param {string} state
   * @param {Function} fn
   */
  onEnter(state, fn) {
    this.enterHooks.set(state, fn);
  }

  /**
   * Register a callback triggered when exiting a specific state
   * @param {string} state
   * @param {Function} fn
   */
  onExit(state, fn) {
    this.exitHooks.set(state, fn);
  }

  /**
   * Clears state history and resets to given state
   * @param {string} [resetState=SpriteState.PAUSED]
   */
  reset(resetState = SpriteState.PAUSED) {
    this.state = resetState;
    this.previousState = null;
    this.stateData = {};
    this.history = [{ state: resetState, timestamp: Date.now(), data: {} }];
  }
}

module.exports = {
  SpriteState,
  ALLOWED_TRANSITIONS,
  SpriteStateMachine,
};
