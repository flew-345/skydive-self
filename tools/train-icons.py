"""Rebuild local icon classifier from synthetic masks. Training only: torch, numpy and Pillow."""
import random as R, numpy as np, torch, json
from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
R.seed(39);torch.manual_seed(39);torch.set_num_threads(3)
labels=['other','cross','play','pause','back','forward']
font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',34)
def sample(c):
 im=Image.new('L',(48,48));d=ImageDraw.Draw(im)
 w=R.randint(3,9);l,t,r,b=8,8,39,39
 if c==1:
  d.line((l,t,r,b),255,w);d.line((l,b,r,t),255,w)
 elif c==2:d.polygon([(l,t),(l,b),(r,R.randint(21,26))],255)
 elif c==3:
  size=R.randint(6,12)
  for x in (8,40-size):d.rectangle((x,t,x+size-1,b),255)
 elif c in [4,5]:
  a,z=(34,14) if c==4 else (14,34)
  d.line((a,t,z,24,a,b),255,w,joint='curve')
 else:
  n=R.randrange(10)
  if n<4:d.text((24,24),R.choice('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdxyzk日图回工具收藏视频栏目上下设置'),255,font,anchor='mm')
  elif n==4:d.ellipse((l,t,r,b),outline=255,width=w)
  elif n==5:d.rectangle((l,t,r,b),outline=255,width=R.randint(2,17))
  elif n==6:d.line((8,24,40,24),255,w);d.line((24,8,24,40),255,w)
  elif n==7:d.polygon([(r,t),(r,b),(l,24)],255)
  else:
   for _ in range(R.randint(1,5)):d.line([R.randint(5,42) for i in range(4)],255,w)
 h=R.randint(8,29);im=im.resize((int(h*R.uniform(.7,1.15)),h),Image.Resampling.LANCZOS).point(lambda x:255 if x>R.randint(80,160) else 0)
 if not im.getbbox():return sample(c)
 a=np.asarray(im.crop(im.getbbox()))
 y,x=a.shape
 return a[np.ix_(((np.arange(16)+.5)*y/16).astype(int),((np.arange(16)+.5)*x/16).astype(int))].flatten()
Y=torch.tensor([0]*3600+list(range(1,6))*1000)
X=torch.tensor(np.stack([sample(int(c)) for c in Y]),dtype=torch.float32)/255
nn=torch.nn
model=nn.Sequential(nn.Linear(256,48),nn.ReLU(),nn.Linear(48,24),nn.ReLU(),nn.Linear(24,len(labels)))
opt=torch.optim.AdamW(model.parameters(),lr=.004)
for epoch in range(20):
 for i in torch.randperm(len(Y)).split(128):
  opt.zero_grad();loss=nn.functional.cross_entropy(model(X[i]),Y[i]);loss.backward();opt.step()
layers=[]
for layer in model:
 if isinstance(layer,nn.Linear):
  layers.append([np.round(p.detach().numpy().astype(float),6).tolist() for p in (layer.weight,layer.bias)])
(Path(__file__).resolve().parents[1]/'src/native/icon-weights.json').write_text(json.dumps(dict(labels=labels,layers=layers),separators=(',',':')))
