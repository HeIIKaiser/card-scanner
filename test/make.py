import cv2, numpy as np, onnxruntime as ort, json, gzip, hashlib, os
rng=np.random.default_rng(4)
M='/home/claude/card-scanner/models/'; CV='/home/claude/HanClinto/CollectorVision/'
W,H=500,698
def card(i):
    r=np.random.default_rng(100+i); c=np.full((H,W,3),235,np.uint8)
    base=r.integers(40,220,3).tolist(); cv2.rectangle(c,(0,0),(W,H),[int(x*.5) for x in base],-1)
    cv2.rectangle(c,(18,18),(W-18,H-18),base,-1)
    art=np.zeros((300,430,3),np.uint8); art[:]=r.integers(0,255,3)
    for _ in range(14):
        col=r.integers(0,255,3).tolist(); p=(int(r.integers(0,430)),int(r.integers(0,300)))
        if r.random()<.5: cv2.circle(art,p,int(r.integers(15,90)),col,-1)
        else: cv2.fillPoly(art,[r.integers(0,430,(3,2)).astype(np.int32)],col)
    c[80:380,35:465]=art
    cv2.rectangle(c,(35,410),(465,640),(225,235,240),-1)
    cv2.putText(c,f'Testcard {i}',(40,60),0,1.1,(0,0,0),2)
    for k in range(5): cv2.putText(c,'lorem effect text '+str(r.integers(1e6)),(48,450+k*38),0,.8,(20,20,20),2)
    cv2.putText(c,f'{i:03d}/200',(48,675),0,.7,(255,255,255),2)
    return c
cards=[card(i) for i in range(8)]
real=cv2.resize(cv2.imread(CV+'docs/scrying_glass_dewarped.jpg'),(W,H)); ref=cv2.imread(CV+'docs/scrying_glass_reference.jpg')
print('ref',ref.shape)
cards.append(real); refs=cards[:8]+[cv2.resize(ref,(W,H))]
s=ort.InferenceSession(M+'milo.onnx')
def emb(im):
    x=cv2.cvtColor(cv2.resize(im,(448,448),interpolation=cv2.INTER_AREA),cv2.COLOR_BGR2RGB).astype(np.float32)/255
    x=((x-[.485,.456,.406])/[.229,.224,.225]).transpose(2,0,1)[None].astype(np.float32)
    v=s.run(None,{s.get_inputs()[0].name:x})[0][0]; return v/np.linalg.norm(v)
E=[emb(r) for r in refs]; print('cross-sim',np.round(np.sort(np.triu(np.array(E)@np.array(E).T,1).ravel())[-4:],2))
rec=[];vec=[]
for i,e in enumerate(E):
    rec.append(dict(id=str(1000+i),name=f'Testcard {i}' if i<8 else 'Scrying Glass',metadata=dict(set='Test Set',collector_number=f'{i:03d}/200',rarity='Common'))); vec.append(e)
rec.append(dict(id='2005',name='Testcard 5',metadata=dict(set='Reprint Set',collector_number='099/100',rarity='Rare'))); vec.append(E[5])
def stamped(i):
    c=refs[i].copy(); cv2.rectangle(c,(0,0),(W-1,H-1),(60,190,230),16); cv2.circle(c,(420,350),26,(40,220,250),-1); return c
for i in (3,5): vec.append(emb(stamped(i))); rec.append(dict(id=str(3000+i),name=f'Testcard {i}',metadata=dict(set='Anniversary: Classic',collector_number=f'{i}/30',rarity='Classic'))); print('stamped vs original',i,round(float(vec[-1]@E[i]),3))
r=np.random.default_rng(1)
for i in range(3000):
    v=r.normal(size=128); rec.append(dict(id=str(5000+i),name=f'Filler & <b>{i}</b>',metadata=None)); vec.append(v/np.linalg.norm(v))
os.makedirs('cat',exist_ok=True)
rb=gzip.compress('\n'.join(json.dumps(x) for x in rec).encode()); eb=gzip.compress(np.array(vec,'<f2').tobytes())
open('cat/records.gz','wb').write(rb); open('cat/emb.gz','wb').write(eb)
base='https://hanclinto.github.io/CollectorVisionCatalog/catalog-v2/'
a=lambda n,b:dict(url=base+n,size=len(b),sha256=hashlib.sha256(b).hexdigest())
json.dump(dict(checked_at='x',families=dict(milo1=dict(embedding=dict(model='m',dimensions=128,dtype='float16',byte_order='little',layout='row-major'),catalogs={'tcgplayer/pokemon':dict(public_name='p',descriptor=dict(game='pokemon',source='tcgplayer',profile='d',description='d',result_identifier='tcgplayer_product',recommended=True),current_version=1,rows=len(rec),source_updated_at='x',base=dict(version=1,rows=len(rec),source_updated_at='x',assets=dict(records=a('records.gz',rb),embeddings=a('emb.gz',eb))),updates={})}))),open('cat/feed.json','w'))
import sys
if 'catalog' in sys.argv: sys.exit()
# video 1080x1920, tray in the middle
VW,VH=1080,1920; sc=1.35
bg=np.full((VH,VW,3),(70,75,80),np.uint8); x0,y0=170,430; tw,th=int(W*sc)+60,int(H*sc)+60
cv2.rectangle(bg,(x0,y0),(x0+tw,y0+th),(35,38,40),-1)
bg=cv2.GaussianBlur(bg,(9,9),0)
def place(img,c,dx,dy,ang,blur=0):
    m=cv2.getRotationMatrix2D((W/2,H/2),ang,sc); m[:,2]+=[x0+tw/2-W/2+dx,y0+th/2-H/2+dy]
    w=cv2.warpAffine(c,m,(VW,VH),flags=cv2.INTER_AREA); k=cv2.warpAffine(np.full((H,W),255,np.uint8),m,(VW,VH))
    if blur: w=cv2.blur(w,(1,blur)); k=cv2.blur(k,(1,blur))
    a=(k/255.)[...,None]; return (w*a+img*(1-a)).astype(np.uint8)
seq=[(0,0),(1,0),(1,0),(2,180),(5,0),(8,0),(3,0),('hand',0),(4,0),(6,180),(7,0),('same',0)]
out=cv2.VideoWriter('v.avi',cv2.VideoWriter_fourcc(*'MJPG'),15,(VW,VH)); out.set(cv2.VIDEOWRITER_PROP_QUALITY,90)
n=0
def put(f,times=1):
    global n
    for _ in range(times):
        g=cv2.resize(rng.normal(0,3,(VH//2,VW//2,1)).astype(np.float32),(VW,VH))[...,None]
        out.write(np.clip(f*(0.9)+g+8,0,255).astype(np.uint8)); n+=1
state=bg; put(state,45)
for what,ang in seq:
    if what=='hand':
        for t in range(8):
            f=state.copy(); cv2.ellipse(f,(int(-200+t*200),1000),(240,420),20,0,360,(120,150,205),-1); put(f)
        put(state,22); continue
    if what=='same':
        for t in range(3): put(place(state,cards[7],px,-900+t*300,pa,60))
        put(state,40); continue
    px,py,pa=float(rng.uniform(-14,14)),float(rng.uniform(-14,14)),ang+float(rng.uniform(-1.5,1.5))
    for t in range(4): put(place(state,cards[what],px,-1100+t*275,pa,70))
    state=place(state,cards[what],px,py,pa); put(state,20)
out.release(); print('frames',n,'secs',n/15)
cv2.imwrite('frame.jpg',state)
