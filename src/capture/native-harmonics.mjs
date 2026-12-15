// For a single oscillator, x[i+1]+x[i-1] is affine in x[i]. Solving that
// recurrence directly avoids spectral leakage and DC bias on long waves
// where the measurement spans only a few non-integral cycles. Never train
// on the final third: a transition that settles there must remain finite.
function oscillator(times,x,n,span,lag=1){
  let mean=0;
  for(let i=lag;i<n-lag;i++)mean+=x[i];
  mean/=n-2*lag;
  let covariance=0,variance=0;
  for(let i=lag;i<n-lag;i++){
    const d=x[i]-mean;
    covariance+=d*((x[i+lag]-x[i])+(x[i-lag]-x[i]));
    variance+=d*d;
  }
  if(!(variance>span*span*.01))return;
  const step=Math.acos(1+covariance/(2*variance))/lag;
  // A millisecond-quantized source clock can mask the second difference of
  // a slow wave. Repeat the same recurrence over about a quarter cycle.
  // Validate this estimate against every sample, including held-out data.
  if(lag===1&&step>0&&step<.12&&step*n>=Math.PI*3){
    const wider=oscillator(times,x,n,span,Math.min(Math.floor(n/8),Math.round(1.5/step)));
    if(wider)return wider;
  }
  if(!(step*n>=Math.PI*3&&step<Math.PI*.95))return;
  // Solve for the constant and both quadratures without assuming that
  // the sample mean equals the oscillator's centre.
  let cc=0,ss=0,cs=0,cx=0,sx=0,c=0,s=0,sum=0;
  for(let i=0;i<n;i++){
    const u=Math.cos(step*i),v=Math.sin(step*i),d=x[i]-mean;
    c+=u;s+=v;sum+=d;
    cc+=u*u;ss+=v*v;cs+=u*v;cx+=u*d;sx+=v*d;
  }
  cc-=c*c/n;ss-=s*s/n;cs-=s*c/n;cx-=c*sum/n;sx-=s*sum/n;
  const determinant=cc*ss-cs*cs;
  if(!(determinant>0))return;
  const a=(ss*cx-cs*sx)/determinant,b=(cc*sx-cs*cx)/determinant;
  const base=mean+(sum-a*c-b*s)/n,w=step/times[1];
  for(let i=0;i<x.length;i++){
    const t=times[i]*w;
    if(Math.abs(base+a*Math.cos(t)+b*Math.sin(t)-x[i])>span*(lag===1 ? .0001 : .00025))return;
  }
  return {base,terms:[{w,a,b}]};
}

// Fit sustained scalar oscillations on a uniform clock. Only extrapolate a
// sparse spectrum that predicts the unused final third, without extrapolating
// fades, transitions or arbitrary random data. Preserve the measured keys.
export function fitHarmonics(times,values,{bounded=true}={}){
  const total=times.length,dt=times[1],n=Math.floor(total*2/3);
  if(total<720||dt<=0||times.some((t,i)=>Math.abs(i*dt-t)>1e-6))return;
  const lo=Math.min(...values),hi=Math.max(...values),span=hi-lo;
  if(span<.00001||bounded&&!(lo>=0&&hi<=1))return;
  const simple=oscillator(times,values,n,span);
  if(simple)return simple;
  let count=1;while(count<2*n)count*=2;
  const re=new Float64Array(count),im=new Float64Array(count),v=Float64Array.from(values);
  const window=Float64Array.from({length:n},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(n-1)));
  const norm=window.reduce((a,b)=>a+b,0);
  const base=v.subarray(0,n).reduce((a,b,i)=>a+b*window[i],0)/norm;
  for(let i=0;i<total;i++)v[i]-=base;
  // Radix-two FFT on the residual. Phase and frequency are then refined
  // continuously on the actual sample times rather than quantized to bins.
  function peak(){
    re.fill(0);im.fill(0);
    for(let i=0,j=0;i<n;i++){
      re[j]=v[i]*window[i];
      let k=count>>1;while(j&k){j^=k;k>>=1;}j^=k;
    }
    for(let size=2;size<=count;size*=2){
      const a=-2*Math.PI/size,ca=Math.cos(a),sa=Math.sin(a);
      for(let off=0;off<count;off+=size){
        let c=1,s=0;
        for(let i=off;i<off+size/2;i++){
          const j=i+size/2,x=c*re[j]-s*im[j],y=s*re[j]+c*im[j];
          re[j]=re[i]-x;im[j]=im[i]-y;re[i]+=x;im[i]+=y;
          const tmp=c*ca-s*sa;s=s*ca+c*sa;c=tmp;
        }
      }
    }
    let best=0,idx=0;
    for(let i=1;i<count/2;i++){const x=re[i]*re[i]+im[i]*im[i];if(x>best){best=x;idx=i;}}
    return idx;
  }
  function evaluate(w,change){
    let c=1,s=0,cos=0,sin=0;
    const ca=Math.cos(w),sa=Math.sin(w);
    for(let i=0;i<(change?total:n);i++){
      if(change)v[i]-=change.a*c+change.b*s;
      else{const x=v[i]*window[i];cos+=x*c;sin+=x*s;}
      const tmp=c*ca-s*sa;s=s*ca+c*sa;c=tmp;
    }
    return {a:2*cos/norm,b:2*sin/norm,p:cos*cos+sin*sin};
  }
  const terms=[];
  for(let k=0;k<32;k++){
    const i=peak(),step=2*Math.PI/count;
    if(i<6||i>count*.48)break;
    let left=(i-1)*step,right=(i+1)*step;
    for(let j=0;j<34;j++){
      const p=(2*left+right)/3,q=(left+2*right)/3;
      if(evaluate(p).p<evaluate(q).p)left=p;else right=q;
    }
    const w=(left+right)*.5,f=evaluate(w),amp=Math.hypot(f.a,f.b);
    if(amp<span*.000018)break;
    if(terms.some(t=>Math.abs(t.w*dt-w)<3*step))break;
    evaluate(w,f);terms.push({w:w/dt,a:f.a,b:f.b});
    if(amp<span*.00005)break;
  }
  if(!terms.length||terms.length>=32)return;
  let error=0,peakError=0;
  for(let i=0;i<total;i++){peakError=Math.max(peakError,Math.abs(v[i]));if(i>=n)error+=v[i]*v[i];}
  if(peakError>span*.003||Math.sqrt(error/(total-n))>span*.0007)return;
  return {base,terms};
}

// Fit each moving component independently. Reject the entire channel if any
// component fails out-of-sample validation. This avoids snapping one axis of
// an otherwise nonperiodic motion back to the start of its sample window.
export function fitComponents(times,frames){
  if(times.length<720)return;
  const axes=[];
  let changing=false;
  for(let axis=0;axis<frames[0].length;axis++){
    if(axis>0&&frames.every(f=>f[axis]===f[0])){
      axes.push(axes[0]);continue;
    }
    const values=frames.map(f=>f[axis]);
    const span=Math.max(...values)-Math.min(...values);
    if(span<1e-6){axes.push({base:values[0],terms:[]});continue;}
    const wave=fitHarmonics(times,values,{bounded:false});
    if(!wave)return;
    changing=true;
    axes.push(wave);
  }
  if(changing)return axes;
}
