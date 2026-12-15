// The replay page only receives its data and can ask to close or save itself.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("replay", {
  onData: callback => {
    ipcRenderer.once("replay:data", (_event, payload) => callback(payload));
    ipcRenderer.send("replay:ready");
  },
  onUpdate: callback =>
    ipcRenderer.on("replay:update", (_event, patch) => callback(patch)),
  close: () => ipcRenderer.send("replay:close"),
  saveImage: () =>
    new Promise(resolve => {
      ipcRenderer.once("replay:image-saved", (_event, result) => resolve(result));
      ipcRenderer.send("replay:save-image");
    }),
});
