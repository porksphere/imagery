import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

/** A modal in the browser's own <dialog>, which keeps focus inside it and closes on Escape. */
function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])
  return (
    <dialog
      ref={ref}
      className="dialog"
      onClose={onClose}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog itself.
        if (e.target === ref.current) onClose()
      }}
      aria-label={title}
    >
      <h2>{title}</h2>
      {children}
    </dialog>
  )
}

/** Asks for a name: a new album's, or an album's new one. */
export function PromptDialog({
  title,
  initial = '',
  placeholder,
  confirm,
  onSubmit,
  onClose,
}: {
  title: string
  initial?: string
  placeholder?: string
  confirm: string
  onSubmit: (value: string) => Promise<void>
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const name = value.trim()
    if (!name) return
    setBusy(true)
    setError(null)
    try {
      await onSubmit(name)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        <input
          autoFocus
          value={value}
          maxLength={120}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          aria-label="Name"
        />
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || value.trim() === ''}>
            {confirm}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function ConfirmDialog({
  title,
  message,
  confirm,
  onConfirm,
  onClose,
}: {
  title: string
  message: string
  confirm: string
  onConfirm: () => Promise<void>
  onClose: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Modal title={title} onClose={onClose}>
      <p className="hint">{message}</p>
      {error && <p className="error">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="quiet" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="primary danger"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await onConfirm()
              onClose()
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err))
              setBusy(false)
            }
          }}
        >
          {confirm}
        </button>
      </div>
    </Modal>
  )
}
