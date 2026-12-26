/* 同一个面内的图案和小格都在纸面坐标下绘制，折叠时随面刚性移动。 */
(function(global) {
  'use strict';
  const {CELL} = global.SpatialCore;
  const names = {F:'front', B:'back', L:'left', R:'right', U:'top', D:'bottom'};
  const dot = (a,b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const shapes = {
    arrow:[[.18,.43],[.55,.43],[.55,.25],[.85,.5],[.55,.75],[.55,.57],[.18,.57]],
    triangle:[[.5,.2],[.82,.76],[.18,.76]],
    half:[[0,0],[1,0],[0,1]],
    square:[[.24,.24],[.76,.24],[.76,.76],[.24,.76]],
    circle:Array.from({length:48},(_,i) => [.5+.27*Math.cos(i*Math.PI/24), .5+.27*Math.sin(i*Math.PI/24)])
  };
  // The editor SVG and the projected face use exactly the same points.
  function symbolPoints({type,turn}) {
    return shapes[type].map(([x,y]) => [[x,y],[1-y,x],[1-x,1-y],[y,1-x]][turn]);
  }

  const corners = (f,point) => [[0,0],[f.cols,0],[f.cols,f.rows],[0,f.rows]].map(([x,y]) => point(x,y));
  const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);

  // Clip two projected rectangles to find a point where they overlap. The
  // depth of their centres alone can reverse the order of long swinging lids.
  function overlap(a,b) {
    let poly = a;
    const sign = Math.sign(cross(b[0],b[1],b[2]));
    for (let i=0; i<4 && poly.length; i++) {
      const side = p => sign * cross(b[i],b[(i+1)%4],p);
      const next = [];
      let p = poly[poly.length-1], d = side(p);
      for (const q of poly) {
        const e = side(q);
        if ((d < 0) !== (e < 0)) next.push([0,1].map(k => p[k] + (q[k]-p[k])*d/(d-e)));
        if (e >= 0) next.push(q);
        p = q; d = e;
      }
      poly = next;
    }
    if (poly.length < 3 || !poly.some((p,i) => Math.abs(cross(poly[0],p,poly[(i+1)%poly.length])) > .0001)) return null;
    return [0,1].map(k => poly.reduce((s,p) => s+p[k],0)/poly.length);
  }
  function depthAt([a,b,c],p) {
    return a[2]+((b[2]-a[2])*cross(a,p,c) + (c[2]-a[2])*cross(a,b,p))/cross(a,b,c);
  }
  function paintOrder(panels) {
    const behind = panels.map(() => new Set());
    for (let i=0; i<panels.length; i++) {
      for (let j=0; j<i; j++) {
        const a = panels[i].poly, b = panels[j].poly;
        const p = overlap(a,b);
        if (!p) continue;
        if (depthAt(a,p) > depthAt(b,p)) behind[i].add(j);
        else behind[j].add(i);
      }
    }
    const remaining = new Set(panels.keys()), ordered = [];
    while (remaining.size) {
      const next = Array.from(remaining).find(i => !behind[i].size) ?? remaining.values().next().value;
      ordered.push(panels[next]);
      remaining.delete(next);
      for (const deps of behind) deps.delete(next);
    }
    return ordered;
  }

  function projectFaces(net,t,basis,W,H,zoom,perspective) {
    const faces = global.SpatialFoldMotion.pose(net,t);
    const {camPos,right,up} = basis;
    const point = (f,x,y) => f.pStart.map((v,i) => v+x*f.u[i]+y*f.v[i]);
    const all = faces.flatMap(f => corners(f,(x,y) => point(f,x,y)));
    const range = (pts,i) => {
      const values = pts.map(p => p[i]);
      return [Math.min(...values),Math.max(...values)];
    };
    const centre = [0,1,2].map(i => {const [a,b] = range(all,i); return (a+b)*.5;});
    const maxEdge = Math.max(...faces.map(f => Math.max(f.cols,f.rows)));
    const perspectiveFactor = perspective ? .16 / (maxEdge*(2-t)) : 0;
    function cameraPoint(p) {
      const v = p.map((x,i) => x-centre[i]);
      const depth = dot(v,camPos);
      const k = 1/(1-depth*perspectiveFactor);
      // z / w, like x / w and y / w, varies linearly across the projected panel.
      return [dot(v,right)*k,-dot(v,up)*k,depth*k];
    }
    const raw = all.map(cameraPoint);
    const [l,r] = range(raw,0), [a,b] = range(raw,1);
    const scale = zoom*Math.min((W-36)/(r-l), (H-78)/(b-a), .48*Math.min(W,H)/maxEdge);
    function screen(f,x,y) {
      const [sx,sy,z] = cameraPoint(point(f,x,y));
      return [W/2+(sx-(l+r)/2)*scale,H/2+(sy-(a+b)/2)*scale,z];
    }
    const panels = faces.map(face => {
      const at = (x,y) => screen(face,x,y);
      const poly = corners(face,at);
      const area = cross(poly[0],poly[1],poly[2]);
      return {face,poly,at,area};
    }).filter(panel => Math.abs(panel.area) > .01 && (t < 1 || panel.area > 0));
    return paintOrder(panels);
  }

  function path(ctx,pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0],pts[0][1]);
    for (const p of pts.slice(1)) ctx.lineTo(p[0],p[1]);
    ctx.closePath();
  }

  // Leave space for a complete direction marker even on a tilted face.
  function labelPoint(poly,face,at) {
    const x = Math.min(.25,face.cols*.15), y = Math.min(.25,face.rows*.15);
    for (const t of [0,.1,.22,.4]) {
      const p = at(x+(face.cols/2-x)*t,y+(face.rows/2-y)*t);
      if (poly.every((q,i) => {
        const r = poly[(i+1)%4];
        return Math.abs(cross(q,r,p)) > 9.5*Math.hypot(r[0]-q[0],r[1]-q[1]);
      })) return p;
    }
    return null;
  }

  function draw(view, palette) {
    const {ctx,options,width,height} = view;
    const {foldNet:net,foldProgress:t,selectedFaceKey} = options;
    const hits = [];
    ctx.lineJoin = 'round';
    for (const {face,poly,at,area} of projectFaces(net,t,view._getBasis(),width,height,view.getZoom(),options.perspective)) {
      const inside = area < 0;
      const id = face.faceId;
      const light = face.n[2] + .4*(face.n[0]-face.n[1]);
      const shade = light > .7 ? 'top' : light >= 0 ? 'side' : 'shade';
      for (const cell of face.cells) {
        const {vx:x,vy:y,vz:z,r,c,val,faceKey,voxelKey:key} = cell;
        const tile = [at(c,r),at(c+1,r),at(c+1,r+1),at(c,r+1)];
        const selected = selectedFaceKey === faceKey;
        const color = palette[val];
        path(ctx,tile);
        ctx.fillStyle = inside ? '#cbd9eb' : color[shade];
        ctx.fill();
        if (!inside && view.hoverHit?.faceKey === faceKey) {
          ctx.fillStyle = 'rgba(37,99,235,.18)';
          ctx.fill();
        }
        if (face.symbol && !inside) {
          path(ctx,symbolPoints(face.symbol).map(([u,v]) => at(u,v)));
          ctx.fillStyle = ctx.strokeStyle = val === CELL.BLACK ? 'white' : '#192231';
          if (face.symbol.type === 'square') {
            ctx.lineWidth = Math.max(1.5,Math.sqrt(area)*.045);
            ctx.stroke();
          } else ctx.fill();
          path(ctx,tile);
        }
        ctx.strokeStyle = selected ? '#2563eb' : color.stroke;
        ctx.lineWidth = selected ? 3 : 1;
        ctx.stroke();
        hits.push({x,y,z,key,faceId:names[id],faceKey,normal:face.n,val,poly:tile});
      }
      path(ctx,poly);
      ctx.lineWidth = 1.35;
      ctx.strokeStyle = '#475569';
      ctx.stroke();
      if (t < 1) {
        ctx.setLineDash([5,4]);
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 2;
        for (const e of net.creases) {
          if (!e.faces.includes(id)) continue;
          ctx.beginPath();
          const p = at(e.x1-face.x,e.y1-face.y), q = at(e.x2-face.x,e.y2-face.y);
          ctx.moveTo(p[0],p[1]); ctx.lineTo(q[0],q[1]); ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      const label = options.showDirectionMarkers && Math.abs(area) > 1300 && labelPoint(poly,face,at);
      if (label) {
        ctx.save();
        const [u,v] = label;
        ctx.fillStyle = inside ? '#64748b' : id === net.baseFaceId ? '#2563eb' : '#475569';
        ctx.beginPath(); ctx.arc(u,v,9,0,2*Math.PI); ctx.fill();
        ctx.fillStyle = 'white';
        ctx.font = 'bold 11px "Microsoft YaHei",sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(face.name[0],u,v+.5);
        ctx.restore();
      }
    }
    return hits.reverse();
  }
  global.SpatialFoldView = {symbolPoints,projectFaces,draw};
})(typeof window !== 'undefined' ? window : globalThis);
