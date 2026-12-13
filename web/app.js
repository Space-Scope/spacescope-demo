const el = id => document.getElementById(id);
const sessions=new Map();
let settings, preview, runs = [], view = 'full';
const palette=getComputedStyle(document.documentElement);
const tone=name=>palette.getPropertyValue('--'+name).trim();
const color=r=>tone(r.position);
const number = n => n.toLocaleString('en-US');
const fmt = (x, n=2) => x == null ? '—' : x.toFixed(n);
function label(r){
    if(r.position==='original') return 'Original';
    if(r.position==='noise') return number(r.count)+' ppm · seed '+r.seed;
    return (r.position==='transit'?'During transit':'Between transits')+' · '+r.count;
}
const hints={
    full:'Hover to inspect observations',
    gap:'Shaded band = expected transit · × = removed sample',
    power:'Highest peak = best fit on this grid',
    fold:'Each fit uses its own period and epoch · Line = fitted dip'
};
function draw(canvas, r, low, high) {
    const w=canvas.clientWidth, h=canvas.clientHeight, ratio=devicePixelRatio;
    canvas.width=w*ratio;
    canvas.height=h*ratio;
    const ctx=canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    const base=preview, center=settings.center_bkjd;
    const power=view==='power', gap=view==='gap', fold=view==='fold';
    let xdata=fold?r.hours:r.time, ydata=r.flux;
    let left=base.time[0], right=base.time.at(-1), unit='Time (BKJD)';
    if (gap) {
        left=center-.55;
        right=center+settings.reference.period_days/2+.55;
    } else if (power) {
        [xdata,ydata]=r.spectrum;
        ydata=ydata.map(value=>Math.log10(1+value));
        [left,right]=settings.period_days;
        unit='Trial period (days)';
    } else if (fold) {
        left=-6;
        right=6;
        unit='Hours from fitted center';
    }
    const x=t=>66+(t-left)/(right-left)*(w-90);
    const y=f=>h-40-(f-low)/(high-low)*(h-55);
    ctx.font='11px '+tone('mono');
    ctx.fillStyle=tone('grey');
    ctx.textAlign='right';
    for(let i=0;i<=3;i++){
        const f=low+(high-low)*i/3;
        ctx.fillText(f.toFixed(2),54,y(f)+3);
        ctx.fillStyle=tone('line');
        ctx.fillRect(66,Math.round(y(f)),w-90,1);
        ctx.fillStyle=tone('grey');
    }
    ctx.textAlign='center';
    const ticks=w<480?3:6;
    for(let i=0;i<=ticks;i++){
        const t=left+(right-left)*i/ticks;
        ctx.fillText(t.toFixed(power?2:gap?1:0),Math.min(w-22,x(t)),h-24);
    }
    ctx.fillText(unit,w/2,h-5);
    if(gap){
        const half=settings.reference.duration_hours/48;
        ctx.fillStyle=tone('shade');
        ctx.fillRect(x(center-half),15,x(center+half)-x(center-half),h-55);
        ctx.fillStyle=tone('ink');
        r.removed.forEach(i=>ctx.fillText('×',x(base.time[i]),y(base.flux[i])+4));
    }
    ctx.fillStyle=ctx.strokeStyle=color(r);
    ctx.beginPath();
    xdata.forEach((t,i)=>{
        if(t<left||t>right) return;
        const px=x(t), py=y(ydata[i]);
        if(power) ctx.lineTo(px,py);
        else {
            ctx.moveTo(px+(gap?2.55:1.3),py);
            ctx.arc(px,py,gap?2.55:1.3,0,Math.PI*2);
        }
    });
    const cursor=document.createElement('span');
    const readout=document.createElement('span');
    cursor.className='cursor';
    readout.className='readout';
    cursor.hidden=readout.hidden=true;
    canvas.parentElement.append(cursor,readout);
    canvas.onpointerleave=()=>{cursor.hidden=readout.hidden=true};
    canvas.onpointermove=event=>{
        let nearest=-1;
        let distance=24*24;
        for(let i=0;i<xdata.length;i++){
            if(xdata[i]<left||xdata[i]>right) continue;
            const dx=x(xdata[i])-event.offsetX;
            const dy=y(ydata[i])-event.offsetY;
            const squared=dx*dx+dy*dy;
            if(squared<distance){
                distance=squared;
                nearest=i;
            }
        }
        cursor.hidden=readout.hidden=nearest<0;
        if(nearest<0) return;
        const px=x(xdata[nearest]),py=y(ydata[nearest]);
        const units=power?'d':fold?'h':'BKJD';
        readout.textContent=fmt(xdata[nearest],5)+' '+units+' · '+fmt(ydata[nearest],3)+(power?' log gain':'%');
        cursor.style.left=px+'px';
        cursor.style.setProperty('--y',py-18.5+'px');
        readout.style.left=Math.max(0,Math.min(w-readout.offsetWidth,px+9))+'px';
        readout.style.top=(py<38?py+12:py-32)+'px';
    };
    if(power) ctx.stroke();
    else ctx.fill();
    if(fold){
        const half=r.candidate.duration_days*12;
        const top=y(Math.max(...r.model)), bottom=y(Math.min(...r.model));
        ctx.beginPath();
        ctx.strokeStyle=tone('ink');
        ctx.lineWidth=2;
        ctx.moveTo(x(left),top);
        for(const [t,f] of [[-half,top],[-half,bottom],[half,bottom],[half,top],[right,top]]) ctx.lineTo(x(t),f);
        ctx.stroke();
    }
}
function legend(r){
    return '<span class="dot" style="--color:'+color(r)+'"></span>'+label(r);
}
function plots(){
    if(!preview) return;
    const visible=runs.length?runs.filter(r=>r.visible):[preview];
    const box=el('plots');
    box.replaceChildren();
    box.classList.toggle('multi',visible.length>1);
    el('hint').textContent=hints[view];
    let low=Infinity, high=-Infinity;
    for(const r of visible){
        low=Math.min(low,...r.flux);
        high=Math.max(high,...r.flux);
    }
    const pad=(high-low)*.08;
    low-=pad;
    high+=pad;
    if(view==='power'){
        low=0;
        high=0;
        for(const r of visible) high=Math.max(high,...r.spectrum[1]);
        high=Math.log10(1+high)*1.05;
    }
    for(const r of visible){
        const title=document.createElement('div');
        title.className='row';
        const units=view==='power'?'log₁₀(1 + gain)':'Flux (%)';
        const fit=r.candidate?fmt(r.candidate.period_days,6)+' d':number(r.time.length)+' samples';
        title.innerHTML='<b>'+legend(r)+'</b><small>'+fit+' · '+units+'</small>';
        const canvas=document.createElement('canvas');
        canvas.setAttribute('aria-label',label(r)+' '+view);
        const trace=document.createElement('div');
        trace.className='trace';
        trace.append(canvas);
        box.append(title,trace);
        draw(canvas,r,low,high);
    }
}
function selectView(next){
    view=next;
    for(const button of document.querySelectorAll('[data-view]')){
        button.setAttribute('aria-pressed',button.dataset.view===view);
        button.disabled=!runs.length && ['power','fold'].includes(button.dataset.view);
    }
    plots();
}
function render(){
    el('reference').textContent='Catalog P · '+fmt(settings.reference.period_days,6)+' d';
    selectView(view);
}
async function request(path,params){
    const response=await fetch(path+'?'+new URLSearchParams(params));
    const data=await response.json();
    if(!response.ok) throw Error(data.error);
    return data;
}
async function execute(task){
    const controls=['run','target'];
    controls.forEach(id=>el(id).disabled=true);
    try {
        el('status').textContent='Loading…';
        await task();
        render();
        el('status').textContent=runs.length?runs.length+' run'+(runs.length===1?'':'s')+' · Ready':'Ready to search';
    } catch(error) {
        el('status').textContent=error.message;
        if(settings) el('target').value=settings.target;
    } finally {
        controls.forEach(id=>el(id).disabled=false);
        el('run').disabled=!preview;
    }
}
async function search(target,spec){
    const data=await request('/run',{target,...spec});
    return {...data.run,visible:true};
}
const original={position:'original',count:0,seed:42};
async function loadTarget(target){
    const data=await request('/preview',{target});
    const next=sessions.get(target)??[];
    if(settings) sessions.set(settings.target,runs);
    preview={...data,position:'original',removed:[]};
    settings=data.settings;
    runs=next;
    view='full';
    el('target').value=target;
}
el('target').onchange=()=>execute(()=>loadTarget(el('target').value));
el('run').onclick=()=>execute(async()=>{
    runs=[await search(settings.target,original)];
});
for(const button of document.querySelectorAll('[data-view]')) button.onclick=()=>selectView(button.dataset.view);
window.addEventListener('resize',plots);
execute(()=>loadTarget(el('target').value));
