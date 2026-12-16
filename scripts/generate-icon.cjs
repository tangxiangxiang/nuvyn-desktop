// Render the reviewed upstream SVG to a transparent 1024px application icon.
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  await window.loadURL('data:text/html,<html><body></body></html>')
  const svg = readFileSync(path.join(__dirname, '../public/logo.svg')).toString('base64')
  const png = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 1024
      canvas.getContext('2d').drawImage(image, 0, 0, 1024, 1024)
      resolve(canvas.toDataURL('image/png').split(',')[1])
    }
    image.onerror = reject
    image.src = 'data:image/svg+xml;base64,${svg}'
  })`)
  writeFileSync(path.join(__dirname, '../public/app-icon.png'), Buffer.from(png, 'base64'))
  window.destroy()
  app.quit()
}).catch(error => { console.error(error); app.exit(1) })
