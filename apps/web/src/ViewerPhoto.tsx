import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'

/** Whether a key press belongs to something else: a name being typed, a dialog being answered. */
export const elsewhere = (e: KeyboardEvent) => e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, dialog') !== null)

interface ViewerPhotoProps {
  src: string
  /** The photo's own file, where a browser can draw it, for when the photo is zoomed past its preview. */
  full?: string
  /** How wide the photo itself is, in pixels: how far in there is anything more to see. */
  fullWidth?: number | null
  /** A Live Photo's video, played over the photo, in its place and at its size, while there is one. */
  motion?: string
  /** The video has played to its end, or `failed` to play at all. */
  onMotionEnd?: (failed: boolean) => void
}

interface Size {
  w: number
  h: number
}

interface View {
  s: number
  x: number
  y: number
}

interface Point {
  x: number
  y: number
}

const REST: View = { s: 1, x: 0, y: 0 }
const DOUBLE_CLICK = 2.5

/**
 * A photo that zooms: the wheel or a pinch about the pointer, a double click in and out, a drag to
 * move it once it is larger than its space, and + - 0 on the keyboard.
 */
export function ViewerPhoto({ src, full, fullWidth, motion, onMotionEnd }: ViewerPhotoProps) {
  const box = useRef<HTMLDivElement>(null)
  const [stage, setStage] = useState<Size | null>(null)
  const [natural, setNatural] = useState<Size | null>(null)
  const [view, setView] = useState(REST)
  const [glide, setGlide] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [sharp, setSharp] = useState(false)
  const pointers = useRef(new Map<number, Point>())

  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setStage({ w: el.clientWidth, h: el.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Drawn at its preview's size, or smaller to fit: never enlarged at rest. The size is set in
  // pixels so the photo's own file, larger, takes the preview's place without moving anything.
  const fit = stage && natural ? Math.min(1, stage.w / natural.w, stage.h / natural.h) : 0
  const rest = natural && fit > 0 ? { w: natural.w * fit, h: natural.h * fit } : null
  const most = rest ? Math.max(4, fullWidth ? (2 * fullWidth) / rest.w : 0) : 1

  const held = (v: View): View => {
    if (!rest || !stage) return REST
    const s = Math.min(most, Math.max(1, v.s))
    const roomX = Math.max(0, (rest.w * s - stage.w) / 2)
    const roomY = Math.max(0, (rest.h * s - stage.h) / 2)
    return { s, x: Math.min(roomX, Math.max(-roomX, v.x)), y: Math.min(roomY, Math.max(-roomY, v.y)) }
  }
  // What was under `at` (measured from the middle of the stage) stays under `to`.
  const zoom = (v: View, s: number, at: Point, to: Point = at): View => {
    const next = Math.min(most, Math.max(1, s))
    return held({ s: next, x: to.x - (at.x - v.x) * (next / v.s), y: to.y - (at.y - v.y) * (next / v.s) })
  }
  const fromMiddle = (clientX: number, clientY: number): Point => {
    const r = box.current!.getBoundingClientRect()
    return { x: clientX - r.left - r.width / 2, y: clientY - r.top - r.height / 2 }
  }

  // A window made narrower leaves a zoomed photo with less room than it was moved by.
  const [fitted, setFitted] = useState(fit)
  if (fitted !== fit) {
    setFitted(fit)
    setView(held(view))
  }

  const live = useRef({ zoom, held, fromMiddle })
  useEffect(() => {
    live.current = { zoom, held, fromMiddle }
  })

  useEffect(() => {
    const el = box.current
    if (!el) return
    // React's own wheel listener is passive, and this one has to keep the page behind from
    // scrolling and the browser from zooming the whole window on a pinch.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      const at = live.current.fromMiddle(e.clientX, e.clientY)
      setGlide(false)
      setView((v) => live.current.zoom(v, v.s * Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), at))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (elsewhere(e) || e.metaKey || e.ctrlKey || e.altKey) return
      const step = e.key === '+' || e.key === '=' ? 1.5 : e.key === '-' ? 1 / 1.5 : e.key === '0' ? 0 : null
      if (step === null) return
      setGlide(true)
      setView((v) => (step === 0 ? REST : live.current.zoom(v, v.s * step, { x: 0, y: 0 })))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const zoomed = view.s > 1
  useEffect(() => {
    if (!zoomed || !full || sharp) return
    let wanted = true
    const image = new Image()
    image.src = full
    image.decode().then(
      () => wanted && setSharp(true),
      () => {},
    )
    return () => {
      wanted = false
    }
  }, [zoomed, full, sharp])

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, fromMiddle(e.clientX, e.clientY))
    setDragging(true)
  }
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const was = pointers.current.get(e.pointerId)
    if (!was) return
    const now = fromMiddle(e.clientX, e.clientY)
    pointers.current.set(e.pointerId, now)
    setGlide(false)
    if (pointers.current.size === 1) {
      setView((v) => held({ s: v.s, x: v.x + now.x - was.x, y: v.y + now.y - was.y }))
      return
    }
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1]
    if (!other) return
    const before = Math.hypot(was.x - other.x, was.y - other.y)
    const after = Math.hypot(now.x - other.x, now.y - other.y)
    if (before === 0) return
    const from = { x: (was.x + other.x) / 2, y: (was.y + other.y) / 2 }
    const to = { x: (now.x + other.x) / 2, y: (now.y + other.y) / 2 }
    setView((v) => zoom(v, (v.s * after) / before, from, to))
  }
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size === 0) setDragging(false)
  }

  const placed = rest ? { width: rest.w, height: rest.h, transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.s})` } : null
  return (
    <div
      ref={box}
      className={`viewer-photo${zoomed ? (dragging ? ' moving' : ' zoomed') : ''}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={(e) => {
        const at = fromMiddle(e.clientX, e.clientY)
        setGlide(true)
        setView((v) => (v.s > 1 ? REST : zoom(v, DOUBLE_CLICK, at)))
      }}
    >
      <img
        className={glide ? 'glide' : undefined}
        src={sharp && full ? full : src}
        alt=""
        draggable={false}
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget
          if (!natural && w > 0 && h > 0) setNatural({ w, h })
        }}
        style={placed ?? { visibility: 'hidden' }}
      />
      {motion && placed && (
        <video className={glide ? 'glide' : undefined} src={motion} autoPlay playsInline style={placed} onEnded={() => onMotionEnd?.(false)} onError={() => onMotionEnd?.(true)} />
      )}
    </div>
  )
}
