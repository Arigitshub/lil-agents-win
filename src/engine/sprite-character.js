const { EventEmitter } = require('events');
const { SpriteState, SpriteStateMachine } = require('./sprite-state-machine');
const { calculateKinematicProgress, SpritePhysicsBody } = require('./movement-physics');

function randomRange(a, b) {
  return a + Math.random() * (b - a);
}

/**
 * SpriteCharacter Class
 * Represents an individual desktop sprite companion with autonomous state machine,
 * kinematic movement, physics, and AI session binding.
 */
class SpriteCharacter extends EventEmitter {
  /**
   * @param {string} name - Character name (e.g. 'Bruce', 'Jazz', 'Moe')
   * @param {string} videoFile - Asset filename
   * @param {object} [opts]
   */
  constructor(name, videoFile, opts = {}) {
    super();
    this.name = name;
    this.videoFile = videoFile;
    this.displayHeight = opts.displayHeight || 150;
    this.displayWidth = opts.displayWidth || Math.round(this.displayHeight * (1080 / 1920));

    // Walk timing
    this.accelStart = opts.accelStart ?? 3.0;
    this.fullSpeedStart = opts.fullSpeedStart ?? 3.75;
    this.decelStart = opts.decelStart ?? 7.5;
    this.walkStop = opts.walkStop ?? 8.25;
    this.videoDuration = opts.videoDuration ?? 10.0;
    this.walkAmountRange = opts.walkAmountRange ?? [0.25, 0.5];
    this.yOffset = opts.yOffset ?? 0;

    // Movement state
    this.positionProgress = opts.startPos ?? 0.3;
    this.goingRight = opts.goingRight !== undefined ? opts.goingRight : true;
    this.walkStartTime = 0;
    this.walkStartPos = 0;
    this.walkEndPos = 0;
    this.pauseEndTime = Date.now() + randomRange(500, 3000);

    // Active surface / ledge
    this.currentLedge = null;

    // State machine & physics
    this.fsm = new SpriteStateMachine(SpriteState.PAUSED, { initialData: { character: name } });
    this.physics = new SpritePhysicsBody({
      width: this.displayWidth,
      height: this.displayHeight,
    });

    // Windows & session
    this.win = null;
    this.popoverWin = null;
    this.process = null;
    this.isBusy = false;
    this.providerKey = opts.providerKey || 'claude';
    this.hidden = Boolean(opts.hidden);

    // Bubble states
    this.thoughtText = '';
    this.celebrateText = '';

    // Relay state machine events
    this.fsm.on('state-changed', (ev) => {
      this.emit('state-changed', { character: this.name, ...ev });
    });
  }

  /**
   * Current FSM state
   * @returns {string}
   */
  get state() {
    return this.fsm.getState();
  }

  /**
   * Returns serializable character status snapshot
   * @returns {object}
   */
  getStatus() {
    return {
      name: this.name,
      state: this.fsm.getState(),
      videoFile: this.videoFile,
      providerKey: this.providerKey,
      isBusy: this.isBusy,
      hidden: this.hidden,
      positionProgress: this.positionProgress,
      goingRight: this.goingRight,
      x: this.physics.x,
      y: this.physics.y,
      currentSurface: this.physics.currentSurface,
      activeLedge: this.currentLedge,
      thoughtText: this.thoughtText,
    };
  }

  /**
   * Movement kinematic curve value for video time
   * @param {number} videoTime
   * @returns {number}
   */
  movementPosition(videoTime) {
    return calculateKinematicProgress(
      videoTime,
      this.accelStart,
      this.fullSpeedStart,
      this.decelStart,
      this.walkStop
    );
  }

  /**
   * Initiates a walking cycle along the current surface
   * @param {number} travelDistance - Total available horizontal travel width
   */
  startWalk(travelDistance) {
    if (this.fsm.getState() === SpriteState.IDLE) return;

    this.walkStartTime = Date.now();

    // Turnaround logic near edges
    if (this.positionProgress > 0.85) this.goingRight = false;
    else if (this.positionProgress < 0.15) this.goingRight = true;
    else this.goingRight = Math.random() > 0.5;

    this.walkStartPos = this.positionProgress;
    const refWidth = 500;
    const walkPx = randomRange(this.walkAmountRange[0], this.walkAmountRange[1]) * refWidth;
    const walkAmount = travelDistance > 0 ? walkPx / travelDistance : 0.3;

    if (this.goingRight) {
      this.walkEndPos = Math.min(this.walkStartPos + walkAmount, 1.0);
    } else {
      this.walkEndPos = Math.max(this.walkStartPos - walkAmount, 0.0);
    }

    this.fsm.transition(SpriteState.WALKING, { goingRight: this.goingRight });

    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('walk', { playing: true, goingRight: this.goingRight });
    }
  }

  /**
   * Enters a stationary pause state between walk intervals
   * @param {number} [minMs=5000]
   * @param {number} [maxMs=12000]
   */
  enterPause(minMs = 5000, maxMs = 12000) {
    this.pauseEndTime = Date.now() + randomRange(minMs, maxMs);
    this.fsm.transition(SpriteState.PAUSED);

    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('walk', { playing: false, goingRight: this.goingRight });
    }
  }

  /**
   * Places character on a window ledge
   * @param {object} ledgeInfo - { hwnd, title, top, left, right, width }
   */
  perchOnLedge(ledgeInfo) {
    if (!ledgeInfo) return;
    this.currentLedge = ledgeInfo;
    const travelDist = Math.max(ledgeInfo.width - this.displayWidth, 0);
    const x = Math.round(ledgeInfo.left + travelDist * this.positionProgress);
    const y = Math.round(ledgeInfo.top - this.displayHeight * 0.85 + this.yOffset);

    this.physics.setPosition(x, y);
    this.physics.isGrounded = true;
    this.physics.currentSurface = 'ledge';
    this.physics.activeLedge = ledgeInfo;
    this.pauseEndTime = Date.now() + randomRange(3000, 8000);
    this.fsm.transition(SpriteState.PERCHED, { ledge: ledgeInfo });

    if (this.win && !this.win.isDestroyed()) {
      this.win.setPosition(x, y);
      this.win.webContents.send('walk', { playing: false, goingRight: this.goingRight });
    }
  }

  /**
   * Drops character into free-fall when surface disappears
   */
  fallFromSurface() {
    this.currentLedge = null;
    this.physics.startFall();
    this.fsm.transition(SpriteState.FALLING);
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('walk', { playing: false, goingRight: this.goingRight });
    }
  }

  /**
   * Triggers thinking bubble
   * @param {boolean} isThinking
   * @param {string} [customPhrase]
   */
  setThinking(isThinking, customPhrase = '') {
    this.isBusy = isThinking;
    this.thoughtText = customPhrase;

    if (isThinking) {
      this.fsm.transition(SpriteState.THINKING, { text: customPhrase });
    } else if (this.fsm.getState() === SpriteState.THINKING) {
      this.enterPause(2000, 5000);
    }

    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('thinking', isThinking);
    }
  }

  /**
   * Triggers completion celebration
   * @param {string} [msg='done!']
   */
  celebrate(msg = 'done!') {
    this.isBusy = false;
    this.celebrateText = msg;
    this.fsm.transition(SpriteState.CELEBRATING, { message: msg });

    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send('thinking', false);
      this.win.webContents.send('completion', true);
    }

    setTimeout(() => {
      if (this.fsm.getState() === SpriteState.CELEBRATING) {
        this.enterPause(2000, 5000);
      }
    }, 3000);
  }

  /**
   * Computes ground Y coordinate
   * @param {number} taskbarTopY
   * @returns {number}
   */
  getY(taskbarTopY) {
    return Math.round(taskbarTopY - this.displayHeight * 0.85 + this.yOffset);
  }

  /**
   * Main simulation frame tick (called at 60fps)
   * @param {object} walkArea - { x, width, taskbarTopY }
   * @param {object|null} [activeLedge] - Currently tracked foreground window ledge
   */
  updateFrame(walkArea, activeLedge = null) {
    if (this.hidden) return;

    const now = Date.now();
    const currentState = this.fsm.getState();
    const groundY = this.getY(walkArea.taskbarTopY);

    // 1. Handling FALLING physics
    if (currentState === SpriteState.FALLING) {
      const dt = 1 / 60;
      const res = this.physics.integrateFall(dt, groundY, activeLedge);

      if (res.landed) {
        if (res.surface === 'ledge' && activeLedge) {
          this.perchOnLedge(activeLedge);
        } else {
          this.currentLedge = null;
          this.enterPause(1000, 3000);
        }
      }

      if (this.win && !this.win.isDestroyed()) {
        this.win.setPosition(Math.round(this.physics.x), Math.round(this.physics.y));
      }
      return;
    }

    // 2. Check if currently perched ledge moved away or closed
    if (currentState === SpriteState.PERCHED || this.currentLedge) {
      if (!activeLedge || activeLedge.hwnd !== this.currentLedge?.hwnd || !activeLedge.isValid) {
        this.fallFromSurface();
        return;
      }
      // Check if character walked off ledge
      if (this.physics.isOffLedge(activeLedge)) {
        this.fallFromSurface();
        return;
      }
    }

    // 3. Coordinate calculation depending on surface
    let surfaceX = walkArea.x;
    let surfaceWidth = walkArea.width;
    let surfaceY = groundY;

    if (this.currentLedge && activeLedge) {
      surfaceX = activeLedge.left;
      surfaceWidth = activeLedge.width;
      surfaceY = Math.round(activeLedge.top - this.displayHeight * 0.85 + this.yOffset);
    }

    const travelDist = Math.max(surfaceWidth - this.displayWidth, 0);

    // 4. State updates
    if (currentState === SpriteState.IDLE || currentState === SpriteState.THINKING || currentState === SpriteState.CELEBRATING) {
      const x = Math.round(surfaceX + travelDist * this.positionProgress);
      const y = surfaceY;
      this.physics.setPosition(x, y);
      if (this.win && !this.win.isDestroyed()) this.win.setPosition(x, y);
      return;
    }

    if (currentState === SpriteState.PAUSED || currentState === SpriteState.PERCHED) {
      if (now >= this.pauseEndTime) {
        this.startWalk(travelDist);
      } else {
        const x = Math.round(surfaceX + travelDist * this.positionProgress);
        const y = surfaceY;
        this.physics.setPosition(x, y);
        if (this.win && !this.win.isDestroyed()) this.win.setPosition(x, y);
        return;
      }
    }

    if (currentState === SpriteState.WALKING) {
      const elapsed = (now - this.walkStartTime) / 1000;
      const videoTime = Math.min(elapsed, this.videoDuration);
      const walkNorm = elapsed >= this.videoDuration ? 1.0 : this.movementPosition(videoTime);
      const pos = this.walkStartPos + (this.walkEndPos - this.walkStartPos) * walkNorm;
      this.positionProgress = Math.min(Math.max(pos, 0), 1.0);

      if (elapsed >= this.videoDuration) {
        this.enterPause();
        return;
      }

      const x = Math.round(surfaceX + travelDist * this.positionProgress);
      const y = surfaceY;
      this.physics.setPosition(x, y);
      if (this.win && !this.win.isDestroyed()) this.win.setPosition(x, y);
    }
  }
}

module.exports = {
  SpriteCharacter,
  randomRange,
};
