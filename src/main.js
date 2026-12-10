// Proses utama Electron: membuka jendela dan memberi izin WebHID otomatis
// hanya untuk perangkat VID 0x3151 (Tanto PRO kabel & dongle 2.4G).
const { app, BrowserWindow, session } = require('electron');
const path = require('path');

const VID = 0x3151;

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 900,
    minHeight: 640,
    backgroundColor: '#111317',
    title: 'Tanto PRO Control',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const ses = win.webContents.session;

  // navigator.hid.requestDevice(): pilih perangkat Tanto pertama tanpa dialog.
  ses.on('select-hid-device', (event, details, callback) => {
    event.preventDefault();
    const dev = details.deviceList.find((d) => d.vendorId === VID);
    callback(dev ? dev.deviceId : '');
  });

  ses.setPermissionCheckHandler((_wc, permission) => permission === 'hid');
  ses.setDevicePermissionHandler((d) => d.deviceType === 'hid' && d.device.vendorId === VID);

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
