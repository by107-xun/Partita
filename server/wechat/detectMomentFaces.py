"""One-shot local rectangle detection. No recognition, vectors, files or network."""
import json
import sys

def main():
    try:
        import cv2
        import numpy as np
        cv2.setNumThreads(1)
        data=sys.stdin.buffer.read(256*1024+1)
        if not data or len(data)>256*1024:
            raise ValueError("bad_image")
        image=cv2.imdecode(np.frombuffer(data,dtype=np.uint8),cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("bad_image")
        h,w=image.shape[:2]
        if w*h>1024*1024:
            raise ValueError("bad_image")
        gray=cv2.equalizeHist(cv2.cvtColor(image,cv2.COLOR_BGR2GRAY))
        detector=cv2.CascadeClassifier(cv2.data.haarcascades+"haarcascade_frontalface_default.xml")
        if detector.empty():
            raise ValueError("detector_missing")
        rects=detector.detectMultiScale(gray,scaleFactor=1.1,minNeighbors=5,minSize=(24,24))
        boxes=[]
        for x,y,bw,bh in sorted(rects,key=lambda r:(int(r[1]),int(r[0])))[:30]:
            left=max(0,int(x-bw*.2));top=max(0,int(y-bh*.25))
            right=min(w,int(x+bw*1.2));bottom=min(h,int(y+bh*1.25))
            boxes.append(dict(x=left/w,y=top/h,w=(right-left)/w,h=(bottom-top)/h))
        print(json.dumps(dict(detector="ready",candidates=boxes)))
    except Exception:
        print(json.dumps(dict(detector="unavailable",candidates=[])))

if __name__=="__main__":
    main()
