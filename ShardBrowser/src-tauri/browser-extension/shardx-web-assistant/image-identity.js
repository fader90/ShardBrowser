// Browser-only comparison of already decoded pictures. Never fetches or persists pixels.
(() => {
  "use strict";
  const cache=new WeakMap(), SIDE=32;
  function signature(img) {
    if(!img.complete || !img.naturalWidth || !img.naturalHeight)return null;
    const key=[img.currentSrc || img.src,img.naturalWidth,img.naturalHeight].join("|");
    const previous=cache.get(img);if(previous?.key===key)return previous.value;
    let value=null;
    try {
      const canvas=img.ownerDocument.createElement("canvas");canvas.width=canvas.height=SIDE;
      const ctx=canvas.getContext("2d",{willReadFrequently:true});
      ctx.fillStyle="#fff";ctx.fillRect(0,0,SIDE,SIDE);
      ctx.drawImage(img,0,0,SIDE,SIDE);
      const pixels=ctx.getImageData(0,0,SIDE,SIDE).data;
      let sum=0,squares=0;
      for(let i=0;i<pixels.length;i+=4) {
        const gray=(pixels[i]+pixels[i+1]+pixels[i+2])/3;
        sum+=gray;squares+=gray*gray;
      }
      const count=SIDE*SIDE;
      value={pixels,aspect:img.naturalWidth/img.naturalHeight,variance:squares/count-(sum/count)**2};
    } catch {
      // CORS/decoder/canvas failures must keep both images, never discard a backup.
    }
    cache.set(img,{key,value});return value;
  }
  function same(a,b) {
    if(!a || !b || Math.abs(a.aspect/b.aspect-1)>.02 || Math.min(a.variance,b.variance)<100)return false;
    let absolute=0,squares=0,large=0;
    for(let i=0;i<a.pixels.length;i+=4)for(let channel=0;channel<3;channel++) {
      const delta=Math.abs(a.pixels[i+channel]-b.pixels[i+channel]);
      absolute+=delta;squares+=delta*delta;if(delta>64)large++;
    }
    const count=SIDE*SIDE*3;
    // Conservative thumbnail comparison, not general-purpose visual similarity.
    return absolute/count<=9 && Math.sqrt(squares/count)<=14 && large/count<=.005;
  }
  globalThis.ShardXImageIdentity={signature,same};
})();
