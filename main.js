const { app, BrowserWindow, Tray, Menu, screen, ipcMain, nativeImage } = require('electron');
const path = require('path');
const { spawn, execSync } = require('child_process');

const {
  DesktopOverlayManager,
  Win32WindowTracker,
  SpriteCharacter,
  SpriteState,
  IpcServer,
  randomRange,
} = require('./src');

// ── Provider definitions (mirrors AgentSession.swift) ─────────────────────────
const PROVIDERS = {
  claude: {
    name: 'Claude',
    binary: 'claude',
    args: ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'],
    inputMode: 'stream-json',
    install: 'npm install -g @anthropic-ai/claude-code',
  },
  codex: {
    name: 'Codex',
    binary: 'codex',
    args: ['exec', '--json', '--full-auto', '--skip-git-repo-check'],
    inputMode: 'arg',
    install: 'npm install -g @openai/codex',
  },
  gemini: {
    name: 'Gemini',
    binary: 'gemini',
    args: ['--yolo', '-p', '--model', 'gemini-2.5-flash'],
    inputMode: 'arg',
    install: 'npm install -g @google/gemini-cli',
  },
  openclaw: {
    name: 'OpenClaw',
    binary: 'openclaw',
    args: ['agent', '--stream', '--yolo'],
    inputMode: 'arg',
    install: 'npm install -g @openclaw/agent-cli || curl -fsSL https://openclaw.ai/install.sh | bash',
  },
  ollama: {
    name: 'Ollama (Local)',
    binary: 'ollama',
    args: ['run', 'llama3.2'],
    inputMode: 'arg',
    install: 'winget install Ollama.Ollama || curl -fsSL https://ollama.com/install.sh | sh',
  },
  copilot: {
    name: 'Copilot',
    binary: 'copilot',
    args: ['-p'],
    inputMode: 'arg',
    install: 'npm install -g @github/copilot-cli',
  },
  opencode: {
    name: 'OpenCode',
    binary: 'opencode',
    args: ['-p'],
    inputMode: 'arg',
    install: 'curl -fsSL https://opencode.ai/install | bash',
  },
};

function detectAvailableProviders() {
  const available = {};
  for (const [key, prov] of Object.entries(PROVIDERS)) {
    try {
      execSync(`where ${prov.binary}`, { stdio: 'ignore' });
      available[key] = true;
    } catch {
      available[key] = false;
    }
  }
  return available;
}

// ── Extended Character Class with State Machine & Win32 Ledge Tracking ───────
class WalkerCharacter extends SpriteCharacter {
  constructor(name, videoFile, opts = {}) {
    super(name, videoFile, opts);
  }

  // Getter for popover/idle state
  get isIdle() {
    return this.fsm.getState() === SpriteState.IDLE;
  }

  set isIdle(val) {
    if (val) {
      this.fsm.transition(SpriteState.IDLE);
    } else if (this.fsm.getState() === SpriteState.IDLE) {
      this.enterPause();
    }
  }

  get isWalking() {
    return this.fsm.getState() === SpriteState.WALKING;
  }

  get isPaused() {
    return this.fsm.getState() === SpriteState.PAUSED;
  }
}

// ── App state ─────────────────────────────────────────────────────────────────
let characters = [];
let tray = null;
let tickInterval = null;

const THEMES = ['Peach', 'Midnight', 'Cloud', 'Moss'];
let currentTheme = 'Peach';
let soundsEnabled = true;
let availableProviders = {};

let overlayManager = null;
let windowTracker = null;
let ipcServer = null;

app.whenReady().then(() => {
  overlayManager = new DesktopOverlayManager({ screenModule: screen });
  overlayManager.refreshDisplays();

  windowTracker = new Win32WindowTracker({ pollInterval: 200, autoStart: true });

  availableProviders = detectAvailableProviders();
  const defaultProv = Object.keys(PROVIDERS).find(k => availableProviders[k]) || 'claude';

  // Create characters
  const bruce = new WalkerCharacter('Bruce', 'walk-bruce.webm', {
    accelStart: 3.0, fullSpeedStart: 3.75, decelStart: 8.0, walkStop: 8.5,
    walkAmountRange: [0.4, 0.65], yOffset: -3, startPos: 0.3,
  });
  bruce.providerKey = defaultProv;

  const jazz = new WalkerCharacter('Jazz', 'walk-jazz.webm', {
    accelStart: 3.9, fullSpeedStart: 4.5, decelStart: 8.0, walkStop: 8.75,
    walkAmountRange: [0.35, 0.6], yOffset: -7, startPos: 0.7,
  });
  jazz.providerKey = defaultProv;
  jazz.pauseEndTime = Date.now() + randomRange(8000, 14000);

  const moe = new WalkerCharacter('Moe', 'walk-moe.png', { 
    accelStart: 2.5, fullSpeedStart: 3.0, decelStart: 7.5, walkStop: 8.0,
    walkAmountRange: [0.5, 0.8], yOffset: -5, startPos: 0.5,
  });
  moe.providerKey = defaultProv;
  moe.hidden = true;

  characters = [bruce, jazz, moe];
  
  characters.forEach(c => {
     if (!c.hidden) createCharacterWindow(c);
  });
  setupTray();
  startTick();
  setupIpcServer();

  // Window tracker event broadcasts
  windowTracker.on('foreground-changed', (info) => {
    ipcServer?.broadcast('window.foreground_changed', info);
  });
  windowTracker.on('window-minimized', (info) => {
    ipcServer?.broadcast('window.minimized', info);
  });

  // IPC: character clicked
  ipcMain.on('character-clicked', (e) => {
    const char = characters.find(c => c.win && c.win.webContents === e.sender);
    if (!char) return;

    ipcServer?.broadcast('sprite.clicked', { character: char.name });

    if (char.isIdle) {
      closePopover(char);
    } else {
      openPopover(char);
    }
  });

  ipcMain.on('send-message', (e, msg) => {
    const char = characters.find(c => c.popoverWin && c.popoverWin.webContents === e.sender);
    if (!char) return;
    sendMessage(char, msg);
  });

  ipcMain.on('reset-session', (e) => {
    const char = characters.find(c => c.popoverWin && c.popoverWin.webContents === e.sender);
    if (char) restartSession(char);
  });

  ipcMain.on('switch-provider', (e, { characterName, providerName }) => {
    const char = characters.find(c => c.name === characterName);
    if (!char) return;

    const key = Object.keys(PROVIDERS).find(k => PROVIDERS[k].name === providerName || k === providerName.toLowerCase());
    if (key) switchProvider(char, key);
  });

  ipcMain.on('set-always-on-top', (e, value) => {
    // Apply to all windows (characters and popovers)
    characters.forEach(char => {
      if (char.win && !char.win.isDestroyed()) {
        char.win.setAlwaysOnTop(value, value ? 'screen-saver' : 'normal');
        char.win.setSkipTaskbar(!value); 
      }
      if (char.popoverWin && !char.popoverWin.isDestroyed()) {
        char.popoverWin.setAlwaysOnTop(value, value ? 'pop-up-menu' : 'normal');
        char.popoverWin.setSkipTaskbar(!value);
      }
    });
  });

  ipcMain.on('set-opacity', (e, value) => {
    characters.forEach(char => {
      if (char.win && !char.win.isDestroyed()) {
        char.win.setOpacity(value);
      }
    });
  });

  ipcMain.on('switch-theme', (e, themeName) => {
    switchTheme(themeName);
  });
});

function switchTheme(themeName) {
  const formatted = themeName.charAt(0).toUpperCase() + themeName.slice(1).toLowerCase();
  currentTheme = formatted;
  characters.forEach(c => {
    if (c.popoverWin && !c.popoverWin.isDestroyed()) {
      c.popoverWin.webContents.send('theme-change', formatted);
    }
  });
  rebuildTrayMenu();
  ipcServer?.broadcast('engine.theme_changed', { theme: formatted });
}

// ── Setup Local IPC Socket Server ───────────────────────────────────────────
function setupIpcServer() {
  ipcServer = new IpcServer({
    port: 42424,
    pipePath: '\\\\.\\pipe\\lil-agents-ipc',
  });

  // RPC Handlers
  ipcServer.registerHandler('ambient.notify', async (params) => {
    const { character, message, durationMs = 4000 } = params;
    const target = character ? characters.find(c => c.name.toLowerCase() === character.toLowerCase()) : characters.find(c => !c.hidden);
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    target.setThinking(true, message);
    setTimeout(() => {
      if (target.isBusy) {
        target.setThinking(false);
      }
    }, durationMs);

    ipcServer.broadcast('ambient.notified', { character: target.name, message });
    return { success: true, character: target.name, message };
  });

  ipcServer.registerHandler('ambient.thought', async (params) => {
    const { character, text, isThinking = true } = params;
    const target = character ? characters.find(c => c.name.toLowerCase() === character.toLowerCase()) : characters.find(c => !c.hidden);
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    target.setThinking(isThinking, text);
    ipcServer.broadcast('ambient.thought_updated', { character: target.name, text, isThinking });
    return { success: true, character: target.name, isThinking, text };
  });

  ipcServer.registerHandler('ambient.celebrate', async (params) => {
    const { character, message = 'done!' } = params;
    const target = character ? characters.find(c => c.name.toLowerCase() === character.toLowerCase()) : characters.find(c => !c.hidden);
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    target.celebrate(message);
    ipcServer.broadcast('ambient.celebrated', { character: target.name, message });
    return { success: true, character: target.name, message };
  });

  ipcServer.registerHandler('ambient.interrupt', async (params) => {
    const { reason = '90s cognitive pause', countdown = 90 } = params;
    characters.forEach(c => {
      if (!c.hidden) {
        c.setThinking(true, `⏸️ ${reason} (${countdown}s)`);
      }
    });

    ipcServer.broadcast('ambient.interrupt_started', { reason, countdown, timestamp: Date.now() });
    return { success: true, reason, countdown };
  });

  ipcServer.registerHandler('sprite.move', async (params) => {
    const { character, progress } = params;
    const target = characters.find(c => c.name.toLowerCase() === (character || '').toLowerCase());
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    if (progress !== undefined) {
      target.positionProgress = Math.max(0, Math.min(progress, 1.0));
    }
    return target.getStatus();
  });

  ipcServer.registerHandler('sprite.set_state', async (params) => {
    const { character, state, data = {} } = params;
    const target = characters.find(c => c.name.toLowerCase() === (character || '').toLowerCase());
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    const ok = target.fsm.transition(state, data, true);
    return { success: ok, character: target.name, state: target.fsm.getState() };
  });

  ipcServer.registerHandler('sprite.perch', async (params) => {
    const { character } = params;
    const target = characters.find(c => c.name.toLowerCase() === (character || '').toLowerCase());
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    const ledge = windowTracker?.getPerchableLedge();
    if (!ledge) throw { code: -32003, message: 'No valid foreground window ledge available to perch on' };

    target.perchOnLedge(ledge);
    ipcServer.broadcast('sprite.perched', { character: target.name, ledge });
    return { success: true, character: target.name, ledge };
  });

  ipcServer.registerHandler('sprite.get_status', async (params) => {
    const { character } = params || {};
    if (character) {
      const target = characters.find(c => c.name.toLowerCase() === character.toLowerCase());
      if (!target) throw { code: -32001, message: `Character '${character}' not found` };
      return target.getStatus();
    }
    return characters.map(c => c.getStatus());
  });

  ipcServer.registerHandler('window.get_foreground', async () => {
    const fg = windowTracker?.getForegroundWindow();
    const ledge = windowTracker?.getPerchableLedge();
    return { foregroundWindow: fg, perchableLedge: ledge };
  });

  ipcServer.registerHandler('engine.list_characters', async () => {
    return {
      characters: characters.map(c => ({
        name: c.name,
        hidden: c.hidden,
        providerKey: c.providerKey,
        providerName: PROVIDERS[c.providerKey]?.name || c.providerKey,
        state: c.fsm.getState(),
      })),
      currentTheme,
      providers: PROVIDERS,
      availableProviders,
    };
  });

  ipcServer.registerHandler('engine.set_theme', async (params) => {
    const { theme } = params;
    if (!theme) throw { code: -32602, message: 'Missing theme name' };
    switchTheme(theme);
    return { success: true, currentTheme };
  });

  ipcServer.registerHandler('engine.set_provider', async (params) => {
    const { character, provider } = params;
    const target = characters.find(c => c.name.toLowerCase() === (character || '').toLowerCase());
    if (!target) throw { code: -32001, message: `Character '${character}' not found` };

    const key = Object.keys(PROVIDERS).find(k => PROVIDERS[k].name.toLowerCase() === provider.toLowerCase() || k === provider.toLowerCase());
    if (!key) throw { code: -32602, message: `Provider '${provider}' not recognized` };

    switchProvider(target, key);
    return { success: true, character: target.name, provider: PROVIDERS[key].name };
  });

  ipcServer.listen().catch((err) => {
    console.warn('IPC Server listen warning:', err.message);
  });
}

app.on('window-all-closed', () => { /* keep tray alive */ });

app.on('before-quit', () => {
  windowTracker?.stop();
  ipcServer?.close();
});

// ── Create character window ──────────────────────────────────────────────────
function createCharacterWindow(char) {
  const { options, level } = overlayManager.getOverlayWindowOptions({
    width: char.displayWidth,
    height: char.displayHeight,
    preloadPath: path.join(__dirname, 'preload.js'),
    level: 'screen-saver',
    focusable: false,
  });

  const win = new BrowserWindow(options);
  overlayManager.applyOverlayWindowStyles(win, { alwaysOnTop: true, level, ignoreMouse: false });

  // Load the character renderer HTML
  win.loadFile(path.join(__dirname, 'renderer', 'character.html'), {
    query: { video: char.videoFile, name: char.name },
  });
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('walk', { playing: false, goingRight: char.goingRight });
  });

  char.fsm.on('state-changed', (ev) => {
    ipcServer?.broadcast('sprite.state_changed', { character: char.name, ...ev });
  });

  char.win = win;
}

// ── Popover / terminal ──────────────────────────────────────────────────────
function openPopover(char) {
  // Close any sibling popover
  characters.forEach(c => { if (c !== char && c.isIdle) closePopover(c); });

  char.isIdle = true;
  if (char.win && !char.win.isDestroyed()) {
    char.win.webContents.send('walk', { playing: false, goingRight: char.goingRight });
  }

  if (!char.popoverWin || char.popoverWin.isDestroyed()) {
    const popW = 420, popH = 310;
    const charBounds = char.win ? char.win.getBounds() : { x: 200, y: 500, width: char.displayWidth };
    let px = Math.round(charBounds.x + charBounds.width / 2 - popW / 2);
    let py = charBounds.y - popH - 10;

    const primaryDisplay = screen.getPrimaryDisplay();
    const wa = primaryDisplay.workArea;
    px = Math.max(wa.x + 4, Math.min(px, wa.x + wa.width - popW - 4));
    py = Math.max(wa.y + 4, py);

    const { options, level } = overlayManager.getOverlayWindowOptions({
      width: popW,
      height: popH,
      x: px,
      y: py,
      preloadPath: path.join(__dirname, 'preload.js'),
      level: 'pop-up-menu',
      focusable: true,
    });

    const pop = new BrowserWindow(options);
    overlayManager.applyOverlayWindowStyles(pop, { alwaysOnTop: true, level });

    pop.loadFile(path.join(__dirname, 'renderer', 'terminal.html'), {
      query: { name: char.name, theme: currentTheme, provider: PROVIDERS[char.providerKey].name },
    });
    char.popoverWin = pop;

    // Start CLI session
    startSession(char);
  } else {
    char.popoverWin.show();
    char.popoverWin.focus();
  }
}

function closePopover(char) {
  if (!char.isIdle) return;
  if (char.popoverWin && !char.popoverWin.isDestroyed()) {
    char.popoverWin.hide();
  }
  char.isIdle = false;

  // Show thinking bubble if still busy
  if (char.isBusy && char.win && !char.win.isDestroyed()) {
    char.win.webContents.send('thinking', true, char.thoughtText);
  }
}

// ── CLI session management (multi-provider) ──────────────────────────────────
function startSession(char) {
  if (char.process) return;

  const prov = PROVIDERS[char.providerKey];
  if (!prov) return;

  // Check if the provider binary is available
  if (!availableProviders[char.providerKey]) {
    if (char.popoverWin && !char.popoverWin.isDestroyed()) {
      char.popoverWin.webContents.send('cli-error',
        `${prov.name} CLI not found.\n\nInstall it:\n  ${prov.install}`);
    }
    return;
  }

  // For stream-json providers (Claude), spawn a persistent process
  if (prov.inputMode === 'stream-json') {
    const proc = spawn(prov.binary, prov.args, { shell: true, env: { ...process.env } });
    setupProcessHandlers(char, proc);
    char.process = proc;
  }
  // For arg-based providers, we spawn per-message (handled in sendMessage)
}

function setupProcessHandlers(char, proc) {
  let lineBuffer = '';

  proc.stdout.on('data', (chunk) => {
    lineBuffer += chunk.toString();
    let newlineIdx;
    while ((newlineIdx = lineBuffer.indexOf('\n')) !== -1) {
      const line = lineBuffer.substring(0, newlineIdx);
      lineBuffer = lineBuffer.substring(newlineIdx + 1);
      if (line.trim()) {
        try {
          const json = JSON.parse(line);
          if (char.popoverWin && !char.popoverWin.isDestroyed()) {
            char.popoverWin.webContents.send('cli-data', json);
          }
          // Detect turn completion (varies by provider)
          const doneTypes = ['result', 'turn.completed', 'done', 'end', 'complete'];
          if (doneTypes.includes(json.type)) {
            char.celebrate();
          }
        } catch (e) {
          // Non-JSON line — send as plain text (Gemini fallback)
          if (char.popoverWin && !char.popoverWin.isDestroyed()) {
            char.popoverWin.webContents.send('cli-data', {
              type: 'assistant',
              message: { content: [{ type: 'text', text: line + '\n' }] }
            });
          }
        }
      }
    }
  });

  proc.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    const trimmed = text.trim();
    // Filter spinner noise from Gemini and other CLIs
    const isNoise = /^[\u2800-\u28FF\u2713\u2192\u25C6]/.test(trimmed) || trimmed === '';
    if (!isNoise && char.popoverWin && !char.popoverWin.isDestroyed()) {
      char.popoverWin.webContents.send('cli-error', text);
    }
  });

  proc.on('close', () => {
    char.process = null;
    if (char.isBusy) {
      char.celebrate();
    }
    if (char.popoverWin && !char.popoverWin.isDestroyed()) {
      char.popoverWin.webContents.send('cli-exit');
    }
  });
}

// Handle sending messages — supports both stream-json and arg-based providers
function sendMessage(char, msg) {
  const prov = PROVIDERS[char.providerKey];
  if (!prov) return;

  char.setThinking(true);

  if (prov.inputMode === 'stream-json') {
    // Claude: write JSON to stdin of persistent process
    if (!char.process) return;
    const payload = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: msg }
    }) + '\n';
    try { char.process.stdin.write(payload); } catch (err) { /* ignore */ }
  } else {
    // Codex/Gemini/Copilot/OpenCode: spawn a new process per message
    if (char.process) { try { char.process.kill(); } catch(e) {} }
    const args = [...prov.args, msg];
    const proc = spawn(prov.binary, args, { shell: true, env: { ...process.env } });
    setupProcessHandlers(char, proc);
    char.process = proc;
  }
}

function restartSession(char) {
  if (char.process) { try { char.process.kill(); } catch (e) {} }
  char.process = null;
  char.isBusy = false;
  startSession(char);
}

function switchProvider(char, providerKey) {
  if (char.providerKey === providerKey) return;
  
  if (char.process) { try { char.process.kill(); } catch (e) {} }
  char.process = null;
  char.isBusy = false;
  char.providerKey = providerKey;

  // Update terminal
  if (char.popoverWin && !char.popoverWin.isDestroyed()) {
    char.popoverWin.webContents.send('provider-change', PROVIDERS[providerKey].name);
  }

  // Restart session if popover is open
  if (char.isIdle) {
    startSession(char);
  }
}

// ── Tick loop (like CVDisplayLink) ──────────────────────────────────────────
function startTick() {
  tickInterval = setInterval(() => {
    if (!overlayManager) return;
    const metrics = overlayManager.getGeometryMetrics();
    const activeLedge = windowTracker ? windowTracker.getPerchableLedge() : null;

    characters.forEach(c => c.updateFrame(metrics.walkArea, activeLedge));
  }, 1000 / 60); // 60fps
}

// ── System tray ─────────────────────────────────────────────────────────────
function setupTray() {
  const iconPath = path.join(__dirname, '..', 'LilAgents', 'menuicon.png');
  let trayIcon;
  try {
    trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  } catch (e) {
    trayIcon = nativeImage.createEmpty();
  }
  tray = new Tray(trayIcon);
  tray.setToolTip('lil agents');
  rebuildTrayMenu();
}

function rebuildTrayMenu() {
  const template = [
    { label: 'Bring All to Front', click: () => bringAllToFront() },
    { label: 'Reset Positions',    click: () => resetPositions() },
    { type: 'separator' },
    { label: 'Bruce', type: 'checkbox', checked: !characters[0].hidden, click: (item) => toggleCharacter(0, item.checked) },
    { label: 'Jazz',  type: 'checkbox', checked: !characters[1].hidden, click: (item) => toggleCharacter(1, item.checked) },
    { label: 'Moe (Added)', type: 'checkbox', checked: !characters[2].hidden, click: (item) => toggleCharacter(2, item.checked) },
    { type: 'separator' },
    { label: 'Providers', submenu: characters.map(c => ({
        label: `${c.name} Provider`,
        enabled: !c.hidden,
        submenu: Object.entries(PROVIDERS).map(([key, prov]) => ({
            label: prov.name,
            type: 'radio',
            checked: c.providerKey === key,
            enabled: availableProviders[key],
            click: () => switchProvider(c, key)
        }))
    }))},
    { type: 'separator' },
    { label: 'Sounds', type: 'checkbox', checked: soundsEnabled, click: (item) => { soundsEnabled = item.checked; } },
    { label: 'Style', submenu: THEMES.map(t => ({
      label: t, type: 'radio', checked: t === currentTheme,
      click: () => { switchTheme(t); },
    }))},
    { type: 'separator' },
    { label: 'Quit', click: () => {
      characters.forEach(c => { if (c.process) try { c.process.kill(); } catch(e){} });
      app.quit();
    }},
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function bringAllToFront() {
  characters.forEach(char => {
    if (char.win && !char.win.isDestroyed()) {
      char.win.show();
      char.win.focus();
    }
    if (char.popoverWin && !char.popoverWin.isDestroyed()) {
      char.popoverWin.show();
      char.popoverWin.focus();
      char.popoverWin.webContents.send('bring-to-front');
    }
  });
}

function resetPositions() {
  if (characters[0]) characters[0].positionProgress = 0.3;
  if (characters[1]) characters[1].positionProgress = 0.7;
  
  characters.forEach(char => {
    if (char.popoverWin && !char.popoverWin.isDestroyed()) {
      closePopover(char);
    }
  });
}

function toggleCharacter(idx, visible) {
  const char = characters[idx];
  if (!char) return;
  char.hidden = !visible;
  if (visible) {
    if (char.win && !char.win.isDestroyed()) {
      char.win.show();
    } else {
      createCharacterWindow(char);
    }
  } else {
    if (char.win && !char.win.isDestroyed()) char.win.hide();
    if (char.popoverWin && !char.popoverWin.isDestroyed()) char.popoverWin.hide();
    char.isIdle = false;
  }
}
