'use strict';
const $=id=>document.getElementById(id);
const q=(s,el=document)=>[...el.querySelectorAll(s)];
const E=window.GC;
const imageCanvas=$('image-canvas'), overlay=$('overlay'), stage=$('stage'), viewport=$('viewport');
const hasFolder=typeof window.showDirectoryPicker==='function';
const settingsIds=['format','name-rule','start-no','padding','max-side','trim','fill-corners','matte','quality','gif-alpha','sensitivity','min-size','merge-gap','expected-count'];
const state={regions:[],layers:[],active:null,layer:null,mode:'select',zoom:1,name:'画像',w:0,h:0,draft:null,poly:[],past:[],future:[],folder:null,writing:false,downloads:[],instantIndex:null,tab:'regions'};
let id=0, renderPending=false, toastTimer, pointer=null, pinch=null, suppressPointer=false, layerRenderPending=false;
const fingers=new Map(), usedNames=new Set();
const modeHint={select:'領域を選択し、ドラッグで移動・角でサイズを調整',line:'区画の中で横か縦にドラッグして分割',rect:'ドラッグして四角形で囲む',ellipse:'ドラッグして楕円で囲む',polygon:'点を置いて「図形を確定」を押す',freehand:'輪郭をなぞって離すと確定'};
const copyRegions=rs=>rs.map(r=>JSON.parse(JSON.stringify(r)));
const sheet=()=>({x:0,y:0,w:state.w,h:state.h});
const source=()=>state.layers.find(l=>l.source);
const active=()=>state.regions.find(r=>r.id===state.active);
const layerActive=()=>state.layers.find(l=>l.id===state.layer);
const clamp=(v,a,b)=>E.clamp(v,a,b);
const number=(key,otherwise=0)=>Number.isFinite($(key).valueAsNumber)?$(key).valueAsNumber:otherwise;
const nextId=()=>++id;

function announce(message){
  $('file-status').textContent=message; $('toast').textContent=message; $('toast').hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3400);
}
function snapshot(){return {regions:copyRegions(state.regions),layers:state.layers.map(l=>({...l})),active:state.active,layer:state.layer};}
function record(){
  state.past.push(snapshot());if(state.past.length>30)state.past.shift();state.future=[];
}
function history(direction){
  const from=direction==='undo'?state.past:state.future,to=direction==='undo'?state.future:state.past;
  if(!from.length)return;
  to.push(snapshot());Object.assign(state,from.pop());state.draft=null;state.poly=[];refresh();
}
function newRegion(box,extra={}){
  return {type:'rect',included:true,name:'',id:nextId(),saved:'',overrides:{},...box,...extra};
}
function newLayer(kind,extra={}){
  return {kind,id:nextId(),name:{image:'画像',solid:'ベタ塗り',gradient:'グラデーション'}[kind],
    visible:true,scope:'sheet',opacity:100,blend:'source-over',color:'#ffe5b5',color2:'#f2a7b3',
    gradient:'linear',cx:50,cy:50,radius:65,alphaA:100,alphaB:100,angle:0,x:0,y:0,scale:100,fit:'cover',...extra};
}
function markChanged(regions=state.regions){for(const r of regions)if(r.saved)r.saved='変更あり';}
function node(tag,cls,content){
  const n=document.createElement(tag);if(cls)n.className=cls;if(content!==undefined)n.textContent=content;return n;
}
function makeButton(label,fn,title='',cls='',sound=''){
  const b=node('button',cls,label);b.type='button';if(title){b.title=title;b.setAttribute('aria-label',title);}
  if(sound)b.dataset.sound=sound;
  b.addEventListener('click',fn);return b;
}
function tab(name,scroll=false){
  state.tab=name;
  q('[data-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.tab===name);b.setAttribute('aria-pressed',String(b.dataset.tab===name));$(b.dataset.tab).hidden=b.dataset.tab!==name;});
  if(scroll && matchMedia('(max-width:820px)').matches)document.querySelector('.inspector').scrollIntoView({block:'nearest',behavior:'smooth'});
}
function changeMode(mode){
  state.mode=mode;state.draft=null;state.poly=[];
  q('[data-mode]').forEach(b=>{b.classList.toggle('active',b.dataset.mode===mode);b.setAttribute('aria-pressed',String(b.dataset.mode===mode));});
  overlay.dataset.mode=mode;$('hint').textContent=modeHint[mode];$('poly-done').hidden=true;drawOverlay();
}
function fileBase(name){return name.replace(/\.[^.]+$/,'');}
function cleanName(value){
  return value.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').trim().replace(/^[. ]+|[. ]+$/g,'').slice(0,135);
}
function extension(fmt=$('format').value){return {PNG:'.png',JPEG:'.jpg',GIF:'.gif'}[fmt];}
function serial(){
  return state.regions.filter(r=>r.included).map((r,i)=>[r.id,i]);
}
function saveName(r,i,format=$('format').value){
  const n=Math.max(0,Math.round(number('start-no',1)))+Math.max(i,0);
  const templ=$('name-rule').value.trim()||'{元画像名}_{連番:02}';
  const planned=templ.replaceAll('{元画像名}',fileBase(state.name)).replace(/\{連番(?::0?(\d+))?\}/g,(_,d)=>String(n).padStart(clamp(Number(d)||0,0,12),'0'));
  const raw=(r.name.trim()||planned).replace(/\.(png|jpe?g|gif)$/i,'');
  const safe=cleanName(raw)||('画像_'+n);
  if(format==='JPEG' && /\.jpeg$/i.test(r.name))return safe+'.jpeg';
  return safe+extension(format);
}
function showExportOptions(){
  const fmt=$('format').value;
  $('matte-label').hidden=fmt==='PNG';$('quality-label').hidden=fmt!=='JPEG';$('gif-label').hidden=fmt!=='GIF';
  const example=saveName(active()||{name:''},Math.max(0,serial().findIndex(([rid])=>rid===state.active)));
  $('output-example').textContent='保存名の例  '+example;
}
function outputConfig(){
  return {
    format:$('format').value,quality:clamp(number('quality',92)/100,.01,1),gifAlpha:$('gif-alpha').checked,
    matte:$('matte').value,pad:clamp(number('padding'),0,512),maxSide:Math.max(0,number('max-side')),
    trim:$('trim').checked,fillCorners:$('fill-corners').checked,
  };
}
function preview(r,size,config){
  const area=E.outputArea(r,config.pad,config.trim,source()?.image);
  const scale=Math.min(size/area.w,size/area.h,1,config.maxSide?config.maxSide/Math.max(area.w,area.h):1);
  const c=E.compose(state.layers,sheet(),r,area,scale,config.fillCorners,config.format==='JPEG'?config.matte:null);
  return config.format==='GIF'?E.gifPreview(c,config.gifAlpha,config.matte):c;
}
function refresh({skipLayer=false,skipRegions=false}={}){
  const count=state.regions.length, selected=state.regions.filter(r=>r.included).length;
  $('filename').textContent=state.name;$('dimensions').textContent=state.w?state.w+' × '+state.h+' px':'';
  $('canvas-count').textContent=count+' 領域';
  $('film-count').textContent=count+' 個';
  $('count').textContent=selected+' / '+count+' 個';
  $('undo').disabled=!state.past.length;$('redo').disabled=!state.future.length;
  $('detect').disabled=!source();$('export-selected').disabled=!active()||state.writing;$('export-all').disabled=!selected||state.writing;
  $('export-all').querySelector('span').textContent=selected?'書き出す '+selected:'書き出す';
  showExportOptions();if(!skipRegions)renderLists();if(!skipLayer)renderLayers();renderStage();
}
function renderLists(){
  const list=$('region-list'),film=$('filmstrip'),actions=$('selection-actions');
  const listScroll=list.scrollTop,filmScroll=film.scrollLeft;
  list.replaceChildren();film.replaceChildren();actions.replaceChildren();
  if(!state.regions.length){
    list.append(node('p','empty','自動検出するか、ツールで領域を囲んでください。'));
    return;
  }
  const cfg=outputConfig();
  const indices=new Map(serial());
  const rowFrag=document.createDocumentFragment(),filmFrag=document.createDocumentFragment();
  state.regions.forEach((r,i)=>{
    const idx=String(i+1).padStart(2,'0');
    const row=node('div','region-row'+(r.id===state.active?' active':''));
    row.dataset.id=r.id;row.draggable=true;row.tabIndex=0;row.setAttribute('role','group');
    row.setAttribute('aria-label','領域 '+idx);
    const include=document.createElement('input');include.type='checkbox';include.checked=r.included;include.setAttribute('aria-label','領域 '+idx+' を一括保存に含める');
    include.addEventListener('click',e=>e.stopPropagation());
    include.addEventListener('change',()=>{record();r.included=include.checked;refresh();});
    const index=node('span','index',idx),mini=node('span','thumb'),txt=node('div','reg-text');
    const name=node('strong','',saveName(r,indices.get(r.id)??i));
    const metadata=node('small','',Math.round(r.w)+' × '+Math.round(r.h)+' px'+(r.warning?' ・ 境界を確認':'')+(r.saved?' ・ '+r.saved:''));
    txt.append(name,metadata);
    const rename=makeButton('✎',event=>{event.stopPropagation();renameRegion(r.id);},'領域 '+idx+' の名前を変更','rename');
    const c=preview(r,62,cfg), small=E.canvas(Math.max(1,Math.round(c.width*.48)),Math.max(1,Math.round(c.height*.48)));
    small.getContext('2d').drawImage(c,0,0,small.width,small.height);mini.append(small);
    row.append(include,index,mini,txt,rename);
    row.addEventListener('click',()=>{playUiSound();selectRegion(r.id);});
    row.addEventListener('keydown',e=>{if(e.target===row && (e.key==='Enter'||e.key===' ')){e.preventDefault();playUiSound();selectRegion(r.id);}});
    row.addEventListener('dragstart',e=>{e.dataTransfer.setData('application/x-gc-region',String(r.id));e.dataTransfer.effectAllowed='move';});
    row.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('application/x-gc-region'))e.preventDefault();});
    row.addEventListener('drop',e=>{
      const src=Number(e.dataTransfer.getData('application/x-gc-region'));if(!src||src===r.id)return;
      e.preventDefault();e.stopPropagation();const from=state.regions.findIndex(a=>a.id===src);if(from<0)return;
      record();const [moved]=state.regions.splice(from,1);state.regions.splice(i,0,moved);markChanged();refresh();
    });
    rowFrag.append(row);
    const tile=makeButton(idx,()=>selectRegion(r.id),'領域 '+idx+' を表示','film-item'+(r.id===state.active?' active':''));
    tile.dataset.id=r.id;const image=node('span','film-preview');image.dataset.bg=$('preview-bg').value;image.prepend(c);
    tile.prepend(image);filmFrag.append(tile);
  });
  list.append(rowFrag);film.append(filmFrag);list.scrollTop=listScroll;film.scrollLeft=filmScroll;
  if(active()){
    actions.append(makeButton('上へ',()=>reorderRegion(-1),'選択領域を上へ移動'),makeButton('下へ',()=>reorderRegion(1),'選択領域を下へ移動'),
      makeButton('削除',removeRegion,'選択領域を削除','','cancel'));
    if(state.regions.filter(r=>r.included).length>=2)actions.append(makeButton('チェック分を結合',mergeRegions,'チェックした領域を結合'));
  }
}
function renameRegion(rid){
  const r=state.regions.find(a=>a.id===rid),box=document.querySelector('.region-row[data-id="'+rid+'"] .reg-text');
  if(!r||!box)return;
  const input=document.createElement('input');input.type='text';input.maxLength=140;input.value=r.name;
  input.placeholder=saveName(r,serial().findIndex(([key])=>key===rid));input.setAttribute('aria-label','個別ファイル名');
  box.replaceChildren(input);state.active=rid;input.focus();input.select();
  let canceled=false;
  input.addEventListener('click',e=>e.stopPropagation());
  input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter')input.blur();if(e.key==='Escape'){playUiSound('cancel');canceled=true;input.blur();}});
  input.addEventListener('blur',()=>{if(!canceled&&r.name!==input.value){record();r.name=input.value;markChanged([r]);} refresh();},{once:true});
}
function selectRegion(key,scroll=true){
  state.active=key;refresh({skipLayer:state.tab!=='layers'});
  if(scroll){reveal($('region-list'),key,'vertical');reveal($('filmstrip'),key,'horizontal');}
}
function reveal(container,key,axis){
  const child=container.querySelector('[data-id="'+key+'"]');if(!child)return;
  const c=child.getBoundingClientRect(), p=container.getBoundingClientRect();
  if(axis==='vertical'){
    if(c.top<p.top)container.scrollTop+=c.top-p.top;
    else if(c.bottom>p.bottom)container.scrollTop+=c.bottom-p.bottom;
  } else {
    if(c.left<p.left)container.scrollLeft+=c.left-p.left;
    else if(c.right>p.right)container.scrollLeft+=c.right-p.right;
  }
}
function reorderRegion(step){
  const i=state.regions.findIndex(r=>r.id===state.active),target=i+step;
  if(i<0||target<0||target>=state.regions.length)return;
  record();[state.regions[i],state.regions[target]]=[state.regions[target],state.regions[i]];markChanged();selectRegion(state.active);
}
function removeRegion(){
  const i=state.regions.findIndex(r=>r.id===state.active);
  if(i<0)return;record();state.regions.splice(i,1);state.active=state.regions[Math.min(i,state.regions.length-1)]?.id??null;refresh();
}
function mergeRegions(){
  const picked=state.regions.filter(r=>r.included);if(picked.length<2)return;
  const shapes=picked.flatMap(r=>r.shapes||[r]).map(({x,y,w,h,type,points})=>({x,y,w,h,type,points}));
  const box=E.bounds(picked.flatMap(r=>[{x:r.x,y:r.y},{x:r.x+r.w,y:r.y+r.h}]));
  const joined=newRegion(box,{type:'union',shapes});
  record();const i=state.regions.indexOf(picked[0]);state.regions=state.regions.filter(r=>!r.included);state.regions.splice(i,0,joined);selectRegion(joined.id);
}

function renderLayers(){
  const list=$('layer-list'),controls=$('layer-controls');list.replaceChildren();controls.replaceChildren();
  for(const l of [...state.layers].reverse()){
    const row=node('div','layer-row'+(l.id===state.layer?' active':'')), swatch=node('span','layer-swatch');
    swatch.style.background=l.kind==='solid'?l.color:l.kind==='gradient'?'linear-gradient(135deg,'+l.color+','+l.color2+')':'#434d65';
    const eye=makeButton(l.visible?'表示':'非表示',e=>{e.stopPropagation();record();l.visible=!l.visible;markChanged();refresh();},l.visible?'レイヤーを隠す':'レイヤーを表示');
    const name=makeButton(l.name,()=>{state.layer=l.id;renderLayers();},l.name,'layer-name');
    row.append(eye,swatch,name);list.append(row);
  }
  const l=layerActive();if(!l)return;
  const row=node('div','selection-actions');
  row.append(makeButton('前面へ',()=>moveLayer(l,1)),makeButton('背面へ',()=>moveLayer(l,-1)));
  if(!l.source)row.append(makeButton('削除',()=>{record();state.layers=state.layers.filter(layer=>layer.id!==l.id);state.layer=source()?.id;markChanged();refresh();},'レイヤーを削除','','cancel'));
  controls.append(row);
  addLayerField(controls,l,'name','名前','text');
  if(l.kind==='image'){
    const detectBtn=makeButton(l.id===state.detectionLayer?'検出対象の画像':'この画像で自動検出',()=>{state.detectionLayer=l.id;renderLayers();announce('検出対象を '+l.name+' に設定しました');},'自動検出の対象に設定','subtle');
    controls.append(detectBtn);
  }
  if(!l.source)addLayerField(controls,l,'scope','背景を適用する範囲',[['sheet','シート全体'],['region','切り出しごと']]);
  addLayerField(controls,l,'blend','描画モード',[['source-over','通常'],['multiply','乗算'],['screen','スクリーン']]);
  addLayerField(controls,l,'opacity','不透明度（%）','range',{min:0,max:100});
  if(l.kind!=='image'){
    addLayerField(controls,l,'color',l.kind==='gradient'?'開始色':'色','color');
    if(l.kind==='gradient'){
      addLayerField(controls,l,'color2','終了色','color');
      addLayerField(controls,l,'gradient','グラデーションの形',[['linear','直線'],['radial','放射状']]);
      const colorAlphas=node('div','field-grid');
      addLayerField(colorAlphas,l,'alphaA','開始の透明度調整','range',{min:0,max:100});
      addLayerField(colorAlphas,l,'alphaB','終了の透明度調整','range',{min:0,max:100});
      controls.append(colorAlphas);
      if(l.gradient==='linear')addLayerField(controls,l,'angle','角度','range',{min:0,max:359});
      else addLayerField(controls,l,'radius','半径（%）','range',{min:1,max:150});
      const center=node('div','field-grid');
      addLayerField(center,l,'cx','中心 X（%）','number',{min:0,max:100});addLayerField(center,l,'cy','中心 Y（%）','number',{min:0,max:100});
      controls.append(center);
    }
  } else if(!l.source){
    if(l.scope==='region')addLayerField(controls,l,'fit','画像の収め方',[['cover','端まで埋める'],['contain','全体を収める']]);
    const offsets=node('div','field-grid');addLayerField(offsets,l,'x','位置 X（px）','number');addLayerField(offsets,l,'y','位置 Y（px）','number');controls.append(offsets);
    addLayerField(controls,l,'scale','拡大率（%）','number',{min:1,max:1000});addLayerField(controls,l,'angle','回転（度）','number',{min:-360,max:360});
  }
  if(l.scope==='region'&&active()){
    const r=active(),edit=makeButton('選択領域だけ背景を変更',()=>{record();r.overrides[l.id]={color:l.color,color2:l.color2,opacity:l.opacity,visible:l.visible};markChanged([r]);refresh();});
    if(!r.overrides[l.id])controls.append(edit);
    else {
      const local=r.overrides[l.id],box=node('div','field-grid');
      if(l.kind!=='image')addLayerField(box,local,'color','選択領域の色','color');
      if(l.kind==='gradient')addLayerField(box,local,'color2','選択領域の終了色','color');
      addLayerField(box,local,'opacity','選択領域の不透明度','range',{min:0,max:100});controls.append(box);
      if(l.kind==='image')controls.append(makeButton('選択領域の画像を差し替え',()=>$('override-input').click()));
      controls.append(makeButton('選択領域を共通設定に戻す',()=>{record();delete r.overrides[l.id];markChanged([r]);refresh();}));
    }
  }
}
function addLayerField(container,obj,key,label,type,attributes={}){
  const wrap=node('label','',label), input=document.createElement(Array.isArray(type)?'select':'input');
  if(Array.isArray(type)){for(const [value,name] of type){const o=node('option','',name);o.value=value;input.add(o);}}
  else {input.type=type;Object.assign(input,attributes);}
  input.value=obj[key];wrap.append(input);container.append(wrap);
  let recorded=false;
  function update(){
    if(!recorded){record();recorded=true;}
    if(['range','number'].includes(type)){
      if(!Number.isFinite(input.valueAsNumber))return;
      obj[key]=clamp(input.valueAsNumber,attributes.min??-100000,attributes.max??100000);
    }else obj[key]=input.value;
    markChanged();renderStage();
    if(!layerRenderPending){
      layerRenderPending=true;requestAnimationFrame(()=>{layerRenderPending=false;renderLists();});
    }
  }
  input.addEventListener('input',update);
  input.addEventListener('change',()=>{if(!recorded)update();recorded=false;refresh();});
}
function moveLayer(l,step){
  const i=state.layers.indexOf(l);if(i+step<0||i+step>=state.layers.length)return;
  record();[state.layers[i],state.layers[i+step]]=[state.layers[i+step],state.layers[i]];markChanged();refresh();
}
function insertLayer(l){
  if(!source())return;
  record();const index=state.layers.findIndex(a=>a.source);state.layers.splice(index,0,l);state.layer=l.id;markChanged();tab('layers',true);refresh();
}

function intrinsicFit(){
  if(!state.w||!state.h)return 1;
  const style=getComputedStyle(viewport);
  const pw=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight);
  const ph=parseFloat(style.paddingTop)+parseFloat(style.paddingBottom);
  return Math.max(.01,Math.min((viewport.clientWidth-pw)/state.w,(viewport.clientHeight-ph)/state.h,1));
}
function resizeStage(){
  if(!state.w)return;
  const ratio=intrinsicFit()*state.zoom;
  stage.style.width=Math.max(1,state.w*ratio)+'px';stage.style.height=Math.max(1,state.h*ratio)+'px';
  const dpr=Math.min(devicePixelRatio||1,2);
  const pixels=Math.min(ratio*dpr,4096/state.w,4096/state.h);
  for(const canvas of [imageCanvas,overlay]){
    const w=Math.max(1,Math.round(state.w*pixels)),h=Math.max(1,Math.round(state.h*pixels));
    if(canvas.width!==w)canvas.width=w;if(canvas.height!==h)canvas.height=h;
  }
  $('zoom-value').value=Math.round(ratio*100)+'%';
}
function context(c){
  const ctx=c.getContext('2d');ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,c.width,c.height);
  ctx.scale(c.width/state.w,c.height/state.h);return ctx;
}
function renderStage(){
  if(renderPending)return;
  renderPending=true;requestAnimationFrame(()=>{
    renderPending=false;if(!state.w)return;
    resizeStage();
    const ctx=context(imageCanvas);
    E.render(ctx,state.layers,sheet());
    if(state.layers.some(l=>l.visible&&l.scope==='region')){
      for(const r of state.regions){
        const a={x:r.x,y:r.y,w:r.w,h:r.h},scale=Math.min(1,imageCanvas.width/state.w);
        const piece=E.compose(state.layers,sheet(),r,a,scale,false,null);
        ctx.save();E.path(ctx,r);ctx.clip();ctx.clearRect(a.x,a.y,a.w,a.h);ctx.drawImage(piece,a.x,a.y,a.w,a.h);ctx.restore();
      }
    }
    stage.dataset.bg=$('preview-bg').value;drawOverlay();
  });
}
function drawOverlay(){
  if(!state.w)return;
  const ctx=context(overlay);
  const scale=stage.clientWidth/state.w || 1, px=1/scale;
  const boxHandle=(x,y)=>{
    ctx.fillStyle='#ff725f';ctx.strokeStyle='#131826';ctx.lineWidth=1.3*px;
    ctx.fillRect(x-3.8*px,y-3.8*px,7.6*px,7.6*px);ctx.strokeRect(x-3.8*px,y-3.8*px,7.6*px,7.6*px);
  };
  state.regions.forEach((r,i)=>{
    const selected=r.id===state.active;
    const shown=(state.draft?.regionId===r.id)?state.draft:r;
    const lineColor=selected?'#f26c5b':r.warning?'#a66629':r.included?'#6c6f9b':'#747887';
    E.path(ctx,shown);
    ctx.lineWidth=(selected?2:1.25)*px;ctx.strokeStyle=lineColor;
    ctx.setLineDash(selected?[]:[5*px,3*px]);ctx.stroke();ctx.setLineDash([]);
    const tagW=23*px, tagH=17*px, x=clamp(shown.x,0,state.w-tagW), y=clamp(shown.y-tagH+1*px,0,state.h-tagH);
    ctx.fillStyle=selected?'#f26c5b':'#29283d';ctx.fillRect(x,y,tagW,tagH);
    ctx.font='700 '+11*px+'px system-ui';ctx.textBaseline='middle';ctx.textAlign='center';ctx.fillStyle=selected?'#2a1821':'#f8f4ff';
    ctx.fillText(String(i+1).padStart(2,'0'),x+tagW/2,y+tagH*.51);
    if(selected&&state.mode==='select')for(const [hx,hy] of corners(shown))boxHandle(hx,hy);
  });
  if(state.draft&&!state.draft.regionId){
    ctx.strokeStyle='#f26c5b';ctx.fillStyle='#f26c5b2c';ctx.lineWidth=2*px;ctx.setLineDash([5*px,3*px]);
    if(state.draft.line){
      const a=state.draft;ctx.beginPath();ctx.moveTo(a.x1,a.y1);ctx.lineTo(a.x2,a.y2);ctx.stroke();
    }else if(state.draft.w>0&&state.draft.h>0){E.path(ctx,state.draft);ctx.stroke();ctx.fill();}
    ctx.setLineDash([]);
  }
  if(state.poly.length){
    ctx.beginPath();state.poly.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));
    ctx.lineWidth=2*px;ctx.strokeStyle='#f26c5b';ctx.stroke();
    state.poly.forEach(p=>boxHandle(p.x,p.y));
  }
}
function point(e){
  const b=overlay.getBoundingClientRect();
  return {x:clamp((e.clientX-b.left)*state.w/b.width,0,state.w),y:clamp((e.clientY-b.top)*state.h/b.height,0,state.h)};
}
function corners(r){return [[r.x,r.y],[r.x+r.w,r.y],[r.x,r.y+r.h],[r.x+r.w,r.y+r.h]];}
function inside(p,r){
  if(!r||p.x<r.x||p.x>r.x+r.w||p.y<r.y||p.y>r.y+r.h)return false;
  const ctx=overlay.getContext('2d');ctx.save();ctx.resetTransform();E.path(ctx,r);const value=ctx.isPointInPath(p.x,p.y);ctx.restore();return value;
}
function topRegion(p){return [...state.regions].reverse().find(r=>inside(p,r));}
function fitView(value,anchor){
  if(!state.w)return;
  const scale=clamp(value,1,10);
  if(scale===state.zoom)return;
  const target=anchor||{x:viewport.clientWidth/2,y:viewport.clientHeight/2,relative:true};
  const vb=viewport.getBoundingClientRect(),b=stage.getBoundingClientRect();
  const clientX=target.relative?vb.x+target.x:target.x,clientY=target.relative?vb.y+target.y:target.y;
  const dx=(clientX-b.x)/b.width,dy=(clientY-b.y)/b.height;
  state.zoom=scale;resizeStage();
  const after=stage.getBoundingClientRect();
  viewport.scrollLeft+=after.x+dx*after.width-clientX;viewport.scrollTop+=after.y+dy*after.height-clientY;
  renderStage();
}
function begin(e){
  if(!state.w || (e.pointerType==='mouse'&&e.button!==0))return;
  if(e.pointerType!=='mouse'){
    fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(fingers.size===2){
      const [a,b]=[...fingers.values()];pinch={d:Math.hypot(a.x-b.x,a.y-b.y),zoom:state.zoom,x:(a.x+b.x)/2,y:(a.y+b.y)/2};
      pointer=null;state.draft=null;suppressPointer=true;drawOverlay();
    }
  }
  overlay.setPointerCapture(e.pointerId);
  if(suppressPointer)return;
  const p=point(e),found=topRegion(p);
  if(state.mode==='polygon'){
    const first=state.poly[0], tol=13*state.w/overlay.clientWidth;
    if(state.poly.length>=3&&Math.hypot(p.x-first.x,p.y-first.y)<tol){completePolygon();return;}
    state.poly.push(p);$('poly-done').hidden=state.poly.length<3;drawOverlay();return;
  }
  pointer={id:e.pointerId,start:p,clientX:e.clientX,clientY:e.clientY,moved:false};
  if(state.mode==='select'){
    const current=active(),tol=(e.pointerType==='mouse'?12:24)*state.w/overlay.clientWidth;
    const handle=current?corners(current).findIndex(([x,y])=>Math.hypot(x-p.x,y-p.y)<tol):-1;
    const r=handle>=0?current:found;
    if(r){pointer.original=JSON.parse(JSON.stringify(r));pointer.handle=handle;state.active=r.id;drawOverlay();}
    else {state.active=null;refresh();}
  }
  if(state.mode==='line')pointer.target=found?.type==='rect'?found:null;
  if(state.mode==='freehand')pointer.points=[p];
}
function transformShape(r,newBox){
  const sx=newBox.w/r.w,sy=newBox.h/r.h;
  const map=p=>({x:newBox.x+(p.x-r.x)*sx,y:newBox.y+(p.y-r.y)*sy});
  const scaleShape=s=>{
    const box={...map(s),w:s.w*sx,h:s.h*sy};
    return {...s,...box,points:s.points?.map(map),shapes:s.shapes?.map(scaleShape)};
  };
  return {...scaleShape(r),...newBox};
}
function move(e){
  if(fingers.has(e.pointerId))fingers.set(e.pointerId,{x:e.clientX,y:e.clientY});
  if(pinch&&fingers.size===2){
    const [a,b]=[...fingers.values()];
    if(pinch.d>0){
      const x=(a.x+b.x)/2,y=(a.y+b.y)/2;
      fitView(pinch.zoom*Math.hypot(a.x-b.x,a.y-b.y)/pinch.d,{x:pinch.x,y:pinch.y});
      viewport.scrollLeft+=pinch.x-x;viewport.scrollTop+=pinch.y-y;pinch.x=x;pinch.y=y;
    }
    return;
  }
  if(!pointer||e.pointerId!==pointer.id)return;
  const p=point(e),s=pointer.start;
  if(Math.hypot(pointer.clientX-e.clientX,pointer.clientY-e.clientY)>3)pointer.moved=true;
  if(!pointer.moved)return;
  if(state.mode==='select'){
    const r=pointer.original;if(!r)return;
    let box={x:clamp(Math.round(r.x+p.x-s.x),0,state.w-r.w),y:clamp(Math.round(r.y+p.y-s.y),0,state.h-r.h),w:r.w,h:r.h};
    if(pointer.handle>=0){
      const [fx,fy]=corners(r)[3-pointer.handle];
      const mx=pointer.handle%2?Math.max(fx+2,p.x):Math.min(fx-2,p.x);
      const my=pointer.handle>1?Math.max(fy+2,p.y):Math.min(fy-2,p.y);
      box={x:Math.round(Math.min(fx,mx)),y:Math.round(Math.min(fy,my)),w:Math.max(2,Math.round(Math.abs(mx-fx))),h:Math.max(2,Math.round(Math.abs(my-fy)))};
    }
    state.draft={...transformShape(r,box),regionId:r.id};
  }else if(state.mode==='line'){
    const target=pointer.target||sheet();
    const vertical=Math.abs(p.y-s.y)>Math.abs(p.x-s.x);
    const at=Math.round(vertical?s.x:s.y);
    state.draft=vertical?{line:true,vertical,at,x1:at,x2:at,y1:target.y,y2:target.y+target.h}:{line:true,vertical,at,y1:at,y2:at,x1:target.x,x2:target.x+target.w};
  }else if(state.mode==='freehand'){
    const last=pointer.points.at(-1);if(pointer.points.length<3500&&Math.hypot(p.x-last.x,p.y-last.y)>1)pointer.points.push(p);
    state.draft={...E.bounds(pointer.points),type:'freehand',points:pointer.points};
  }else{
    const a={x:Math.round(s.x),y:Math.round(s.y)},b={x:Math.round(p.x),y:Math.round(p.y)};
    state.draft={...E.bounds([a,b]),type:state.mode};
  }
  drawOverlay();
}
function addShape(box){
  if(!box||box.w<2||box.h<2)return;
  const r=newRegion(box);record();state.regions.push(r);
  if($('instant').checked){
    const promised=state.instantIndex??Math.max(0,state.regions.filter(a=>a.included).length-1);
    state.instantIndex=promised+1;
    enqueueInstant(r,promised);
  }
  selectRegion(r.id);
}
function completePolygon(){
  if(state.poly.length<3)return;
  const points=state.poly.map(p=>({...p}));state.poly=[];$('poly-done').hidden=true;
  addShape({...E.bounds(points),type:'polygon',points});drawOverlay();
}
function end(e,cancel=false){
  fingers.delete(e.pointerId);
  if(fingers.size<2)pinch=null;
  if(suppressPointer){if(fingers.size===0)suppressPointer=false;return;}
  if(!pointer||pointer.id!==e.pointerId)return;
  const current=pointer, d=state.draft;pointer=null;state.draft=null;
  if(cancel){drawOverlay();return;}
  if(state.mode==='select'){
    if(d?.regionId){
      const original=state.regions.find(r=>r.id===d.regionId);
      if(original){record();delete d.regionId;Object.assign(original,d,{warning:false,auto:false});markChanged([original]);}
    }
    if(state.active)selectRegion(state.active);else drawOverlay();
    return;
  }
  if(state.mode==='line'&&d?.line){commitLine(d,current.target);return;}
  if(d&&(state.mode==='rect'||state.mode==='ellipse'||(state.mode==='freehand'&&d.points.length>=4)))addShape(d);
  drawOverlay();
}
function commitLine(d,r){
  const a=r||sheet(), offset=d.at-(d.vertical?a.x:a.y),limit=d.vertical?a.w:a.h;
  if(offset<2||offset>limit-2){announce('分割線は区画の内側に引いてください');drawOverlay();return;}
  const b1=d.vertical?{x:a.x,y:a.y,w:offset,h:a.h}:{x:a.x,y:a.y,w:a.w,h:offset};
  const b2=d.vertical?{x:d.at,y:a.y,w:a.w-offset,h:a.h}:{x:a.x,y:d.at,w:a.w,h:a.h-offset};
  const first=newRegion(b1,{included:r?.included??true,name:r?.name??'',overrides:r?.overrides??{}}),second=newRegion(b2,{included:r?.included??true,overrides:JSON.parse(JSON.stringify(r?.overrides??{}))});
  record();const index=state.regions.indexOf(r);
  if(index>=0)state.regions.splice(index,1,first,second);else state.regions.push(first,second);
  selectRegion(first.id);
}
function sortedReading(regions){
  const sorted=[...regions].sort((a,b)=>a.y+a.h/2-b.y-b.h/2);
  const rows=[];
  for(const r of sorted){
    const cy=r.y+r.h/2,candidate=rows.find(a=>Math.abs(cy-a.y)<Math.min(a.h,r.h)*.48);
    if(candidate)candidate.regions.push(r);else rows.push({y:cy,h:r.h,regions:[r]});
  }
  return rows.flatMap(row=>row.regions.sort((a,b)=>a.x-b.x));
}
function runDetection(quiet=false,replace=false){
  const l=state.layers.find(layer=>layer.id===state.detectionLayer)||source(); if(!l)return;
  let boxes=E.detect(l.image,clamp(number('sensitivity',48),1,220),clamp(number('min-size',45),2,1000),clamp(number('merge-gap'),0,500));
  if(!l.source){
    boxes=boxes.map(b=>{
      const angle=l.angle*Math.PI/180;
      const points=corners(b).map(([x,y])=>{
        const xd=(x-l.image.width/2)*l.scale/100,yd=(y-l.image.height/2)*l.scale/100;
        return {x:clamp(l.x+xd*Math.cos(angle)-yd*Math.sin(angle),0,state.w),y:clamp(l.y+xd*Math.sin(angle)+yd*Math.cos(angle),0,state.h)};
      });
      return {...E.bounds(points),warning:b.warning};
    }).filter(b=>b.w>=2&&b.h>=2);
  }
  if(!boxes.length){if(!quiet)announce('候補が見つかりません。感度か最小サイズを調整するか、手動で囲んでください');return;}
  const existing=replace?[]:state.regions.filter(r=>!r.auto||r.saved);
  const overlap=(a,b)=>{
    const area=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
    return area>Math.min(a.w*a.h,b.w*b.h)*.72;
  };
  if(!quiet)record();
  const next=boxes.filter(b=>!existing.some(r=>overlap(b,r))).map(b=>newRegion(b,{auto:true}));
  state.regions=sortedReading([...existing,...next]);state.active=state.regions.find(r=>r.id===state.active)?.id??state.regions[0]?.id;
  if(!quiet){tab('regions');const expected=number('expected-count');announce(state.regions.length+' 個の領域'+(expected&&expected!==state.regions.length?'（予定 '+expected+' 個）':'を検出しました'));}
  refresh();
}

const DEMO='./sample.png';
const INSTANT_LINKS_LIMIT=35;
const MAX_PIXELS=24_000_000;
function readData(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('ファイルを読み込めません'));reader.readAsDataURL(file);
  });
}
function decode(url){
  return new Promise((resolve,reject)=>{
    const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('この画像はブラウザで開けません'));img.src=url;
  });
}
function imageSize(im){
  if(!im.width||!im.height||im.width*im.height>MAX_PIXELS||Math.max(im.width,im.height)>8192)throw new Error('画像は24メガピクセル以下、各辺8,192 px以下にしてください');
}
async function fromFile(file){
  const url=await readData(file), image=await decode(url);imageSize(image);
  return {url,image,name:file.name};
}
function startImage(asset,{demo=false}={}){
  Object.assign(state,{name:asset.name,w:asset.image.width,h:asset.image.height,zoom:1,regions:[],layers:[],past:[],future:[],active:null,instantIndex:null});
  const first=newLayer('image',{...asset,source:true,name:'元画像'});
  state.layers=[first];state.layer=first.id;state.detectionLayer=first.id;
  $('name-rule').value=demo?'スタンプ_{連番:02}':'{元画像名}_{連番:02}';
  changeMode('select');tab('regions');viewport.scrollTo(0,0);refresh();
  if(demo)runDetection(true,true);
}
async function loadDemo(){
  try{
    const image=await decode(DEMO);
    startImage({image,url:DEMO,name:'スタンプシート.png'},{demo:true});
    $('file-status').textContent='画像はブラウザ内で処理されます';
  }catch(error){announce(error.message);}
}
async function importOriginal(file){
  if(!file)return;
  try{startImage(await fromFile(file));announce('画像を開きました。自動検出または手動で囲めます');}
  catch(error){announce(error.message);}
}
async function importLayer(file){
  if(!file)return;
  try{
    const asset=await fromFile(file);
    insertLayer(newLayer('image',{...asset,name:fileBase(asset.name),x:state.w/2,y:state.h/2,scale:Math.min(100,100*Math.min(state.w/asset.image.width,state.h/asset.image.height))}));
  }catch(error){announce(error.message);}
}
async function importOverride(file){
  const r=active(),l=layerActive();if(!file||!r||!l)return;
  try{
    const {url,image}=await fromFile(file);record();E.images.set(url,image);r.overrides[l.id]={...r.overrides[l.id],imageUrl:url};markChanged([r]);refresh();
  }catch(error){announce(error.message);}
}
function toBlob(c,type,quality){
  return new Promise((resolve,reject)=>c.toBlob(blob=>blob?resolve(blob):reject(new Error('画像を書き出せません')),type,quality));
}
function makeJob(regions,forcedIndex){
  const format=$('format').value,indices=new Map(serial()),config=outputConfig();
  const imageDestination=regions.length===1?$('image-destination').value:'standard';
  return {regions:regions.map((r,i)=>({r:copyRegions([r])[0],name:saveName(r,forcedIndex??indices.get(r.id)??i,format)})),
    config,layers:state.layers.map(l=>({...l})),sheet:sheet(),id:source()?.id,imageDestination,
    folder:imageDestination==='photos'?null:state.folder,name:cleanName(fileBase(state.name))||'グラチョンパ'};
}
async function encode(region,job){
  const {config,layers,sheet:area}=job;
  const output=E.outputArea(region,config.pad,config.trim,layers.find(l=>l.source)?.image);
  const scale=config.maxSide?Math.min(1,config.maxSide/Math.max(output.w,output.h)):1;
  if(output.w*output.h*scale*scale>MAX_PIXELS || Math.max(output.w,output.h)*scale>8192)throw new Error('サイズが大きいため保存設定で最大辺を小さくしてください');
  const visible=layers.filter(l=>l.visible);
  const [only]=visible;
  if(config.format==='PNG'&&scale===1&&!config.pad&&!config.trim&&region.type==='rect'&&
    visible.length===1&&only.source&&only.opacity===100&&only.blend==='source-over'){
    const exact=await E.exactPng(only,output);
    if(exact)return exact;
  }
  const c=E.compose(layers,area,region,output,scale,config.fillCorners,config.format==='JPEG'?config.matte:null);
  if(config.format==='GIF')return E.gif(c,config.gifAlpha,config.matte);
  return toBlob(c,config.format==='JPEG'?'image/jpeg':'image/png',config.quality);
}
function altName(name,k){
  if(k===1)return name;
  const ext=extension(name.toLowerCase().endsWith('.gif')?'GIF':name.toLowerCase().endsWith('.png')?'PNG':'JPEG');
  const actual=name.endsWith('.jpeg')?'.jpeg':ext;
  return name.slice(0,-actual.length)+'_'+k+actual;
}
const fileKey=name=>name.normalize('NFC').toLowerCase();
async function availableName(base,names,folder){
  let j=1,name=base;
  while(true){
    name=altName(base,j++);
    if(names.has(fileKey(name)))continue;
    if(folder){
      try{await folder.getFileHandle(name);continue;}
      catch(error){if(error.name==='TypeMismatchError')continue;if(error.name!=='NotFoundError')throw error;}
    }
    return name;
  }
}
async function writeFolder(folder,name,blob){
  const file=await folder.getFileHandle(name,{create:true});
  const writer=await file.createWritable();
  try{await writer.write(blob);await writer.close();}
  catch(error){try{await writer.abort();}catch{}throw error;}
}
function archiveName(name){return name+'_切り出し.zip';}
function makeLink(url,name,downloadName){
  const a=node('a','',name);a.href=url;a.download=downloadName;return a;
}
function openDownloads(links,note){
  $('export-links').replaceChildren(...links.map(item=>makeLink(item.url,item.label||item.name,item.name)));
  $('export-note').textContent=note;
  if(!$('export-dialog').open)$('export-dialog').showModal();
}
function directDownload(item){
  const anchor=makeLink(item.url,item.name,item.name);anchor.hidden=true;document.body.append(anchor);anchor.click();anchor.remove();
}
function remember(blob,name,label){
  const item={name,label,blob,url:URL.createObjectURL(blob)};state.downloads.push(item);
  if(state.downloads.length>INSTANT_LINKS_LIMIT){
    const expired=state.downloads.shift();URL.revokeObjectURL(expired.url);
  }
  return item;
}
function imageShareData(item){
  if(typeof navigator.share!=='function')return null;
  const data={files:[new File([item.blob],item.name,{type:item.blob.type})]};
  return !navigator.canShare||navigator.canShare(data)?data:null;
}
function showImageSaveActions(item,destination){
  const photos=destination==='photos';
  const share=imageShareData(item);
  const actions=$('image-save-actions');
  $('image-save-name').textContent=item.name;
  $('image-save-hint').textContent=share
    ?photos?'共有メニューで「画像を保存」を選択':'共有メニューで「ファイルに保存」を選択'
    :photos?'画像の共有に対応していないため、ダウンロードできます':'ブラウザの保存先にダウンロード';
  const download=makeLink(item.url,'ダウンロード',item.name);
  actions.replaceChildren(download);
  if(share){
    const button=makeButton(photos?'写真に保存…':'ファイルに保存…',async()=>{
      try{await navigator.share(share);$('image-save').hidden=true;}
      catch(error){if(error.name!=='AbortError')$('image-save-hint').textContent='共有を開けませんでした。ダウンロードを選べます。';}
    },'','primary');
    actions.prepend(button);
  }
  $('image-save').hidden=false;
}
function saveSingleImage(file,destination){
  const item=remember(file.blob,file.name);
  if(destination==='photos'||(destination==='download'&&waitForSaveSound)){
    showImageSaveActions(item,destination);
    return file.name+' の保存準備ができました';
  }
  directDownload(item);
  return file.name+' のダウンロードを開始しました';
}
let writeChain=Promise.resolve();
const waitForSaveSound=/iPhone|iPad|iPod/i.test(navigator.userAgent)||
  (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
let manualSavePending=false;
let soundContext;
const saveSounds=new Map();
function preloadSaveSounds(){
  const Context=window.AudioContext||window.webkitAudioContext;
  if(!Context)return;
  try{soundContext=new Context();}catch{return;}
  for(const cue of ['chonpa','matomete'])loadSaveSound(cue);
}
function loadSaveSound(cue){
  if(!saveSounds.has(cue)){
    saveSounds.set(cue,fetch('./'+cue+'.wav').then(response=>{
      if(!response.ok)throw new Error('効果音を読み込めません');
      return response.arrayBuffer();
    }).then(bytes=>soundContext.decodeAudioData(bytes)).catch(()=>{
      saveSounds.delete(cue);
      return null;
    }));
  }
  return saveSounds.get(cue);
}
function resumeSound(){
  if(soundContext.state!=='running')soundContext.resume().catch(()=>{});
}
// Presets generated by SFX Vibe Forge Studio (© 2026 ココサポートワークス).
const uiSounds={
  button:{wave:'sine',from:380,to:540,bend:.060,attack:.003,decay:.133,duration:.163,secondPitch:2,secondDelay:.020},
  cancel:{wave:'triangle',from:450,to:210,bend:.080,attack:.002,decay:.092,duration:.122,secondPitch:.7492,secondDelay:.060},
};
function playUiSound(kind='button'){
  if(!soundContext)return;
  try{
    resumeSound();
    const preset=uiSounds[kind], now=soundContext.currentTime, floor=.0001;
    const master=soundContext.createGain();
    master.gain.value=.4;
    master.connect(soundContext.destination);
    const voices=[[1,0],[preset.secondPitch,preset.secondDelay]];
    let remaining=voices.length;
    for(const [pitch,delay] of voices){
      const t=now+delay, gain=soundContext.createGain(), oscillator=soundContext.createOscillator();
      gain.gain.setValueAtTime(floor,t);
      gain.gain.linearRampToValueAtTime(1,t+preset.attack);
      // Exponential ramps require a strictly positive target.
      gain.gain.exponentialRampToValueAtTime(floor,t+preset.decay);
      gain.gain.linearRampToValueAtTime(0,t+preset.duration);
      oscillator.type=preset.wave;
      oscillator.frequency.setValueAtTime(preset.from*pitch,t);
      oscillator.frequency.exponentialRampToValueAtTime(preset.to*pitch,t+preset.bend);
      oscillator.connect(gain);
      gain.connect(master);
      oscillator.onended=()=>{
        oscillator.disconnect();gain.disconnect();
        if(--remaining===0)master.disconnect();
      };
      oscillator.start(t);
      oscillator.stop(t+preset.duration+.05);
    }
  }catch{}
}
async function playSaveSound(cue){
  if(!soundContext||!cue)return;
  let timeout;
  try{
    // Resume in the gesture and allow saving if audio cannot start.
    const ready=soundContext.state==='running'?Promise.resolve():soundContext.resume();
    const [buffer]=await Promise.race([
      Promise.all([loadSaveSound(cue),ready]),
      new Promise(resolve=>{timeout=setTimeout(()=>resolve([]),2500);}),
    ]);
    clearTimeout(timeout);
    if(!buffer)return;
    await new Promise(resolve=>{
      const player=soundContext.createBufferSource();
      player.buffer=buffer;
      player.connect(soundContext.destination);
      player.onended=()=>{
        player.disconnect();
        resolve();
      };
      player.start();
    });
  }catch{}finally{clearTimeout(timeout);}
}
function enqueue(job,instant){
  if(!instant&&manualSavePending)return writeChain;
  if(!instant)manualSavePending=true;
  const playback=playSaveSound(job.cue);
  const next=writeChain.then(async()=>{
    try{
      if(waitForSaveSound)await playback;
      return await writeJob(job,instant);
    }finally{
      if(!instant)manualSavePending=false;
    }
  });
  writeChain=next.catch(()=>{});
  return next;
}
function enqueueInstant(r,index){enqueue({...makeJob([r],index),cue:'chonpa'},true).catch(error=>announce(error.message));}
async function writeJob(job,instant){
  const done=[],failed=[],names=new Set(instant?[...usedNames]:[]);
  if(!instant){state.writing=true;refresh({skipLayer:true,skipRegions:true});}
  try{
    for(const item of job.regions){
      try{
        const name=await availableName(item.name,names,job.folder),blob=await encode(item.r,job);
        if(job.folder)await writeFolder(job.folder,name,blob);
        done.push({name,blob});names.add(fileKey(name));usedNames.add(fileKey(name));
        if(source()?.id===job.id){
          const r=state.regions.find(region=>region.id===item.r.id);
          if(r)r.saved=JSON.stringify({...r,saved:''})===JSON.stringify({...item.r,saved:''})?'書き出し済み':'変更あり';
        }
      }catch(error){failed.push({name:item.name,message:error.message});}
    }
    let summary=done.length+' 枚'+(job.folder?'を保存しました':'の書き出しが完了しました');
    if(done.length && !job.folder){
      if(instant||job.regions.length===1){
        summary=saveSingleImage(done[0],job.imageDestination);
      }else{
        const zip=await E.zip(done),file=remember(zip,archiveName(job.name),done.length+' 枚をZIPでダウンロード');
        for(const item of done.slice(0,30))remember(item.blob,item.name);
        directDownload(file);
      }
    }
    if(failed.length){
      state.failed={job:{...job,regions:job.regions.filter(x=>failed.some(f=>f.name===x.name))},instant};
      announce((done.length?summary+'。':'')+failed.length+' 枚失敗。'+failed[0].name+' · '+failed[0].message);
      $('retry-output').hidden=false;
    }else{
      state.failed=null;$('retry-output').hidden=true;
      if(done.length)announce(summary);
    }
    return done;
  }finally {
    if(!instant)state.writing=false;
    refresh({skipLayer:true});
  }
}
async function saveProject(){
  if(!source())return;
  try{
    const layers=await Promise.all(state.layers.map(async({image,...l})=>{
      if(l.url===DEMO)l.url=await readData(await (await fetch(DEMO)).blob());
      return l;
    }));
    const settings=Object.fromEntries(settingsIds.map(key=>[key,$(key).type==='checkbox'?$(key).checked:$(key).value]));
    const doc={type:'gurachompa',version:1,name:state.name,w:state.w,h:state.h,regions:copyRegions(state.regions),layers,settings,detectionLayer:state.detectionLayer};
    const obj=remember(new Blob([JSON.stringify(doc)],{type:'application/json'}),(cleanName(fileBase(state.name))||'グラチョンパ')+'.grachonpa');
    directDownload(obj);announce('編集プロジェクトを書き出しました');
  }catch(error){announce(error.message);}
}
function validateProject(doc){
  if(doc.type!=='gurachompa'||doc.version!==1||typeof doc.name!=='string'||!Array.isArray(doc.layers)||!Array.isArray(doc.regions)||doc.layers.length>100||doc.regions.length>600)throw new Error('グラチョンパのプロジェクトを選んでください');
  if(doc.layers.filter(l=>l.source&&l.kind==='image').length!==1)throw new Error('元画像が含まれていません');
  if(doc.layers.some(l=>!['image','solid','gradient'].includes(l.kind)||!Number.isInteger(l.id)||typeof l.name!=='string'))throw new Error('レイヤー情報を読み込めません');
  if(doc.regions.some(r=>!Number.isInteger(r.id)||![r.x,r.y,r.w,r.h].every(Number.isFinite)||r.w<=0||r.h<=0||typeof r.name!=='string'))throw new Error('領域情報を読み込めません');
}
const embedded=url=>typeof url==='string'&&/^data:image\/(png|jpeg|gif|webp|avif|heic|heif|bmp|tiff|svg\+xml|x-icon)[;,]/i.test(url);
async function loadProject(file){
  if(!file)return;
  try{
    const doc=JSON.parse(await file.text());validateProject(doc);
    const layers=await Promise.all(doc.layers.map(async l=>{
      const layer=Object.assign(newLayer(l.kind),l);
      if(l.kind==='image'){
        if(!embedded(l.url))throw new Error('埋め込み画像がありません');
        layer.image=await decode(l.url);imageSize(layer.image);
      }
      return layer;
    }));
    const input=layers.find(l=>l.source);
    const regions=doc.regions.map(r=>({...r,overrides:r.overrides||{}}));
    for(const r of regions)for(const ov of Object.values(r.overrides))if(ov.imageUrl){
      if(!embedded(ov.imageUrl))throw new Error('差し替え画像がありません');
      if(!E.images.has(ov.imageUrl)){const image=await decode(ov.imageUrl);imageSize(image);E.images.set(ov.imageUrl,image);}
    }
    id=Math.max(id,...layers.map(l=>l.id),...regions.map(r=>r.id));
    Object.assign(state,{name:doc.name,w:input.image.width,h:input.image.height,layers,regions,
      zoom:1,active:regions[0]?.id,layer:input.id,detectionLayer:doc.detectionLayer??input.id,instantIndex:null,past:[],future:[]});
    for(const key of settingsIds)if(doc.settings?.[key]!==undefined){
      if($(key).type==='checkbox')$(key).checked=Boolean(doc.settings[key]);
      else $(key).value=doc.settings[key];
    }
    if(!['PNG','JPEG','GIF'].includes($('format').value))$('format').value='PNG';
    changeMode('select');tab('regions');viewport.scrollTo(0,0);refresh();announce('編集プロジェクトを開きました');
  }catch(error){announce('プロジェクトを開けません。'+error.message);}
}

function action(id,callback){$(id).addEventListener('click',callback);}
function fileInput(key,fn){$(key).addEventListener('change',e=>{const file=e.target.files[0];e.target.value='';fn(file);});}
action('open-image',()=>$('image-input').click());action('load-project',()=>$('project-input').click());
action('save-project',saveProject);action('load-demo',loadDemo);
action('detect',()=>runDetection());action('undo',()=>history('undo'));action('redo',()=>history('redo'));
action('poly-done',()=>{
  if(!$('instant').checked)playUiSound();
  completePolygon();
});
action('zoom-in',()=>fitView(state.zoom*1.35));action('zoom-out',()=>fitView(state.zoom/1.35));action('zoom-fit',()=>fitView(1));
action('add-image',()=>$('layer-input').click());action('add-solid',()=>insertLayer(newLayer('solid',{scope:'region'})));
action('add-gradient',()=>insertLayer(newLayer('gradient',{scope:'region'})));
action('export-all',()=>{const picked=state.regions.filter(r=>r.included);if(picked.length)enqueue({...makeJob(picked),cue:'matomete'},false).catch(e=>announce(e.message));});
action('export-selected',()=>{if(active())enqueue({...makeJob([active()]),cue:'chonpa'},false).catch(e=>announce(e.message));});
action('recent-output',()=>{
  if(state.downloads.length)openDownloads([...state.downloads].reverse(),'画像やプロジェクトをもう一度ダウンロードできます。');
  else announce('このセッションにダウンロードできるファイルはありません');
});
action('retry-output',()=>{if(state.failed)enqueue(state.failed.job,state.failed.instant).catch(e=>announce(e.message));});
action('save-folder',async()=>{
  try{state.folder=await window.showDirectoryPicker({mode:'readwrite'});$('save-folder').textContent='保存先 '+state.folder.name;announce('保存先を設定しました');}
  catch(e){if(e.name==='AbortError')playUiSound('cancel');else announce('フォルダを選べません。ブラウザのダウンロードを使用します。');}
});
action('clear-folder',()=>{state.folder=null;$('save-folder').textContent='保存先フォルダを選ぶ';announce('ブラウザのダウンロードに切り替えました');});
action('close-image-save',()=>$('image-save').hidden=true);
try{
  const saved=localStorage.getItem('image-destination');
  if(['standard','download','photos'].includes(saved))$('image-destination').value=saved;
}catch{}
$('image-destination').addEventListener('change',()=>{
  try{localStorage.setItem('image-destination',$('image-destination').value);}catch{}
});
$('save-folder').hidden=!hasFolder;$('clear-folder').hidden=!hasFolder;
document.addEventListener('click',event=>{
  const control=event.target.closest('button, summary, #export-links a, #image-save-actions a');
  if(!control||control.matches(':disabled, [data-sound="handled"]'))return;
  playUiSound(control.dataset.sound==='cancel'?'cancel':'button');
},true);
document.addEventListener('change',event=>{
  if(event.target.matches('select, input[type=checkbox], input[type=color]'))playUiSound();
},true);
document.addEventListener('cancel',event=>{
  if(event.target.matches('dialog, input[type=file]'))playUiSound('cancel');
},true);
q('.project-menu button').forEach(b=>b.addEventListener('click',()=>document.querySelector('.project-menu').open=false));
q('[data-tab]').forEach(b=>b.addEventListener('click',()=>tab(b.dataset.tab)));
q('[data-mode]').forEach(b=>b.addEventListener('click',()=>changeMode(b.dataset.mode)));
for(const key of settingsIds){
  const update=()=>{if(key==='start-no'||key==='name-rule')state.instantIndex=null;markChanged();refresh({skipLayer:true});};
  $(key).addEventListener('change',update);
}
$('preview-bg').addEventListener('change',()=>refresh({skipLayer:true}));
$('instant').addEventListener('change',e=>{
  if(e.target.checked){state.instantIndex=null;announce('四角形などで囲むと自動保存します');if(['select','line'].includes(state.mode))changeMode('rect');}
});
fileInput('image-input',importOriginal);fileInput('layer-input',importLayer);fileInput('override-input',importOverride);fileInput('project-input',loadProject);
overlay.addEventListener('pointerdown',begin);overlay.addEventListener('pointermove',move);
overlay.addEventListener('pointerup',end);overlay.addEventListener('pointercancel',e=>end(e,true));
viewport.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.metaKey){e.preventDefault();fitView(state.zoom*Math.exp(-e.deltaY*.012),{x:e.clientX,y:e.clientY});}
},{passive:false});
for(const type of ['dragenter','dragover'])viewport.addEventListener(type,e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();viewport.classList.add('drag-over');}});
viewport.addEventListener('dragleave',e=>{if(!viewport.contains(e.relatedTarget))viewport.classList.remove('drag-over');});
viewport.addEventListener('drop',e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();viewport.classList.remove('drag-over');const file=e.dataTransfer.files[0];if(file.name.endsWith('.grachonpa'))loadProject(file);else importOriginal(file);});
window.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});
window.addEventListener('drop',e=>{if(e.dataTransfer.files.length)e.preventDefault();});
window.addEventListener('keydown',e=>{
  if($('startup-screen')||e.target.closest?.('input,select,textarea,button,summary,[contenteditable]')||$('export-dialog').open)return;
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){
    e.preventDefault();
    if((e.shiftKey?state.future:state.past).length)playUiSound(e.shiftKey?'button':'cancel');
    history(e.shiftKey?'redo':'undo');
  }
  else if(e.key==='Delete'||e.key==='Backspace'){if(active()){e.preventDefault();playUiSound('cancel');removeRegion();}}
  else if(e.key==='Escape'){
    if(state.draft||state.poly.length)playUiSound('cancel');
    state.draft=null;state.poly=[];$('poly-done').hidden=true;drawOverlay();
  }
  else if(e.key==='Enter'&&state.mode==='polygon'&&state.poly.length>=3){
    if(!$('instant').checked)playUiSound();
    completePolygon();
  }
  else if(e.key==='F2'&&active()){e.preventDefault();renameRegion(state.active);}
  else if(e.key.startsWith('Arrow')&&e.target===overlay&&active()&&state.mode==='select'){
    e.preventDefault();const r=active(),d=e.shiftKey?10:1;
    const dx=e.key==='ArrowLeft'?-d:e.key==='ArrowRight'?d:0,dy=e.key==='ArrowUp'?-d:e.key==='ArrowDown'?d:0;
    record();Object.assign(r,transformShape(r,{x:clamp(r.x+dx,0,state.w-r.w),y:clamp(r.y+dy,0,state.h-r.h),w:r.w,h:r.h}));markChanged([r]);refresh({skipLayer:true});
  }
});
function showStartup(){
  const screen=$('startup-screen'), logo=$('startup-logo');
  function revealEditor(){
    screen.remove();
    document.body.classList.remove('is-starting');
    for(const element of document.querySelectorAll('.header, .workspace'))element.inert=false;
  }
  function startCountdown(){
    requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(revealEditor,4000)));
  }
  if(logo.complete){
    if(logo.naturalWidth)startCountdown();
    else revealEditor();
  }else{
    logo.addEventListener('load',startCountdown,{once:true});
    logo.addEventListener('error',revealEditor,{once:true});
  }
}
showStartup();
preloadSaveSounds();
new ResizeObserver(renderStage).observe(viewport);
refresh();loadDemo();
