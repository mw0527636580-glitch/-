const { app, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const crypto = require("crypto");

let syncServer;
const syncClients = new Set();

function encodeWsMessage(text) {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(payload.length < 65536 ? 4 : 10);
  header[0] = 0x81;
  if (payload.length < 65536) {
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeWsMessages(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const opcode = buffer[offset] & 0x0f;
    let length = buffer[offset + 1] & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (cursor + 2 > buffer.length) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (cursor + 8 > buffer.length) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    const mask = masked ? buffer.slice(cursor, cursor + 4) : null;
    cursor += masked ? 4 : 0;
    if (cursor + length > buffer.length) break;
    const payload = Buffer.from(buffer.slice(cursor, cursor + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    if (opcode === 1) messages.push(payload.toString("utf8"));
    offset = cursor + length;
  }
  return messages;
}

function startLanSyncServer() {
  syncServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Access-Control-Allow-Origin": "*" });
    res.end("POS-Cash LAN sync is running");
  });
  syncServer.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) return socket.destroy();
    const accept = crypto.createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
    syncClients.add(socket);
    socket.on("data", (chunk) => {
      decodeWsMessages(chunk).forEach((message) => {
        for (const client of syncClients) if (client !== socket && !client.destroyed) client.write(encodeWsMessage(message));
      });
    });
    socket.on("close", () => syncClients.delete(socket));
    socket.on("error", () => syncClients.delete(socket));
  });
  syncServer.listen(8787, "0.0.0.0").on("error", () => {});
}

function createWindow() {
  const appRoot = app.isPackaged ? __dirname : path.join(__dirname, "..");
  const indexPath = path.join(appRoot, "dist-electron", "index.html");
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: "קופה ממוחשבת עצמאית",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.on("render-process-gone", (_e, details) => {
    console.error("Renderer gone:", details);
  });
  win.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.error("Failed to load:", code, desc, url);
    win.webContents.openDevTools({ mode: "detach" });
  });
  win.webContents.on("preload-error", (_e, p, err) => console.error("Preload err", p, err));
  // If loading fails, show the real path problem inside the window instead of a blank page.
  win.webContents.once("dom-ready", () => {
    win.webContents.executeJavaScript(`
      setTimeout(() => {
        const root = document.getElementById('root');
        if (root && !root.hasChildNodes()) {
          root.innerHTML = '<div style="padding:24px;direction:rtl;font-family:sans-serif"><h1 style="color:#b91c1c">התוכנה נטענה אבל הממשק לא הופעל</h1><p>נסה לפתוח מחדש. אם ההודעה חוזרת, שלח צילום מסך.</p></div>';
        }
      }, 1500);
    `).catch(() => {});
  });
  if (process.env.POS_DEVTOOLS === "1" || !app.isPackaged) {
    win.webContents.openDevTools({ mode: "detach" });
  }
  if (!fs.existsSync(indexPath)) {
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(`<div style="padding:24px;direction:rtl;font-family:sans-serif"><h1 style="color:#b91c1c">קובץ הממשק לא נמצא</h1><pre>${indexPath}</pre></div>`)}`);
    return;
  }
  win.loadFile(indexPath);
}

app.whenReady().then(() => {
  startLanSyncServer();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
