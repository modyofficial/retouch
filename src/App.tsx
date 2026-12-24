import { useCallback, useEffect, useRef, useState } from 'react'
import { Aperture, ArrowDownToLine, Brush, Check, ChevronDown, Eye, ImagePlus, Layers2, Maximize, Minus, Moon, Plus, Redo2, RotateCcw, SlidersHorizontal, Sparkles, Sun, Undo2, WandSparkles } from 'lucide-react'
import { FaceLandmarker, FilesetResolver, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import { Capacitor } from '@capacitor/core'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

type Tab = 'portrait' | 'light' | 'color' | 'detail'
type Values = { smooth: number; brightness: number; contrast: number; warmth: number; tint: number; saturation: number; sharpness: number; eye: number }
type BrushDab = { tool: 'heal' | 'dodge' | 'burn'; x: number; y: number; radius: number; sourceX: number; sourceY: number; strength: number }
type EditSnapshot = { values: Values; dabs: BrushDab[] }
const initial: Values = { smooth: 0, brightness: 0, contrast: 0, warmth: 0, tint: 0, saturation: 0, sharpness: 0, eye: 0 }
const sections: Record<Tab, { title: string; controls: { key: keyof Values; label: string; hint: string; min: number; max: number }[] }> = {
  portrait: { title: 'رتوش البورتريه', controls: [{ key: 'smooth', label: 'تنعيم البشرة', hint: 'تنعيم لطيف مع الحفاظ على التفاصيل', min: 0, max: 100 }] },
  light: { title: 'الإضاءة', controls: [{ key: 'brightness', label: 'التعريض', hint: 'توازن سطوع الصورة', min: -100, max: 100 }, { key: 'contrast', label: 'التباين', hint: 'عمق وتفاصيل الإضاءة', min: -100, max: 100 }] },
  color: { title: 'الألوان', controls: [{ key: 'warmth', label: 'حرارة اللون', hint: 'من بارد إلى دافئ', min: -100, max: 100 }, { key: 'tint', label: 'صبغة اللون', hint: 'توازن الأخضر والماجنتا', min: -100, max: 100 }, { key: 'saturation', label: 'التشبع', hint: 'قوة الألوان', min: -100, max: 100 }] },
  detail: { title: 'التفاصيل', controls: [{ key: 'sharpness', label: 'حدة التفاصيل', hint: 'إبراز التفاصيل الدقيقة', min: 0, max: 100 }] },
}

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null), input = useRef<HTMLInputElement>(null), imageRef = useRef<HTMLImageElement | null>(null), original = useRef<ImageData | null>(null), retouchLayer = useRef<HTMLCanvasElement | null>(null), dodgeMask = useRef<Uint8Array | null>(null), burnMask = useRef<Uint8Array | null>(null), faceMask = useRef<Uint8Array | null>(null), landmarker = useRef<FaceLandmarker | null>(null), dabs = useRef<BrushDab[]>([]), activeDabs = useRef<BrushDab[]>([]), history = useRef<EditSnapshot[]>([{ values: initial, dabs: [] }]), historyIndex = useRef(0)
  const [fileName, setFileName] = useState(''), [values, setValues] = useState(initial), [tab, setTab] = useState<Tab>('portrait'), [before, setBefore] = useState(false), [tool, setTool] = useState<'adjust' | 'heal' | 'dodge' | 'burn'>('adjust'), [brushSize, setBrushSize] = useState(22), [brushStrength, setBrushStrength] = useState(25), [format, setFormat] = useState<'jpeg' | 'png'>('jpeg'), [busy, setBusy] = useState(false), [analysis, setAnalysis] = useState<'idle' | 'loading' | 'ready' | 'none' | 'error'>('idle'), [historyVersion, setHistoryVersion] = useState(0), [layerPanelOpen, setLayerPanelOpen] = useState(false), [layerEnabled, setLayerEnabled] = useState({ adjustments: true, clone: true, dodge: true, burn: true }), [toast, setToast] = useState('')
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(''), 2600) }
  const stageRef = useRef<HTMLDivElement>(null), clusterRef = useRef<HTMLDivElement>(null), zoomLabel = useRef<HTMLSpanElement>(null)
  const view = useRef({ k: 1, tx: 0, ty: 0 }), toolRef = useRef(tool)
  toolRef.current = tool
  const applyView = () => {
    const c = canvas.current; if (!c) return
    const { k, tx, ty } = view.current
    c.style.transform = `translate(${tx}px, ${ty}px) scale(${k})`
    if (zoomLabel.current) zoomLabel.current.textContent = `${Math.round(k * 100)}%`
    const cl = clusterRef.current
    if (cl) { cl.classList.toggle('at-min', k <= 1.001); cl.classList.toggle('at-max', k >= 7.999) }
    c.style.cursor = toolRef.current === 'adjust' && k > 1 ? 'grab' : 'crosshair'
  }
  const clampView = (v: { k: number; tx: number; ty: number }) => {
    const c = canvas.current, st = stageRef.current; if (!c || !st) return
    const mx = Math.max(0, (c.offsetWidth * v.k - st.clientWidth) / 2) + 30
    const my = Math.max(0, (c.offsetHeight * v.k - st.clientHeight) / 2) + 30
    v.tx = Math.max(-mx, Math.min(mx, v.tx)); v.ty = Math.max(-my, Math.min(my, v.ty))
  }
  const zoomAt = (factor: number, ax: number, ay: number) => {
    const c = canvas.current, st = stageRef.current; if (!c || !st || !imageRef.current) return
    const v = view.current, nk = Math.max(1, Math.min(8, v.k * factor)); if (nk === v.k) return
    const r = c.getBoundingClientRect(), sr = st.getBoundingClientRect()
    const lcx = (r.left + r.right) / 2 - v.tx - sr.left, lcy = (r.top + r.bottom) / 2 - v.ty - sr.top
    const wx = (ax - lcx - v.tx) / v.k, wy = (ay - lcy - v.ty) / v.k
    v.k = nk; v.tx = ax - lcx - wx * nk; v.ty = ay - lcy - wy * nk
    clampView(v); applyView()
  }
  const zoomFromButton = (factor: number) => { const st = stageRef.current; if (!st) return; const r = st.getBoundingClientRect(); zoomAt(factor, r.width / 2, r.height / 2) }
  const fitView = () => { view.current = { k: 1, tx: 0, ty: 0 }; applyView() }
  const render = useCallback((v: Values, showBefore = false) => {
    const c = canvas.current, img = imageRef.current
    if (!c || !img) return
    const ctx = c.getContext('2d', { willReadFrequently: true }); if (!ctx) return
    c.width = img.naturalWidth; c.height = img.naturalHeight; ctx.drawImage(img, 0, 0)
    if (!showBefore && layerEnabled.clone && retouchLayer.current) ctx.drawImage(retouchLayer.current, 0, 0)
    const data = ctx.getImageData(0, 0, c.width, c.height); original.current = data
    if (showBefore) return
    const adjustment = layerEnabled.adjustments ? v : initial
    const d = data.data, warm = adjustment.warmth * 0.45, tint = adjustment.tint * 0.25, exposure = Math.pow(2, adjustment.brightness / 100), contrast = (adjustment.contrast + 100) / 100
    const smoothLevel = adjustment.smooth / 100
    const smooth = Math.min(.8, Math.pow(smoothLevel, .88) * .8), sat = (adjustment.saturation + 100) / 100
    const edgeRange = Math.max(14, Math.min(52, c.width * .042))
    let blur: Uint8ClampedArray | null = null
    if (smooth > .005 || adjustment.sharpness > 0) {
      const radiusPx = Math.max(1.1, Math.min(11, c.width / 320)) * (smooth > .005 ? .75 + smoothLevel * .55 : .62)
      const tmp = document.createElement('canvas'); tmp.width = c.width; tmp.height = c.height
      const tc = tmp.getContext('2d')!; tc.filter = `blur(${radiusPx.toFixed(2)}px)`; tc.drawImage(img, 0, 0); tc.filter = 'none'; blur = tc.getImageData(0, 0, c.width, c.height).data
    }
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i], g = d[i + 1], b = d[i + 2]
      if (blur && smooth && faceMask.current) { const dr = r - blur[i], dg = g - blur[i + 1], db = b - blur[i + 2]; const edge = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)); const rangeWeight = 1 - Math.min(1, edge / edgeRange); const blend = smooth * (faceMask.current[i / 4] / 255) * rangeWeight; r += (blur[i] - r) * blend; g += (blur[i + 1] - g) * blend; b += (blur[i + 2] - b) * blend }
      if (blur && adjustment.sharpness) { const amount = adjustment.sharpness / 100 * .8; r += (d[i] - blur[i]) * amount; g += (d[i + 1] - blur[i + 1]) * amount; b += (d[i + 2] - blur[i + 2]) * amount }
      const px = i / 4, dodge = layerEnabled.dodge ? dodgeMask.current?.[px] ?? 0 : 0, burn = layerEnabled.burn ? burnMask.current?.[px] ?? 0 : 0
      if (dodge) { const amount = dodge / 255 * .48; r += (255 - r) * amount; g += (255 - g) * amount; b += (255 - b) * amount }
      if (burn) { const amount = burn / 255 * .42; r *= 1 - amount; g *= 1 - amount; b *= 1 - amount }
      r = r * exposure + warm + tint; g = g * exposure - tint * .6; b = b * exposure - warm + tint
      const lum = .2126 * r + .7152 * g + .0722 * b
      r = lum + (r - lum) * sat; g = lum + (g - lum) * sat; b = lum + (b - lum) * sat
      d[i] = Math.max(0, Math.min(255, (r - 128) * contrast + 128)); d[i + 1] = Math.max(0, Math.min(255, (g - 128) * contrast + 128)); d[i + 2] = Math.max(0, Math.min(255, (b - 128) * contrast + 128))
    }
    ctx.putImageData(data, 0, 0)
  }, [layerEnabled])
  useEffect(() => { if (imageRef.current) render(values, before) }, [values, before, render])
  useEffect(() => {
    const stage = stageRef.current; if (!stage) return
    const pts = new Map<number, { x: number; y: number }>()
    let pinchPrev = 0
    let panFrom: { px: number; py: number; tx: number; ty: number } | null = null
    const stagePoint = (e: { clientX: number; clientY: number }) => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
    const onWheel = (e: WheelEvent) => { if (!imageRef.current) return; e.preventDefault(); const p = stagePoint(e); zoomAt(Math.exp(-e.deltaY * 0.0015), p.x, p.y) }
    const onDblClick = (e: MouseEvent) => { if (!imageRef.current || (e.target as HTMLElement).closest('button')) return; const p = stagePoint(e); if (view.current.k > 1.05) fitView(); else zoomAt(2.6 / view.current.k, p.x, p.y) }
    const down = (e: PointerEvent) => {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pts.size === 2) { const [a, b] = [...pts.values()]; pinchPrev = Math.hypot(a.x - b.x, a.y - b.y) || 1; panFrom = null }
      else if (pts.size === 1 && toolRef.current === 'adjust' && view.current.k > 1) panFrom = { px: e.clientX, py: e.clientY, tx: view.current.tx, ty: view.current.ty }
    }
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pinchPrev && pts.size >= 2) {
        const [a, b] = [...pts.values()]
        const d = Math.hypot(a.x - b.x, a.y - b.y) || 1
        const m = stagePoint({ clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 })
        zoomAt(d / pinchPrev, m.x, m.y); pinchPrev = d
      } else if (panFrom) { view.current.tx = panFrom.tx + (e.clientX - panFrom.px); view.current.ty = panFrom.ty + (e.clientY - panFrom.py); clampView(view.current); applyView() }
    }
    const up = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinchPrev = 0; if (pts.size === 0) panFrom = null }
    stage.addEventListener('wheel', onWheel, { passive: false })
    stage.addEventListener('dblclick', onDblClick)
    stage.addEventListener('pointerdown', down)
    stage.addEventListener('pointermove', move)
    stage.addEventListener('pointerup', up)
    stage.addEventListener('pointercancel', up)
    return () => { stage.removeEventListener('wheel', onWheel); stage.removeEventListener('dblclick', onDblClick); stage.removeEventListener('pointerdown', down); stage.removeEventListener('pointermove', move); stage.removeEventListener('pointerup', up); stage.removeEventListener('pointercancel', up) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const commitHistory = (nextValues: Values = values, nextDabs: BrushDab[] = dabs.current) => {
    const current = history.current[historyIndex.current]
    if (current && Object.keys(nextValues).every(key => current.values[key as keyof Values] === nextValues[key as keyof Values]) && JSON.stringify(current.dabs) === JSON.stringify(nextDabs)) return
    const entries = history.current.slice(0, historyIndex.current + 1)
    entries.push({ values: { ...nextValues }, dabs: [...nextDabs] })
    if (entries.length > 26) entries.shift()
    history.current = entries; historyIndex.current = entries.length - 1; setHistoryVersion(v => v + 1)
  }
  const restoreHistory = (index: number) => {
    const entry = history.current[index], img = imageRef.current, layer = retouchLayer.current
    if (!entry || !img || !layer) return
    historyIndex.current = index; dabs.current = [...entry.dabs]
    layer.getContext('2d')?.clearRect(0, 0, layer.width, layer.height); dodgeMask.current?.fill(0); burnMask.current?.fill(0)
    for (const dab of entry.dabs) {
      if (dab.tool === 'heal') {
        const ctx = layer.getContext('2d')!; ctx.save(); ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(img, dab.sourceX, dab.sourceY, dab.radius * 2, dab.radius * 2, dab.x - dab.radius, dab.y - dab.radius, dab.radius * 2, dab.radius * 2); ctx.restore()
      } else {
        const map = dab.tool === 'dodge' ? dodgeMask.current : burnMask.current
        if (!map) continue
        const left = Math.max(0, Math.floor(dab.x - dab.radius)), right = Math.min(layer.width - 1, Math.ceil(dab.x + dab.radius)), top = Math.max(0, Math.floor(dab.y - dab.radius)), bottom = Math.min(layer.height - 1, Math.ceil(dab.y + dab.radius))
        for (let py = top; py <= bottom; py++) for (let px = left; px <= right; px++) { const distance = Math.hypot(px - dab.x, py - dab.y) / dab.radius; if (distance < 1) { const i = py * layer.width + px, amount = dab.strength * (1 - distance) ** 2; map[i] += (255 - map[i]) * amount } }
      }
    }
    setValues(entry.values); render(entry.values); setHistoryVersion(v => v + 1)
  }
  const undo = () => { if (historyIndex.current > 0) restoreHistory(historyIndex.current - 1) }
  const redo = () => { if (historyIndex.current < history.current.length - 1) restoreHistory(historyIndex.current + 1) }
  const loadImage = (file?: File) => {
    if (!file || !file.type.startsWith('image/')) return
    const url = URL.createObjectURL(file), image = new Image()
    image.onload = () => { imageRef.current = image; faceMask.current = null; const layer = document.createElement('canvas'); layer.width = image.naturalWidth; layer.height = image.naturalHeight; retouchLayer.current = layer; dodgeMask.current = new Uint8Array(image.naturalWidth * image.naturalHeight); burnMask.current = new Uint8Array(image.naturalWidth * image.naturalHeight); dabs.current = []; history.current = [{ values: initial, dabs: [] }]; historyIndex.current = 0; setHistoryVersion(v => v + 1); setAnalysis('idle'); setFileName(file.name); setValues(initial); setBefore(false); setTool('adjust'); view.current = { k: 1, tx: 0, ty: 0 }; if (zoomLabel.current) zoomLabel.current.textContent = '100%'; applyView(); render(initial); URL.revokeObjectURL(url) }
    image.src = url
  }
  const analyzeFace = async () => {
    const img = imageRef.current
    if (!img || analysis === 'loading') return
    setAnalysis('loading')
    try {
      if (!landmarker.current) {
        const localModelFiles = [
          '/vision/face_landmarker.task',
          '/vision/wasm/vision_wasm_internal.js',
          '/vision/wasm/vision_wasm_internal.wasm',
          '/vision/wasm/vision_wasm_module_internal.js',
          '/vision/wasm/vision_wasm_module_internal.wasm',
        ]
        if ('caches' in window) {
          const modelCache = await caches.open('retouch-model-v1')
          for (const path of localModelFiles) {
            if (!await modelCache.match(path)) {
              const response = await fetch(path)
              if (!response.ok) throw new Error(`Unable to load local vision asset: ${path}`)
              await modelCache.put(path, response.clone())
            }
          }
        }
        const vision = await FilesetResolver.forVisionTasks('/vision/wasm')
        landmarker.current = await FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: '/vision/face_landmarker.task', delegate: 'CPU' }, runningMode: 'IMAGE', numFaces: 1, minFaceDetectionConfidence: .5, minFacePresenceConfidence: .5 })
      }
      const result = landmarker.current.detect(img)
      const points = result.faceLandmarks[0]
      if (!points) { faceMask.current = null; setValues(v => ({ ...v, smooth: 0 })); setAnalysis('none'); notify('ملقتش وجه واضح في الصورة'); return }
      const w = img.naturalWidth, h = img.naturalHeight
      const maskCanvas = document.createElement('canvas'); maskCanvas.width = w; maskCanvas.height = h
      const mctx = maskCanvas.getContext('2d', { willReadFrequently: true })!
      const polygon = (indices: number[], color: string, path: NormalizedLandmark[] = points) => {
        mctx.beginPath(); indices.forEach((index, position) => { const p = path[index]; if (!p) return; const x = p.x * w, y = p.y * h; if (position === 0) mctx.moveTo(x, y); else mctx.lineTo(x, y) }); mctx.closePath(); mctx.fillStyle = color; mctx.fill()
      }
      polygon([10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109], '#fff')
      polygon([33,160,158,133,153,144], '#000'); polygon([362,385,387,263,373,380], '#000')
      polygon([61,146,91,181,84,17,314,405,321,375,291,409,270,269,267,0,37,39,40,185], '#000')
      polygon([70,63,105,66,107,336,296,334,293,300], '#000'); polygon([300,293,334,296,336,107,66,105,63,70], '#000')
      const feather = document.createElement('canvas'); feather.width = w; feather.height = h
      const fctx = feather.getContext('2d', { willReadFrequently: true })!; fctx.filter = `blur(${Math.max(1, Math.round(Math.min(w, h) / 350))}px)`; fctx.drawImage(maskCanvas, 0, 0); fctx.filter = 'none'
      const pixels = fctx.getImageData(0, 0, w, h).data, alpha = new Uint8Array(w * h)
      for (let i = 0; i < alpha.length; i++) alpha[i] = pixels[i * 4]
      faceMask.current = alpha; setAnalysis('ready'); render(values)
    } catch (error) {
      console.error('Face analysis failed', error); setAnalysis('error'); notify('تعذر تحميل تحليل الوجه — جرّب مرة ثانية')
    }
  }
  const exportImage = async () => {
    const c = canvas.current
    if (!c || !fileName || busy) return
    setBusy(true)
    try {
      await new Promise(r => setTimeout(r, 30))
      const mime = format === 'png' ? 'image/png' : 'image/jpeg'
      const blob = await new Promise<Blob | null>(resolve => { try { c.toBlob(resolve, mime, format === 'jpeg' ? .95 : undefined) } catch { resolve(null) } })
      if (!blob) throw new Error('toBlob returned no data')
      const name = `${fileName.replace(/\.[^.]+$/, '')}-retouch.${format === 'png' ? 'png' : 'jpg'}`
      if (Capacitor.isNativePlatform()) {
        const base64 = await new Promise<string>((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result).split(',')[1] || ''); fr.onerror = () => reject(fr.error); fr.readAsDataURL(blob) })
        const saved = await Filesystem.writeFile({ path: `RETOUCH/${name}`, data: base64, directory: Directory.Documents, recursive: true })
        try { await Share.share({ title: 'RETOUCH', files: [saved.uri], dialogTitle: 'حفظ الصورة أو مشاركتها' }) } catch { /* cancelled */ }
        notify(`اتحفظت في المستندات / RETOUCH ✓ (${format.toUpperCase()})`)
        return
      }
      const file = new File([blob], name, { type: mime })
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'RETOUCH' }); notify(`اتصدّرت الصورة بصيغة ${format.toUpperCase()} ✓`); return }
        catch (err) { if ((err as DOMException)?.name === 'AbortError') return }
      }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener'; document.body.appendChild(a); a.click(); a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 5000)
      notify(`اتحفظت الصورة بصيغة ${format.toUpperCase()}`)
    } catch (error) {
      console.error('Export failed', error)
      notify('مش قادر نحفظ الصورة هنا — جرّب صيغة PNG أو افتح التطبيق من المتصفح')
    } finally { setBusy(false) }
  }
  const applyDab = (dab: BrushDab, live: boolean) => {
    const img = imageRef.current, layer = retouchLayer.current, c = canvas.current
    if (!img || !layer || !c) return
    if (dab.tool === 'heal') {
      const stamp = (target: HTMLCanvasElement, source: CanvasImageSource) => { const ctx = target.getContext('2d')!; ctx.save(); ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.clip(); ctx.drawImage(source, dab.sourceX, dab.sourceY, dab.radius * 2, dab.radius * 2, dab.x - dab.radius, dab.y - dab.radius, dab.radius * 2, dab.radius * 2); ctx.restore() }
      stamp(layer, img); if (live) stamp(c, c); return
    }
    const map = dab.tool === 'dodge' ? dodgeMask.current : burnMask.current
    if (!map) return
    const left = Math.max(0, Math.floor(dab.x - dab.radius)), right = Math.min(c.width - 1, Math.ceil(dab.x + dab.radius)), top = Math.max(0, Math.floor(dab.y - dab.radius)), bottom = Math.min(c.height - 1, Math.ceil(dab.y + dab.radius))
    for (let py = top; py <= bottom; py++) for (let px = left; px <= right; px++) { const distance = Math.hypot(px - dab.x, py - dab.y) / dab.radius; if (distance < 1) { const i = py * c.width + px, amount = dab.strength * (1 - distance) ** 2; map[i] += (255 - map[i]) * amount } }
    if (live) { const ctx = c.getContext('2d'); if (!ctx) return; const color = dab.tool === 'dodge' ? '255,255,255' : '0,0,0', gradient = ctx.createRadialGradient(dab.x, dab.y, 0, dab.x, dab.y, dab.radius); gradient.addColorStop(0, `rgba(${color},${dab.strength})`); gradient.addColorStop(1, `rgba(${color},0)`); ctx.fillStyle = gradient; ctx.beginPath(); ctx.arc(dab.x, dab.y, dab.radius, 0, Math.PI * 2); ctx.fill() }
  }
  const brushAt = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary) return
    const c = canvas.current
    if (tool === 'adjust' || !c) return
    const rect = c.getBoundingClientRect(), x = (e.clientX - rect.left) * c.width / rect.width, y = (e.clientY - rect.top) * c.height / rect.height, radius = Math.max(1, brushSize * c.width / rect.width), img = imageRef.current
    const dab: BrushDab = { tool, x, y, radius, sourceX: img ? Math.max(0, Math.min(c.width - radius * 2, x - radius * 1.6)) : 0, sourceY: img ? Math.max(0, Math.min(c.height - radius * 2, y - radius * 1.6)) : 0, strength: brushStrength / 100 * .15 }
    activeDabs.current.push(dab); applyDab(dab, true)
  }
  const finishBrush = () => { if (activeDabs.current.length) { dabs.current = [...dabs.current, ...activeDabs.current]; activeDabs.current = []; commitHistory(values, dabs.current) } }
  const resetAdjustments = () => { setValues(initial); commitHistory(initial) }
  const resetEdits = () => { const layer = retouchLayer.current; if (layer) layer.getContext('2d')?.clearRect(0, 0, layer.width, layer.height); dodgeMask.current?.fill(0); burnMask.current?.fill(0); dabs.current = []; setValues(initial); commitHistory(initial, []); render(initial) }
  const set = (key: keyof Values, value: number) => setValues(v => ({ ...v, [key]: value }))
  const tabs: { id: Tab; label: string; icon: typeof Sparkles }[] = [{ id: 'portrait', label: 'البورتريه', icon: Sparkles }, { id: 'light', label: 'الإضاءة', icon: Aperture }, { id: 'color', label: 'الألوان', icon: SlidersHorizontal }, { id: 'detail', label: 'التفاصيل', icon: Layers2 }]
  return <main className="app-shell">
    <header className="topbar"><div className="brand"><div className="brand-icon"><WandSparkles size={21}/></div><div><strong>RETOUCH<span>.</span></strong><small>PORTRAIT STUDIO</small></div></div><div className="top-actions"><label className="format-select"><span>صيغة</span><select value={format} onChange={e => setFormat(e.target.value as 'jpeg' | 'png')}><option value="jpeg">JPG</option><option value="png">PNG</option></select></label><button className="export" onClick={exportImage} disabled={!fileName || busy}><ArrowDownToLine size={17}/><span>{busy ? 'جاري التصدير…' : 'تصدير'}</span></button></div></header>
    <section className="workspace">
      <aside className="sidebar"><div className="side-heading"><div><h1>مساحة العمل</h1><p>رتوش احترافي، بتفاصيلك</p></div></div>
        <div className="project-card"><div className="project-thumb">{fileName ? <img src={canvas.current?.toDataURL() || ''} alt=""/> : <ImagePlus size={20}/>}</div><div className="project-meta"><strong>{fileName || 'مشروع جديد'}</strong><small>{fileName ? 'الصورة الأصلية' : 'ابدأ بصورة بورتريه'}</small></div><ChevronDown size={16} className="muted"/></div>
        <div className="tool-tabs">{tabs.map(t => <button key={t.id} data-id={t.id} className={`tool-tab ${tab === t.id ? 'selected' : ''}`} onClick={() => { setTab(t.id); setTool('adjust') }}><t.icon size={18}/><span>{t.label}</span>{tab === t.id && <i/>}</button>)}</div>
        <div className="control-heading"><div><h2>{tool === 'heal' ? 'فرشاة إزالة العيوب' : tool === 'dodge' ? 'تفتيح موضعي' : tool === 'burn' ? 'تغميق موضعي' : sections[tab].title}</h2><p>{tool !== 'adjust' ? 'ارسم فوق الصورة — التأثير قابل للتعديل' : tab === 'portrait' ? (analysis === 'ready' ? 'قناع البشرة جاهز — العين والفم مستثنيان' : 'حلّل الوجه لتنعيم البشرة بقناع دقيق') : 'تحكم دقيق بنتيجة طبيعية'}</p></div><div className="heading-actions">{tool === 'adjust' && tab === 'portrait' && <button className="analyze-button" disabled={!fileName || analysis === 'loading'} onClick={analyzeFace}><Sparkles size={14}/>{analysis === 'loading' ? 'جاري التحليل…' : analysis === 'ready' ? 'إعادة التحليل' : 'حلّل الوجه'}</button>}<button className="reset" onClick={resetAdjustments} disabled={!fileName}><RotateCcw size={15}/> إعادة</button></div></div>
        {tool !== 'adjust' ? <><div className="slider-control"><div className="slider-label"><span>حجم الفرشاة</span><b>{brushSize}px</b></div><input type="range" min="8" max="80" value={brushSize} onChange={e => setBrushSize(+e.target.value)} /></div>{tool !== 'heal' && <div className="slider-control"><div className="slider-label"><span>قوة التأثير</span><b>{brushStrength}%</b></div><input type="range" min="5" max="100" value={brushStrength} onChange={e => setBrushStrength(+e.target.value)} /></div>}</> : sections[tab].controls.map(control => <div className="slider-control" key={control.key}><div className="slider-label"><div><span>{control.label}</span><small>{control.hint}</small></div><b>{values[control.key] > 0 ? '+' : ''}{values[control.key]}</b></div><input disabled={!fileName || (control.key === 'smooth' && analysis !== 'ready')} type="range" min={control.min} max={control.max} value={values[control.key]} onChange={e => set(control.key, +e.target.value)} onPointerUp={() => commitHistory()} onKeyUp={() => commitHistory()}/></div>)}
        <div className="side-bottom"><div className="local-note"><span className="secure-dot"/><span>معالجة محلية — صورك على جهازك</span></div><button className="import-btn" onClick={() => input.current?.click()}><ImagePlus size={18}/>{fileName ? 'استبدال الصورة' : 'افتح صورة للبدء'}</button></div>
      </aside>
      <section className="canvas-area"><div className="canvas-toolbar"><div className="crumb"><span>مساحة العمل</span><b>/</b><strong>{fileName || 'رتوش جديد'}</strong></div><div className="canvas-actions" data-history-version={historyVersion}><button className="history-button" title="تراجع" aria-label="تراجع" onClick={undo} disabled={!fileName || historyIndex.current === 0}><Undo2 size={16}/></button><button className="history-button" title="إعادة" aria-label="إعادة" onClick={redo} disabled={!fileName || historyIndex.current >= history.current.length - 1}><Redo2 size={16}/></button><button className={`tool-button ${tool === 'heal' ? 'active' : ''}`} data-accent="heal" onClick={() => setTool(tool === 'heal' ? 'adjust' : 'heal')} title="رتوش موضعي"><Brush size={17}/><span>كلون ستامب</span></button><button className={`tool-button ${tool === 'dodge' ? 'active' : ''}`} data-accent="dodge" onClick={() => setTool(tool === 'dodge' ? 'adjust' : 'dodge')} title="تفتيح موضعي"><Sun size={17}/><span>تفتيح</span></button><button className={`tool-button ${tool === 'burn' ? 'active' : ''}`} data-accent="burn" onClick={() => setTool(tool === 'burn' ? 'adjust' : 'burn')} title="تغميق موضعي"><Moon size={17}/><span>تغميق</span></button>
<span className="toolbar-sep"/>
<button className={`tool-button ${layerPanelOpen ? 'active' : ''}`} onClick={() => setLayerPanelOpen(v => !v)} aria-expanded={layerPanelOpen} disabled={!fileName} title="الطبقات"><Layers2 size={15}/><span>الطبقات</span></button>
<button className="tool-button" onClick={resetEdits} disabled={!fileName} title="إعادة ضبط الكل"><RotateCcw size={15}/><span>إعادة</span></button>
</div></div>
        <div ref={stageRef} className={`preview-stage ${fileName ? 'has-image' : ''}`} role="region" aria-label="معاينة الصورة" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); loadImage(e.dataTransfer.files[0]) }} onPointerDown={e => { if (tool !== 'adjust' && fileName) { activeDabs.current = []; e.currentTarget.setPointerCapture(e.pointerId); brushAt(e) } }} onPointerMove={e => { if (tool !== 'adjust' && e.buttons === 1) brushAt(e) }} onPointerUp={finishBrush} onPointerCancel={finishBrush}><div className="checker"/><div className="empty-state" style={{ display: fileName ? 'none' : 'flex' }}><button className="upload-tile" onClick={() => input.current?.click()}><ImagePlus size={27}/><span>اختار صورة بورتريه</span><small>JPG · PNG · WEBP — المعالجة على جهازك</small></button><div className="drop-note">أو اسحب الصورة وأفلتها هنا</div></div><div className="image-wrap" style={{ display: fileName ? 'block' : 'none' }}><canvas ref={canvas} aria-label="معاينة الصورة بعد التعديل"/></div>{fileName && <div className="preview-chip"><Check size={13}/> معاينة مباشرة</div>}<button className={`compare ${before ? 'pressed' : ''}`} disabled={!fileName} onPointerDown={e => { e.stopPropagation(); e.preventDefault(); setBefore(true) }} onPointerUp={e => { e.stopPropagation(); setBefore(false) }} onPointerLeave={() => setBefore(false)} onClick={e => e.stopPropagation()}><Eye size={16}/><span>{before ? 'قبل' : 'اضغط للمقارنة'}</span></button><div className="zoom-cluster" ref={clusterRef} style={{ display: fileName ? 'flex' : 'none' }}><button data-bound="min" aria-label="تصغير" onClick={() => zoomFromButton(1 / 1.3)}><Minus size={14}/></button><span className="zoom-pct" ref={zoomLabel}>100%</span><button data-bound="max" aria-label="تكبير" onClick={() => zoomFromButton(1.3)}><Plus size={14}/></button><span className="divider"/><button aria-label="ملاءمة الشاشة" onClick={fitView}><Maximize size={13}/></button></div>{layerPanelOpen && <div className="layers-panel" onPointerDown={e => e.stopPropagation()}><div className="layers-panel-head"><strong>طبقات التعديل</strong><button onClick={() => setLayerPanelOpen(false)} aria-label="إغلاق الطبقات">×</button></div>{([['adjustments','تعديلات الصورة'],['clone','إزالة العيوب'],['dodge','تفتيح موضعي'],['burn','تغميق موضعي']] as const).map(([id,label]) => <div className="layer-row" key={id}><span className="layer-dot"/><span>{label}</span><button aria-label={`${layerEnabled[id] ? 'إخفاء' : 'إظهار'} ${label}`} aria-pressed={layerEnabled[id]} onClick={() => setLayerEnabled(v => ({ ...v, [id]: !v[id] }))}><Eye size={15}/></button></div>)}</div>}</div>
        <div className="bottom-bar">
          <div className="zoom">
            <span>ملاءمة</span><span className="divider"/>
            <span>{canvas.current ? `${Math.round(canvas.current.width)} × ${Math.round(canvas.current.height)}` : '—'}</span>
          </div>
        </div>
      </section>
    </section>
    <input ref={input} type="file" accept="image/*" hidden onChange={e => loadImage(e.target.files?.[0])}/>{toast && <div className="toast"><Check size={16}/>{toast}</div>}
  </main>
}
