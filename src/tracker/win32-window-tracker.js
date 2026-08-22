const { EventEmitter } = require('events');
const { execSync, spawn } = require('child_process');

/**
 * Windows user32 C# snippet for fast, exact window geometry querying.
 * Returns single-line JSON with hwnd, title, rect, state, and process name.
 */
const WIN32_CSHARP_SOURCE = `
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Diagnostics;

public class Win32Helper {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsZoomed(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    public static string GetActiveWindowJson() {
        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero) {
            return "{\\"error\\":\\"no_foreground_window\\"}";
        }

        RECT rect;
        GetWindowRect(hwnd, out rect);
        StringBuilder title = new StringBuilder(512);
        GetWindowText(hwnd, title, 512);

        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        string procName = "";
        try {
            Process proc = Process.GetProcessById((int)pid);
            procName = proc.ProcessName;
        } catch {}

        bool isMin = IsIconic(hwnd);
        bool isMax = IsZoomed(hwnd);
        bool isVis = IsWindowVisible(hwnd);

        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;

        string cleanTitle = title.ToString().Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"").Replace("\\r", "").Replace("\\n", " ");

        return string.Format(
            "{{\\"hwnd\\":{0},\\"title\\":\\"{1}\\",\\"left\\":{2},\\"top\\":{3},\\"right\\":{4},\\"bottom\\":{5},\\"width\\":{6},\\"height\\":{7},\\"isMinimized\\":{8},\\"isMaximized\\":{9},\\"isVisible\\":{10},\\"processName\\":\\"{11}\\",\\"pid\\":{12}}}",
            hwnd.ToInt64(), cleanTitle, rect.Left, rect.Top, rect.Right, rect.Bottom, width, height,
            isMin ? "true" : "false", isMax ? "true" : "false", isVis ? "true" : "false", procName, pid
        );
    }
}
`;

/**
 * Win32 Foreground Window Bounds Tracker
 * Polls or monitors foreground window position, dimensions, minimization state,
 * and computes ledge bounds for sprite character perching & walking.
 */
class Win32WindowTracker extends EventEmitter {
  /**
   * @param {object} [options]
   * @param {number} [options.pollInterval=100] - Polling interval in ms
   * @param {Function} [options.customProvider] - Custom Win32 provider function for testing
   * @param {boolean} [options.autoStart=false] - Automatically start polling on construction
   */
  constructor(options = {}) {
    super();
    this.pollInterval = options.pollInterval || 100;
    this.customProvider = options.customProvider || null;
    this.currentWindow = null;
    this.timer = null;
    this.isPolling = false;
    this.lastLedge = null;

    if (options.autoStart) {
      this.start();
    }
  }

  /**
   * Sets or overrides the platform window info provider
   * @param {Function} provider - Function returning window info object
   */
  setProvider(provider) {
    this.customProvider = provider;
  }

  /**
   * Fetches the current active foreground window info synchronously
   * @returns {object|null} Window descriptor or null
   */
  getForegroundWindow() {
    if (this.customProvider) {
      try {
        const info = this.customProvider();
        return this._sanitizeWindowInfo(info);
      } catch (err) {
        this.emit('error', err);
        return null;
      }
    }

    // Windows native implementation
    if (process.platform === 'win32') {
      try {
        const psCommand = `powershell -NoProfile -NonInteractive -Command "$c = @'\\n${WIN32_CSHARP_SOURCE}\\n'@; Add-Type -TypeDefinition $c; [Win32Helper]::GetActiveWindowJson()"`;
        const raw = execSync(psCommand, { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
        const parsed = JSON.parse(raw.trim());
        if (parsed.error) return null;
        return this._sanitizeWindowInfo(parsed);
      } catch (err) {
        // Fallback or ignore transient errors
        return null;
      }
    }

    return null;
  }

  /**
   * Formats and validates raw window info into normalized rect structure
   * @param {object} raw
   * @returns {object|null}
   * @private
   */
  _sanitizeWindowInfo(raw) {
    if (!raw || typeof raw !== 'object' || raw.error) return null;

    const hwnd = raw.hwnd !== undefined ? String(raw.hwnd) : '0';
    const left = Number(raw.left) || 0;
    const top = Number(raw.top) || 0;
    const right = raw.right !== undefined ? Number(raw.right) : left + (Number(raw.width) || 0);
    const bottom = raw.bottom !== undefined ? Number(raw.bottom) : top + (Number(raw.height) || 0);
    const width = Math.max(0, right - left);
    const height = Math.max(0, bottom - top);
    const isMinimized = Boolean(raw.isMinimized);
    const isMaximized = Boolean(raw.isMaximized);
    const isVisible = raw.isVisible !== undefined ? Boolean(raw.isVisible) : true;
    const title = String(raw.title || '');
    const processName = String(raw.processName || '');
    const pid = Number(raw.pid) || 0;

    return {
      hwnd,
      title,
      processName,
      pid,
      left,
      top,
      right,
      bottom,
      width,
      height,
      isMinimized,
      isMaximized,
      isVisible,
    };
  }

  /**
   * Computes the perchable top ledge of a window
   * @param {object} [windowInfo] - Defaults to current foreground window
   * @returns {object|null} Ledge bounds { left, right, top, width, hwnd, isValid }
   */
  getPerchableLedge(windowInfo = null) {
    const win = windowInfo || this.currentWindow;
    if (!win || win.isMinimized || !win.isVisible || win.width < 50 || win.height < 50) {
      return null;
    }

    return {
      hwnd: win.hwnd,
      title: win.title,
      top: win.top,
      left: win.left,
      right: win.right,
      width: win.width,
      isValid: true,
    };
  }

  /**
   * Determines if a point or sprite is resting on a valid window ledge
   * @param {number} x - Sprite X coordinate
   * @param {number} y - Sprite bottom Y coordinate
   * @param {object} ledge - Ledge descriptor
   * @param {number} [tolerance=15] - Vertical pixel tolerance
   * @returns {boolean}
   */
  isPointOnLedge(x, y, ledge, tolerance = 15) {
    if (!ledge || !ledge.isValid) return false;
    const withinHorizontal = x >= ledge.left - 20 && x <= ledge.right + 20;
    const withinVertical = Math.abs(y - ledge.top) <= tolerance;
    return withinHorizontal && withinVertical;
  }

  /**
   * Single polling tick to detect foreground changes, moves, and resizes
   */
  checkForeground() {
    const newWin = this.getForegroundWindow();
    const oldWin = this.currentWindow;

    if (!newWin && !oldWin) return;

    if (!newWin && oldWin) {
      this.currentWindow = null;
      this.emit('foreground-lost', oldWin);
      return;
    }

    if (newWin && !oldWin) {
      this.currentWindow = newWin;
      this.emit('foreground-changed', { current: newWin, previous: null });
      return;
    }

    // Both exist: check if hwnd changed
    if (newWin.hwnd !== oldWin.hwnd) {
      this.currentWindow = newWin;
      this.emit('foreground-changed', { current: newWin, previous: oldWin });
      return;
    }

    // Same window: check for minimization
    if (newWin.isMinimized !== oldWin.isMinimized) {
      this.currentWindow = newWin;
      if (newWin.isMinimized) {
        this.emit('window-minimized', newWin);
      } else {
        this.emit('window-restored', newWin);
      }
      return;
    }

    // Check for bounds change (move / resize)
    const moved = newWin.left !== oldWin.left || newWin.top !== oldWin.top;
    const resized = newWin.width !== oldWin.width || newWin.height !== oldWin.height;

    if (moved || resized) {
      this.currentWindow = newWin;
      if (moved && resized) {
        this.emit('window-bounds-changed', { current: newWin, previous: oldWin });
      } else if (moved) {
        this.emit('window-moved', { current: newWin, previous: oldWin });
      } else {
        this.emit('window-resized', { current: newWin, previous: oldWin });
      }
    }
  }

  /**
   * Starts periodic polling
   */
  start() {
    if (this.isPolling) return;
    this.isPolling = true;
    this.checkForeground();
    this.timer = setInterval(() => {
      this.checkForeground();
    }, this.pollInterval);
  }

  /**
   * Stops periodic polling
   */
  stop() {
    if (!this.isPolling) return;
    this.isPolling = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

module.exports = {
  Win32WindowTracker,
};
