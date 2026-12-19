import {contextBridge,ipcRenderer} from 'electron'
import type {Bridge} from '../src/model'
const api:Bridge={
 listen(fn){ipcRenderer.on('panel',(_,p)=>fn(p));ipcRenderer.send('ready')},
 close:()=>ipcRenderer.send('close'),
 settings:()=>ipcRenderer.send('settings')
}
contextBridge.exposeInMainWorld('lens',api)
