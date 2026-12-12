// The PAW fold. Each quarter is a bent leaf, with a second curve cut through it.
// All distances below are in CSS pixels, except the leaf's own 204 unit viewBox.
export const leaf = 'M-11 -11 Q-36 -27 -43 -62 C-72 -110 39 -127 90 -21 C51 -52 11 -58 -11 -11Z M-15 -41 C3 -57 24 -64 46 -58 C11 -91 -53 -95 -15 -41Z';
export const tilt = -19 * Math.PI / 180;
const turn = Math.PI * 2;
const clamp = x => Math.min(1, Math.max(0,x));
const mix = (a,b,t) => a + (b-a)*t;
export function ease(a,b,t) {
  const x = clamp((t-a)/(b-a));
  return x*x*(3-2*x);
}
function ramp(gradient, stops) {
  for (const [at,color] of stops) gradient.addColorStop(at,color);
  return gradient;
}

// A stack of edge-lit sheets gives the mark its depth. Draw these once into a
// small offscreen canvas, then choreograph the four leaves independently.
function paintLeaf(ctx, path, bevel, side) {
  const cool = side % 2 === 0;
  const rim = ramp(ctx.createLinearGradient(-46,-90,78,-18),[
    [0,'#a699fd'],[.1,'#f9faff'],[.21,'#9390ef'],[.39,'#332b6c'],
    [.48,'#a691fa'],[.57,'#fffafa'],[.75,cool?'#85dcff':'#ffcb9f'],[1,'#6859ef']
  ]);
  for (let i=32; i>=1; i--) {
    const z = i/32;
    ctx.save();
    ctx.rotate(-z*.1);
    ctx.translate(-1*z,5*z);
    ctx.scale(1-.07*z,1-.07*z);
    ctx.fillStyle = '#15132c';
    if (i === 32) ctx.fill(bevel,'evenodd');
    ctx.globalAlpha = .36 + .57*Math.pow(1-z,2);
    ctx.strokeStyle = i%3 === 0 ? rim : '#211c4b';
    ctx.lineWidth = .54;
    ctx.stroke(bevel);
    ctx.restore();
  }
  const face = ramp(ctx.createLinearGradient(-37,-93,37,-16),[
    [0,'#6567b0'],[.10,'#c3caff'],[.19,'#f7fbff'],[.28,cool?'#b4e7ff':'#ffdecb'],
    [.4,cool?'#799bf2':'#b598ff'],[.61,'#5751be'],[.775,'#211e5b'],[1,'#a497ff']
  ]);
  ctx.fillStyle = face;
  ctx.fill(path,'evenodd');
  ctx.save();
  ctx.clip(path,'evenodd');
  ctx.globalCompositeOperation = 'screen';
  ctx.fillStyle = ramp(ctx.createLinearGradient(-49,-47,81,-83),[
    [0,'#e2faff'],[.12,'#6e61bd'],[.35,'#010121'],[.62,'#00001a'],
    [.84,cool?'#afa7f2':'#e6aed2'],[.98,'#fcf1ff'],[1,'#9090ff']
  ]);
  ctx.fillRect(-65,-110,165,114);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = ramp(ctx.createLinearGradient(-47,-63,-13,-36),[
    [0,'#ffffff00'],[.44,'#30168233'],[.88,'#271567aa'],[1,'#200e5a00']
  ]);
  ctx.beginPath();
  ctx.moveTo(-47,-79);
  ctx.quadraticCurveTo(-45,-64,-15,-41);
  ctx.lineTo(0,0);
  ctx.lineTo(-80,-45);
  ctx.fill();
  for (let i=1; i<20; i++) {
    ctx.save();
    ctx.translate(0,i*.53);
    ctx.scale(1-i*.0025,1);
    ctx.strokeStyle = i%4===0 ? '#ffffff5a' : '#ffffff25';
    ctx.lineWidth = .28;
    ctx.stroke(path);
    ctx.restore();
  }
  ctx.restore();
  ctx.strokeStyle = rim;
  ctx.lineWidth = .92;
  ctx.stroke(path);
}

// Radiating light with no shadowBlur or full-screen canvas filters.
function light(ctx,x,y,r,rgb,strength,aspect=1) {
  ctx.save();
  ctx.translate(x,y);
  ctx.scale(1,aspect);
  const g = ctx.createRadialGradient(0,0,0,0,0,r);
  for (const [stop,alpha] of [[0,1],[.19,.65],[.49,.25],[1,0]]) {
    g.addColorStop(stop,'rgba('+rgb+','+(alpha*strength)+')');
  }
  ctx.fillStyle = g;
  ctx.fillRect(-r,-r,r*2,r*2);
  ctx.restore();
}

export function paintSky(ctx,w,h,x,y,d) {
  ctx.fillStyle = '#090911';
  ctx.fillRect(0,0,w,h);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  light(ctx,x,y,d*1.45,'64,49,136',.32,1.18);
  light(ctx,x+d*.41,y-d*.38,d*.86,'49,72,147',.31);
  light(ctx,x-d*.23,y+d*.3,d*.98,'83,57,183',.33);
  light(ctx,x-d*.38,y-d*.25,d*.9,'151,72,99',.14);
  // A fixed seed means the dust remains stationary while the leaves rotate.
  let seed = 1783;
  function random() {
    seed = seed*16807 % 2147483647;
    return seed/2147483647;
  }
  const count = Math.min(1400,Math.round(w*h/630));
  ctx.fillStyle = '#e7e3ff';
  for (let i=0; i<count; i++) {
    const s = .42+Math.pow(random(),5)*1.27;
    ctx.globalAlpha = .12+.5*random();
    ctx.fillRect(random()*w,random()*h,s,s);
  }
  ctx.restore();
}

// Two continuous families of Bézier curves travel behind the aperture. Their
// control points, not a raster image, change with the opening of each fold.
export function paintSilk(ctx,w,h,x,y,d,phase=0,openness=1,quality=1,alpha=1) {
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(-.28 + .08*Math.sin(phase));
  ctx.globalCompositeOperation = 'lighter';
  const span = Math.max(w*.79,h*.64,d*1.42);
  const steps = Math.round(58 * quality);
  for (let j=0; j<2; j++) {
    if (j) ctx.rotate(Math.PI);
    const edge = j ? '208,154,253' : '111,196,255';
    const stream = ramp(ctx.createLinearGradient(-span,0,.2*d,0),[
      [0, 'rgba(90,85,190,0)'],[.34,'rgba(109,96,245,.67)'],[.59,'rgba('+edge+',.95)'],
      [.76,'rgba(157,146,255,.7)'],[.97,'rgba(114,100,238,.04)'],[1,'rgba(91,75,214,0)']
    ]);
    ctx.strokeStyle = stream;
    for (let i=0; i<=steps; i++) {
      const u = i/steps, v = (u-.5);
      const wave = Math.cos(u*2.82+phase+j*.84);
      ctx.beginPath();
      ctx.moveTo(-span, d*(-.37+v*2.19+.35*wave));
      ctx.bezierCurveTo(
        -.68*span,d*(-.28+u*1.52+wave*.43),
        -d*(.57+.18*wave),d*(.92-u*1.39+.31*Math.sin(phase+j)),
        d*.03,d*(.1-u*.2)*openness
      );
      ctx.lineWidth = i===0 || i===steps ? 1.1 : .64;
      ctx.globalAlpha = (i===0 || i===steps ? .42 : .13+.2*u*u) * (.7 + .3*openness) * alpha;
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function paintOrbit(ctx, x,y,d,phase,brightness=1) {
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(phase*.25-.45);
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha *= brightness;
  for (let i=0; i<3; i++) {
    const r = (.65+i*.123)*d;
    ctx.beginPath();
    ctx.arc(0,0,r,0,turn);
    ctx.strokeStyle = ['#b3a9ff35','#b4baff20','#6974cb24'][i];
    ctx.lineWidth = .65;
    ctx.setLineDash(i===1 ? [1.5,5] : []);
    ctx.stroke();
    const a = [2.41,-.49,4.29][i]+phase*(i===1?-.57:.45);
    const dx = Math.cos(a)*r, dy = Math.sin(a)*r;
    light(ctx,dx,dy,17,'119,112,255',.7);
    light(ctx,dx,dy,6,'255,215,250',.7);
    ctx.beginPath();
    ctx.arc(dx,dy,i===1 ? 1.33 : 2,0,turn);
    ctx.fillStyle = '#f9f7ff';
    ctx.fill();
  }
  ctx.restore();
}

// The sprite origin is (-64,-112) in the same coordinate system as mark.svg.
export function createFold(makeCanvas, Path, scale=3) {
  const blade = new Path(leaf);
  const bevel = new Path('M-11 -11 Q-36 -27 -43 -62 C-72 -110 31 -124 76 -36 C49 -53 11 -58 -11 -11Z M-15 -41 C3 -57 24 -64 46 -58 C11 -91 -53 -95 -15 -41Z');
  const sprites = [0,1].map(side => {
    const canvas = makeCanvas(168*scale,144*scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale,scale);
    ctx.translate(64,112);
    paintLeaf(ctx,blade,bevel,side);
    return canvas;
  });
  return function draw(ctx,x,y,size,{angle=0,spread=0,spin=0,glint=0,ink=0,color='#fff'}={}) {
    ctx.save();
    ctx.translate(x,y);
    ctx.rotate(tilt+angle);
    ctx.scale(size/204,size/204);
    // Split the first leaf at its crown to weave the last tip under it.
    for (let i=0;i<=4;i++) {
      ctx.save();
      ctx.rotate(i*turn/4);
      ctx.translate(0,-spread);
      ctx.rotate(spin);
      if (i===0 || i===4) {
        ctx.beginPath();
        ctx.rect(i===0?-8:-80,-130,i===0?139:72.16,180);
        ctx.clip();
      }
      if (ink<1) ctx.drawImage(sprites[i%2],-64,-112,168,144);
      if (ink>0) {
        ctx.save();
        ctx.globalAlpha *= ink;
        ctx.fillStyle = color;
        ctx.fill(blade,'evenodd');
        ctx.restore();
      }
      if (glint>0) {
        ctx.globalCompositeOperation = 'lighter';
        light(ctx,4,-87,41,'122,168,255',glint*.52,.52);
        light(ctx,5,-91,21,'250,234,255',glint*.57,.2);
      }
      ctx.restore();
    }
    ctx.restore();
  };
}

export function hero(ctx,w,h,draw,phase=0) {
  const small = w>h*1.55;
  const x=w*(small ? .76 : .5), y=h*(small ? .5 : .46);
  const d=Math.min(w*(small ? .32 : .56),h*(small ? .81 : .49));
  paintSky(ctx,w,h,x,y,d);
  paintSilk(ctx,w,h,x,y,d,phase+.6);
  paintOrbit(ctx,x,y,d,phase);
  draw(ctx,x,y,d,{angle:.03*Math.sin(phase),glint:.72});
}

// Seconds from first paint, independent of the monitor refresh rate.
export const duration = 2.78;
export function frame(w,h,time,target) {
  const s = Math.min(1,w/530,h/620);
  const size = Math.min(248,Math.max(82,Math.min(w*.425,h*.314)));
  const join = 1 - Math.pow(1 - ease(-.16,1.23,time),1.72);
  const flight = ease(2.04,duration,time);
  const settle = ease(.73,1.42,time);
  const flare = Math.exp(-Math.pow((time-1.07)/.21,2));
  const x = w/2, y = h/2-Math.max(36,55*s);
  return {
    x, y, s, size, flight, flare, join,
    color:target.color,
    cx:mix(x,target.x,flight),
    cy:mix(y+(1-settle)*s*38,target.y,flight) - Math.sin(Math.PI*flight)*Math.min(h*.07,58),
    diameter:mix(size*(1.46-.46*join+.036*flare),target.size,flight),
    spread:(1-join)*(Math.max(w,h)/size*65+48),
    angle:-1.95*Math.pow(1-join,.7)+.042*flare + turn/4*flight,
    spin:-1.6*(1-join),
    glint:.55+.45*flare,
    ink:target.lit ? 0 : ease(2.3,2.75,time),
    title:ease(.95,1.43,time)*(1-ease(1.94,2.35,time)),
    backdrop:1-ease(2.11,2.65,time)
  };
}

function trails(ctx,x,y,d,t,join,quality) {
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(-1.05*(1-join)+t*.23);
  const width=d*.5, n=Math.round(25*quality);
  const reach = d*(1.95-join*1.26);
  ctx.globalCompositeOperation = 'lighter';
  for (let k=0;k<4;k++) {
    ctx.rotate(turn/4);
    const gradient = ramp(ctx.createLinearGradient(-reach,0,d*.16,0),[
      [0,'#747de900'],[.54,'#7b7df456'],[.92, k%2 ? '#ffc3ee' : '#aee4ff'],[1,'#dccfff00']
    ]);
    ctx.strokeStyle = gradient;
    for (let i=0;i<n;i++) {
      const u=i/n;
      ctx.beginPath();
      ctx.moveTo(-reach,reach*(.54-u*.72));
      ctx.bezierCurveTo(-reach*.87,-reach*(.4+.19*u),-d*.55,-width*(2.5-1.55*join+.57*u), d*.17,-width*(1.53-.86*join+.32*u));
      ctx.lineWidth = i%8===0 ? 1.25 : .56;
      ctx.globalAlpha = (1-ease(.55,1.22,t))*(.14+.55*u);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Evaluate each bright edge at earlier points on the same trajectory. The
// streaks stay attached to the four leaves even as the viewport changes.
function streamers(ctx,w,h,t,target,quality) {
  const strength = ease(-.1,.26,t)*(1-ease(.75,1.19,t));
  if (!strength) return;
  const samples = Math.round(14*quality);
  const positions = Array.from({length:samples+1},(_,i)=>frame(w,h,t-.46*i/samples,target));
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap='round';
  for (let quadrant=0;quadrant<4;quadrant++) {
    for (let strand=0;strand<7;strand++) {
      const u=.08+.77*strand/6, v=1-u;
      const edge=(a,b,c,d)=>a*v**3+3*b*u*v*v+3*c*u*u*v+d*u**3;
      const bx=edge(-43,-72,39,90), by=edge(-62,-110,-127,-21);
      const points=positions.map(p=>{
        const a=p.angle+tilt+quadrant*turn/4;
        const offset=a+p.spin;
        const r=p.diameter/204;
        return [p.cx+r*(p.spread*Math.sin(a)+bx*Math.cos(offset)-by*Math.sin(offset)),
          p.cy+r*(-p.spread*Math.cos(a)+bx*Math.sin(offset)+by*Math.cos(offset))];
      });
      const [x,y]=points[0], [x1,y1]=points.at(-1);
      const lightColor=quadrant%2===0?'151,211,255':'217,176,255';
      ctx.strokeStyle=ramp(ctx.createLinearGradient(x,y,x1,y1),[
        [0,'rgba('+lightColor+',.8)'],[.32,'rgba('+lightColor+',.31)'],[1,'rgba(106,110,255,0)']
      ]);
      ctx.globalAlpha=strength*(strand%3===0 ? .83 : .37);
      ctx.lineWidth=strand%3===0 ? 1.35 : .75;
      ctx.beginPath();
      ctx.moveTo(x,y);
      for (let j=1;j<samples;j++) {
        const [px,py]=points[j], [qx,qy]=points[j+1];
        ctx.quadraticCurveTo(px,py,(px+qx)/2,(py+qy)/2);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Geometric lettering is independent of installed fonts and network access.
function wordmark(ctx,x,y,scale,alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x,y+14*(1-alpha));
  ctx.scale(scale,scale);
  const gap=9*(1-alpha);
  ctx.strokeStyle = '#f9f9ff';
  ctx.lineWidth = 6.3;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-49-gap,16);
  ctx.lineTo(-49-gap,-13);
  ctx.lineTo(-38-gap,-13);
  ctx.bezierCurveTo(-24-gap,-13,-24-gap,5,-38-gap,5);
  ctx.lineTo(-49-gap,5);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-25,15);
  ctx.lineTo(-13,-13);
  ctx.lineTo(-10,-13);
  ctx.lineTo(2,15);
  ctx.moveTo(-20,6);
  ctx.lineTo(-3,6);
  ctx.moveTo(6+gap,-15);
  ctx.lineTo(14+gap,13);
  ctx.lineTo(17+gap,13);
  ctx.lineTo(26+gap,-12);
  ctx.lineTo(28+gap,-12);
  ctx.lineTo(37+gap,13);
  ctx.lineTo(40+gap,13);
  ctx.lineTo(48+gap,-15);
  ctx.stroke();
  const label='PRIVATE AI WORKSPACE';
  ctx.font='500 10px Arial, sans-serif';
  ctx.fillStyle='#d7d5f2';
  ctx.textAlign='center';
  for (let i=0;i<label.length;i++) ctx.fillText(label[i],(i-(label.length-1)/2)*(9.4+gap*.41),46);
  ctx.restore();
}

export function launch(ctx,w,h,time,target,draw,sky,quality=1) {
  const pose = frame(w,h,time,target);
  const {x,y,size,s,join,flare,backdrop,title,cx,cy,diameter} = pose;
  ctx.clearRect(0,0,w,h);
  if (backdrop>0) {
    ctx.save();
    ctx.globalAlpha = backdrop;
    ctx.drawImage(sky,0,0,w,h);
    // Overlays use their own alpha so fade their brightness with the backdrop.
    ctx.globalCompositeOperation = 'lighter';
    const phase = .21 + time*.37 + 3.2*(1-join);
    if (time<1.22) {
      trails(ctx,x,y,size,time,join,quality);
      streamers(ctx,w,h,time,target,quality);
    }
    if (time<2.58) {
      const orbitSize = size*(1.23-.13*join+flare*.06);
      paintSilk(ctx,w,h,x,y,orbitSize,phase,1-.48*flare,quality,1-ease(2.03,2.58,time));
      paintOrbit(ctx,x,y,orbitSize,phase,join*.76*(1-ease(1.81,2.48,time)));
    }
    light(ctx,x,y,size*(.81+flare*.48),'95,90,255',.26+.4*flare);
    if (flare>.01) {
      light(ctx,x,y,size*1.8,'125,116,255',.32*flare,.044);
      light(ctx,x,y,size*.98,'141,152,255',.52*flare,.011);
      light(ctx,x,y,size*.24,'212,211,255',.9*flare);
    }
    ctx.restore();
  }
  if (title>0) wordmark(ctx,x,y+size*.57+Math.max(.76,s)*37,Math.max(.76,s),title);
  ctx.save();
  ctx.globalAlpha = ease(-.22,.35,time);
  draw(ctx,cx,cy,diameter,pose);
  ctx.restore();
  return pose;
}

// A quieter, panoramic crop for the workspace. Keep the meters legible at the edges.
export function band(ctx,w,h,draw) {
  const small = w<650;
  const d = small ? Math.min(w*.39,h*1.16) : Math.min(w*.238,h*1.72);
  const x = w*(small ? .87 : .535), y = h*(small ? .14 : .39);
  paintSky(ctx,w,h,x,y,d);
  ctx.save();
  ctx.translate(x,y);
  ctx.rotate(.09);
  paintSilk(ctx,w,h,0,0,d,1.4);
  paintOrbit(ctx,0,0,d,.16);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = .83;
  draw(ctx,x,y,d,{angle:.02,glint:.53});
  ctx.restore();
  const shade = ramp(ctx.createLinearGradient(0,0,w,0),small ? [
    [0,'#141226f5'],[.48,'#141226d7'],[.99,'#14122e40']
  ] : [
    [0,'#121121f2'],[.255,'#17132bd4'],[.45,'#1813281c'],[.56,'#14102116'],
    [.74,'#17132bdc'],[1,'#121121f9']
  ]);
  ctx.fillStyle = shade;
  ctx.fillRect(0,0,w,h);
  if (small) {
    ctx.fillStyle=ramp(ctx.createLinearGradient(0,0,0,h),[[.17,'#17132f00'],[.76,'#141329ed']]);
    ctx.fillRect(0,0,w,h);
  }
}

// A transparent version floats above the personal composer's paper surface.
export function personal(ctx,w,h,draw,phase=0) {
  const d=h*.69;
  ctx.clearRect(0,0,w,h);
  paintSilk(ctx,w,h,w/2,h/2,d*.94,.68+phase,.94,1,.42);
  draw(ctx,w/2,h/2,d,{angle:.058*Math.sin(phase*2.3),glint:.38});
}
