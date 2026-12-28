const { contextBridge, ipcRenderer } = require('electron')

const bufferStorageRevisions = new Map()

contextBridge.exposeInMainWorld('vibenote', {
  buffer: {
    list: () => ipcRenderer.invoke('buffer:list'),
    load: async path => {
      const result = await ipcRenderer.invoke('buffer:load', path)
      bufferStorageRevisions.set(path, result.storageRevision)
      return result.content
    },
    save: async (path, content) => {
      const result = await ipcRenderer.invoke('buffer:save', path, content, bufferStorageRevisions.get(path))
      bufferStorageRevisions.set(path, result.storageRevision)
      return true
    },
    saveSync: (path, content) => {
      const result = ipcRenderer.sendSync('buffer:saveSync', path, content, bufferStorageRevisions.get(path))
      if (!result?.ok) {
        const error = new Error(result?.error || 'Failed to save buffer synchronously')
        error.code = result?.code
        error.recoveryId = result?.recoveryId
        throw error
      }
      bufferStorageRevisions.set(path, result.result.storageRevision)
      return true
    },
    snapshot: (path, content, reason) => ipcRenderer.invoke('buffer:snapshot', path, content, reason),
    snapshotSync: (path, content, reason) => {
      const result = ipcRenderer.sendSync('buffer:snapshotSync', path, content, reason)
      if (!result?.ok) {
        throw new Error(result?.error || 'Failed to create snapshot synchronously')
      }
      return true
    },
    create: name => ipcRenderer.invoke('buffer:create', name),
    delete: path => ipcRenderer.invoke('buffer:delete', path),
    archiveStream: name => ipcRenderer.invoke('buffer:archiveStream', name),
    openExternal: () => ipcRenderer.invoke('buffer:openExternal'),
    createExternal: () => ipcRenderer.invoke('buffer:createExternal'),
    listRecoveries: () => ipcRenderer.invoke('buffer:listRecoveries'),
    readRecovery: path => ipcRenderer.invoke('buffer:readRecovery', path),
    consumePendingOpen: () => ipcRenderer.invoke('buffer:consumePendingOpen'),
    onOpened: callback => {
      const listener = (_event, buffer) => callback(buffer)
      ipcRenderer.on('buffer:opened', listener)
      return () => ipcRenderer.removeListener('buffer:opened', listener)
    },
    onChanged: callback => {
      const listener = (_event, change) => {
        if (bufferStorageRevisions.get(change.path) === change.storageRevision) return
        callback(change)
      }
      ipcRenderer.on('buffer:changed', listener)
      return () => ipcRenderer.removeListener('buffer:changed', listener)
    },
  },
  library: {
    search: query => ipcRenderer.invoke('library:search', query),
  },
  image: {
    showContextMenu: (x, y) => ipcRenderer.send('image:show-context-menu', x, y),
    save: payload => ipcRenderer.invoke('image:save', payload),
    resolveLegacyUrl: url => ipcRenderer.invoke('image:resolveLegacyUrl', url),
  },
  shell: {
    openExternal: url => ipcRenderer.invoke('shell:openExternal', url),
  },
  settings: {
    getTheme: () => ipcRenderer.invoke('settings:get'),
    setTheme: theme => ipcRenderer.invoke('settings:setTheme', theme),
  },
  gitBackup: {
    getSettings: () => ipcRenderer.invoke('git-backup:getSettings'),
    getStatus: () => ipcRenderer.invoke('git-backup:getStatus'),
    chooseRepository: () => ipcRenderer.invoke('git-backup:chooseRepository'),
    openRepository: () => ipcRenderer.invoke('git-backup:openRepository'),
    setEnabled: enabled => ipcRenderer.invoke('git-backup:setEnabled', enabled),
    onStatusChanged: callback => {
      const listener = (_event, status) => callback(status)
      ipcRenderer.on('git-backup:status-changed', listener)
      return () => ipcRenderer.removeListener('git-backup:status-changed', listener)
    },
  },
  agentCli: {
    getStatus: () => ipcRenderer.invoke('agent-cli:getStatus'),
    install: () => ipcRenderer.invoke('agent-cli:install'),
    uninstall: () => ipcRenderer.invoke('agent-cli:uninstall'),
  },
  lifecycle: {
    onFlushBeforeQuit: callback => {
      const listener = (_event, requestId) => callback(requestId)
      ipcRenderer.on('app:flush-before-quit', listener)
      return () => ipcRenderer.removeListener('app:flush-before-quit', listener)
    },
    confirmFlushBeforeQuit: requestId => ipcRenderer.send('app:flush-before-quit-complete', requestId),
  },
  ai: {
    getSettings: () => ipcRenderer.invoke('ai:getSettings'),
    saveSettings: settings => ipcRenderer.invoke('ai:saveSettings', settings),
    setApiKey: apiKey => ipcRenderer.invoke('ai:setApiKey', apiKey),
    clearApiKey: () => ipcRenderer.invoke('ai:clearApiKey'),
    testConnection: () => ipcRenderer.invoke('ai:testConnection'),
    complete: payload => ipcRenderer.invoke('ai:complete', payload),
  },
  commands: {
    onEditorCommand: callback => {
      const listener = (_event, command) => callback(command)
      ipcRenderer.on('editor:command', listener)
      return () => ipcRenderer.removeListener('editor:command', listener)
    },
  },
})
