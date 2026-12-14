'use strict'

// oxlint-disable-next-line typescript/no-require-imports
const { app } = require('electron')

app.commandLine.appendSwitch('disable-gpu')

function fail(error) {
  console.error(`NATIVE_PROBE_ERROR ${error instanceof Error ? error.message : String(error)}`)
  app.exit(1)
}

app.whenReady().then(() => {
  try {
    // oxlint-disable-next-line typescript/no-require-imports
    const native = require('node-datachannel')
    const pc = new native.PeerConnection('electron-main-probe', {
      iceServers: [],
      disableAutoNegotiation: true,
    })
    const channel = pc.createDataChannel('probe', { negotiated: true, id: 0 })
    console.log(
      `NATIVE_PROBE ${JSON.stringify({
        processType: process.type,
        electron: process.versions.electron,
        library: native.getLibraryVersion(),
        channel: channel.getLabel(),
        state: pc.state(),
      })}`,
    )
    channel.close()
    pc.close()
    native.cleanup()
    app.exit(0)
  } catch (error) {
    fail(error)
  }
})
