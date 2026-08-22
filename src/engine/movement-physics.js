/**
 * Sprite Movement Physics & Kinematics Engine
 * Provides piecewise kinematic curve evaluation, free-fall gravity integration,
 * surface collision resolution, and ledge perching detection.
 */

/**
 * Calculates normalized movement progress [0.0 - 1.0] from elapsed video time
 * based on piecewise kinematic parameters (matches Swift implementation).
 *
 * @param {number} videoTime - Current playback time in seconds
 * @param {number} accelStart - Acceleration start time
 * @param {number} fullSpeedStart - Full speed reached time
 * @param {number} decelStart - Deceleration start time
 * @param {number} walkStop - Motion complete time
 * @returns {number} Normalized progress [0.0 - 1.0]
 */
function calculateKinematicProgress(videoTime, accelStart = 3.0, fullSpeedStart = 3.75, decelStart = 7.5, walkStop = 8.25) {
  const dIn = Math.max(fullSpeedStart - accelStart, 0.001);
  const dLin = Math.max(decelStart - fullSpeedStart, 0.001);
  const dOut = Math.max(walkStop - decelStart, 0.001);
  const totalIntegral = (dIn / 2.0) + dLin + (dOut / 2.0);
  const v = 1.0 / totalIntegral;

  if (videoTime <= accelStart) return 0.0;

  if (videoTime <= fullSpeedStart) {
    const t = videoTime - accelStart;
    return (v * t * t) / (2.0 * dIn);
  }

  const easeInDist = (v * dIn) / 2.0;

  if (videoTime <= decelStart) {
    const t = videoTime - fullSpeedStart;
    return easeInDist + (v * t);
  }

  const linearDist = v * dLin;

  if (videoTime <= walkStop) {
    const t = videoTime - decelStart;
    return easeInDist + linearDist + v * (t - (t * t) / (2.0 * dOut));
  }

  return 1.0;
}

/**
 * Physics Body for Sprite character handling gravity, velocity, collision, and ledges.
 */
class SpritePhysicsBody {
  /**
   * @param {object} [options]
   */
  constructor(options = {}) {
    this.x = options.x || 0;
    this.y = options.y || 0;
    this.vx = options.vx || 0;
    this.vy = options.vy || 0;
    this.width = options.width || 84;
    this.height = options.height || 150;
    this.gravity = options.gravity !== undefined ? options.gravity : 1200; // px/s^2
    this.terminalVelocity = options.terminalVelocity || 900; // px/s
    this.isGrounded = true;
    this.currentSurface = 'ground'; // 'ground' | 'ledge' | 'air'
    this.activeLedge = null;
  }

  /**
   * Sets current spatial position
   * @param {number} x
   * @param {number} y
   */
  setPosition(x, y) {
    this.x = x;
    this.y = y;
  }

  /**
   * Simulates free-fall gravity for a time step delta dt (seconds)
   * @param {number} dt - Time delta in seconds
   * @param {number} groundY - Target ground line (taskbar)
   * @param {object|null} [ledge] - Optional active ledge { top, left, right, width }
   * @returns {{ landed: boolean, surface: string, x: number, y: number }}
   */
  integrateFall(dt, groundY, ledge = null) {
    if (this.isGrounded) {
      return { landed: true, surface: this.currentSurface, x: this.x, y: this.y };
    }

    // Accelerate downward
    this.vy = Math.min(this.vy + this.gravity * dt, this.terminalVelocity);
    const newY = this.y + this.vy * dt;

    // Check ledge collision during downward fall
    if (ledge && this.vy > 0) {
      const ledgeTop = ledge.top - this.height * 0.85;
      const isOverLedgeX = this.x >= ledge.left - 10 && this.x <= ledge.right - this.width + 10;
      
      // If we crossed the ledge top from above
      if (this.y <= ledgeTop + 5 && newY >= ledgeTop && isOverLedgeX) {
        this.y = ledgeTop;
        this.vy = 0;
        this.isGrounded = true;
        this.currentSurface = 'ledge';
        this.activeLedge = ledge;
        return { landed: true, surface: 'ledge', x: this.x, y: this.y };
      }
    }

    // Check ground collision
    if (newY >= groundY) {
      this.y = groundY;
      this.vy = 0;
      this.isGrounded = true;
      this.currentSurface = 'ground';
      this.activeLedge = null;
      return { landed: true, surface: 'ground', x: this.x, y: this.y };
    }

    // Still in air
    this.y = newY;
    this.isGrounded = false;
    this.currentSurface = 'air';
    return { landed: false, surface: 'air', x: this.x, y: this.y };
  }

  /**
   * Starts a free-fall state from a surface
   */
  startFall() {
    this.isGrounded = false;
    this.currentSurface = 'air';
    this.vy = 50; // Initial downward nudge
  }

  /**
   * Checks if character has walked off its current ledge
   * @param {object} ledge - { left, right, width }
   * @returns {boolean} True if character is off ledge boundaries
   */
  isOffLedge(ledge) {
    if (!ledge) return true;
    const charRight = this.x + this.width;
    // Walked off left or right
    return charRight < ledge.left || this.x > ledge.right;
  }
}

module.exports = {
  calculateKinematicProgress,
  SpritePhysicsBody,
};
