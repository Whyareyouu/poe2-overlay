import {app,utilityProcess,shell,BrowserWindow,Tray,nativeImage,Menu,screen,ipcMain,dialog} from 'electron'
import path from 'node:path'
import {backend} from './backend'
import {defaults,type Panel,type Bounds} from '../src/model'
const resources=app.isPackaged?process.resourcesPath:path.join(__dirname,'..','bin')
import type {Book} from '../src/price'
const settings={...defaults}
let book:Book|undefined,issue='',request=0
async function refresh(){
 const id=++request,league=settings.league
 try{
 if(!book){const cached=await go.call<Book|null>('cache',{league});if(id!==request)return;if(cached)book=cached}
 const result=await go.call<Book>('book',{league})
 if(id!==request)return
 book=result;issue=result.Stale?'Scout недоступен. Цены из кеша.':''
 }catch(e){if(id!==request)return;issue=String(e)}
 if(preferences.isVisible())panel(preferences,{mode:'settings',text:'',settings})
}
let tray:Tray,preferences:BrowserWindow,overlay:BrowserWindow,go:ReturnType<typeof backend>
let timer:NodeJS.Timeout|undefined,revision=0
let quitting=false
const waiting=new Map<BrowserWindow,Panel>()
const ready=new Set<BrowserWindow>()
function panel(w:BrowserWindow,p:Panel){
if(!ready.has(w)){waiting.set(w,p);return}
w.webContents.send('panel',{...p,book,issue})
}
function windowFor(hud:boolean){
 const w=new BrowserWindow({width:720,height:740,show:false,autoHideMenuBar:true,backgroundColor:hud?'#00000000':'#161614',transparent:hud,frame:!hud,resizable:!hud,skipTaskbar:hud,alwaysOnTop:hud,webPreferences:{preload:path.join(__dirname,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}})
 w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 w.webContents.on('will-navigate',e=>e.preventDefault())
 w.on('close',e=>{if(!quitting){e.preventDefault();w.hide()}})
 void w.loadFile(path.join(__dirname,'../dist/index.html'))
 return w
}
function hide(){
 revision++
 clearTimeout(timer)
 waiting.delete(overlay)
 overlay?.hide()
}
function showSettings(){
 hide()
 panel(preferences,{mode:'settings',text:'',settings})
 preferences.show()
}
function show(p:Panel,b?:Bounds){
 const game=b?screen.screenToDipRect(null,{x:b.X,y:b.Y,width:b.Width,height:b.Height}):screen.getPrimaryDisplay().workArea
 const full=p.mode==='scan'
 const width=Math.min(game.width,Math.round(635*settings.scale))
 const height=Math.min(game.height,Math.round((p.mode==='message'?150:820)*settings.scale))
 const right=b&&b.MouseX<b.X+b.Width/2
 overlay.setBounds(full?game:{x:game.x+(right?game.width-width:0),y:game.y+Math.floor((game.height-height)/2),width,height})
 overlay.setIgnoreMouseEvents(full||p.mode==='message')
 overlay.setOpacity(settings.opacity)
 panel(overlay,p)
 overlay.showInactive()
 clearTimeout(timer)
 if(settings.seconds)timer=setTimeout(hide,settings.seconds*1000)
}
function message(text:string,b?:Bounds){show({mode:'message',text,settings},b)}
function warn(text:string){if(!quitting)dialog.showErrorBox('Wraeclast Lens',text)}
let worker:Electron.UtilityProcess|undefined
function runScan(image:string,b:Bounds){
 const id=revision
 if(worker)worker.kill()
 const task=worker=utilityProcess.fork(path.join(__dirname,'scanner.cjs'))
 message('Распознавание наград…',b)
 const timeout=setTimeout(()=>{if(revision===id)message('Распознавание заняло слишком много времени',b);task.kill()},30000)
 task.once('exit',()=>{clearTimeout(timeout);if(worker===task)worker=undefined})
 task.once('message',result=>{
 task.kill()
 if(result.id!==revision)return
 if(result.error||!result.hits?.length){message(result.error||'Награды не найдены. Уберите подсказку и повторите сканирование.',b);return}
 show({mode:'scan',text:result.title,hits:result.hits,settings},b)
 })
 task.postMessage({id,dir:path.join(__dirname,'../data'),settings,image})
}
let apiKey=''
function evaluate(text:string,b:Bounds){
 const token=revision
 const estimating=!!(apiKey&&book&&text.includes('Rarity: Rare'))
 const p:Panel={mode:'item',text,settings,estimating,revision:token}
 show(p,b)
 if(estimating)go.call<import('../src/price').Estimate>('predict',{key:apiKey,text,league:book!.League})
 .then(estimate=>{if(token===revision)panel(overlay,{...p,estimating:false,estimate})})
 .catch(e=>{if(token===revision)panel(overlay,{...p,estimating:false,predictionError:e.message})})
}
let trade:BrowserWindow|undefined
function launch(){
 ipcMain.on('trade',(event,url:string,external:boolean)=>{
 if(event.sender!==overlay.webContents||typeof url!=='string'||!url.startsWith('https://www.pathofexile.com/trade2/search/poe2/'))return
 if(external){void shell.openExternal(url);return}
 trade?.close()
 const w=trade=new BrowserWindow({width:1060,height:800,autoHideMenuBar:true,alwaysOnTop:true,webPreferences:{partition:'persist:trade',nodeIntegration:false,contextIsolation:true,sandbox:true}})
 w.webContents.session.setPermissionRequestHandler((_w,_p,cb)=>cb(false))
 w.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 w.webContents.on('will-navigate',(e,dest)=>{if(!dest.startsWith('https://www.pathofexile.com/'))e.preventDefault()})
 w.webContents.on('before-input-event',(_,input)=>{if(input.key==='Escape')w.close()})
 w.once('closed',()=>{if(trade===w)trade=undefined})
 void w.loadURL(url).catch(()=>{if(!w.isDestroyed()){w.close();void shell.openExternal(url)}})
 })
 ipcMain.on('ready',e=>{
 const w=BrowserWindow.fromWebContents(e.sender)
 if(!w||![preferences,overlay].includes(w))return
 ready.add(w)
 const p=waiting.get(w);if(p)panel(w,p)
 waiting.delete(w)
 })
 ipcMain.on('close',e=>{if(e.sender===preferences.webContents)preferences.hide();else hide()})
 ipcMain.on('settings',showSettings)
 preferences=windowFor(false)
 overlay=windowFor(true)
 overlay.setContentProtection(true)
 const icon=nativeImage.createFromPath(path.join(__dirname,'../dist/lens.png'))
 tray=new Tray(icon.resize({width:24,height:24}))
 tray.setToolTip('Wraeclast Lens')
 tray.setContextMenu(Menu.buildFromTemplate([{label:'Настройки',click:showSettings},{label:'Выход',click:()=>app.quit()}]))
 tray.on('click',showSettings)
 go=backend(path.join(resources,'lens.exe'),app.getPath('userData'),({kind,data,error})=>{
 if(kind==='focus'){if(!data){hide();trade?.hide()};return}
 hide()
 if(kind==='warning'){warn(error);return}
 if(error||!data){message(error);return}
 if(kind==='item')evaluate(data.text,data.bounds)
 if(kind==='scan')runScan(data.image,data.bounds)
 },warn)
 void refresh();setInterval(refresh,15*60*1000)
 void go.call('bind',settings).catch(e=>warn(e.message))
 showSettings()
}
if(!app.requestSingleInstanceLock())app.quit()
else{
 app.on('second-instance',()=>{if(preferences)showSettings()})
 app.on('before-quit',()=>{quitting=true;worker?.kill();go?.stop()})
 app.on('window-all-closed',()=>{})
 app.whenReady().then(launch)
}
