const el = id => document.getElementById(id);
function applyTheme(dark){
    document.documentElement.classList.toggle('dark',dark);
    el('theme').setAttribute('aria-pressed',String(dark));
    el('theme').textContent=dark?'☀':'☾';
    el('theme').title=dark?'Switch to light theme':'Switch to dark theme';
}
let preferredTheme=matchMedia('(prefers-color-scheme: dark)').matches;
try {
    const stored=localStorage.getItem('spacescope-theme');
    if(stored) preferredTheme=stored==='dark';
} catch { /* Storage can be disabled. */ }
applyTheme(preferredTheme);
el('theme').onclick=()=>{
    const dark=!document.documentElement.classList.contains('dark');
    applyTheme(dark);
    plots();
    try {
        localStorage.setItem('spacescope-theme',dark?'dark':'light');
    } catch { /* Keep the current theme for this page. */ }
};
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
    const ref=settings.reference;
    el('comparison').hidden=el('conditions').hidden=!runs.length;
    el('run').textContent='Run BLS';
    el('reference').textContent='Catalog P · '+fmt(ref.period_days,6)+' d';
    el('source').textContent=ref.koi+' · '+ref.disposition.replaceAll('_',' ')+' · Epoch '+ref.epoch_bkjd+' BKJD (BJD TDB − 2454833).';
    el('results').replaceChildren();
    for(const r of runs){
        const c=r.candidate;
        const row=el('results').insertRow();
        const cell=row.insertCell();
        cell.innerHTML='<label><input type="checkbox">'+legend(r)+'</label>';
        const checkbox=cell.querySelector('input');
        checkbox.checked=r.visible;
        checkbox.onchange=()=>{
            r.visible=checkbox.checked;
            if(!runs.some(item=>item.visible)) r.visible=checkbox.checked=true;
            plots();
        };
        const delta=100*(c.period_days/ref.period_days-1);
        for(const v of [fmt(c.period_days,6),fmt(delta,3)+'%',fmt(r.offset),fmt(c.depth_ppm,0),fmt(c.depth_snr,1),r.events,r.inTransit]) row.insertCell().textContent=v;
    }
    selectView(view);
}
async function request(path,params){
    const response=await fetch(path+'?'+new URLSearchParams(params));
    const data=await response.json();
    if(!response.ok) throw Error(data.error);
    return data;
}
async function execute(task){
    const controls=['open','save','run','count','target','mode','seed'];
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
        el('save').disabled=!runs.length;
        el('run').disabled=!preview;
    }
}
function setMode(mode,count,seed=42){
    const noise=mode==='noise';
    el('mode').value=mode;
    el('seedLabel').hidden=!noise;
    el('seed').value=seed;
    el('amount').textContent=noise?'Noise σ':'Points per gap';
    Object.assign(el('count'),noise?{min:1000,max:100000,step:1000}:{min:1,max:20,step:1});
    el('count').value=count;
    el('count').oninput();
}
el('count').oninput=()=>{
    el('value').value=number(Number(el('count').value))+(el('mode').value==='noise'?' ppm':'');
};
el('mode').onchange=()=>setMode(el('mode').value,el('mode').value==='noise'?15000:10);
async function search(target,spec){
    const data=await request('/run',{target,...spec});
    return {...data.run,visible:true};
}
const original={position:'original',count:0,seed:42};
async function loadTarget(target, saved){
    const data=await request('/preview',{target});
    const next=saved?[]:sessions.get(target)??[];
    if(saved){
        const specs=validate(saved,data.settings);
        for(const spec of specs){
            el('status').textContent='Replaying '+(next.length+1)+' / '+specs.length+'…';
            next.push(await search(target,spec));
        }
    }
    if(settings) sessions.set(settings.target,runs);
    preview={...data,position:'original',removed:[]};
    settings=data.settings;
    runs=next;
    el('target').value=target;
    const last=runs.at(-1);
    if(last && last.position!=='original'){
        setMode(last.position==='noise'?'noise':'gap',last.count,last.seed);
    }else setMode('noise',15000);
    view=last?.position==='between'?'gap':'full';
    if(saved?.plot){
        const {tab,visible}=saved.plot;
        if(['full','gap','power','fold'].includes(tab)) view=tab;
        if(Array.isArray(visible) && visible.length===runs.length &&
            visible.every(flag=>typeof flag==='boolean') && visible.some(Boolean)){
            runs.forEach((run,index)=>run.visible=visible[index]);
        }
    }
}
el('target').onchange=()=>execute(()=>loadTarget(el('target').value));
el('run').onclick=()=>execute(async()=>{
    el('status').textContent='Searching with BLS…';
    if(!runs.length){
        runs=[await search(settings.target,original)];
        return;
    }
    const noise=el('mode').value==='noise';
    if(noise&&!el('seed').reportValidity()) throw Error('Enter an integer seed from 0 to 4294967295.');
    const count=Number(el('count').value);
    const seed=noise?Number(el('seed').value):42;
    const additions=[];
    for(const position of noise?['noise']:['transit','between']){
        additions.push(await search(settings.target,{position,count,seed}));
    }
    runs=runs.filter(r=>!additions.some(a=>a.position===r.position&&a.count===r.count&&a.seed===r.seed));
    runs[0].visible=true;
    runs.push(...additions);
    if(!noise) view='gap';
});
el('all').onclick=()=>{
    runs.forEach(r=>r.visible=true);
    render();
};
for(const button of document.querySelectorAll('[data-view]')) button.onclick=()=>selectView(button.dataset.view);
el('save').onclick=()=>{
    const results=runs.map(({time,flux,hours,model,spectrum,visible,...summary})=>summary);
    const plot={tab:view,visible:runs.map(run=>run.visible)};
    const file=new Blob([JSON.stringify({settings,results,plot},null,2)],{type:'application/json'});
    const link=document.createElement('a');
    link.href=URL.createObjectURL(file);
    link.download=settings.target+'-experiment.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
function validate(saved,current){
    const invalid=new Error('Choose a compatible SpaceScope experiment.');
    const legacy=saved.settings.experiment==='kepler8-q4-gap-v1';
    const expected={...current};
    if(legacy){
        delete expected.target;
        expected.experiment='kepler8-q4-gap-v1';
    }
    if(JSON.stringify(saved.settings)!==JSON.stringify(expected)) throw invalid;
    const specs=legacy?[original,...saved.pairs.flatMap(count=>['transit','between'].map(position=>({position,count,seed:42})))]:saved.results;
    if(!specs.length) throw invalid;
    return specs.map(({position,count,seed},i)=>{
        if(!Number.isInteger(seed)||!Number.isInteger(count)||seed<0||seed>4294967295) throw invalid;
        if(i===0){
            if(position!=='original'||count!==0) throw invalid;
        }else if(position==='noise'){
            if(count<1000||count>100000||count%1000) throw invalid;
        }else if(!['transit','between'].includes(position)||count<1||count>20) throw invalid;
        return {position,count,seed};
    });
}
el('open').onclick=()=>el('file').click();
el('file').onchange=()=>execute(async()=>{
    const file=el('file').files[0];
    el('file').value='';
    if(!file) return;
    const saved=JSON.parse(await file.text());
    await loadTarget(saved.settings.target??'kepler-8',saved);
});
window.addEventListener('resize',plots);
execute(()=>loadTarget(el('target').value));
