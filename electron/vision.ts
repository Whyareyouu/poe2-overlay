import type {Mat} from '@techstark/opencv-js'
const cvModule:typeof import('@techstark/opencv-js')=require('@techstark/opencv-js')
import {PNG} from 'pngjs'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'
import type {Settings,Hit} from '../src/model'

type CV=typeof cvModule
type Template={name:string,w:number,h:number,unique:boolean,stack:boolean,trained:boolean,rgb:string}
type Sample=Omit<Template,'rgb'>&{pixels:Uint8Array}
export const cell=70.18
const size=24
const read=(file:string)=>PNG.sync.read(readFileSync(file))
function mat(cv:CV,img:PNG){
 return cv.matFromImageData({data:new Uint8ClampedArray(img.data),width:img.width,height:img.height})
}
function anchor(cv:CV,gray:Mat,file:string,y:number,minScore:number){
 const src=mat(cv,read(file)),ref=new cv.Mat(),scores=new cv.Mat()
 const top=y-24
 const band=gray.roi(new cv.Rect(0,top,gray.cols,src.rows+48))
 try{
 cv.cvtColor(src,ref,cv.COLOR_RGBA2GRAY)
 cv.matchTemplate(band,ref,scores,cv.TM_CCOEFF_NORMED)
 const best=(cv.minMaxLoc as unknown as (m:Mat)=>{maxVal:number,maxLoc:{x:number,y:number}})(scores)
 if(best.maxVal>=minScore)return {x:best.maxLoc.x,y:best.maxLoc.y+top}
 }finally{band.delete();scores.delete();ref.delete();src.delete()}
}
function occupied(rgb:Uint8Array){
 let bright=0,bg=0
 for(let y=3;y<21;y++)for(let x=3;x<21;x++){
 const i=(y*24+x)*3,r=rgb[i],g=rgb[i+1],b=rgb[i+2]
 if(Math.max(r,g,b)>65)bright++
 if(b>r*1.35+6&&b>g*1.25+4||r>Math.max(g,b)*1.45+7||g>Math.max(r,b)*1.35+6)bg++
 }
 return bright>26||bg>46
}
// Compare only the interior. Stack counts, borders and favour emblems cover the corners.
function similarity(t:Sample,s:Uint8Array){
 let xx=0,yy=0,xy=0,sx=0,sy=0,n=0,color=0
 for(let y=2;y<22;y++)for(let x=2;x<22;x++){
 if(t.w*t.h===1&&((x<9&&y<9)||(x>15&&y<8)||(x>15&&y>16)))continue
 const i=(x+24*y)*3,a=t.pixels
 const l=(a[i]+2*a[i+1]+a[i+2])*.25,r=(s[i]+2*s[i+1]+s[i+2])*.25
 if(!t.trained&&l<6)continue
 sx+=l;sy+=r;xx+=l*l;yy+=r*r;xy+=l*r;n++
 color+=Math.abs(a[i]-a[i+2]-s[i]+s[i+2])+Math.abs(a[i+1]-a[i+2]-s[i+1]+s[i+2])
 }
 if(n<35)return 0
 return (n*xy-sx*sy)/Math.sqrt(Math.max(1,(n*xx-sx*sx)*(n*yy-sy*sy)))-(t.trained?.03:color/n/620)
}
function sample(cv:CV,frame:Mat,x:number,y:number,w:number,h:number){
 const src=frame.roi(new cv.Rect(Math.round(x),Math.round(y),Math.round(w),Math.round(h)))
 const small=new cv.Mat()
 try{
 cv.resize(src,small,new cv.Size(size,size),0,0,cv.INTER_AREA)
 const a=small.data,rgb=new Uint8Array(24*24*3)
 for(let i=0;i<576;i++){rgb[i*3]=a[i*4];rgb[i*3+1]=a[i*4+1];rgb[i*3+2]=a[i*4+2]}
 return rgb
 }finally{small.delete();src.delete()}
}
type Mask=boolean[][]
function trim(a:Mask){
 const rows=a.filter(row=>row.some(Boolean))
 if(!rows.length)return []
 const used=rows[0].map((_,i)=>rows.some(row=>row[i]))
 return rows.map(row=>row.filter((_,i)=>used[i]))
}
function digitScore(a:Mask,b:Mask){
 if(!a.length||!b.length)return 0
 let good=0,total=0
 for(let y=0;y<16;y++)for(let x=0;x<10;x++){
 const at=(m:Mask)=>m[Math.floor((y+.5)*m.length/16)][Math.floor((x+.5)*m[0].length/10)]
 const p=at(a),q=at(b)
 if(p||q)total++
 if(p&&q)good++
 }
 return good/total
}
function countStack(frame:Mat,x:number,y:number,digits:Mask[]){
 const rgba=frame.data
 const mask=Array.from({length:18},(_,j)=>Array.from({length:26},(_,k)=>{
 const off=((Math.round(y)+3+j)*frame.cols+Math.round(x)+3+k)*4
 return Math.min(rgba[off],rgba[off+1],rgba[off+2])>174
 }))
 let value=''
 for(let i=0;i<26;){
 if(!mask.some(row=>row[i])){i++;continue}
 const start=i
 while(i<26&&mask.some(row=>row[i]))i++
 const a=trim(mask.map(row=>row.slice(start,i)))
 if(a.length<9||i-start<3)continue
 if(start>6&&!value)break
 const scores=digits.map((b,d)=>({d,v:digitScore(a,b)})).sort((a,b)=>b.v-a.v)
 if(scores[0].v<.50||scores[0].v-scores[1].v<.035)return 0
 value+=scores[0].d
 }
 return value?Number(value):1
}
export function catalog(dir:string){
 const raw:Template[]=JSON.parse(gunzipSync(readFileSync(join(dir,'templates.gz'))).toString())
 const groups=new Map<string,Sample[]>()
 for(const {rgb,...t} of raw){
 const k=t.w+'x'+t.h
 if(!groups.has(k))groups.set(k,[])
 groups.get(k)!.push({...t,pixels:Buffer.from(rgb,'base64')})
 }
 const digits=Array.from({length:10},(_,i)=>{
 const img=read(join(dir,'digits',i+'.png'))
 return trim(Array.from({length:img.height},(_,y)=>Array.from({length:img.width},(_,x)=>img.data[(y*img.width+x)*4]>128)))
 })
 return {groups,digits}
}
type References=ReturnType<typeof catalog>
export function grid(cv:CV,frame:Mat,ref:References,left:number,top:number,cols:number,rows:number,unique=false,step=cell){
 if(left<0||top<0||left+step*cols>frame.cols-1||top+step*rows>frame.rows-1)return []
 const boxes=Array.from({length:cols*rows},(_,i)=>{
 const x=left+(i%cols)*step,y=top+Math.floor(i/cols)*step
 const rgb=sample(cv,frame,x,y,step,step)
 return {x,y,rgb,on:occupied(rgb)}
 })
 const proposals:{ids:number[],score:number,hit:Hit}[]=[]
 boxes.forEach(({x,y,rgb,on},i)=>{
 if(!on)return
 for(const templates of ref.groups.values()){
 const {w,h}=templates[0]
 if(i%cols+w>cols||Math.floor(i/cols)+h>rows)continue
 const ids=Array.from({length:w*h},(_,k)=>i+(k%w)+Math.floor(k/w)*cols)
 if(!ids.every(j=>boxes[j].on))continue
 const pixels=w*h===1?rgb:sample(cv,frame,x,y,step*w,step*h)
 const variants=w*h===1?[[ -2,0 ],[-2,-2],[0,-2],[2,0],[0,2]].filter(([dx,dy])=>x+dx>=0&&y+dy>=0&&x+dx+step<frame.cols&&y+dy+step<frame.rows).map(([dx,dy])=>sample(cv,frame,x+dx,y+dy,step,step)):[]
 const best=new Map<string,{t:Sample,score:number}>()
 for(const t of templates){
 if(unique&&!t.unique)continue
 let score=similarity(t,pixels)
 if(w*h===1&&score>.24&&!t.trained){
 for(const shifted of variants)score=Math.max(score,similarity(t,shifted))
 }
 if(score>.34&&score>(best.get(t.name)?.score??0))best.set(t.name,{t,score})
 }
 const [a,b]=[...best.values()].sort((a,b)=>b.score-a.score)
  if(!a||a.score<.53||a.score-(b?.score??0)<.055)continue
 const count=a.t.stack?countStack(frame,x,y,ref.digits):1
 proposals.push({ids,score:a.score,hit:{name:a.t.name,x:(x+step*w/2)/frame.cols,y:(y+step*.16)/frame.rows,count}})
 }
 })
 const hits:Hit[]=[]
 for(const p of proposals.sort((a,b)=>b.score-a.score)){
 if(p.ids.some(i=>!boxes[i].on))continue
 for(const i of p.ids)boxes[i].on=false
 hits.push(p.hit)
 }
 for(const box of boxes)if(box.on)hits.push({x:(box.x+step/2)/frame.cols,y:(box.y+step*.16)/frame.rows,count:0,name:''})
 return hits
}
export async function scan(image:Buffer,dir:string,settings:Settings,ref:References){
 const cv=await cvModule
 const src=mat(cv,PNG.sync.read(image)),frame=new cv.Mat(),gray=new cv.Mat()
 try{
 cv.resize(src,frame,new cv.Size(Math.round(src.cols*1440/src.rows),1440),0,0,cv.INTER_LINEAR)
 cv.cvtColor(frame,gray,cv.COLOR_RGBA2GRAY)
 if(settings.ritual){
 const a=anchor(cv,gray,join(dir,'ritual.png'),1061,.69)
 if(a)return {title:'Ritual Favours',hits:grid(cv,frame,ref,a.x-30,a.y-705,12,10)}
 }
 return {title:'',hits:[] as Hit[]}
 }finally{src.delete();frame.delete();gray.delete()}
}
