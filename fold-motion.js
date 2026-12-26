/* 沿展开图的五条折痕转动六个刚性面，进度 0 为平铺，1 为闭合。 */
(function (global) {
  'use strict';

  function pose(net, t) {
    const faces = net.faces.map(f => ({
      ...f, pStart:f.pStart.slice(), u:f.u.slice(), v:f.v.slice(), n:f.n.slice()
    }));
    if (t >= 1) return faces;
    t = Math.max(0, t || 0);
    const byId = new Map(faces.map(f => [f.faceId, f]));

    // buildNet 按从基准面向外的顺序记录折痕。每次沿父面当前的边转，
    // 即使旋转过整张纸，也用纸上的实际折痕位置判断子面在哪一侧。
    for (const {faces:[parentId, childId], x1, y1, x2} of net.creases) {
      const parent = byId.get(parentId), child = byId.get(childId);
      const vertical = x1 === x2;
      const positive = vertical ? child.x === x1 : child.y === y1;
      // 长方体两排阶梯若同步合拢，长边可能在最后一段穿过另一端。
      // 让连接两排的那条折痕略微先折，起始速度不变，闭合时平滑减速。
      const bridge = net.preset.id === 'cuboid-stair' && (net.rotSteps % 2 ? vertical : !vertical);
      const angle = (bridge ? t + t*t*(1-t) : t) * Math.PI / 2;
      const cos = Math.cos(angle), s = Math.sin(positive ? angle : -angle);
      const across = vertical ? 'u' : 'v';
      const along = vertical ? 'v' : 'u';
      child[along] = parent[along].slice();
      child[across] = parent[across].map((v,i) => cos*v - s*parent.n[i]);
      child.n = parent.n.map((v,i) => cos*v + s*parent[across][i]);

      // 两面共用折痕端点。从父面左上角走到该点，再沿子面走到其左上角。
      child.pStart = parent.pStart.map((v,i) => v +
        (x1-parent.x)*parent.u[i] + (y1-parent.y)*parent.v[i] +
        (child.x-x1)*child.u[i] + (child.y-y1)*child.v[i]);
    }
    return faces;
  }

  global.SpatialFoldMotion = {pose};
})(typeof window !== 'undefined' ? window : globalThis);
