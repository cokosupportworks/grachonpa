'use strict';
window.GC = (() => {
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h));
    return c;
  }
  function bounds(points) {
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    return {x, y, w:Math.max(...xs)-x, h:Math.max(...ys)-y};
  }
  const images = new Map();
  function path(ctx, r) {
    ctx.beginPath();
    function draw(shape) {
      if(shape.shapes) shape.shapes.forEach(draw);
      else if(shape.type==='ellipse') {
        ctx.moveTo(shape.x+shape.w,shape.y+shape.h/2);
        ctx.ellipse(shape.x+shape.w/2,shape.y+shape.h/2,shape.w/2,shape.h/2,0,0,Math.PI*2);
      } else if(shape.points?.length) {
        const sum=shape.points.reduce((value,p,i)=>{
          const next=shape.points[(i+1)%shape.points.length];
          return value+p.x*next.y-next.x*p.y;
        },0);
        const points=sum<0?[...shape.points].reverse():shape.points;
        points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));
        ctx.closePath();
      } else ctx.rect(shape.x,shape.y,shape.w,shape.h);
    }
    draw(r);
  }
  function runs(values, min, gap) {
    const result = [];
    let start = -1, end = -1;
    for (let i=0;i<=values.length+gap;i++) {
      if (values[i]) { if(start<0) start=i; end=i; }
      else if(start>=0 && i-end>gap) {
        if(end-start+1>=min) result.push([start,end+1]);
        start=-1;
      }
    }
    return result;
  }
  function detect(im, sensitivity, minSize, mergeGap) {
    const scale = Math.min(1, 1500 / Math.max(im.width,im.height));
    const c = canvas(im.width*scale, im.height*scale);
    const w = c.width, h = c.height;
    const ctx = c.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(im,0,0,w,h);
    const data = ctx.getImageData(0,0,w,h).data;
    const min = Math.max(2, Math.round(minSize*scale)), gap=Math.round(mergeGap*scale);
    let transparent=0;
    for(let i=3;i<data.length;i+=4) if(data[i]<sensitivity) transparent++;
    const edge=[0,w-1,w*(h-1),w*h-1,Math.floor(w/2),w*(h-1)+Math.floor(w/2),w*Math.floor(h/2),w*Math.floor(h/2)+w-1];
    const channel=ch=>edge.map(i=>data[i*4+ch]).sort((a,b)=>a-b)[3];
    const [r,g,b]=[0,1,2].map(channel);
    const mask = new Uint8Array(w*h), rows = new Uint32Array(h);
    const useAlpha=transparent>mask.length*.006;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){
      const j=y*w+x, p=j*4;
      const present=useAlpha ? data[p+3]>sensitivity : Math.max(Math.abs(data[p]-r),Math.abs(data[p+1]-g),Math.abs(data[p+2]-b))>sensitivity;
      if(present){ mask[j]=1; rows[y]++; }
    }
    const rowRuns = runs(rows.map(v=>Number(v>0)),min,gap);
    let boxes=[];
    for(const [y0,y1] of rowRuns){
      const cols=new Uint8Array(w);
      for(let y=y0;y<y1;y++) for(let x=0;x<w;x++) if(mask[y*w+x]) cols[x]=1;
      for(const [x0,x1] of runs(cols,min,gap)) boxes.push({x:x0,y:y0,w:x1-x0,h:y1-y0});
    }
    const components=[];
    const queue=new Int32Array(mask.length);
    for(let p=0;p<mask.length;p++){
      if(!mask[p]) continue;
      let start=0,end=1; mask[p]=0; queue[0]=p;
      let left=w,top=h,right=0,bottom=0;
      while(start<end){
        const j=queue[start++], x=j%w, y=Math.floor(j/w);
        left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
        if(x>0 && mask[j-1]){mask[j-1]=0;queue[end++]=j-1;}
        if(x<w-1 && mask[j+1]){mask[j+1]=0;queue[end++]=j+1;}
        if(y>0 && mask[j-w]){mask[j-w]=0;queue[end++]=j-w;}
        if(y<h-1 && mask[j+w]){mask[j+w]=0;queue[end++]=j+w;}
      }
      if(right-left+1>=min && bottom-top+1>=min && end>=min*min*.09) components.push({x:left,y:top,w:right-left+1,h:bottom-top+1});
    }
    const close=(a,b) => a.x<=b.x+b.w+gap && b.x<=a.x+a.w+gap && a.y<=b.y+b.h+gap && b.y<=a.y+a.h+gap;
    const fused=[];
    for(const component of components){
      let box=component;
      for(let i=fused.length-1;i>=0;i--) if(close(box,fused[i])){
        const b=fused.splice(i,1)[0]; box=bounds([{x:box.x,y:box.y},{x:box.x+box.w,y:box.y+box.h},{x:b.x,y:b.y},{x:b.x+b.w,y:b.y+b.h}]); i=fused.length;
      }
      fused.push(box);
    }
    if(fused.length>boxes.length && fused.length<=250){
      const medianHeight=[...fused].sort((a,b)=>a.h-b.h)[Math.floor(fused.length/2)].h;
      const groups=[];
      for(const box of fused.sort((a,b)=>(a.y+a.h/2)-(b.y+b.h/2))){
        const center=box.y+box.h/2;
        let row=groups.find(r=>Math.abs(r.center-center)<medianHeight*.43);
        if(!row){row={center,boxes:[]};groups.push(row);}
        row.boxes.push(box);
      }
      boxes=groups.flatMap(r=>r.boxes.sort((a,b)=>a.x-b.x));
    }
    const margin=2;
    return boxes.slice(0,300).map((b,i)=>{
      const left=Math.max(0,b.x-margin),top=Math.max(0,b.y-margin),right=Math.min(w,b.x+b.w+margin),bottom=Math.min(h,b.y+b.h+margin);
      return {x:Math.floor(left * im.width/w),y:Math.floor(top * im.height/h),w:Math.ceil(right * im.width/w)-Math.floor(left * im.width/w),h:Math.ceil(bottom * im.height/h)-Math.floor(top * im.height/h),warning:boxes.some((other,j)=>i!==j&&left<other.x+other.w+margin&&right>other.x-margin&&top<other.y+other.h+margin&&bottom>other.y-margin)};
    });
  }
  function drawLayer(ctx, layer, box) {
    ctx.save();
    ctx.globalAlpha=layer.opacity / 100;
    ctx.globalCompositeOperation=layer.blend || 'source-over';
    const {x,y,w,h}=box;
    if(layer.kind==='solid'){
      ctx.fillStyle=layer.color;ctx.fillRect(x,y,w,h);
    } else if(layer.kind==='gradient'){
      const cx=x+w*layer.cx/100,cy=y+h*layer.cy/100;
      let gradient;
      if(layer.gradient==='radial') gradient=ctx.createRadialGradient(cx,cy,0,cx,cy,Math.max(w,h)*layer.radius/100 || 1);
      else {
        const angle=layer.angle*Math.PI/180, d=(Math.abs(w*Math.cos(angle))+Math.abs(h*Math.sin(angle)))/2;
        gradient=ctx.createLinearGradient(cx-Math.cos(angle)*d,cy-Math.sin(angle)*d,cx+Math.cos(angle)*d,cy+Math.sin(angle)*d);
      }
      gradient.addColorStop(0, layer.color+Math.round((layer.alphaA??100)*2.55).toString(16).padStart(2,'0'));
      gradient.addColorStop(1, layer.color2+Math.round((layer.alphaB??100)*2.55).toString(16).padStart(2,'0'));
      ctx.fillStyle=gradient;ctx.fillRect(x,y,w,h);
    } else if(layer.image) {
      const im=layer.image;
      if(layer.source) ctx.drawImage(im,0,0);
      else if(layer.scope==='region'){
        const ratio=layer.fit==='contain' ? Math.min(w/im.width,h/im.height) : Math.max(w/im.width,h/im.height);
        ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
        ctx.translate(x+w/2+layer.x,y+h/2+layer.y);ctx.rotate(layer.angle*Math.PI/180);
        const s=ratio*layer.scale/100;
        ctx.drawImage(im,-im.width*s/2,-im.height*s/2,im.width*s,im.height*s);
      } else {
        ctx.translate(layer.x,layer.y);ctx.rotate(layer.angle*Math.PI/180);ctx.scale(layer.scale/100,layer.scale/100);
        ctx.drawImage(im,-im.width/2,-im.height/2);
      }
    }
    ctx.restore();
  }
  function render(ctx, layers, sheet, region, area, fillCorners) {
    const view=area || region || sheet;
    for (const layer of layers) {
      const override=region?.overrides?.[layer.id];
      const effective=override ? {...layer,...override,image:images.get(override.imageUrl)||layer.image} : layer;
      if(!effective.visible || (!region && layer.scope==='region')) continue;
      ctx.save();
      if(region && fillCorners && layer.source) { path(ctx,region);ctx.clip(); }
      drawLayer(ctx,effective,layer.scope==='region' ? view : sheet);
      ctx.restore();
    }
  }
  function outputArea(r, pad, trim, source) {
    let x=Math.floor(r.x),y=Math.floor(r.y),right=Math.ceil(r.x+r.w),bottom=Math.ceil(r.y+r.h);
    if(trim && source){
      const c=canvas(right-x,bottom-y), ctx=c.getContext('2d',{willReadFrequently:true});
      ctx.translate(-x,-y);path(ctx,r);ctx.clip();ctx.drawImage(source,0,0);
      const d=ctx.getImageData(0,0,c.width,c.height).data;
      let l=c.width,t=c.height,rr=-1,bb=-1;
      for(let j=3;j<d.length;j+=4) if(d[j]){
        const i=(j-3)/4, px=i%c.width,py=Math.floor(i/c.width);
        l=Math.min(l,px);rr=Math.max(rr,px);t=Math.min(t,py);bb=Math.max(bb,py);
      }
      if(rr>=0){right=x+rr+1;bottom=y+bb+1;x+=l;y+=t;}
    }
    return {x:x-pad,y:y-pad,w:right-x+2*pad,h:bottom-y+2*pad};
  }
  function compose(layers,sheet,region,area,scale,fillCorners,matte){
    const c=canvas(area.w*scale,area.h*scale),ctx=c.getContext('2d');
    ctx.scale(c.width/area.w,c.height/area.h);ctx.translate(-area.x,-area.y);
    render(ctx,layers,sheet,region,area,fillCorners);
    if(region&&!fillCorners){
      const mask=canvas(c.width,c.height),m=mask.getContext('2d');
      m.setTransform(ctx.getTransform());path(m,region);m.fill();
      ctx.save();ctx.resetTransform();ctx.globalCompositeOperation='destination-in';ctx.drawImage(mask,0,0);ctx.restore();
    }
    if(matte){ctx.globalCompositeOperation='destination-over';ctx.fillStyle=matte;ctx.fillRect(area.x,area.y,area.w,area.h);}
    return c;
  }
  const ascii=s=>new TextEncoder().encode(s);
  const le=n=>[n&255,(n>>>8)&255];
  function gif(c,alpha=true,matte='#ffffff'){
    const w=c.width,h=c.height;
    const pixels=c.getContext('2d').getImageData(0,0,w,h).data;
    const palette=new Uint8Array(768);
    const colors=[...Array(216)].map((_,i)=>[Math.floor(i/36)*51,Math.floor(i/6)%6*51,i%6*51]);
    colors.forEach((rgb,i)=>palette.set(rgb,(i+1)*3));
    const base=[1,3,5].map(i=>parseInt(matte.slice(i,i+2),16));
    const blocks=[], buffer=new Uint8Array(255);
    let n=0, bits=0, count=0;
    function writeByte(b){buffer[n++]=b;if(n===255){blocks.push(Uint8Array.of(255),buffer.slice());n=0;}}
    function writeCode(code){
      bits|=code<<count; count+=9;
      while(count>=8){writeByte(bits&255);bits>>>=8;count-=8;}
    }
    writeCode(256);
    for(let p=0;p<pixels.length;p+=4){
      if(p && (p/4)%250===0) writeCode(256);
      const a=pixels[p+3]/255;
      if(alpha && a<.5) writeCode(0);
      else {
        const r=Math.round((pixels[p]*a+base[0]*(1-a))/51);
        const g=Math.round((pixels[p+1]*a+base[1]*(1-a))/51);
        const b=Math.round((pixels[p+2]*a+base[2]*(1-a))/51);
        writeCode(1+36*r+6*g+b);
      }
    }
    writeCode(257);
    if(count)writeByte(bits&255);
    if(n)blocks.push(Uint8Array.of(n),buffer.slice(0,n));
    return new Blob([ascii('GIF89a'),Uint8Array.of(...le(w),...le(h),247,0,0),palette,Uint8Array.of(33,249,4,alpha?1:0,0,0,0,0,44,0,0,0,0,...le(w),...le(h),0,8),...blocks,Uint8Array.of(0,59)],{type:'image/gif'});
  }
  function gifPreview(c,alpha,matte){
    const ctx=c.getContext('2d'), data=ctx.getImageData(0,0,c.width,c.height);
    const base=[1,3,5].map(i=>parseInt(matte.slice(i,i+2),16));
    for(let p=0;p<data.data.length;p+=4){
      const a=data.data[p+3]/255;
      for(let i=0;i<3;i++) data.data[p+i]=Math.round((data.data[p+i]*a+base[i]*(1-a))/51)*51;
      data.data[p+3]=alpha && a<.5 ? 0 : 255;
    }
    ctx.putImageData(data,0,0);return c;
  }
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
    for(let j=0;j<8;j++) i=(i&1)?0xedb88320^(i>>>1):i>>>1;
    return i>>>0;
  });
  function crc32(data) {
    let crc=0xffffffff;
    for(const byte of data)crc=(crc>>>8)^crcTable[(crc^byte)&255];
    return (crc^0xffffffff)>>>0;
  }
  const signature=Uint8Array.of(137,80,78,71,13,10,26,10), originals=new WeakMap();
  function pngChunk(type,data) {
    const chunk=new Uint8Array(data.length+12), view=new DataView(chunk.buffer);
    view.setUint32(0,data.length);chunk.set(ascii(type),4);chunk.set(data,8);
    view.setUint32(data.length+8,crc32(chunk.subarray(4,data.length+8)));
    return chunk;
  }
  function paeth(a,b,c) {
    const p=a+b-c, pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
    return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
  }
  async function readStraightPng(url) {
    const response=await fetch(url);
    if(!response.ok)return null;
    const bytes=new Uint8Array(await response.arrayBuffer()), view=new DataView(bytes.buffer);
    if(!signature.every((v,i)=>bytes[i]===v))return null;
    const header=bytes.slice(16,29), w=view.getUint32(16),h=view.getUint32(20);
    if(header[8]!==8||![2,6].includes(header[9])||header[12]!==0||w*h>24_000_000)return null;
    const channels=header[9]===2?3:4, rowSize=w*channels, chunks=[], metadata=[];
    for(let i=8;i+12<=bytes.length;){
      const len=view.getUint32(i), name=String.fromCharCode(...bytes.subarray(i+4,i+8));
      if(len>bytes.length-i-12)return null;
      if(name==='IDAT')chunks.push(bytes.subarray(i+8,i+8+len));
      else if(name==='tRNS')return null;
      else if(['sRGB','iCCP','gAMA','cHRM','pHYs'].includes(name))metadata.push(bytes.subarray(i,i+len+12));
      else if(name==='IEND')break;
      i+=len+12;
    }
    if(!chunks.length)return null;
    const decompressed=new Blob(chunks).stream().pipeThrough(new DecompressionStream('deflate'));
    const scanned=new Uint8Array(await new Response(decompressed).arrayBuffer());
    if(scanned.length!==h*(rowSize+1))return null;
    const pixels=new Uint8Array(rowSize*h);
    for(let y=0;y<h;y++){
      const row=y*rowSize, start=y*(rowSize+1), filter=scanned[start];
      if(filter>4)return null;
      for(let x=0;x<rowSize;x++){
        const a=x>=channels?pixels[row+x-channels]:0, b=y?pixels[row+x-rowSize]:0;
        const c=y&&x>=channels?pixels[row+x-rowSize-channels]:0;
        const delta=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c);
        pixels[row+x]=(scanned[start+x+1]+delta)&255;
      }
    }
    return {header,w,h,channels,pixels,metadata};
  }
  async function exactPng(layer,area) {
    if(typeof CompressionStream!=='function'||typeof DecompressionStream!=='function')return null;
    if(!layer?.url||![area.x,area.y,area.w,area.h].every(Number.isInteger)||area.x<0||area.y<0)return null;
    if(!/^data:image\/png[;,]/i.test(layer.url)&&!layer.url.endsWith('/sample.png')&&layer.url!=='./sample.png')return null;
    try{
      if(!originals.has(layer.image))originals.set(layer.image,readStraightPng(layer.url));
      const image=await originals.get(layer.image);
      if(!image||area.x+area.w>image.w||area.y+area.h>image.h)return null;
      const {header,metadata,channels,pixels}=image;
      const stride=area.w*channels, filtered=new Uint8Array((stride+1)*area.h);
      for(let y=0;y<area.h;y++){
        const start=((area.y+y)*image.w+area.x)*channels;
        filtered.set(pixels.subarray(start,start+stride),y*(stride+1)+1);
      }
      const dimensions=header.slice(), view=new DataView(dimensions.buffer);
      view.setUint32(0,area.w);view.setUint32(4,area.h);
      const compressed=new Uint8Array(await new Response(new Blob([filtered]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
      return new Blob([signature,pngChunk('IHDR',dimensions),...metadata,pngChunk('IDAT',compressed),pngChunk('IEND',new Uint8Array())],{type:'image/png'});
    }catch{return null;}
  }
  const put16=(v,o,x)=>v.setUint16(o,x,true),put32=(v,o,x)=>v.setUint32(o,x,true);
  async function zip(files){
    const now=new Date();
    // ZIP's DOS timestamp uses local time and stores seconds in two-second units.
    const date=((clamp(now.getFullYear(),1980,2107)-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate();
    const time=(now.getHours()<<11)|(now.getMinutes()<<5)|Math.floor(now.getSeconds()/2);
    const fileParts=[],directory=[];
    let offset=0,dirSize=0;
    for(const file of files){
      const buffer=new Uint8Array(await file.blob.arrayBuffer()), name=ascii(file.name);
      const crc=crc32(buffer);
      const local=new DataView(new ArrayBuffer(30)), central=new DataView(new ArrayBuffer(46));
      put32(local,0,0x04034b50);put16(local,4,20);put16(local,6,2048);
      put16(local,10,time);put16(local,12,date);
      put32(local,14,crc);put32(local,18,buffer.length);put32(local,22,buffer.length);put16(local,26,name.length);
      put32(central,0,0x02014b50);put16(central,4,20);put16(central,6,20);put16(central,8,2048);
      put16(central,12,time);put16(central,14,date);
      put32(central,16,crc);put32(central,20,buffer.length);put32(central,24,buffer.length);put16(central,28,name.length);put32(central,42,offset);
      fileParts.push(local.buffer,name,buffer);directory.push(central.buffer,name);
      offset+=30+name.length+buffer.length;dirSize+=46+name.length;
    }
    const end=new DataView(new ArrayBuffer(22));
    put32(end,0,0x06054b50);put16(end,8,files.length);put16(end,10,files.length);put32(end,12,dirSize);put32(end,16,offset);
    return new Blob([...fileParts,...directory,end.buffer],{type:'application/zip'});
  }
  return {canvas,clamp,bounds,path,detect,render,outputArea,compose,gif,gifPreview,zip,images,exactPng};
})();
