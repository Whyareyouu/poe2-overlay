import {test,expect} from 'vitest'
import {PNG} from 'pngjs'
import {catalog,scan,cell} from '../electron/vision'
import {readFileSync} from 'node:fs'
import {defaults} from '../src/model'
const ref=catalog('data')
function scene(w=2560,h=1440){
 const img=new PNG({width:w,height:h})
 for(let i=3;i<img.data.length;i+=4)img.data[i]=255
 return img
}
function draw(img:PNG,name:string,x:number,y:number,scale=1){
 const t=[...ref.groups.values()].flat().find(t=>t.name===name)!
 const w=Math.round(cell*t.w*scale),h=Math.round(cell*t.h*scale)
 for(let j=0;j<h;j++)for(let i=0;i<w;i++){
 const a=((y+j)*img.width+x+i)*4
 const b=(Math.floor(j*24/h)*24+Math.floor(i*24/w))*3
 for(let k=0;k<3;k++)img.data[a+k]=t.pixels[b+k]||(k===2?53:8)
 }
}
function paste(img:PNG,path:string,x:number,y:number){
 const a=PNG.sync.read(readFileSync(path))
 PNG.bitblt(a,img,0,0,a.width,a.height,x,y)
}
test('Ritual grid, stack, disabled scan and click positions',async()=>{
 const img=scene()
 paste(img,'data/ritual.png',890,1061)
 draw(img,'Divine Orb',860,356)
 draw(img,'Exalted Orb',930,356)
 paste(img,'data/digits/3.png',864,359)
 const buffer=PNG.sync.write(img)
 const {hits,title}=await scan(buffer,'data',defaults,ref)
 expect(title).toBe('Ritual Favours')
 expect(hits[0].name).toBe('Divine Orb')
 expect(hits[1].name).toBe('')
 expect(hits[0].count).toBe(3)
 expect(hits[0].x).toBeCloseTo(895/2560,3)
 expect((await scan(buffer,'data',{...defaults,ritual:false},ref)).hits).toEqual([])
})
test('unrelated window has no results',async()=>{
 expect((await scan(PNG.sync.write(scene(1920,1080)),'data',defaults,ref)).hits).toEqual([])
})
