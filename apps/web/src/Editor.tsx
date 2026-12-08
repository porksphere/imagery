import { api } from '@imagery/contracts'
import {
  ADJUSTMENTS,
  carried,
  coloursOf,
  conformed,
  type Crop,
  cropIn,
  cropOf,
  draw,
  type EditSpace,
  finish,
  flipped,
  frameOf,
  FREE,
  hasColor,
  hasCrop,
  isNeutral,
  movedInside,
  NEUTRAL,
  type PhotoColours,
  type PhotoEdit,
  radians,
  readEdit,
  resized,
  rotated,
  sameEdit,
  type Screen,
  screenFor,
  type Shape,
  shapeAspect,
  type ShapeName,
  SHAPES,
  shapeStands,
  shapeTitle,
  show,
  shrunkToFit,
  signed,
  type Size,
  STRAIGHTEN_MAX,
  turn,
  turnedSize,
  withAdjust,
  withoutColor,
  withoutCrop,
} from '@imagery/edit'
import { CaretsToAxisDashedVertical, Crop as CropIcon, LoaderCircle, RectangleHorizontal, RectangleVertical, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { change, newId, openEdit, saveEdit } from './api.ts'
import { ConfirmDialog } from './Dialog.tsx'
import { toast } from './toast.tsx'

interface Opened {
  /** What the photo's edit is set to; nothing where it has none that can be taken up again. */
  was: PhotoEdit
  /** Another editor's edit is what was opened: what is made here is drawn over it. */
  over: boolean
  base: string
  /** The whole photo's size, the way up it is seen. */
  photo: Size
  /** The photo small enough to draw as a slider moves. */
  picture: HTMLImageElement
  /** The colours the canvas shows the edit in. */
  space: EditSpace
  /** The photo's own colours, where the picture's numbers are in those and not in `space`: the edit is worked on them as they are. */
  colours: PhotoColours | null
}

type Mode = 'adjust' | 'crop'

/** Room left around the photo: in Crop, enough for a handle at its very edge. */
const MARGIN: Record<Mode, number> = { adjust: 16, crop: 30 }
/** As many pixels as are drawn while a slider is moving; the rest follow once it rests. */
const QUICK_PIXELS = 360_000
const REST_MS = 140
const SLICE_MS = 10
/** The least a crop's side is dragged to, as it is seen. */
const LEAST_SIDE = 44

const HANDLES: [number, number][] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
]

/** A canvas keeps the colours it was first asked for, so there is one to work on for each. */
const scratch: Partial<Record<EditSpace, HTMLCanvasElement>> = {}
const screens = new WeakMap<PhotoColours, Partial<Record<EditSpace, Screen>>>()

function screenOf(colours: PhotoColours, space: EditSpace): Screen {
  const made = screens.get(colours) ?? {}
  screens.set(colours, made)
  return (made[space] ??= screenFor(colours, space))
}

/**
 * Draws the photo as an edit leaves it, `perPixel` of the canvas's pixels to one of the whole
 * photo's. It gives way between steps and shows nothing until the last, so a large drawing can be
 * left half done for a newer one.
 */
function* painting(canvas: HTMLCanvasElement, opened: Opened, edit: PhotoEdit, perPixel: number): Generator<void> {
  const { photo, picture, space, colours } = opened
  const bounds = turnedSize(photo, edit.turns)
  const crop = cropIn(edit, photo)
  const width = Math.max(1, Math.round(crop.width * perPixel))
  const height = Math.max(1, Math.round(crop.height * perPixel))
  // A picture in the photo's own colours carries no profile, and a canvas in sRGB hands such numbers over as they are.
  const worked = colours ? 'srgb' : space
  const work = (scratch[worked] ??= document.createElement('canvas'))
  work.width = width
  work.height = height
  // A browser that has only sRGB to give hands the picture over in that, and the edit is seen narrowed until it is saved.
  const ctx = work.getContext('2d', { willReadFrequently: true, colorSpace: worked })
  const shown = canvas.getContext('2d', { colorSpace: space })
  if (!ctx || !shown) return
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(width / 2, height / 2)
  ctx.scale(width / crop.width, height / crop.height)
  ctx.rotate(-radians(edit.straighten))
  ctx.translate(bounds.width / 2 - crop.x, bounds.height / 2 - crop.y)
  ctx.rotate((edit.turns * Math.PI) / 2)
  if (edit.flip) ctx.scale(-1, 1)
  ctx.drawImage(picture, -photo.width / 2, -photo.height / 2, photo.width, photo.height)
  const data = ctx.getImageData(0, 0, width, height)
  yield* draw(data.data, width, height, 4, edit.adjust, perPixel, Math.max(photo.width, photo.height), colours?.tones ?? null)
  let seen = data
  if (colours) {
    // What is saved is in the photo's own colours; the eye is given it in the canvas's, whichever the browser gave.
    const given = shown.getContextAttributes?.().colorSpace === 'display-p3' ? 'display-p3' : 'srgb'
    show(data.data, 4, screenOf(colours, given))
    seen = new ImageData(data.data, width, height, { colorSpace: given })
  }
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  shown.putImageData(seen, 0, 0)
}

/** Runs a drawing a few milliseconds at a time, once the sliders have rested. Returns what stops it. */
function inSlices(steps: Generator<void>): () => void {
  const run = () => {
    const until = performance.now() + SLICE_MS
    while (performance.now() < until) {
      if (steps.next().done) return
    }
    timer = window.setTimeout(run, 0)
  }
  let timer = window.setTimeout(run, REST_MS)
  return () => clearTimeout(timer)
}

/** Where a slider's track is lit: from nothing to where it is set, either way from the middle. */
function lit(least: number, most: number, value: number): CSSProperties {
  const at = (v: number) => (v - least) / (most - least)
  return { '--lit-from': Math.min(at(0), at(value)), '--lit-to': Math.max(at(0), at(value)) } as CSSProperties
}

const degrees = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toLocaleString(undefined, { maximumFractionDigits: 1 })}°`

interface EditorProps {
  assetId: string
  onClose: () => void
  /** The photo is being drawn again; `said` is what to say once it is. */
  onSaved: (said: string) => void
}

/** The photo editor (spec/screens/editor.md → Web): Adjust and Crop over the viewer, drawn here as the server will draw what is saved. */
export function Editor({ assetId, onClose, onSaved }: EditorProps) {
  const [opened, setOpened] = useState<Opened | null>(null)
  const [edit, setEdit] = useState<PhotoEdit>(NEUTRAL)
  const [mode, setMode] = useState<Mode>('adjust')
  const [shape, setShape] = useState<Shape>(FREE)
  const [saving, setSaving] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [before, setBefore] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [room, setRoom] = useState<Size>({ width: 0, height: 0 })
  const stage = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  // The crop as it was last set by hand: Straighten shrinks from it, so going back to level gives it back.
  const wanted = useRef<Crop | null>(null)
  const drag = useRef<{ pointer: number; x: number; y: number; from: Crop; hx: number; hy: number } | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    let current = true
    const open = async (): Promise<Opened> => {
      const info = await openEdit(assetId)
      const picture = new Image()
      picture.src = `${api.editSource(assetId)}?of=${encodeURIComponent(info.base)}`
      await picture.decode()
      const colours = info.own ? coloursOf(Uint8Array.from(atob(info.own), (c) => c.charCodeAt(0))) : null
      return { was: info.edit ? readEdit(info.edit) : NEUTRAL, over: info.over, base: info.base, photo: { width: info.width, height: info.height }, picture, space: info.space, colours }
    }
    open().then(
      (now) => {
        if (!current) return
        setOpened(now)
        setEdit(now.was)
      },
      (err) => {
        if (!current) return
        toast(`Couldn't open the editor: ${err instanceof Error ? err.message : String(err)}`)
        close.current()
      },
    )
    return () => {
      current = false
    }
  }, [assetId])

  useEffect(() => {
    const el = stage.current
    if (!el) return
    const measure = () => setRoom({ width: el.clientWidth, height: el.clientHeight })
    measure()
    const watching = new ResizeObserver(measure)
    watching.observe(el)
    return () => watching.disconnect()
  }, [])

  const changed = opened !== null && !sameEdit(edit, opened.was)
  const cancel = () => {
    if (saving) return
    if (changed) setLeaving(true)
    else onClose()
  }
  const leave = useRef(cancel)
  leave.current = cancel
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || (e.target as Element | null)?.closest?.('dialog')) return
      // Left to the browser, the same press would close the question it has just opened.
      e.preventDefault()
      leave.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const photo = opened?.photo ?? { width: 1, height: 1 }
  const bounds = turnedSize(photo, edit.turns)
  const angle = radians(edit.straighten)
  const crop = cropOf(edit.crop, bounds)
  const margin = MARGIN[mode]
  const within = { width: Math.max(1, room.width - margin * 2), height: Math.max(1, room.height - margin * 2) }
  // What the stage shows whole: the crop in Adjust, and in Crop the photo, turned under a crop that stays upright.
  const cut = cropIn(edit, photo)
  const shown =
    mode === 'adjust'
      ? { width: cut.width, height: cut.height }
      : { width: bounds.width * Math.abs(Math.cos(angle)) + bounds.height * Math.abs(Math.sin(angle)), height: bounds.width * Math.abs(Math.sin(angle)) + bounds.height * Math.abs(Math.cos(angle)) }
  const zoom = Math.min(within.width / shown.width, within.height / shown.height)

  // What the canvas holds: the edit in Adjust, and in Crop the whole photo with its colour, turned by CSS. A vignette belongs to the crop's frame, so Crop leaves it out.
  const drawn: PhotoEdit =
    mode === 'adjust' ? (before ? withoutColor(edit) : edit) : { ...edit, crop: NEUTRAL.crop, straighten: 0, adjust: { ...edit.adjust, vignette: 0 } }
  const painted = useRef<{ opened: Opened; drawn: PhotoEdit; perPixel: number } | null>(null)
  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || !opened || room.width === 0) return
    const size = cropIn(drawn, opened.photo)
    const full = Math.min(zoom * window.devicePixelRatio, opened.picture.naturalWidth / opened.photo.width)
    const quick = Math.min(full, Math.sqrt(QUICK_PIXELS / (size.width * size.height)))
    const last = painted.current?.opened === opened ? painted.current : null
    const same = last !== null && sameEdit(last.drawn, drawn)
    if (same && last.perPixel === full) return
    const show = function* (perPixel: number) {
      yield* painting(el, opened, drawn, perPixel)
      painted.current = { opened, drawn, perPixel }
    }
    let frame = 0
    if (!same) {
      // A picture of another shape is drawn before its box is seen at the new one; a colour alone can wait for the next frame, and for whatever else moves before it.
      if (last === null || !sameEdit(withoutColor(last.drawn), withoutColor(drawn))) finish(show(quick))
      else frame = requestAnimationFrame(() => finish(show(quick)))
    }
    const stop = same || quick < full ? inSlices(show(full)) : undefined
    return () => {
      cancelAnimationFrame(frame)
      stop?.()
    }
  })

  const setCrop = (next: Crop, to: PhotoEdit = edit) => {
    wanted.current = next
    setEdit({ ...to, crop: frameOf(next, turnedSize(photo, to.turns)) })
  }
  const aspect = shapeAspect(shape, photo, edit.turns)

  const grab = (e: ReactPointerEvent<HTMLElement>, hx: number, hy: number) => {
    if (e.button !== 0 || drag.current) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, from: crop, hx, hy }
    setDragging(true)
  }
  const pull = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.pointer !== e.pointerId) return
    // A handle's move reaches the crop it is in as well.
    e.stopPropagation()
    const dx = (e.clientX - d.x) / zoom
    const dy = (e.clientY - d.y) / zoom
    if (d.hx === 0 && d.hy === 0) {
      const [x, y] = turn(dx, dy, angle)
      setCrop(movedInside({ ...d.from, x: d.from.x + x, y: d.from.y + y }, bounds, angle))
    } else {
      setCrop(resized(d.from, d.hx, d.hy, dx, dy, aspect, LEAST_SIDE / zoom, bounds, angle))
    }
  }
  const drop = (e: ReactPointerEvent<HTMLElement>) => {
    if (drag.current?.pointer !== e.pointerId) return
    drag.current = null
    setDragging(false)
  }
  const held = { onPointerMove: pull, onPointerUp: drop, onPointerCancel: drop }

  const straighten = (value: number) => {
    wanted.current ??= crop
    setEdit({ ...edit, straighten: value, crop: frameOf(shrunkToFit(wanted.current, bounds, radians(value)), bounds) })
  }
  const turned = (to: PhotoEdit) => {
    const was = wanted.current
    setCrop(carried(crop, edit, to, photo), to)
    if (was) wanted.current = carried(was, edit, to, photo)
  }
  const rotate = () => {
    if (shapeStands(shape.name)) setShape({ ...shape, upright: !shape.upright })
    turned(rotated(edit))
  }
  const pick = (name: ShapeName) => {
    // Original as the photo stands, any other as the crop does now.
    const next = { name, upright: name === 'original' ? bounds.height > bounds.width : crop.height > crop.width }
    setShape(next)
    const to = shapeAspect(next, photo, edit.turns)
    if (to > 0) setCrop(conformed(crop, to))
  }
  const stand = (upright: boolean) => {
    if (shape.upright === upright) return
    setShape({ ...shape, upright })
    setCrop(movedInside({ ...crop, width: crop.height, height: crop.width }, bounds, angle))
  }
  const reset = () => {
    if (mode === 'adjust') return setEdit(withoutColor(edit))
    wanted.current = null
    setShape(FREE)
    setEdit(withoutCrop(edit))
  }

  const done = async () => {
    if (!opened || saving || !changed) return
    setSaving(true)
    try {
      // Everything taken back off an edit made here is the photo as it was taken.
      if (isNeutral(edit)) {
        await change([{ type: 'RevertToOriginal', opId: newId(), assetId }])
        onSaved('Reverted to the original')
      } else {
        await saveEdit(assetId, { edit, base: opened.base })
        onSaved('Edit saved')
      }
    } catch (err) {
      toast(`Couldn't save the edit: ${err instanceof Error ? err.message : String(err)}`)
      setSaving(false)
    }
  }

  const [offX, offY] = turn(crop.x - bounds.width / 2, crop.y - bounds.height / 2, -angle)
  const box: CSSProperties = {
    left: room.width / 2 + (offX - crop.width / 2) * zoom,
    top: room.height / 2 + (offY - crop.height / 2) * zoom,
    width: crop.width * zoom,
    height: crop.height * zoom,
  }
  const picture: CSSProperties =
    mode === 'adjust'
      ? { width: cut.width * zoom, height: cut.height * zoom }
      : { width: bounds.width * zoom, height: bounds.height * zoom, transform: `translate(-50%, -50%) rotate(${-edit.straighten}deg)` }

  return (
    <div className="editor" role="dialog" aria-modal="true" aria-label="Edit photo">
      <div className="editor-bar">
        <div>
          <button className="quiet on-dark" onClick={cancel} disabled={saving}>
            Cancel
          </button>
        </div>
        <div className="editor-modes" role="tablist">
          <button role="tab" aria-selected={mode === 'adjust'} className={mode === 'adjust' ? 'lit' : ''} onClick={() => setMode('adjust')}>
            <SlidersHorizontal size={16} />
            Adjust
          </button>
          <button role="tab" aria-selected={mode === 'crop'} className={mode === 'crop' ? 'lit' : ''} onClick={() => setMode('crop')}>
            <CropIcon size={16} />
            Crop
          </button>
        </div>
        <div>
          <button className="quiet on-dark" onClick={reset} disabled={!opened || saving || !(mode === 'adjust' ? hasColor(edit) : hasCrop(edit))}>
            Reset
          </button>
          <button className="primary" onClick={() => void done()} disabled={!changed || saving}>
            Done
          </button>
        </div>
      </div>
      <div className="editor-body">
        <div className={`editor-stage${mode === 'crop' ? ' cropping' : ''}`} ref={stage}>
          <canvas
            key={opened?.space}
            ref={canvas}
            style={picture}
            hidden={!opened}
            title={mode === 'adjust' && opened && hasColor(edit) ? 'Hold to see the photo without its adjustments' : undefined}
            onPointerDown={(e) => {
              if (mode !== 'adjust' || e.button !== 0 || !hasColor(edit)) return
              e.currentTarget.setPointerCapture(e.pointerId)
              setBefore(true)
            }}
            onPointerUp={() => setBefore(false)}
            onPointerCancel={() => setBefore(false)}
          />
          {before && <span className="editor-before">Before</span>}
          {opened && mode === 'crop' && (
            <div className={`crop-box${dragging ? ' dragging' : ''}`} style={box} onPointerDown={(e) => grab(e, 0, 0)} {...held}>
              <i className="thirds" />
              {HANDLES.map(([hx, hy]) => (
                <b key={`${hx}${hy}`} className={`grip x${hx} y${hy}`} onPointerDown={(e) => grab(e, hx, hy)} {...held} />
              ))}
            </div>
          )}
          {(!opened || saving) && (
            <div className="editor-wait">
              <LoaderCircle className="spin" size={28} />
              {saving && <span>Saving…</span>}
            </div>
          )}
        </div>
        <div className="editor-panel">
          {opened?.over && <p className="editor-note">This photo was edited somewhere else. What you change here is drawn over that edit.</p>}
          {mode === 'adjust' ? (
            ADJUSTMENTS.map((a) => {
              const value = edit.adjust[a.name] ?? 0
              return (
                <label key={a.name} className={`dial${value === 0 ? '' : ' set'}`} title="Double-click to reset">
                  <span>{a.title}</span>
                  <output>{signed(value)}</output>
                  <input
                    type="range"
                    min={a.min}
                    max={100}
                    value={value}
                    style={lit(a.min, 100, value)}
                    disabled={!opened || saving}
                    onChange={(e) => setEdit(withAdjust(edit, a.name, Number(e.target.value)))}
                    onDoubleClick={() => setEdit(withAdjust(edit, a.name, 0))}
                  />
                </label>
              )
            })
          ) : (
            <>
              <label className={`dial${edit.straighten === 0 ? '' : ' set'}`} title="Double-click to reset">
                <span>Straighten</span>
                <output>{degrees(edit.straighten)}</output>
                <input
                  type="range"
                  min={-STRAIGHTEN_MAX}
                  max={STRAIGHTEN_MAX}
                  step={0.5}
                  value={edit.straighten}
                  style={lit(-STRAIGHTEN_MAX, STRAIGHTEN_MAX, edit.straighten)}
                  disabled={!opened || saving}
                  onChange={(e) => straighten(Number(e.target.value))}
                  onDoubleClick={() => straighten(0)}
                />
              </label>
              <div className="editor-turns">
                <button onClick={rotate} disabled={!opened || saving}>
                  <RotateCcw size={18} />
                  Rotate
                </button>
                <button onClick={() => turned(flipped(edit))} disabled={!opened || saving}>
                  <CaretsToAxisDashedVertical size={18} />
                  Flip
                </button>
              </div>
              <div className="editor-shapes-head">
                <h3>Shape</h3>
                {shapeStands(shape.name) && (
                  <span className="editor-stands">
                    <button className={`quiet icon on-dark${shape.upright ? ' lit' : ''}`} onClick={() => stand(true)} aria-label="Standing" aria-pressed={shape.upright} title="Standing">
                      <RectangleVertical size={18} />
                    </button>
                    <button className={`quiet icon on-dark${shape.upright ? '' : ' lit'}`} onClick={() => stand(false)} aria-label="Lying" aria-pressed={!shape.upright} title="Lying">
                      <RectangleHorizontal size={18} />
                    </button>
                  </span>
                )}
              </div>
              <div className="editor-shapes">
                {SHAPES.map((s) => (
                  <button key={s.name} className={shape.name === s.name ? 'lit' : ''} aria-pressed={shape.name === s.name} onClick={() => pick(s.name)} disabled={!opened || saving}>
                    {shapeTitle(s.name, shape.name === s.name ? shape.upright : crop.height > crop.width)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      {leaving && (
        <ConfirmDialog
          title="Discard changes?"
          message="What you changed in the editor hasn't been saved."
          confirm="Discard"
          onClose={() => setLeaving(false)}
          onConfirm={async () => onClose()}
        />
      )}
    </div>
  )
}
