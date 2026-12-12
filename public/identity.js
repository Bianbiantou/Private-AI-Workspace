import {band, createFold, duration, frame, hero, launch, paintSky, personal} from './fold.js';

const root = document.documentElement;
const quiet = matchMedia('(prefers-reduced-motion: reduce)');
const makeCanvas = (width,height) => Object.assign(document.createElement('canvas'),{width,height});
let draw, stop = null;

function sizeCanvas(canvas,w,h,budget) {
  const scale = Math.min(devicePixelRatio || 1,2.5,Math.sqrt(budget/(w*h)));
  canvas.width = Math.ceil(w*scale);
  canvas.height = Math.ceil(h*scale);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
  return ctx;
}
function destination(w,h) {
  for (const node of document.querySelectorAll('[data-landing]')) {
    const r = node.getBoundingClientRect();
    if (r.width && r.left>=0 && r.top>=0 && r.right<=w && r.bottom<=h) {
      return {x:r.left+r.width/2,y:r.top+r.height/2,size:r.width,color:getComputedStyle(node).color,lit:!!node.closest('.emblem')};
    }
  }
  return {x:w/2,y:h/2,size:1,color:'#9890ff'};
}
function play() {
  if (stop || quiet.matches || document.hidden || document.querySelector('dialog[open]')) return;
  const layer = document.createElement('div');
  layer.className = 'curtain';
  layer.innerHTML = '<canvas aria-hidden="true"></canvas><button type="button">跳过<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M2 8h10m-4-4 4 4-4 4m6-9v10"/></svg></button>';
  const canvas = layer.querySelector('canvas');
  let raf, timer, start, w,h,ctx,sky,target,quality=1,last=0;
  const events = new AbortController();
  const options = {signal:events.signal};
  const finish = stop = () => {
    events.abort();
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    layer.remove();
    delete root.dataset.launch;
    stop = null;
  };
  function resize() {
    w = layer.clientWidth;
    h = layer.clientHeight;
    if (!w || !h) return finish();
    target = destination(w,h);
    ctx = sizeCanvas(canvas,w,h,2400000);
    sky = makeCanvas(1,1);
    const scene = sizeCanvas(sky,w,h,1540000);
    const pose = frame(w,h,0,target);
    paintSky(scene,w,h,pose.x,pose.y,pose.size*1.62);
  }
  function tick(now) {
    if (!stop) return;
    start ??= now;
    const t = (now-start)/1000;
    if (t>=duration || document.hidden || quiet.matches || !layer.isConnected) return finish();
    if (t>.14 && now-last>42) quality = .52;
    last = now;
    try {
      launch(ctx,w,h,t,target,draw,sky,quality);
      if (t>=2.04 && root.dataset.launch!=='arrive') root.dataset.launch = 'arrive';
      raf = requestAnimationFrame(tick);
    } catch { finish(); }
  }
  try {
    document.body.append(layer);
    resize();
    if (!stop) return;
    layer.addEventListener('click',finish,options);
    document.addEventListener('keydown',event => {
      if (event.key==='Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      finish();
    },{...options,capture:true});
    document.addEventListener('focusin',e => { if (!layer.contains(e.target)) finish(); },options);
    document.addEventListener('visibilitychange',finish,options);
    window.addEventListener('pagehide',finish,options);
    window.addEventListener('wheel',finish,{...options,passive:true});
    window.addEventListener('resize',resize,options);
    root.dataset.launch = 'play';
    timer = setTimeout(finish,3500);
    tick(performance.now());
  } catch { finish(); }
}

// The hero is idle at rest. Resize, hover or a form transition can wake it for
// one short motion. Do not spend GPU time when the tab is in the background.
function artwork(canvas) {
  let ctx,w,h,raf,phase=0;
  const painter = canvas.hasAttribute('data-band') ? band : canvas.hasAttribute('data-personal') ? personal : hero;
  function resize() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height || (width===w && height===h)) return;
    w=width;
    h=height;
    ctx = sizeCanvas(canvas,w,h,1900000);
    painter(ctx,w,h,draw,phase);
    canvas.classList.add('painted');
  }
  function pulse() {
    if (!ctx || raf || quiet.matches || stop || document.hidden) return;
    const since = performance.now(), from = phase;
    let last = 0;
    function step(now) {
      const t = Math.min(1,(now-since)/1250);
      if (document.hidden || quiet.matches || stop || !canvas.isConnected) { raf=null; return; }
      if (now-last>40 || t===1) {
        last=now;
        phase=from+.95*(1-Math.pow(1-t,3));
        painter(ctx,w,h,draw,phase);
      }
      raf = t<1 ? requestAnimationFrame(step) : null;
    }
    raf = requestAnimationFrame(step);
  }
  resize();
  if (typeof ResizeObserver==='function') new ResizeObserver(resize).observe(canvas);
  else window.addEventListener('resize',resize);
  if (canvas.hasAttribute('data-band')) return;
  (canvas.closest('.welcome-design') || canvas).addEventListener('pointerenter',pulse);
  document.addEventListener('paw-step',pulse);
}

try {
  draw = createFold(makeCanvas,Path2D,devicePixelRatio>1.5 ? 4 : 3);
  root.setAttribute('data-fold','');
  document.addEventListener('paw-replay',play);
  if (root.dataset.launch==='pending') play();
  const canvas = document.querySelector('[data-fold-art],[data-band],[data-personal]');
  if (canvas) artwork(canvas);
} catch { /* Navigation, authentication and the static mark work without Canvas 2D. */ }
finally { if (root.dataset.launch==='pending') delete root.dataset.launch; }
