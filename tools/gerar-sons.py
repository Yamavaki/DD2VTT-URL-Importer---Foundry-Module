import numpy as np, scipy.signal as S, subprocess
SR=32000; T=24; FADE=3
rng=np.random.default_rng(7)
def pink(n):
    w=rng.standard_normal(n); f=np.fft.rfft(w); k=np.arange(len(f)); k[0]=1; f/=np.sqrt(k); x=np.fft.irfft(f,n); return x/np.abs(x).max()
def brown(n):
    x=np.cumsum(rng.standard_normal(n)); x=S.sosfilt(S.butter(1,20,'hp',fs=SR,output='sos'),x); return x/np.abs(x).max()
def lfo(n,fmin,fmax,depth):
    # ruido lento suave
    k=max(4,int(T*fmax*4)); pts=rng.random(k); t=np.linspace(0,k-1,n); v=np.interp(t,np.arange(k),pts)
    v=S.sosfiltfilt(S.butter(2,fmax,'lp',fs=SR,output='sos'),v); v=(v-v.min())/(v.max()-v.min()+1e-9); return 1-depth+depth*v
def loop(x):
    n=len(x); f=int(FADE*SR); a=x[:n-f].copy(); fi=np.linspace(0,1,f)
    a[:f]=a[:f]*np.sqrt(fi)+x[n-f:]*np.sqrt(1-fi); return a
def save(x,name,q=3):
    x=x/np.abs(x).max()*0.85; pcm=(x*32767).astype(np.int16)
    subprocess.run(["ffmpeg","-y","-loglevel","error","-f","s16le","-ar",str(SR),"-ac","1","-i","-","-c:a","libvorbis","-q:a",str(q),name],input=pcm.tobytes(),check=True)
n=(T+FADE)*SR
# ---- vento: rosa/marrom passa-faixa com centro e volume variando devagar (rajadas)
w=0.6*pink(n)+0.4*brown(n); out=np.zeros(n); env=lfo(n,.05,.25,.75); cen=lfo(n,.03,.15,1.0)
blk=SR//10; zi=None
for i in range(0,n,blk):
    c=250+700*cen[i]; sos=S.butter(2,[c*.6,c*1.6],'bp',fs=SR,output='sos')
    if zi is None: zi=S.sosfilt_zi(sos)*0
    y,zi=S.sosfilt(sos,w[i:i+blk],zi=zi); out[i:i+blk]=y
out=out*env; out+=0.15*S.sosfilt(S.butter(2,180,'lp',fs=SR,output='sos'),brown(n))*env
save(loop(out),"vento.ogg")
# ---- fogo: ronco grave + chiado + estalos
base=S.sosfilt(S.butter(2,350,'lp',fs=SR,output='sos'),brown(n))*lfo(n,.2,1.5,.5)
hiss=S.sosfilt(S.butter(2,[2500,9000],'bp',fs=SR,output='sos'),rng.standard_normal(n))*0.06*lfo(n,.5,3,.7)
cr=np.zeros(n); t=0
while t<n-2000:
    t+=int(rng.exponential(SR/9)); 
    if t>=n-2000: break
    L=int(rng.uniform(.002,.02)*SR); a=rng.uniform(.1,1)**2
    burst=rng.standard_normal(L)*np.exp(-np.linspace(0,6,L))*a
    if rng.random()<.25: # pipoco forte
        L2=min(L,int(.004*SR)); burst[:L2]+=rng.standard_normal(L2)*2*a
    cr[t:t+L]+=burst
cr=S.sosfilt(S.butter(2,900,'hp',fs=SR,output='sos'),cr)
fire=0.9*base+hiss+0.5*cr
fire=fire/np.percentile(np.abs(fire),99.7);fire=np.tanh(fire*0.9)
save(loop(fire),"fogo.ogg")
# ---- agua: correnteza (ruido em faixa media com borbulhas rapidas) + gotas
flow=S.sosfilt(S.butter(2,[400,3500],'bp',fs=SR,output='sos'),pink(n))
flow*=lfo(n,2,8,.45)*lfo(n,.1,.4,.3)
gl=np.zeros(n); t=0
while t<n-SR//10:
    t+=int(rng.exponential(SR/14)); L=int(rng.uniform(.015,.04)*SR)
    if t+L>=n: break
    f0=rng.uniform(500,1400); tt=np.arange(L)/SR; f=f0*(1+tt/tt[-1]*rng.uniform(.3,1.2))
    gl[t:t+L]+=np.sin(2*np.pi*np.cumsum(f)/SR)*np.sin(np.pi*np.arange(L)/L)**2*rng.uniform(.05,.35)
low=S.sosfilt(S.butter(2,250,'lp',fs=SR,output='sos'),brown(n))*0.25
water=flow+gl+low
save(loop(water),"agua.ogg")
