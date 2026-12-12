import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function uid(prefix = 'cr') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function num(v, fallback = 0) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function str(v, fallback = '') {
  return typeof v === 'string' ? v : v == null ? fallback : String(v);
}

function escXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function color(v, fallback = '#000000') {
  const s = str(v, fallback).trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return s;
  if (/^(rgb|hsl)a?\(/.test(s)) return s;
  if (/^[a-zA-Z]+$/.test(s)) return s;
  return fallback;
}

/* ------------------------------------------------------------------ schema */

export const CREATIVE_CAPABILITIES = {
  vector: {
    name: 'CorelDraw-like Vector Studio',
    description: 'Instruction-based 2D vector/raster design engine. Creates SVG/PNG with layers, shapes, paths, text, gradients, and transforms.',
    formats: ['svg', 'png', 'json'],
    operations: ['create_document', 'add_layer', 'add_shape', 'add_text', 'add_path', 'add_image', 'group', 'transform', 'style', 'export'],
  },
  threeD: {
    name: 'Blender-like 3D Studio',
    description: 'Instruction-based 3D scene engine. Creates scenes with meshes, lights, cameras, materials, keyframes and renders to PNG/SVG or frame sequences.',
    formats: ['png', 'svg', 'json', 'obj'],
    operations: ['create_scene', 'add_mesh', 'add_light', 'set_camera', 'set_material', 'add_keyframe', 'render', 'export'],
  },
  audio: {
    name: 'Audio Studio',
    description: 'Procedural audio engine. Generates WAV audio from instructions: tones, chords, noise, envelopes, drums, melodies, and mixing.',
    formats: ['wav', 'json'],
    operations: ['create_track', 'add_tone', 'add_noise', 'add_drum', 'add_melody', 'mix', 'export'],
  },
  compose: {
    name: 'Compositor',
    description: 'Combines rendered frames/images with audio into a video when ffmpeg is available, otherwise produces an HTML player bundle.',
    formats: ['mp4', 'webm', 'html', 'json'],
    operations: ['compose_video'],
  },
};

export function getCreativeCapabilities() {
  return CREATIVE_CAPABILITIES;
}

/* -------------------------------------------------------------- 2D Vector */

function defaultDoc() {
  return {
    width: 1280,
    height: 720,
    background: '#ffffff',
    layers: [{ id: 'layer_1', name: 'Layer 1', visible: true, opacity: 1, elements: [] }],
  };
}

function ensureLayer(doc, layerId) {
  if (!doc.layers?.length) doc.layers = defaultDoc().layers;
  let layer = layerId ? doc.layers.find((l) => l.id === layerId || l.name === layerId) : doc.layers[doc.layers.length - 1];
  if (!layer) {
    layer = { id: layerId || uid('layer'), name: str(layerId, `Layer ${doc.layers.length + 1}`), visible: true, opacity: 1, elements: [] };
    doc.layers.push(layer);
  }
  if (!Array.isArray(layer.elements)) layer.elements = [];
  return layer;
}

function applyTransform(el) {
  const t = el.transform || {};
  const parts = [];
  const tx = num(t.x ?? t.translateX, 0);
  const ty = num(t.y ?? t.translateY, 0);
  if (tx || ty) parts.push(`translate(${tx} ${ty})`);
  const rot = num(t.rotate ?? t.rotation, 0);
  if (rot) parts.push(`rotate(${rot} ${num(t.cx, 0)} ${num(t.cy, 0)})`);
  const sx = num(t.scaleX ?? t.scale, 1);
  const sy = num(t.scaleY ?? t.scale, 1);
  if (sx !== 1 || sy !== 1) parts.push(`scale(${sx} ${sy})`);
  const skewX = num(t.skewX, 0);
  const skewY = num(t.skewY, 0);
  if (skewX) parts.push(`skewX(${skewX})`);
  if (skewY) parts.push(`skewY(${skewY})`);
  return parts.length ? ` transform="${parts.join(' ')}"` : '';
}

function styleAttrs(el) {
  const s = el.style || el;
  const fill = s.fill === 'none' ? 'none' : color(s.fill, el.type === 'text' ? '#111827' : '#3b82f6');
  const stroke = s.stroke ? color(s.stroke, 'none') : (el.type === 'line' || el.type === 'path' && !s.fill ? '#111827' : 'none');
  const strokeWidth = num(s.strokeWidth ?? s.stroke_width, stroke !== 'none' ? 2 : 0);
  const opacity = clamp(num(s.opacity, 1), 0, 1);
  const fillOpacity = clamp(num(s.fillOpacity, 1), 0, 1);
  const strokeOpacity = clamp(num(s.strokeOpacity, 1), 0, 1);
  const rx = num(s.rx ?? s.cornerRadius, 0);
  let attrs = ` fill="${escXml(fill)}" stroke="${escXml(stroke)}" stroke-width="${strokeWidth}"`;
  if (opacity !== 1) attrs += ` opacity="${opacity}"`;
  if (fillOpacity !== 1) attrs += ` fill-opacity="${fillOpacity}"`;
  if (strokeOpacity !== 1) attrs += ` stroke-opacity="${strokeOpacity}"`;
  if (s.dashArray) attrs += ` stroke-dasharray="${escXml(str(s.dashArray))}"`;
  if (s.lineCap) attrs += ` stroke-linecap="${escXml(str(s.lineCap))}"`;
  if (s.lineJoin) attrs += ` stroke-linejoin="${escXml(str(s.lineJoin))}"`;
  return { attrs, rx };
}

function renderElement(el, defs, docWidth, docHeight) {
  if (!el || el.visible === false) return '';
  const t = applyTransform(el);
  const { attrs, rx } = styleAttrs(el);
  const idAttr = el.id ? ` id="${escXml(str(el.id))}"` : '';
  switch (el.type) {
    case 'rect':
    case 'rectangle': {
      const x = num(el.x, 0), y = num(el.y, 0), w = num(el.width, 100), h = num(el.height, 100);
      const r = num(el.rx ?? el.cornerRadius, rx);
      return `<rect${idAttr} x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"${attrs}${t}/>`;
    }
    case 'circle': {
      return `<circle${idAttr} cx="${num(el.cx ?? el.x, 50)}" cy="${num(el.cy ?? el.y, 50)}" r="${num(el.r ?? el.radius, 40)}"${attrs}${t}/>`;
    }
    case 'ellipse': {
      return `<ellipse${idAttr} cx="${num(el.cx ?? el.x, 50)}" cy="${num(el.cy ?? el.y, 50)}" rx="${num(el.rx ?? el.width / 2, 50)}" ry="${num(el.ry ?? el.height / 2, 30)}"${attrs}${t}/>`;
    }
    case 'line': {
      return `<line${idAttr} x1="${num(el.x1, 0)}" y1="${num(el.y1, 0)}" x2="${num(el.x2, 100)}" y2="${num(el.y2, 100)}"${attrs}${t}/>`;
    }
    case 'polyline':
    case 'polygon': {
      const pts = Array.isArray(el.points) ? el.points.map((p) => Array.isArray(p) ? p.join(',') : `${num(p.x)},${num(p.y)}`).join(' ') : '';
      const tag = el.type === 'polygon' ? 'polygon' : 'polyline';
      return `<${tag}${idAttr} points="${escXml(pts)}"${attrs}${t}/>`;
    }
    case 'path': {
      return `<path${idAttr} d="${escXml(str(el.d || el.path, 'M0 0'))}"${attrs}${t}/>`;
    }
    case 'text': {
      const x = num(el.x, 0), y = num(el.y, 0);
      const fontSize = num(el.fontSize ?? el.size, 32);
      const fontFamily = escXml(str(el.fontFamily ?? el.font, 'Arial, sans-serif'));
      const fontWeight = escXml(str(el.fontWeight ?? el.weight, 'normal'));
      const anchor = escXml(str(el.textAnchor ?? el.anchor, 'start'));
      const fill = color(el.fill ?? el.style?.fill, '#111827');
      const opacity = clamp(num(el.opacity ?? el.style?.opacity, 1), 0, 1);
      return `<text${idAttr} x="${x}" y="${y}" font-size="${fontSize}" font-family="${fontFamily}" font-weight="${fontWeight}" text-anchor="${anchor}" fill="${escXml(fill)}" opacity="${opacity}"${t}>${escXml(str(el.text ?? el.content, ''))}</text>`;
    }
    case 'image': {
      const href = escXml(str(el.href ?? el.src ?? el.url, ''));
      if (!href) return '';
      return `<image${idAttr} x="${num(el.x, 0)}" y="${num(el.y, 0)}" width="${num(el.width, 100)}" height="${num(el.height, 100)}" href="${href}"${t}/>`;
    }
    case 'group': {
      const children = (el.children || el.elements || []).map((c) => renderElement(c, defs, docWidth, docHeight)).filter(Boolean).join('\n');
      return `<g${idAttr}${attrs}${t}>${children}</g>`;
    }
    default:
      return '';
  }
}

export function renderVectorDocument(docInput) {
  const doc = { ...defaultDoc(), ...(docInput || {}) };
  const width = clamp(num(doc.width, 1280), 1, 8000);
  const height = clamp(num(doc.height, 720), 1, 8000);
  const background = color(doc.background, '#ffffff');
  const defs = [];
  if (Array.isArray(doc.gradients)) {
    for (const g of doc.gradients) {
      if (!g?.id) continue;
      if (g.type === 'radial') {
        const stops = (g.stops || []).map((s) => `<stop offset="${clamp(num(s.offset, 0), 0, 100)}%" stop-color="${escXml(color(s.color, '#000'))}" stop-opacity="${clamp(num(s.opacity, 1), 0, 1)}"/>`).join('');
        defs.push(`<radialGradient id="${escXml(g.id)}" cx="${num(g.cx, 50)}%" cy="${num(g.cy, 50)}%" r="${num(g.r, 50)}%">${stops}</radialGradient>`);
      } else {
        const stops = (g.stops || []).map((s) => `<stop offset="${clamp(num(s.offset, 0), 0, 100)}%" stop-color="${escXml(color(s.color, '#000'))}" stop-opacity="${clamp(num(s.opacity, 1), 0, 1)}"/>`).join('');
        defs.push(`<linearGradient id="${escXml(g.id)}" x1="${num(g.x1, 0)}%" y1="${num(g.y1, 0)}%" x2="${num(g.x2, 100)}%" y2="${num(g.y2, 0)}%">${stops}</linearGradient>`);
      }
    }
  }
  const layers = (doc.layers || []).map((layer) => {
    if (layer.visible === false) return '';
    const opacity = clamp(num(layer.opacity, 1), 0, 1);
    const body = (layer.elements || []).map((el) => renderElement(el, defs, width, height)).filter(Boolean).join('\n');
    return `<g id="${escXml(str(layer.id || layer.name, uid('layer')))}" opacity="${opacity}">${body}</g>`;
  }).filter(Boolean).join('\n');
  const defsBlock = defs.length ? `<defs>${defs.join('\n')}</defs>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n${defsBlock}\n<rect width="100%" height="100%" fill="${escXml(background)}"/>\n${layers}\n</svg>`;
}

export function applyVectorInstructions(docInput, instructions) {
  const doc = { ...defaultDoc(), ...(docInput || {}) };
  if (!Array.isArray(doc.layers)) doc.layers = defaultDoc().layers;
  const ops = Array.isArray(instructions) ? instructions : [instructions];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const action = str(op.op ?? op.action ?? op.type, '').toLowerCase();
    if (action === 'create_document' || action === 'document') {
      if (op.width) doc.width = clamp(num(op.width, doc.width), 1, 8000);
      if (op.height) doc.height = clamp(num(op.height, doc.height), 1, 8000);
      if (op.background) doc.background = color(op.background, doc.background);
      if (Array.isArray(op.layers)) doc.layers = op.layers;
    } else if (action === 'add_layer') {
      doc.layers.push({ id: str(op.id, uid('layer')), name: str(op.name, `Layer ${doc.layers.length + 1}`), visible: op.visible !== false, opacity: clamp(num(op.opacity, 1), 0, 1), elements: [] });
    } else if (action === 'add_gradient') {
      if (!Array.isArray(doc.gradients)) doc.gradients = [];
      doc.gradients.push(op.gradient ?? op);
    } else if (action === 'add_element' || action === 'add_shape' || action === 'add_text' || action === 'add_path' || action === 'add_image' || action === 'add_group') {
      const layer = ensureLayer(doc, op.layer ?? op.layerId);
      const element = op.element ?? { ...op };
      if (!element.type) {
        if (action === 'add_text') element.type = 'text';
        else if (action === 'add_path') element.type = 'path';
        else if (action === 'add_image') element.type = 'image';
        else if (action === 'add_group') element.type = 'group';
      }
      layer.elements.push(element);
    } else if (action === 'clear') {
      const layer = ensureLayer(doc, op.layer ?? op.layerId);
      layer.elements = [];
    } else if (action === 'set_background') {
      doc.background = color(op.color ?? op.background, doc.background);
    }
  }
  return doc;
}
/* ------------------------------------------------------------------ 3D */

function defaultScene() {
  return {
    width: 1280,
    height: 720,
    background: '#0f172a',
    camera: { position: [4, 3, 6], target: [0, 0, 0], fov: 50 },
    lights: [{ type: 'directional', direction: [-1, -1, -1], intensity: 1, color: '#ffffff' }],
    objects: [],
  };
}

function v3(a, b, fn) { return [fn(a[0], b[0]), fn(a[1], b[1]), fn(a[2], b[2])]; }
function add3(a, b) { return v3(a, b, (x, y) => x + y); }
function sub3(a, b) { return v3(a, b, (x, y) => x - y); }
function mul3(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function len3(a) { return Math.sqrt(dot3(a, a)) || 1; }
function norm3(a) { const l = len3(a); return [a[0] / l, a[1] / l, a[2] / l]; }
function rotX(p, a) { const c = Math.cos(a), s = Math.sin(a); return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c]; }
function rotY(p, a) { const c = Math.cos(a), s = Math.sin(a); return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c]; }
function rotZ(p, a) { const c = Math.cos(a), s = Math.sin(a); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]]; }

function transformPoint(p, obj) {
  let [x, y, z] = p;
  const scale = obj.scale ?? [1, 1, 1];
  const sx = Array.isArray(scale) ? num(scale[0], 1) : num(scale, 1);
  const sy = Array.isArray(scale) ? num(scale[1], 1) : num(scale, 1);
  const sz = Array.isArray(scale) ? num(scale[2], 1) : num(scale, 1);
  let pt = [x * sx, y * sy, z * sz];
  const r = obj.rotation ?? [0, 0, 0];
  pt = rotX(pt, num(r[0], 0) * Math.PI / 180);
  pt = rotY(pt, num(r[1], 0) * Math.PI / 180);
  pt = rotZ(pt, num(r[2], 0) * Math.PI / 180);
  const pos = obj.position ?? [0, 0, 0];
  return [pt[0] + num(pos[0], 0), pt[1] + num(pos[1], 0), pt[2] + num(pos[2], 0)];
}

function makeBox(w, h, d) {
  const x = w / 2, y = h / 2, z = d / 2;
  const v = [[-x,-y,-z],[x,-y,-z],[x,y,-z],[-x,y,-z],[-x,-y,z],[x,-y,z],[x,y,z],[-x,y,z]];
  const faces = [[0,1,2,3],[4,5,6,7],[0,1,5,4],[2,3,7,6],[1,2,6,5],[0,3,7,4]];
  return { vertices: v, faces };
}

function makePlane(w, d) {
  const x = w / 2, z = d / 2;
  return { vertices: [[-x,0,-z],[x,0,-z],[x,0,z],[-x,0,z]], faces: [[0,1,2,3]] };
}

function makeSphere(r, segments = 12, rings = 8) {
  const vertices = [];
  const faces = [];
  for (let y = 0; y <= rings; y++) {
    const v = y / rings;
    const phi = v * Math.PI;
    for (let x = 0; x <= segments; x++) {
      const u = x / segments;
      const theta = u * Math.PI * 2;
      vertices.push([r * Math.cos(theta) * Math.sin(phi), r * Math.cos(phi), r * Math.sin(theta) * Math.sin(phi)]);
    }
  }
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < segments; x++) {
      const a = y * (segments + 1) + x;
      const b = a + segments + 1;
      faces.push([a, b, a + 1]);
      faces.push([b, b + 1, a + 1]);
    }
  }
  return { vertices, faces };
}

function makeCylinder(radiusTop, radiusBottom, height, segments = 16) {
  const vertices = [];
  const faces = [];
  const yTop = height / 2, yBottom = -height / 2;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    vertices.push([Math.cos(a) * radiusTop, yTop, Math.sin(a) * radiusTop]);
    vertices.push([Math.cos(a) * radiusBottom, yBottom, Math.sin(a) * radiusBottom]);
  }
  const topCenter = vertices.length; vertices.push([0, yTop, 0]);
  const bottomCenter = vertices.length; vertices.push([0, yBottom, 0]);
  for (let i = 0; i < segments; i++) {
    const ni = (i + 1) % segments;
    const t0 = i * 2, b0 = i * 2 + 1, t1 = ni * 2, b1 = ni * 2 + 1;
    faces.push([t0, b0, t1]);
    faces.push([b0, b1, t1]);
    faces.push([topCenter, t1, t0]);
    faces.push([bottomCenter, b0, b1]);
  }
  return { vertices, faces };
}

function meshForObject(obj) {
  const type = str(obj.type ?? obj.mesh ?? 'box').toLowerCase();
  if (type === 'box' || type === 'cube') return makeBox(num(obj.width ?? obj.size, 1), num(obj.height ?? obj.size, 1), num(obj.depth ?? obj.size, 1));
  if (type === 'plane' || type === 'floor') return makePlane(num(obj.width ?? obj.size, 2), num(obj.depth ?? obj.size, 2));
  if (type === 'sphere') return makeSphere(num(obj.radius ?? obj.size ?? 0.5, 0.5), clamp(num(obj.segments, 14), 6, 32), clamp(num(obj.rings, 10), 4, 24));
  if (type === 'cylinder') return makeCylinder(num(obj.radiusTop ?? obj.radius ?? 0.5, 0.5), num(obj.radiusBottom ?? obj.radius ?? 0.5, 0.5), num(obj.height ?? 1, 1), clamp(num(obj.segments, 16), 6, 32));
  if (type === 'cone') return makeCylinder(num(obj.radiusTop ?? 0, 0), num(obj.radiusBottom ?? obj.radius ?? 0.5, 0.5), num(obj.height ?? 1, 1), clamp(num(obj.segments, 16), 6, 32));
  return makeBox(num(obj.width ?? 1, 1), num(obj.height ?? 1, 1), num(obj.depth ?? 1, 1));
}

function projectPoint(p, camera, width, height) {
  const camPos = camera.position ?? [4, 3, 6];
  const target = camera.target ?? [0, 0, 0];
  const fov = clamp(num(camera.fov, 50), 10, 120) * Math.PI / 180;
  const forward = norm3(sub3(target, camPos));
  const right = norm3(cross3(forward, [0, 1, 0]));
  const up = cross3(right, forward);
  const rel = sub3(p, camPos);
  const cx = dot3(rel, right);
  const cy = dot3(rel, up);
  const cz = dot3(rel, forward);
  const near = 0.1;
  if (cz < near) return null;
  const aspect = width / height;
  const f = 1 / Math.tan(fov / 2);
  const xNdc = (cx * f / aspect) / cz;
  const yNdc = (cy * f) / cz;
  return { x: (xNdc * 0.5 + 0.5) * width, y: (1 - (yNdc * 0.5 + 0.5)) * height, z: cz };
}

function shadeColor(base, normal, lights) {
  const baseRgb = parseHexColor(base);
  let intensity = 0.18; // ambient
  for (const light of lights || []) {
    const dir = norm3((light.direction ?? [-1, -1, -1]).map((n) => -num(n, 0)));
    const diff = Math.max(0, dot3(normal, dir));
    intensity += diff * clamp(num(light.intensity, 1), 0, 4);
  }
  intensity = clamp(intensity, 0, 1.8);
  const r = clamp(Math.round(baseRgb[0] * intensity), 0, 255);
  const g = clamp(Math.round(baseRgb[1] * intensity), 0, 255);
  const b = clamp(Math.round(baseRgb[2] * intensity), 0, 255);
  return `rgb(${r},${g},${b})`;
}

function parseHexColor(c) {
  const s = color(c, '#888888');
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) return [parseInt(h[0]+h[0],16), parseInt(h[1]+h[1],16), parseInt(h[2]+h[2],16)];
    if (h.length >= 6) return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16)];
  }
  const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return [136, 136, 136];
}

export function renderSceneToSvg(sceneInput) {
  const scene = { ...defaultScene(), ...(sceneInput || {}) };
  const width = clamp(num(scene.width, 1280), 1, 4000);
  const height = clamp(num(scene.height, 720), 1, 4000);
  const camera = scene.camera || defaultScene().camera;
  const lights = Array.isArray(scene.lights) ? scene.lights : defaultScene().lights;
  const polygons = [];

  for (const obj of scene.objects || []) {
    if (obj.visible === false) continue;
    const mesh = meshForObject(obj);
    const material = obj.material || {};
    const baseColor = color(material.color ?? obj.color, '#60a5fa');
    const worldVerts = mesh.vertices.map((v) => transformPoint(v, obj));
    for (const face of mesh.faces) {
      const pts = face.map((idx) => worldVerts[idx]).filter(Boolean);
      if (pts.length < 3) continue;
      const n = norm3(cross3(sub3(pts[1], pts[0]), sub3(pts[2], pts[0])));
      const center = pts.reduce((acc, p) => add3(acc, p), [0,0,0]).map((v) => v / pts.length);
      const viewDir = norm3(sub3(camera.position ?? [4,3,6], center));
      if (dot3(n, viewDir) <= 0 && !material.doubleSided) continue;
      const projected = pts.map((p) => projectPoint(p, camera, width, height));
      if (projected.some((p) => !p)) continue;
      const depth = projected.reduce((a, p) => a + p.z, 0) / projected.length;
      const fill = shadeColor(baseColor, n, lights);
      const stroke = material.wireframe ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.08)';
      polygons.push({ depth, points: projected.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' '), fill, stroke, opacity: clamp(num(material.opacity, 1), 0, 1) });
    }
  }

  polygons.sort((a, b) => b.depth - a.depth);
  const bg = escXml(color(scene.background, '#0f172a'));
  const body = polygons.map((p) => `<polygon points="${p.points}" fill="${escXml(p.fill)}" stroke="${escXml(p.stroke)}" stroke-width="1" fill-opacity="${p.opacity}" />`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n<rect width="100%" height="100%" fill="${bg}"/>\n${body}\n</svg>`;
}

export function apply3DInstructions(sceneInput, instructions) {
  const scene = { ...defaultScene(), ...(sceneInput || {}) };
  if (!Array.isArray(scene.objects)) scene.objects = [];
  if (!Array.isArray(scene.lights)) scene.lights = [];
  const ops = Array.isArray(instructions) ? instructions : [instructions];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const action = str(op.op ?? op.action ?? op.type, '').toLowerCase();
    if (action === 'create_scene' || action === 'scene') {
      if (op.width) scene.width = clamp(num(op.width, scene.width), 1, 4000);
      if (op.height) scene.height = clamp(num(op.height, scene.height), 1, 4000);
      if (op.background) scene.background = color(op.background, scene.background);
      if (op.camera) scene.camera = { ...scene.camera, ...op.camera };
      if (Array.isArray(op.lights)) scene.lights = op.lights;
      if (Array.isArray(op.objects)) scene.objects = op.objects;
    } else if (action === 'set_camera') {
      scene.camera = { ...scene.camera, ...(op.camera ?? op) };
    } else if (action === 'add_light') {
      scene.lights.push(op.light ?? { type: str(op.lightType, 'directional'), direction: op.direction ?? [-1,-1,-1], intensity: num(op.intensity, 1), color: color(op.color, '#ffffff') });
    } else if (action === 'add_object' || action === 'add_mesh') {
      const obj = op.object ?? { ...op };
      if (!obj.id) obj.id = uid('obj');
      scene.objects.push(obj);
    } else if (action === 'clear_objects') {
      scene.objects = [];
    } else if (action === 'set_background') {
      scene.background = color(op.color ?? op.background, scene.background);
    }
  }
  return scene;
}
/* ------------------------------------------------------------------ PNG helpers (simple raster from SVG not supported here; we rasterize 3D directly and provide SVG everywhere) */

function crc32(buf) {
  let c = ~0 >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (~c) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

export function encodeRgbaToPng(width, height, rgba) {
  const w = Math.max(1, width|0), h = Math.max(1, height|0);
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter none
    for (let x = 0; x < w; x++) {
      const src = (y * w + x) * 4;
      const dst = y * (w * 4 + 1) + 1 + x * 4;
      raw[dst] = rgba[src] ?? 0;
      raw[dst+1] = rgba[src+1] ?? 0;
      raw[dst+2] = rgba[src+2] ?? 0;
      raw[dst+3] = rgba[src+3] ?? 255;
    }
  }
  // zlib store blocks (uncompressed) for simplicity/reliability without deps
  const zlibHeader = Buffer.from([0x78, 0x01]);
  const blocks = [];
  const max = 65535;
  for (let i = 0; i < raw.length; i += max) {
    const chunk = raw.subarray(i, i + max);
    const isLast = i + max >= raw.length ? 1 : 0;
    const block = Buffer.alloc(5 + chunk.length);
    block[0] = isLast;
    block.writeUInt16LE(chunk.length, 1);
    block.writeUInt16LE(0xffff ^ chunk.length, 3);
    chunk.copy(block, 5);
    blocks.push(block);
  }
  const adler = adler32(raw);
  const adlerBuf = Buffer.alloc(4); adlerBuf.writeUInt32BE(adler >>> 0, 0);
  const idat = Buffer.concat([zlibHeader, ...blocks, adlerBuf]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8]=8; ihdr[9]=6; ihdr[10]=0; ihdr[11]=0; ihdr[12]=0;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) { a = (a + buf[i]) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

export function rasterizeSceneToPng(sceneInput) {
  const scene = { ...defaultScene(), ...(sceneInput || {}) };
  const width = clamp(num(scene.width, 960), 1, 1920);
  const height = clamp(num(scene.height, 540), 1, 1080);
  const camera = scene.camera || defaultScene().camera;
  const lights = Array.isArray(scene.lights) ? scene.lights : defaultScene().lights;
  const rgba = new Uint8Array(width * height * 4);
  const zbuf = new Float32Array(width * height).fill(Infinity);
  const bg = parseHexColor(scene.background ?? '#0f172a');
  for (let i = 0; i < width * height; i++) { rgba[i*4]=bg[0]; rgba[i*4+1]=bg[1]; rgba[i*4+2]=bg[2]; rgba[i*4+3]=255; }

  function put(x, y, z, r, g, b, a=255) {
    const xi = x|0, yi = y|0;
    if (xi < 0 || yi < 0 || xi >= width || yi >= height) return;
    const idx = yi * width + xi;
    if (z >= zbuf[idx]) return;
    zbuf[idx] = z;
    const o = idx * 4;
    const alpha = a / 255;
    rgba[o] = Math.round(r * alpha + rgba[o] * (1 - alpha));
    rgba[o+1] = Math.round(g * alpha + rgba[o+1] * (1 - alpha));
    rgba[o+2] = Math.round(b * alpha + rgba[o+2] * (1 - alpha));
    rgba[o+3] = 255;
  }

  function fillTri(p0,p1,p2,r,g,b,a) {
    const minX = Math.max(0, Math.floor(Math.min(p0.x,p1.x,p2.x)));
    const maxX = Math.min(width-1, Math.ceil(Math.max(p0.x,p1.x,p2.x)));
    const minY = Math.max(0, Math.floor(Math.min(p0.y,p1.y,p2.y)));
    const maxY = Math.min(height-1, Math.ceil(Math.max(p0.y,p1.y,p2.y)));
    const area = (p1.y-p2.y)*(p0.x-p2.x)+(p2.x-p1.x)*(p0.y-p2.y);
    if (Math.abs(area) < 1e-6) return;
    for (let y=minY; y<=maxY; y++) {
      for (let x=minX; x<=maxX; x++) {
        const w0 = ((p1.y-p2.y)*(x-p2.x)+(p2.x-p1.x)*(y-p2.y))/area;
        const w1 = ((p2.y-p0.y)*(x-p2.x)+(p0.x-p2.x)*(y-p2.y))/area;
        const w2 = 1-w0-w1;
        if (w0>=0 && w1>=0 && w2>=0) {
          const z = w0*p0.z + w1*p1.z + w2*p2.z;
          put(x,y,z,r,g,b,a);
        }
      }
    }
  }

  for (const obj of scene.objects || []) {
    if (obj.visible === false) continue;
    const mesh = meshForObject(obj);
    const material = obj.material || {};
    const baseColor = color(material.color ?? obj.color, '#60a5fa');
    const baseRgb = parseHexColor(baseColor);
    const worldVerts = mesh.vertices.map((v) => transformPoint(v, obj));
    for (const face of mesh.faces) {
      const pts = face.map((idx) => worldVerts[idx]).filter(Boolean);
      if (pts.length < 3) continue;
      const n = norm3(cross3(sub3(pts[1], pts[0]), sub3(pts[2], pts[0])));
      const center = pts.reduce((acc,p)=>add3(acc,p),[0,0,0]).map(v=>v/pts.length);
      const viewDir = norm3(sub3(camera.position ?? [4,3,6], center));
      if (dot3(n, viewDir) <= 0 && !material.doubleSided) continue;
      const projected = pts.map((p) => projectPoint(p, camera, width, height));
      if (projected.some((p) => !p)) continue;
      let intensity = 0.18;
      for (const light of lights) { const dir = norm3((light.direction ?? [-1,-1,-1]).map(n=>-num(n,0))); intensity += Math.max(0,dot3(n,dir))*clamp(num(light.intensity,1),0,4); }
      intensity = clamp(intensity,0,1.8);
      const r = clamp(Math.round(baseRgb[0]*intensity),0,255);
      const g = clamp(Math.round(baseRgb[1]*intensity),0,255);
      const b = clamp(Math.round(baseRgb[2]*intensity),0,255);
      const a = Math.round(clamp(num(material.opacity,1),0,1)*255);
      for (let i=1; i<projected.length-1; i++) fillTri(projected[0], projected[i], projected[i+1], r,g,b,a);
    }
  }
  return encodeRgbaToPng(width, height, rgba);
}
/* ------------------------------------------------------------------ Audio */

function defaultAudio() {
  return { sampleRate: 44100, duration: 4, channels: 2, tracks: [] };
}

function noteToFreq(note) {
  if (typeof note === 'number') return note;
  const m = String(note).trim().match(/^([A-Ga-g])([#b]?)(-?\d+)$/);
  if (!m) return 440;
  const semis = { C:0,D:2,E:4,F:5,G:7,A:9,B:11 };
  let s = semis[m[1].toUpperCase()] ?? 9;
  if (m[2] === '#') s += 1;
  if (m[2] === 'b') s -= 1;
  const octave = Number(m[3]);
  return 440 * Math.pow(2, (s - 9 + (octave - 4) * 12) / 12);
}

function waveSample(type, phase) {
  const p = phase % 1;
  switch (type) {
    case 'square': return p < 0.5 ? 1 : -1;
    case 'saw': case 'sawtooth': return 2 * p - 1;
    case 'triangle': return 1 - 4 * Math.abs(Math.round(p - 0.25) - (p - 0.25));
    case 'noise': return Math.random() * 2 - 1;
    default: return Math.sin(p * Math.PI * 2); // sine
  }
}

function adsr(t, dur, a=0.01, d=0.08, s=0.7, r=0.12) {
  if (t < 0) return 0;
  if (t < a) return t / Math.max(a, 1e-6);
  if (t < a + d) return 1 - (1 - s) * ((t - a) / Math.max(d, 1e-6));
  if (t < dur) return s;
  if (t < dur + r) return s * (1 - (t - dur) / Math.max(r, 1e-6));
  return 0;
}

export function renderAudioToWav(audioInput) {
  const spec = { ...defaultAudio(), ...(audioInput || {}) };
  const sampleRate = clamp(num(spec.sampleRate, 44100), 8000, 48000);
  const duration = clamp(num(spec.duration, 4), 0.1, 120);
  const channels = clamp(num(spec.channels, 2), 1, 2);
  const totalSamples = Math.floor(sampleRate * duration);
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const add = (idx, l, r) => {
    if (idx < 0 || idx >= totalSamples) return;
    left[idx] += l;
    right[idx] += r ?? l;
  };

  const tracks = Array.isArray(spec.tracks) ? spec.tracks : [];
  for (const track of tracks) {
    const vol = clamp(num(track.volume ?? track.gain, 0.8), 0, 2);
    const pan = clamp(num(track.pan, 0), -1, 1);
    const lMul = vol * (pan <= 0 ? 1 : 1 - pan);
    const rMul = vol * (pan >= 0 ? 1 : 1 + pan);
    const events = Array.isArray(track.events) ? track.events : (track.notes ? track.notes : [track]);

    for (const ev of events) {
      const type = str(ev.type ?? track.type ?? 'tone', 'tone').toLowerCase();
      const start = clamp(num(ev.start ?? ev.time ?? 0, 0), 0, duration);
      const dur = clamp(num(ev.duration ?? ev.length ?? 0.5, 0.5), 0.01, duration - start);
      const startIdx = Math.floor(start * sampleRate);
      const endIdx = Math.min(totalSamples, Math.floor((start + dur + 1) * sampleRate));

      if (type === 'noise') {
        const amp = clamp(num(ev.amplitude ?? ev.gain ?? 0.4, 0.4), 0, 1);
        for (let i = startIdx; i < endIdx; i++) {
          const t = (i - startIdx) / sampleRate;
          const env = adsr(t, dur, num(ev.attack,0.005), num(ev.decay,0.05), num(ev.sustain,0.5), num(ev.release,0.05));
          const v = (Math.random() * 2 - 1) * amp * env;
          add(i, v * lMul, v * rMul);
        }
      } else if (type === 'drum' || type === 'kick' || type === 'snare' || type === 'hihat') {
        const kind = str(ev.kind ?? type, 'kick').toLowerCase();
        for (let i = startIdx; i < endIdx; i++) {
          const t = (i - startIdx) / sampleRate;
          let v = 0;
          if (kind === 'kick') {
            const freq = 120 * Math.exp(-t * 18) + 35;
            v = Math.sin(2 * Math.PI * freq * t) * Math.exp(-t * 8);
          } else if (kind === 'snare') {
            v = (Math.random() * 2 - 1) * Math.exp(-t * 12) * 0.7 + Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t * 10) * 0.5;
          } else { // hihat
            v = (Math.random() * 2 - 1) * Math.exp(-t * 30) * 0.35;
          }
          v *= clamp(num(ev.gain ?? 0.8, 0.8), 0, 2);
          add(i, v * lMul, v * rMul);
        }
      } else { // tone / melody note
        const freq = noteToFreq(ev.note ?? ev.freq ?? ev.frequency ?? 440);
        const amp = clamp(num(ev.amplitude ?? ev.gain ?? 0.35, 0.35), 0, 1);
        const wave = str(ev.wave ?? ev.waveform ?? 'sine', 'sine').toLowerCase();
        const attack = num(ev.attack, 0.01), decay = num(ev.decay, 0.08), sustain = num(ev.sustain, 0.7), release = num(ev.release, 0.12);
        let phase = 0;
        for (let i = startIdx; i < endIdx; i++) {
          const t = (i - startIdx) / sampleRate;
          const env = adsr(t, dur, attack, decay, sustain, release);
          const v = waveSample(wave, phase) * amp * env;
          add(i, v * lMul, v * rMul);
          phase += freq / sampleRate;
          if (phase >= 1) phase -= Math.floor(phase);
        }
      }
    }
  }

  // normalize
  let peak = 1e-6;
  for (let i = 0; i < totalSamples; i++) { peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i])); }
  const scale = peak > 1 ? 0.98 / peak : 1;

  const bytesPerSample = 2;
  const dataSize = totalSamples * channels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + dataSize, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < totalSamples; i++) {
    const l = clamp(left[i] * scale, -1, 1);
    const r = clamp(right[i] * scale, -1, 1);
    const off = 44 + i * channels * 2;
    buf.writeInt16LE(Math.round(l * 32767), off);
    if (channels === 2) buf.writeInt16LE(Math.round(r * 32767), off + 2);
  }
  return buf;
}
/* ------------------------------------------------------------------ Composition & orchestration */

let ffmpegAvailable;

export async function hasFfmpeg() {
  if (ffmpegAvailable !== undefined) return ffmpegAvailable;
  ffmpegAvailable = await new Promise((resolve) => {
    const child = spawn('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
  return ffmpegAvailable;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts });
    let stdout = '', stderr = '';
    child.stdout?.on('data', (d) => { stdout += d.toString(); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-500)}`)));
  });
}

async function writeFileEnsured(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, data);
  return filePath;
}

function mediaTypeForExt(ext) {
  const e = ext.toLowerCase();
  if (e === '.png') return 'image/png';
  if (e === '.jpg' || e === '.jpeg') return 'image/jpeg';
  if (e === '.svg') return 'image/svg+xml';
  if (e === '.wav') return 'audio/wav';
  if (e === '.mp3') return 'audio/mpeg';
  if (e === '.mp4') return 'video/mp4';
  if (e === '.webm') return 'video/webm';
  if (e === '.html') return 'text/html';
  if (e === '.json') return 'application/json';
  return 'application/octet-stream';
}

async function composeVideoWithFfmpeg({ frames, audioPath, outPath, fps = 24 }) {
  const dir = path.dirname(outPath);
  const listPath = path.join(dir, 'frames.txt');
  // ffmpeg concat demuxer expects file paths
  const lines = frames.map((f) => `file '${f.replace(/'/g, "'\\''")}'\nduration ${1 / fps}`);
  if (frames.length) lines.push(`file '${frames[frames.length - 1].replace(/'/g, "'\\''")}'`);
  await fs.writeFile(listPath, lines.join('\n'), 'utf8');
  const args = ['-y', '-f', 'concat', '-safe', '0', '-i', listPath];
  if (audioPath) args.push('-i', audioPath);
  args.push('-vf', 'format=yuv420p', '-r', String(fps));
  if (audioPath) args.push('-shortest', '-c:a', 'aac', '-b:a', '192k');
  args.push('-c:v', 'libx264', '-movflags', '+faststart', outPath);
  await run('ffmpeg', args);
  try { await fs.unlink(listPath); } catch {}
  return outPath;
}

async function composeHtmlPlayer({ framesDataUrls, audioDataUrl, outPath, fps = 24, width = 1280, height = 720 }) {
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>szrai creative render</title>
<style>body{margin:0;background:#111;color:#eee;font-family:system-ui;display:grid;place-items:center;min-height:100vh} .wrap{max-width:min(96vw,${width}px)} canvas{width:100%;height:auto;background:#000;border-radius:8px} .controls{display:flex;gap:8px;margin-top:8px;align-items:center} button{padding:8px 12px}</style>
</head><body><div class="wrap">
<canvas id="c" width="${width}" height="${height}"></canvas>
<div class="controls"><button id="play">Play</button><span id="t"></span></div>
${audioDataUrl ? `<audio id="a" src="${audioDataUrl}" preload="auto"></audio>` : ''}
</div>
<script>
const frames=${JSON.stringify(framesDataUrls)};
const fps=${fps}; const c=document.getElementById('c'); const ctx=c.getContext('2d');
const imgs=frames.map(src=>{const i=new Image(); i.src=src; return i;});
let i=0, timer=null; const a=document.getElementById('a');
function draw(){const img=imgs[i%imgs.length]; if(img.complete) ctx.drawImage(img,0,0,c.width,c.height); document.getElementById('t').textContent=(i+1)+'/'+imgs.length;}
function stop(){clearInterval(timer); timer=null; if(a){a.pause();}}
function play(){stop(); if(a){a.currentTime=i/fps; a.play().catch(()=>{});} timer=setInterval(()=>{i=(i+1)%imgs.length; draw(); if(i===0){stop();}}, 1000/fps); draw();}
document.getElementById('play').onclick=()=>{ if(timer) {stop(); document.getElementById('play').textContent='Play';} else {play(); document.getElementById('play').textContent='Pause';} };
imgs[0].onload=draw; draw();
</script></body></html>`;
  await writeFileEnsured(outPath, html);
  return outPath;
}

export async function executeCreativeInstruction(input, opts = {}) {
  const outDir = opts.outDir ? path.resolve(opts.outDir) : path.resolve(process.cwd(), 'generated', 'creative');
  await fs.mkdir(outDir, { recursive: true });
  const instruction = input?.instruction ?? input;
  const kind = str(instruction?.kind ?? instruction?.engine ?? input?.kind ?? 'vector').toLowerCase();
  const name = str(instruction?.name ?? input?.name ?? kind).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 60) || kind;
  const stamp = Date.now();
  const result = { ok: true, kind, name, outputs: [], logs: [] };

  if (kind === 'vector' || kind === '2d' || kind === 'coreldraw' || kind === 'design') {
    const baseDoc = { ...(instruction?.document ?? instruction?.doc ?? {}) };
    for (const k of ['width','height','background','layers','gradients']) if (instruction?.[k] !== undefined && baseDoc[k] === undefined) baseDoc[k] = instruction[k];
    const doc = applyVectorInstructions(baseDoc, instruction?.instructions ?? instruction?.ops ?? (Array.isArray(instruction?.elements) ? instruction.elements.map((e) => ({ op: 'add_element', element: e })) : []));
    const svg = renderVectorDocument(doc);
    const base = `${name}-${stamp}`;
    const svgPath = await writeFileEnsured(path.join(outDir, `${base}.svg`), svg);
    const jsonPath = await writeFileEnsured(path.join(outDir, `${base}.json`), JSON.stringify(doc, null, 2));
    result.outputs.push({ type: 'image', format: 'svg', mimeType: 'image/svg+xml', path: svgPath, filename: path.basename(svgPath) });
    result.outputs.push({ type: 'data', format: 'json', mimeType: 'application/json', path: jsonPath, filename: path.basename(jsonPath) });
    result.document = doc;
    result.logs.push(`Rendered 2D vector document ${doc.width}x${doc.height} with ${(doc.layers||[]).reduce((a,l)=>a+(l.elements||[]).length,0)} elements.`);
  } else if (kind === '3d' || kind === 'blender' || kind === 'scene') {
    const baseScene = { ...(instruction?.scene ?? {}) };
    for (const k of ['width','height','background','camera','lights']) if (instruction?.[k] !== undefined && baseScene[k] === undefined) baseScene[k] = instruction[k];
    const hasObjects = Array.isArray(baseScene.objects) && baseScene.objects.length > 0;
    const ops = instruction?.instructions ?? instruction?.ops ?? (Array.isArray(instruction?.objects) && !hasObjects ? instruction.objects.map((o) => ({ op: 'add_object', object: o })) : []);
    const scene = apply3DInstructions(baseScene, ops);
    const svg = renderSceneToSvg(scene);
    const png = rasterizeSceneToPng(scene);
    const base = `${name}-${stamp}`;
    const svgPath = await writeFileEnsured(path.join(outDir, `${base}.svg`), svg);
    const pngPath = await writeFileEnsured(path.join(outDir, `${base}.png`), png);
    const jsonPath = await writeFileEnsured(path.join(outDir, `${base}.json`), JSON.stringify(scene, null, 2));
    result.outputs.push({ type: 'image', format: 'svg', mimeType: 'image/svg+xml', path: svgPath, filename: path.basename(svgPath) });
    result.outputs.push({ type: 'image', format: 'png', mimeType: 'image/png', path: pngPath, filename: path.basename(pngPath) });
    result.outputs.push({ type: 'data', format: 'json', mimeType: 'application/json', path: jsonPath, filename: path.basename(jsonPath) });
    result.scene = scene;
    result.logs.push(`Rendered 3D scene ${scene.width}x${scene.height} with ${(scene.objects||[]).length} objects.`);
  } else if (kind === 'audio' || kind === 'sound' || kind === 'music') {
    const wav = renderAudioToWav(instruction?.audio ?? instruction);
    const base = `${name}-${stamp}`;
    const wavPath = await writeFileEnsured(path.join(outDir, `${base}.wav`), wav);
    const jsonPath = await writeFileEnsured(path.join(outDir, `${base}.json`), JSON.stringify(instruction?.audio ?? instruction, null, 2));
    result.outputs.push({ type: 'audio', format: 'wav', mimeType: 'audio/wav', path: wavPath, filename: path.basename(wavPath) });
    result.outputs.push({ type: 'data', format: 'json', mimeType: 'application/json', path: jsonPath, filename: path.basename(jsonPath) });
    result.logs.push(`Rendered audio WAV (${(wav.length/1024).toFixed(1)} KB).`);
  } else if (kind === 'video' || kind === 'compose' || kind === 'animation') {
    const fps = clamp(num(instruction?.fps, 24), 1, 60);
    const width = clamp(num(instruction?.width, 1280), 16, 1920);
    const height = clamp(num(instruction?.height, 720), 16, 1080);
    const duration = clamp(num(instruction?.duration, 4), 0.1, 30);
    const frameCount = clamp(Math.floor(duration * fps), 1, 240);
    const framesDir = path.join(outDir, `${name}-${stamp}-frames`);
    await fs.mkdir(framesDir, { recursive: true });
    const frames = [];
    const frameDataUrls = [];

    const scene = instruction?.scene ? apply3DInstructions(instruction.scene, instruction.scene.instructions ?? []) : null;
    const doc = instruction?.document ? applyVectorInstructions(instruction.document, instruction.document.instructions ?? []) : null;
    for (let i = 0; i < frameCount; i++) {
      const t = i / Math.max(1, frameCount - 1);
      let png;
      if (scene) {
        const frameScene = JSON.parse(JSON.stringify(scene));
        frameScene.width = width; frameScene.height = height;
        // simple animation: rotate objects with animation.rotate [x,y,z] degrees over duration
        for (const obj of frameScene.objects || []) {
          const anim = obj.animation || {};
          if (Array.isArray(anim.rotate)) {
            obj.rotation = obj.rotation || [0,0,0];
            obj.rotation = [num(obj.rotation[0],0)+anim.rotate[0]*t, num(obj.rotation[1],0)+anim.rotate[1]*t, num(obj.rotation[2],0)+anim.rotate[2]*t];
          }
          if (Array.isArray(anim.translate)) {
            obj.position = obj.position || [0,0,0];
            obj.position = [num(obj.position[0],0)+anim.translate[0]*t, num(obj.position[1],0)+anim.translate[1]*t, num(obj.position[2],0)+anim.translate[2]*t];
          }
        }
        if (instruction?.cameraOrbit) {
          const r = num(instruction.cameraOrbit.radius, 6);
          const y = num(instruction.cameraOrbit.y, 3);
          frameScene.camera = { ...(frameScene.camera||{}), position: [Math.cos(t*Math.PI*2)*r, y, Math.sin(t*Math.PI*2)*r], target: instruction.cameraOrbit.target ?? [0,0,0] };
        }
        png = rasterizeSceneToPng(frameScene);
      } else if (doc) {
        const frameDoc = JSON.parse(JSON.stringify(doc));
        frameDoc.width = width; frameDoc.height = height;
        // simple animation: elements with animation.translate/rotate
        for (const layer of frameDoc.layers || []) for (const el of layer.elements || []) {
          const anim = el.animation || {};
          el.transform = el.transform || {};
          if (Array.isArray(anim.translate)) { el.transform.x = num(el.transform.x,0)+anim.translate[0]*t; el.transform.y = num(el.transform.y,0)+anim.translate[1]*t; }
          if (num(anim.rotate,0)) { el.transform.rotate = num(el.transform.rotate,0)+num(anim.rotate,0)*t; }
        }
        const svg = renderVectorDocument(frameDoc);
        // render vector frame as SVG->PNG fallback: save svg and also make a simple colored PNG placeholder; better: use svg data url in HTML player
        const svgPath = await writeFileEnsured(path.join(framesDir, `frame-${String(i).padStart(4,'0')}.svg`), svg);
        frames.push(svgPath);
        frameDataUrls.push(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
        continue;
      } else {
        // default: animated background
        const sceneFallback = { width, height, background: '#0f172a', camera:{position:[4,3,6],target:[0,0,0],fov:50}, lights:[{type:'directional',direction:[-1,-1,-1],intensity:1,color:'#ffffff'}], objects:[{type:'box',size:1.5,rotation:[20,t*360,20],position:[0,0,0],material:{color:'#6366f1'}}] };
        png = rasterizeSceneToPng(sceneFallback);
      }
      const framePath = path.join(framesDir, `frame-${String(i).padStart(4,'0')}.png`);
      await writeFileEnsured(framePath, png);
      frames.push(framePath);
      frameDataUrls.push(`data:image/png;base64,${png.toString('base64')}`);
    }

    let audioPath = null;
    let audioDataUrl = null;
    if (instruction?.audio) {
      const wav = renderAudioToWav({ duration, ...instruction.audio });
      audioPath = await writeFileEnsured(path.join(outDir, `${name}-${stamp}.wav`), wav);
      audioDataUrl = `data:audio/wav;base64,${wav.toString('base64')}`;
      result.outputs.push({ type: 'audio', format: 'wav', mimeType: 'audio/wav', path: audioPath, filename: path.basename(audioPath) });
    }

    const base = `${name}-${stamp}`;
    if (await hasFfmpeg()) {
      try {
        const outPath = path.join(outDir, `${base}.mp4`);
        await composeVideoWithFfmpeg({ frames, audioPath, outPath, fps });
        result.outputs.push({ type: 'video', format: 'mp4', mimeType: 'video/mp4', path: outPath, filename: path.basename(outPath) });
        result.logs.push(`Composed MP4 video with ffmpeg (${frameCount} frames @ ${fps}fps).`);
      } catch (e) {
        result.logs.push(`ffmpeg composition failed: ${e.message}. Falling back to HTML player.`);
        const htmlPath = path.join(outDir, `${base}.html`);
        await composeHtmlPlayer({ framesDataUrls: frameDataUrls.slice(0, 120), audioDataUrl, outPath: htmlPath, fps, width, height });
        result.outputs.push({ type: 'video', format: 'html', mimeType: 'text/html', path: htmlPath, filename: path.basename(htmlPath) });
      }
    } else {
      const htmlPath = path.join(outDir, `${base}.html`);
      await composeHtmlPlayer({ framesDataUrls: frameDataUrls.slice(0, 120), audioDataUrl, outPath: htmlPath, fps, width, height });
      result.outputs.push({ type: 'video', format: 'html', mimeType: 'text/html', path: htmlPath, filename: path.basename(htmlPath) });
      result.logs.push(`ffmpeg not found; created HTML video player with ${Math.min(frameDataUrls.length,120)} frames.`);
    }
    result.logs.push(`Generated ${frameCount} frames at ${width}x${height}.`);
  } else {
    result.ok = false;
    result.error = `Unknown creative kind "${kind}". Use vector, 3d, audio, or video.`;
  }

  return result;
}
