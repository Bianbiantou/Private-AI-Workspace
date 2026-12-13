import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {leaf,tilt,frame,duration,launch,paintSky,createFold,hero,band,personal} from '../public/fold.js';

const source = name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8');
test('三个页面共用同一套本地视觉资源，静态图标和动画图形一致',()=>{
  const svg=source('mark.svg');
  assert.ok(svg.includes(leaf));
  assert.ok(svg.includes('rotate('+Math.round(tilt*180/Math.PI)+')'));
  assert.equal((svg.match(/<use /g)||[]).length,4);
  assert.ok(source('paw-worker.js').includes(leaf));
  for (const page of ['index','private','access']) {
    const {window}=new JSDOM(source(page+'.html'));
    const doc=window.document;
    assert.ok(doc.querySelector('button[data-appearance]'));
    assert.ok(doc.querySelector('.brand[data-replay] img[data-landing]'));
    for(const path of ['appearance.js','identity.js','design.css','mark.svg','fold.js']) {
      assert.ok(doc.querySelector('[src="/'+path+'"], [href="/'+path+'"]'),path);
    }
    assert.equal(doc.querySelectorAll('script:not([src]),style,[style]').length,0);
    window.close();
  }
});

function preferences(t,{quiet=false,url='/',navigation='navigate',blocked=false,off=false}={}) {
  const {window}=new JSDOM(source('access.html'),{
    url:'http://127.0.0.1:4312'+url,runScripts:'outside-only',pretendToBeVisual:true
  });
  t.after(()=>window.close());
  const document=window.document, root=document.documentElement;
  const store=window.localStorage;
  if (off) store.setItem('paw.launch','off');
  if (blocked) Object.defineProperty(window,'localStorage',{get(){throw new Error('storage unavailable');}});
  window.matchMedia=query=>({matches:query.includes('motion')?quiet:false});
  window.performance.getEntriesByType=()=>[{type:navigation}];
  window.Path2D=class {};
  window.eval(source('appearance.js'));
  return {root,document,store,window};
}

test('减少动态效果、用户关闭、刷新和登录跳转都不重播，不保存认证数据',t=>{
  for (const options of [{quiet:true},{off:true},{navigation:'reload'},{navigation:'back_forward'},{url:'/?enter'}]) {
    const {root,store,window}=preferences(t,options);
    assert.equal(root.dataset.launch,undefined);
    assert.equal(window.location.search,'');
    assert.deepEqual(Object.keys(store),options.off?['paw.launch']:[]);
    assert.equal(window.sessionStorage.length,0);
  }
});

test('仅用户设置外观后持久化，存储被禁用时仍可切换',async t=>{
  for(const blocked of [true,false]){
    const {root,document,store}=preferences(t,{blocked});
    assert.equal(root.dataset.launch,'pending');
    assert.equal(store.length,0);
    root.setAttribute('data-fold','');
    await new Promise(resolve=>document.addEventListener('DOMContentLoaded',resolve,{once:true}));
    const dialog=document.querySelector('.appearance');
    dialog.querySelector('[value=dark]').click();
    assert.equal(root.dataset.theme,'dark');
    dialog.querySelector('[value=green]').click();
    assert.equal(root.dataset.accent,'green');
    assert.equal(store.getItem('paw.accent'),blocked?null:'green');
    dialog.querySelector('[value=default]').click();
    assert.equal(root.dataset.accent,'default');
    dialog.querySelector('[role=switch]').click();
    assert.equal(store.getItem('paw.launch'),blocked?null:'off');
    assert.equal(store.getItem('paw.appearance'),blocked?null:'dark');
    assert.equal(dialog.querySelector('.pref-warning').hidden,!blocked);
    dialog.querySelector('[value=system]').click();
    dialog.querySelector('[role=switch]').click();
    assert.equal(store.length,0);
  }
});

test('不同视口的折页从外侧合拢，背景和标题让位，最后一帧落到品牌位置',()=>{
  const target={x:42,y:28,size:32,color:'#fff'};
  for (const [w,h] of [[320,568],[390,844],[844,390],[1440,900],[3840,2160]]) {
    const first=frame(w,h,0,target);
    const locked=frame(w,h,1.6,target);
    const last=frame(w,h,duration,target);
    assert.ok(first.spread>100);
    assert.equal(locked.spread,0);
    assert.equal(locked.title,1);
    assert.equal(locked.cx,w/2);
    assert.ok(locked.cy-locked.diameter/2>0);
    assert.ok(locked.cy+locked.diameter*.57+83*Math.max(.76,locked.s)<h);
    assert.equal(last.backdrop,0);
    assert.equal(last.title,0);
    assert.equal(last.ink,1);
    assert.ok(Math.hypot(last.cx-target.x,last.cy-target.y)<.001);
    assert.ok(Math.abs(last.diameter-target.size)<.001);
    assert.equal(frame(w,h,duration,{...target,lit:true}).ink,0);
  }
});

test('各个动画阶段可独立绘制，画布保存恢复平衡，所有坐标有限',()=>{
  const context = () => {
    let depth=0;
    const ctx = new Proxy({
      save(){depth++;},restore(){assert.ok(depth>0);depth--;},
      get depth(){return depth;},globalAlpha:1
    },{get:(self,key)=>key in self ? self[key] : (...args)=>{
      for(const v of args)if(typeof v==='number')assert.ok(Number.isFinite(v),key);
      if(key==='createLinearGradient'||key==='createRadialGradient')return {addColorStop(){}};
    }});
    return ctx;
  };
  const make=()=>({getContext:context});
  const paint=createFold(make,class {});
  const ctx=context();
  for(const [w,h] of [[375,810],[1150,140],[1420,870]]) {
    paintSky(ctx,w,h,w/2,h/2,200);
    for(const fn of [hero,personal,band])fn(ctx,w,h,paint);
    for(const time of [0,.18,.48,.73,.91,1.06,1.31,1.65,2.1,2.37,2.57,duration]){
      launch(ctx,w,h,time,{x:36,y:34,size:35,color:'#fff'},paint,make(),.5);
      assert.equal(ctx.depth,0);
    }
  }
});

test('图形模块迟到时 800 毫秒内放行，不阻挡输入或留下空白屏幕',async t=>{
  const {root,document,window}=preferences(t,{});
  assert.equal(root.dataset.launch,'pending');
  await new Promise(resolve=>window.setTimeout(resolve,850));
  assert.equal(root.dataset.launch,undefined);
  assert.equal(document.querySelector('.curtain'),null);
  assert.equal(document.getElementById('username').disabled,false);
});

test('启动动画可按键跳过、重播、隐藏时销毁，减少动态效果阻止重播',async t=>{
  const {window}=new JSDOM(source('private.html'),{url:'http://localhost:4311/',pretendToBeVisual:true});
  const doc=window.document;
  const media={matches:false};
  window.matchMedia=()=>media;
  let raf=0,hidden=false,callback;
  Object.defineProperty(doc,'hidden',{get(){return hidden;}});
  const props={
    window,document:doc,devicePixelRatio:1,matchMedia:window.matchMedia,
    getComputedStyle:window.getComputedStyle.bind(window),AbortController:window.AbortController,
    Path2D:class {},requestAnimationFrame:fn=>{callback=fn;return ++raf;},
    cancelAnimationFrame:()=>{callback=null;}
  };
  const restore=new Map(Object.keys(props).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  t.after(()=>{
    window.close();
    for(const [key,descriptor] of restore) {
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  Object.assign(globalThis,props);
  const grad=()=>({addColorStop(){}});
  window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({
    createLinearGradient:grad,createRadialGradient:grad,globalAlpha:1
  },{get:(ctx,key)=>ctx[key]??(()=>{})});
  Object.defineProperty(window.HTMLElement.prototype,'clientWidth',{get(){return 390;}});
  Object.defineProperty(window.HTMLElement.prototype,'clientHeight',{get(){return 844;}});
  doc.documentElement.dataset.launch='pending';
  await import('../public/identity.js');
  const play=()=>doc.dispatchEvent(new window.Event('paw-replay'));
  const layer=()=>doc.querySelector('.curtain');
  assert.ok(layer());
  play();
  assert.equal(doc.querySelectorAll('.curtain').length,1);
  doc.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape'}));
  assert.equal(layer(),null);
  assert.equal(callback,null);
  play();
  layer().querySelector('button').click();
  assert.equal(layer(),null);
  play();
  callback(performance.now()+2100);
  assert.equal(doc.documentElement.dataset.launch,'arrive');
  callback(performance.now()+3100);
  assert.equal(layer(),null);
  assert.equal(callback,null);
  play();
  hidden=true;
  doc.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(layer(),null);
  play();
  assert.equal(layer(),null);
  hidden=false;
  media.matches=true;
  play();
  assert.equal(layer(),null);
  assert.equal(doc.documentElement.dataset.launch,undefined);
});
