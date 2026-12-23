"""Train a small logistic classifier for horizontal GUI tracks, using synthetic hover crops."""
import json
from pathlib import Path
import numpy as np
import cv2
rng=np.random.default_rng(345)
def sample(i):
    image=np.full((25,96),rng.integers(10,246),np.float32)
    color=255 if image[0,0]<128 else 0
    k=i%6
    if k<2:
        h=int(rng.integers(1,6))
        image[12-h:13+h,:]=color
        if k: cv2.circle(image,(int(rng.integers(10,85)),12),8,color,-1)
    elif k==2: image[12:]=color
    elif k==3:
        for x in range(0,96,12): image[9:16,x:x+5]=color
    elif k==4: image[2:23]=color
    else: cv2.line(image,(0,4),(95,20),color,3)
    image+=rng.normal(0,5,image.shape)
    diff=np.abs(image-(image[:1]+image[-1:])/2)
    return (diff>35).mean(axis=1)
X=np.stack([sample(i) for i in range(1800)])
X=np.c_[X,np.ones(len(X))]
y=(np.arange(len(X))%6<2).astype(float)
w=np.zeros(26)
for i in range(800):
    w+=X[:1500].T@(y[:1500]-1/(1+np.exp(-X[:1500]@w)))/1500
print('held-out synthetic',np.mean((X[1500:]@w>2)==y[1500:]))
Path('src/native/track-weights.mjs').write_text('export default '+json.dumps(w.round(6).tolist())+'\n')
