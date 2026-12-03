import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react'

/** A modal in the browser's own <dialog>, which keeps focus inside it and closes on Escape. */
export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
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
  children,
}: {
  title: string
  message: string
  confirm: string
  onConfirm: () => Promise<void>
  onClose: () => void
  /** A choice that changes what is confirmed, under the message. */
  children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Modal title={title} onClose={onClose}>
      <p className="hint">{message}</p>
      {children}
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

export interface Field {
  name: string
  label: string
  type?: 'text' | 'password'
  autoComplete?: string
}

/** Asks for a few things at once: a new account's name and password, or a password twice. */
export function FormDialog({
  title,
  hint,
  fields,
  confirm,
  check,
  onSubmit,
  onClose,
}: {
  title: string
  hint?: string
  fields: Field[]
  confirm: string
  /** What is wrong with the values before they are sent, if anything. */
  check?: (values: Record<string, string>) => string | null
  onSubmit: (values: Record<string, string>) => Promise<void>
  onClose: () => void
}) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, ''])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const wrong = check?.(values) ?? null
    if (wrong) return setError(wrong)
    setBusy(true)
    setError(null)
    try {
      await onSubmit(values)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {hint && <p className="hint">{hint}</p>}
        {fields.map((f, i) => (
          <input
            key={f.name}
            autoFocus={i === 0}
            type={f.type ?? 'text'}
            autoComplete={f.autoComplete}
            value={values[f.name]}
            placeholder={f.label}
            aria-label={f.label}
            onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
          />
        ))}
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || fields.some((f) => values[f.name] === '')}>
            {confirm}
          </button>
        </div>
      </form>
    </Modal>
  )
}
