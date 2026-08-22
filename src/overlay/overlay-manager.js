/**
 * Desktop Overlay Window & Geometry Manager
 * Manages transparent desktop overlay windows, multi-monitor display metrics,
 * DPI scaling, taskbar geometry detection, and click-through configurations.
 */

class DesktopOverlayManager {
  /**
   * @param {object} [options]
   * @param {object} [options.screenModule] - Electron screen module or mock for testing
   */
  constructor(options = {}) {
    this.screenModule = options.screenModule || null;
    this.displays = [];
    this.primaryDisplay = null;
    this.activeWindows = new Map();
  }

  /**
   * Set or refresh display metrics from the screen provider
   * @param {object} [customDisplay]
   * @returns {object} Calculated screen geometry metrics
   */
  refreshDisplays(customDisplay = null) {
    if (customDisplay) {
      this.primaryDisplay = customDisplay;
      this.displays = [customDisplay];
      return this.getGeometryMetrics();
    }

    if (this.screenModule) {
      this.primaryDisplay = this.screenModule.getPrimaryDisplay();
      this.displays = this.screenModule.getAllDisplays ? this.screenModule.getAllDisplays() : [this.primaryDisplay];
    } else {
      // Default standard 1080p fallback geometry with 40px taskbar at bottom
      this.primaryDisplay = {
        id: 1,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        scaleFactor: 1.0,
      };
      this.displays = [this.primaryDisplay];
    }

    return this.getGeometryMetrics();
  }

  /**
   * Calculates detailed geometry metrics including taskbar position and usable margins.
   * @returns {object}
   */
  getGeometryMetrics() {
    if (!this.primaryDisplay) {
      this.refreshDisplays();
    }

    const { bounds, workArea, scaleFactor = 1.0 } = this.primaryDisplay;
    const taskbar = this.detectTaskbarGeometry(bounds, workArea);

    // Usable walking ground area for sprites
    const walkArea = {
      x: workArea.x + 50,
      width: Math.max(workArea.width - 100, 200),
      topY: workArea.y,
      bottomY: workArea.y + workArea.height,
      taskbarTopY: taskbar.position === 'bottom' ? workArea.y + workArea.height : bounds.y + bounds.height,
    };

    return {
      bounds,
      workArea,
      scaleFactor,
      taskbar,
      walkArea,
    };
  }

  /**
   * Detects taskbar position (bottom, top, left, right) and dimensions
   * @param {object} bounds - Total display bounds { x, y, width, height }
   * @param {object} workArea - Usable work area { x, y, width, height }
   * @returns {object} Taskbar descriptor
   */
  detectTaskbarGeometry(bounds, workArea) {
    if (workArea.y > bounds.y) {
      // Taskbar is at the top
      return {
        position: 'top',
        bounds: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: workArea.y - bounds.y,
        },
      };
    }
    if (workArea.x > bounds.x) {
      // Taskbar is at the left
      return {
        position: 'left',
        bounds: {
          x: bounds.x,
          y: bounds.y,
          width: workArea.x - bounds.x,
          height: bounds.height,
        },
      };
    }
    if (workArea.width < bounds.width) {
      // Taskbar is at the right
      return {
        position: 'right',
        bounds: {
          x: workArea.x + workArea.width,
          y: bounds.y,
          width: bounds.width - workArea.width,
          height: bounds.height,
        },
      };
    }
    if (workArea.height < bounds.height) {
      // Taskbar is at the bottom (standard Windows default)
      return {
        position: 'bottom',
        bounds: {
          x: bounds.x,
          y: workArea.y + workArea.height,
          width: bounds.width,
          height: bounds.height - workArea.height,
        },
      };
    }

    // Auto-hidden or zero taskbar
    return {
      position: 'none',
      bounds: { x: bounds.x, y: bounds.y + bounds.height, width: bounds.width, height: 0 },
    };
  }

  /**
   * Computes sprite window position on the ground/taskbar
   * @param {number} progress - Normalized progress along walk area [0.0 - 1.0]
   * @param {number} spriteWidth - Sprite width in pixels
   * @param {number} spriteHeight - Sprite height in pixels
   * @param {number} [yOffset=0] - Fine-tuning vertical offset
   * @param {number} [overlapRatio=0.15] - Percentage of bottom of sprite overlapping taskbar
   * @returns {{ x: number, y: number }}
   */
  calculateGroundPosition(progress, spriteWidth, spriteHeight, yOffset = 0, overlapRatio = 0.15) {
    const metrics = this.getGeometryMetrics();
    const { walkArea } = metrics;
    const travelDistance = Math.max(walkArea.width - spriteWidth, 0);
    const clampedProgress = Math.max(0, Math.min(progress, 1.0));

    const x = Math.round(walkArea.x + travelDistance * clampedProgress);
    const y = Math.round(walkArea.taskbarTopY - spriteHeight * (1.0 - overlapRatio) + yOffset);

    return { x, y };
  }

  /**
   * Computes sprite window position when perched on top of a window ledge
   * @param {number} progress - Horizontal progress across window width [0.0 - 1.0]
   * @param {object} windowRect - { left, top, right, bottom, width, height }
   * @param {number} spriteWidth - Sprite width in pixels
   * @param {number} spriteHeight - Sprite height in pixels
   * @param {number} [yOffset=0]
   * @returns {{ x: number, y: number }}
   */
  calculateLedgePosition(progress, windowRect, spriteWidth, spriteHeight, yOffset = 0) {
    const { left, top, width } = windowRect;
    const availableWidth = Math.max(width - spriteWidth, 0);
    const clampedProgress = Math.max(0, Math.min(progress, 1.0));

    const x = Math.round(left + availableWidth * clampedProgress);
    // Feet rest on top edge of the window title bar
    const y = Math.round(top - spriteHeight * 0.85 + yOffset);

    return { x, y };
  }

  /**
   * Generates standard BrowserWindow construction options for transparent overlay windows
   * @param {object} config
   * @param {number} config.width
   * @param {number} config.height
   * @param {number} [config.x]
   * @param {number} [config.y]
   * @param {string} [config.preloadPath]
   * @param {boolean} [config.focusable=false]
   * @param {string} [config.level='screen-saver'] - 'screen-saver' | 'pop-up-menu' | 'normal'
   * @returns {object} Electron BrowserWindow options object
   */
  getOverlayWindowOptions(config) {
    const {
      width,
      height,
      x,
      y,
      preloadPath,
      focusable = false,
      level = 'screen-saver',
    } = config;

    const opts = {
      width,
      height,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      hasShadow: false,
      skipTaskbar: true,
      resizable: false,
      focusable,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    };

    if (x !== undefined && y !== undefined) {
      opts.x = Math.round(x);
      opts.y = Math.round(y);
    }

    if (preloadPath) {
      opts.webPreferences.preload = preloadPath;
    }

    return { options: opts, level };
  }

  /**
   * Applies transparent click-through and z-order rules to a BrowserWindow instance
   * @param {object} browserWin - Electron BrowserWindow instance
   * @param {object} settings - { alwaysOnTop: boolean, level: string, ignoreMouse: boolean, opacity: number }
   */
  applyOverlayWindowStyles(browserWin, settings = {}) {
    if (!browserWin || browserWin.isDestroyed?.()) return;

    const {
      alwaysOnTop = true,
      level = 'screen-saver',
      ignoreMouse = false,
      opacity = 1.0,
    } = settings;

    if (typeof browserWin.setAlwaysOnTop === 'function') {
      browserWin.setAlwaysOnTop(alwaysOnTop, level);
    }
    if (typeof browserWin.setSkipTaskbar === 'function') {
      browserWin.setSkipTaskbar(alwaysOnTop);
    }
    if (typeof browserWin.setIgnoreMouseEvents === 'function') {
      browserWin.setIgnoreMouseEvents(ignoreMouse, { forward: true });
    }
    if (typeof browserWin.setOpacity === 'function') {
      browserWin.setOpacity(Math.max(0.1, Math.min(opacity, 1.0)));
    }
  }
}

module.exports = {
  DesktopOverlayManager,
};
