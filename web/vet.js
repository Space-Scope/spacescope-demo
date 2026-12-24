const el=id=>document.getElementById(id);
const tone=name=>getComputedStyle(document.documentElement).getPropertyValue('--'+name).trim();
const fmt=(x,n=0)=>x==null?'—':x.toLocaleString('en-US',{minimumFractionDigits:n,maximumFractionDigits:n});
const presets=[
    {position:'original',count:0,seed:42},
    {position:'noise',count:15000,seed:42},
    {position:'noise',count:50000,seed:42},
];
const labels={pass:'No flag',review:'Review',insufficient:'Insufficient data',unavailable:'Not available'};
const names={odd_even:'Odd / even depths',secondary:'Secondary dip',coverage:'Transit coverage',centroid:'Centroid shift'};
const hints={
    odd_even:'One point per transit. Lines show the mean of each group. A planet gives equal depths.',
    secondary:'ModShift significance against phase. The transit sits at phase 0. Dashed line shows the flag threshold.',
    fold:'All observations folded on the period of each pass, with the slow stellar trend removed.',
    coverage:'Observations per bin across two transit durations.',
};
let runs=presets, data, view='odd_even';

function runLabel({position,count,seed}){
    if(position==='original') return 'Original';
    if(position==='noise') return 'Noise '+fmt(count)+' ppm · seed '+seed;
    return 'Gap '+(position==='transit'?'in transit':'between transits')+' · '+count;
}
function fillRuns(next){
    runs=next;
    el('run-select').replaceChildren(...runs.map((run,i)=>new Option(runLabel(run),i)));
}
function measure(name,c){
    if(name==='odd_even'&&c.sigma!=null) return fmt(c.odd_ppm)+' / '+fmt(c.even_ppm)+' ppm · '+fmt(c.sigma,1)+'σ';
    if(name==='secondary') return fmt(c.sigma,1)+'σ at phase '+fmt(c.phase,2)+' · '+fmt(c.depth_ppm)+' ppm';
    if(name==='coverage') return fmt(c.fraction*100)+'%';
    return '';
}
function render(){
    const {bls,catalog}=data.passes;
    const flags=Object.values(bls.checks).filter(c=>c.status==='review').length;
    el('summary').innerHTML='<span class="status '+(flags?'review':'pass')+'">'+
        (flags?flags+' review flag'+(flags>1?'s':'')+' on the BLS candidate':'No flags on the BLS candidate')+'</span>';
    const body=el('checks').tBodies[0];
    body.replaceChildren();
    const signal=body.insertRow();
    signal.insertCell().textContent='Signal';
    for(const p of [bls,catalog]) signal.insertCell().textContent=fmt(p.period_days,6)+' d · '+fmt(p.depth_ppm)+' ppm';
    for(const name of Object.keys(names)){
        const row=body.insertRow();
        row.insertCell().textContent=names[name];
        for(const p of [bls,catalog]){
            const c=p.checks[name];
            row.insertCell().innerHTML='<span class="status '+c.status+'">'+labels[c.status]+'</span> '+measure(name,c)+'<small>'+c.reason+'</small>';
        }
    }
    el('output').hidden=false;
    plots();
}
// Each view gives points, optional line segments, an x range and an axis title.
function scene(p){
    const c=p.checks, half=p.duration_hours/24/p.period_days;
    if(view==='odd_even'){
        const even=c.odd_even.events.filter(e=>e[0]%2===0), odd=c.odd_even.events.filter(e=>e[0]%2);
        const all=c.odd_even.events.map(e=>e[0]), range=[Math.min(...all)-1,Math.max(...all)+1];
        const mean=(v,color)=>v==null?[]:[{color,points:[[range[0],v],[range[1],v]]}];
        return {range,unit:'Transit number',scale:'Depth (ppm)',size:4,
            dots:[{color:'original',points:even},{color:'transit',points:odd}],
            lines:[...mean(c.odd_even.even_ppm,'original'),...mean(c.odd_even.odd_ppm,'transit')],
            key:[['original','Even'],['transit','Odd']]};
    }
    if(view==='secondary'){
        const [x,y]=c.secondary.curve, limit=data.thresholds.secondary_sigma;
        const points=x.map((v,i)=>[v>.75?v-1:v,y[i]]).sort((a,b)=>a[0]-b[0]);
        const outside=points.filter(q=>Math.abs(q[0])>2*half).map(q=>q[1]);
        return {range:[-.25,.75],unit:'Phase',scale:'Dip significance (σ)',dots:[],
            limits:[Math.min(-limit,...outside)*1.1,Math.max(2*limit,...outside)*1.2],
            lines:[{color:'original',points},{color:'grey',dash:true,points:[[-.25,limit],[.75,limit]]}],
            key:[['original','Match to a transit-shaped dip']]};
    }
    if(view==='fold'){
        return {range:[-.25,.75],unit:'Phase',scale:'Flux change (ppm)',size:1.2,lines:[],
            dots:[{color:'original',points:p.phase.map((v,i)=>[v<-.25?v+1:v,p.flux_ppm[i]])}],key:[]};
    }
    const h=c.coverage.histogram;
    return {range:[0,h.length],unit:'Bin across the transit window',scale:'Observations',limits:[0,Math.max(...h)*1.15],dots:[],
        lines:[{color:'original',points:h.flatMap((n,i)=>[[i,n],[i+1,n]])}],key:[]};
}
function draw(canvas,s,[low,high]){
    const w=canvas.clientWidth, h=canvas.clientHeight, ratio=devicePixelRatio;
    canvas.width=w*ratio; canvas.height=h*ratio;
    const ctx=canvas.getContext('2d');
    ctx.scale(ratio,ratio);
    const [left,right]=s.range;
    const x=v=>76+(v-left)/(right-left)*(w-92), y=v=>h-40-(v-low)/(high-low)*(h-52);
    ctx.font='11px '+tone('mono');
    for(let i=0;i<=3;i++){
        const v=low+(high-low)*i/3;
        ctx.fillStyle=tone('line'); ctx.fillRect(76,Math.round(y(v)),w-92,1);
        ctx.fillStyle=tone('grey'); ctx.textAlign='right'; ctx.fillText(fmt(v),68,y(v)+3);
    }
    ctx.textAlign='center';
    const whole=right-left>2;
    for(let i=0;i<=4;i++){
        const v=left+(right-left)*i/4;
        ctx.fillText(whole?fmt(Math.round(v)):fmt(v,2),x(whole?Math.round(v):v),h-24);
    }
    ctx.fillText(s.unit,w/2,h-6);
    ctx.beginPath(); ctx.rect(76,0,w-92,h-38); ctx.clip();
    for(const {color,points} of s.dots){
        ctx.fillStyle=tone(color);
        for(const [a,b] of points){ctx.beginPath(); ctx.arc(x(a),y(b),s.size,0,Math.PI*2); ctx.fill();}
    }
    ctx.lineWidth=1.5;
    for(const {color,points,dash} of s.lines){
        ctx.strokeStyle=tone(color); ctx.setLineDash(dash?[5,4]:[]);
        ctx.beginPath(); for(const [a,b] of points) ctx.lineTo(x(a),y(b)); ctx.stroke();
    }
}
function plots(){
    if(!data) return;
    for(const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed',b.dataset.view===view);
    el('hint').textContent=hints[view];
    const scenes=[['BLS',data.passes.bls],['Catalog',data.passes.catalog]].map(([name,p])=>[name,p,scene(p)]);
    const values=scenes.flatMap(([,,s])=>s.limits??s.dots.flatMap(d=>d.points.map(q=>q[1])));
    const low=Math.min(...values), high=Math.max(...values), pad=scenes[0][2].limits?0:(high-low)*.1;
    el('plots').replaceChildren();
    for(const [name,p,s] of scenes){
        const title=document.createElement('div');
        title.className='row';
        title.innerHTML='<b>'+name+' ephemeris</b><span>'+s.key.map(([c,t])=>'<span class="dot" style="--color:var(--'+c+');margin-left:14px"></span>'+t).join('')+'</span><small>'+fmt(p.period_days,6)+' d · '+s.scale+'</small>';
        const canvas=document.createElement('canvas');
        canvas.setAttribute('aria-label',name+' '+view);
        el('plots').append(title,canvas);
        draw(canvas,s,[low-pad,high+pad]);
    }
}
async function vet(){
    const run=runs[el('run-select').value], target=el('target').value;
    el('run').disabled=true;
    el('status').textContent='Vetting…';
    try {
        const {position,count,seed}=run;
        const response=await fetch('/vet?'+new URLSearchParams({target,position,count,seed}));
        const result=await response.json();
        if(!response.ok) throw Error(result.error);
        // A saved run carries its own fit, so check that the replay found the same signal.
        if(run.candidate&&Math.abs(run.candidate.period_days-result.candidate.period_days)>1e-6) throw Error('Replay found a different period than the saved run.');
        data=result;
        el('save').disabled=false;
        el('status').textContent=run.candidate?'Matches the saved run.':'Ready';
        render();
    } catch(error) {
        el('status').textContent=error.message;
    } finally {
        el('run').disabled=false;
    }
}
el('run').onclick=vet;
el('target').onchange=()=>fillRuns(presets);
for(const b of document.querySelectorAll('[data-view]')) b.onclick=()=>{view=b.dataset.view; plots();};
el('open').onclick=()=>el('file').click();
el('file').onchange=async()=>{
    const file=el('file').files[0];
    el('file').value='';
    if(!file) return;
    try {
        const {settings,results}=JSON.parse(await file.text());
        if(settings.experiment!=='kepler-lab-v2'||!results.length) throw Error();
        el('target').value=settings.target;
        fillRuns(results);
        el('status').textContent=results.length+' saved run'+(results.length===1?'':'s')+' loaded. Pick one and vet it.';
    } catch {
        el('status').textContent='Choose an experiment saved in the Transit lab.';
    }
};
el('save').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    link.download=data.settings.target+'-vetting.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
};
function applyTheme(dark){
    document.documentElement.classList.toggle('dark',dark);
    el('theme').setAttribute('aria-pressed',dark);
    el('theme').textContent=dark?'☀':'☾';
}
let theme;
try { theme=localStorage.getItem('spacescope-theme'); } catch { /* Storage can be disabled. */ }
applyTheme(theme?theme==='dark':matchMedia('(prefers-color-scheme: dark)').matches);
el('theme').onclick=()=>{
    const dark=!document.documentElement.classList.contains('dark');
    applyTheme(dark);
    plots();
    try { localStorage.setItem('spacescope-theme',dark?'dark':'light'); } catch { /* Keep it for this page. */ }
};
window.addEventListener('resize',plots);
fillRuns(presets);
